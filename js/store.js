// 端末内の保存（localStorage）と、同期のための「送信待ち」の管理
// 明細の項目は仕様書 9章の将来用の項目も含めて持つ。
'use strict';

const Store = (() => {
  const K = {
    tx: 'kakeibo.v1.tx',
    master: 'kakeibo.v1.master',
    device: 'kakeibo.v1.device',
    pending: 'kakeibo.v1.pending', // 送信待ちの明細の ID
    sync: 'kakeibo.v1.sync', // 同期の設定と状態
  };

  const uuid = () =>
    (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

  const read = (key, fallback) => {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return fallback;
    }
  };
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value));
  const now = () => new Date().toISOString();
  /** 前の時刻より必ず後になる時刻（端末の時計がずれていても、直したものが古い扱いにならないように） */
  const stampAfter = (prev) => {
    const n = now();
    if (!prev || n > prev) return n;
    return new Date(new Date(prev).getTime() + 1).toISOString();
  };

  let txs = read(K.tx, []);
  let master = read(K.master, null) || JSON.parse(JSON.stringify(DEFAULT_MASTER));
  let device = read(K.device, null) || { deviceId: uuid(), recorder: null };
  let pending = new Set(read(K.pending, []));
  let sync = Object.assign({ url: '', key: '', since: 0, lastSyncAt: null, lastError: null, masterPending: false }, read(K.sync, {}));
  write(K.device, device);

  const find = (id) => txs.find((t) => t.id === id);
  const saveTx = () => write(K.tx, txs);
  const savePending = () => write(K.pending, [...pending]);
  const saveSync = () => write(K.sync, sync);
  const syncable = (t) => t.source !== 'sample'; // 見本の明細は送らない
  const changed = () => window.dispatchEvent(new Event('kakeibo:local-change'));

  function markPending(t) {
    if (!syncable(t)) return;
    pending.add(t.id);
    savePending();
    changed();
  }

  return {
    newId: uuid,
    get device() { return device; },
    get master() { return master; },
    get sync() { return sync; },

    setRecorder(name) {
      device.recorder = name;
      write(K.device, device);
    },

    /** 削除されていない明細 */
    all() { return txs.filter((t) => !t.deleted); },
    get: find,

    add(fields, recorder = device.recorder) {
      const t = {
        id: uuid(),
        date: fields.date,
        categoryId: fields.categoryId,
        itemId: fields.itemId,
        amount: fields.amount,
        memo: fields.memo || '',
        recorder,
        account: 'cash:' + recorder, // 将来: bank:〇〇 / card:〇〇
        source: fields.source || 'manual',
        externalId: '',
        transferId: '',
        createdAt: fields.createdAt || now(),
        updatedAt: now(),
        deleted: false,
        deviceId: device.deviceId,
      };
      txs.push(t);
      saveTx();
      markPending(t);
      return t;
    },

    update(id, patch) {
      const t = find(id);
      if (!t) return null;
      Object.assign(t, patch, { updatedAt: stampAfter(t.updatedAt), deviceId: device.deviceId });
      saveTx();
      markPending(t);
      return t;
    },

    /** 元に戻す用の写し */
    snapshot(id) {
      const t = find(id);
      return t ? JSON.parse(JSON.stringify(t)) : null;
    },

    /** 分類設定を保存する（分類設定画面の「保存」から呼ぶ） */
    saveMaster(next) {
      next.updatedAt = stampAfter(master.updatedAt);
      master = next;
      write(K.master, master);
      sync.masterPending = true;
      saveSync();
      changed();
    },

    /** 明細で使ったことのある分類・内訳の ID（削除済みの明細も含める。元に戻せるため） */
    usedIds() {
      const s = new Set();
      txs.forEach((t) => { s.add(t.categoryId); s.add(t.itemId); });
      return s;
    },

    /** 試作のころの見本の明細（同期しない）の件数と、その削除 */
    sampleCount() { return txs.filter((t) => t.source === 'sample').length; },
    removeSamples() {
      txs = txs.filter((t) => t.source !== 'sample');
      saveTx();
    },

    // ───────── 同期 ─────────
    pendingCount() { return pending.size; },

    pendingTxs() {
      return [...pending].map(find).filter(Boolean).filter(syncable);
    },

    /** 送ったときと同じ内容のままなら、送信待ちから外す（送信中に直されたものは残す） */
    clearPending(sent) {
      sent.forEach((updatedAt, id) => {
        const t = find(id);
        if (!t || t.updatedAt === updatedAt) pending.delete(id);
      });
      savePending();
    },

    /** サーバーから来た明細を取り込む。新しい方を残す。変わった件数を返す */
    applyRemote(list) {
      let n = 0;
      list.forEach((r) => {
        const { seq, ...t } = r;
        const cur = find(t.id);
        if (!cur) { txs.push(t); n++; return; }
        if (t.updatedAt > cur.updatedAt) {
          Object.assign(cur, t);
          pending.delete(t.id);
          n++;
        }
      });
      if (n) { saveTx(); savePending(); }
      return n;
    },

    applyRemoteMaster(m) {
      master = m;
      write(K.master, master);
    },

    setSync(patch) {
      Object.assign(sync, patch);
      saveSync();
    },

    /** 同期先を変えたとき: 最初から受け取り直し、この端末の明細をすべて送り直す */
    resetSyncTarget(url, key) {
      const changedTarget = url !== sync.url;
      Object.assign(sync, { url, key, lastError: null });
      if (changedTarget) {
        sync.since = 0;
        sync.lastSyncAt = null;
        sync.masterPending = !!master.updatedAt;
        txs.filter(syncable).forEach((t) => pending.add(t.id));
        savePending();
      }
      saveSync();
    },

    /** この端末の明細を消す（同期していれば、次の同期で受け取り直す） */
    clearAll() {
      txs = [];
      pending = new Set();
      sync.since = 0;
      saveTx();
      savePending();
      saveSync();
    },
  };
})();
