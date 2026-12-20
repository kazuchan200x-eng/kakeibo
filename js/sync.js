// Google スプレッドシート（GAS）との同期（仕様書 7章）
// - 入力はまず端末に保存し、裏で送る。送れなかった分は「送信待ち」として残り、あとで送り直す。
// - 1回の同期で「送信待ちを送る」と「前回より後に変わった分を受け取る」を同時にする。
'use strict';

const Sync = (() => {
  const DEBOUNCE_MS = 1500; // 入力してから送るまでの待ち時間
  const INTERVAL_MS = 60 * 1000; // 開いている間、定期的に受け取る間隔
  const TIMEOUT_MS = 30 * 1000;

  let running = false;
  let again = false;
  let debounce = null;
  let state = 'idle'; // 'idle' | 'running' | 'error' | 'offline'

  const configured = () => !!(Store.sync.url && Store.sync.key);

  const ERRORS = {
    bad_key: '合言葉が違います',
    no_key_configured: 'スプレッドシート側で合言葉が設定されていません',
    busy: 'スプレッドシートが混み合っています（あとで自動で送り直します）',
    bad_request: '送った内容を読めませんでした',
    unknown_action: 'GAS のコードが古い可能性があります',
    server_error: 'スプレッドシート側でエラーが起きました',
  };
  const errorText = (code) => ERRORS[code] || code;

  async function call(body, url = Store.sync.url, key = Store.sync.key) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      // text/plain で送ると、GAS でも事前確認（CORS プリフライト）なしで届く
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...body, key }),
        redirect: 'follow',
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`通信エラー（${res.status}）`);
      let data;
      try { data = await res.json(); } catch (e) { throw new Error('返事を読めませんでした。URL が「…/exec」で終わっているか確かめてください'); }
      if (!data.ok) throw new Error(errorText(data.error));
      return data;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('時間内に返事がありませんでした');
      if (e instanceof TypeError) throw new Error('つながりませんでした（URL・電波を確かめてください）');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 接続を確かめる（設定画面の「保存して接続を確かめる」） */
  async function ping(url, key) {
    await call({ action: 'ping' }, url, key);
  }

  async function run() {
    if (!configured()) { setState('idle'); return; }
    if (!navigator.onLine) { setState('offline'); return; }
    if (running) { again = true; return; }
    running = true;
    setState('running');
    try {
      const txs = Store.pendingTxs();
      const s = Store.sync;
      // 初めての同期のときは、分類設定も送っておく（スプレッドシート側に無ければ使われる）
      const master = s.masterPending || !s.since ? Store.master : null;
      const sent = new Map(txs.map((t) => [t.id, t.updatedAt]));
      const masterSentAt = master ? master.updatedAt : null;

      // 口座・カードの明細と設定（追加仕様書 9章）。財布の明細とは別の受け取り番号（bsince）で受け取る
      const B = BankStore.sync;
      const btxs = BankStore.pendingTxs();
      const bsent = new Map(btxs.map((t) => [t.id, t.updatedAt]));
      const bconf = B.confPending || !B.since ? BankStore.conf : null;
      const bconfSentAt = bconf ? bconf.updatedAt : null;

      const d = await call({ action: 'sync', deviceId: Store.device.deviceId, since: s.since || 0, txs, master, bsince: B.since || 0, btxs, bconf });

      Store.clearPending(sent);
      let bn = 0, bconfChanged = false;
      if (d.bank === 1) {
        // 口座に対応した GAS
        BankStore.clearPending(bsent);
        if (bconf && BankStore.conf.updatedAt === bconfSentAt) BankStore.setSync({ confPending: false });
        bn = BankStore.applyRemote(d.btxs || []);
        if (d.bconf && (!BankStore.conf.updatedAt || d.bconf.updatedAt > BankStore.conf.updatedAt)) {
          BankStore.applyRemoteConf(d.bconf);
          bconfChanged = true;
        }
        BankStore.setSync({ since: d.seq, serverOld: false });
      } else if (!B.serverOld) {
        BankStore.setSync({ serverOld: true }); // GAS が古い（口座の明細は端末に残し、あとで送る）
      }
      if (master && Store.master.updatedAt === masterSentAt) Store.setSync({ masterPending: false });
      const n = Store.applyRemote(d.txs || []);
      let masterChanged = false;
      if (d.master && (!Store.master.updatedAt || d.master.updatedAt > Store.master.updatedAt)) {
        Store.applyRemoteMaster(d.master);
        masterChanged = true;
      }
      Store.setSync({ since: d.seq, lastSyncAt: new Date().toISOString(), lastError: null });
      setState('idle');
      if (n || masterChanged || bn || bconfChanged) window.dispatchEvent(new CustomEvent('kakeibo:remote-change', { detail: { txs: n + bn, master: masterChanged, bank: bn || bconfChanged } }));
    } catch (e) {
      Store.setSync({ lastError: e.message });
      setState(navigator.onLine ? 'error' : 'offline');
    } finally {
      running = false;
      if (again) { again = false; schedule(300); }
    }
  }

  function schedule(ms = DEBOUNCE_MS) {
    clearTimeout(debounce);
    debounce = setTimeout(run, ms);
  }

  // ───────── 状態の表示（画面右上） ─────────
  function setState(s) {
    state = s;
    renderStatus();
  }

  function renderStatus() {
    const el = document.getElementById('sync');
    if (!el) return;
    const n = Store.pendingCount() + BankStore.pendingCount();
    const wait = n ? `（送信待ち ${n}件）` : '';
    let text, cls;
    if (!configured()) { text = '● 端末内に保存（同期なし）'; cls = 'off'; }
    else if (state === 'running') { text = '↻ 同期中…'; cls = 'run'; }
    else if (state === 'offline') { text = `○ オフライン${wait}`; cls = 'warn'; }
    else if (state === 'error') { text = `⚠ 同期できません${wait}`; cls = 'err'; }
    else if (n) { text = `↻ 送信待ち ${n}件`; cls = 'run'; }
    else {
      const t = Store.sync.lastSyncAt ? new Date(Store.sync.lastSyncAt) : null;
      text = t ? `✓ 同期済 ${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}` : '✓ 同期済';
      cls = 'ok';
    }
    el.textContent = text;
    el.className = 'sync ' + cls;
    el.title = Store.sync.lastError && state === 'error' ? `${Store.sync.lastError}（押すと今すぐ同期します）` : '押すと今すぐ同期します';
    window.dispatchEvent(new Event('kakeibo:sync-status'));
  }

  function start() {
    window.addEventListener('kakeibo:local-change', () => { renderStatus(); schedule(); });
    window.addEventListener('online', () => run());
    window.addEventListener('offline', () => setState('offline'));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') run(); });
    setInterval(() => { if (document.visibilityState === 'visible') run(); }, INTERVAL_MS);
    document.getElementById('sync').addEventListener('click', () => run());
    renderStatus();
    run();
  }

  return {
    start, run, ping, renderStatus,
    get state() { return state; },
    configured,
  };
})();
