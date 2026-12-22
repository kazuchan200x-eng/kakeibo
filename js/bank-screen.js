// 口座の画面（F3。追加仕様書 5〜7章）
// 左に口座・カードの一覧、右に選んだ口座の明細（月ごと）。カードの引き落とし行の下に、カードの明細を並べる。
// 自分の口座・カードだけを出し、操作する（家族の分は集計の画面で見る）。
'use strict';

const BankScreen = (() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => App.esc(s);
  const pad = (n) => String(n).padStart(2, '0');
  const yen = (n) => Number(n).toLocaleString('ja-JP');
  const amt = (n) => (n < 0 ? '−' + yen(-n) : yen(n));
  const noKey = (n) => (n === 0 ? 10 : n);
  const today = new Date();
  const thisMonth = `${today.getFullYear()}-${pad(today.getMonth() + 1)}`;
  const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;

  const B = {
    accId: null, // 選んでいる口座・カード
    month: thisMonth,
    sel: -1, // 右の表で選んでいる行
    rows: [], // 右の表の行（選べる行）
    mode: 'list', // 'list' 明細 | 'settings' 口座の設定
    onlyUncat: false,
  };

  const me = () => App.me();
  const canEdit = (acc) => !!acc && acc.owner === me();
  const visibleAccounts = () => BankStore.accounts().filter((a) => !a.hidden && a.owner === me());

  // ───────── 分類 ─────────
  const cats = () => Store.master.categories.filter((c) => !c.hidden).sort((a, b) => noKey(a.no) - noKey(b.no));
  const catOf = (id) => Store.master.categories.find((c) => c.id === id);
  const itemOf = (id) => { for (const c of Store.master.categories) { const i = c.items.find((x) => x.id === id); if (i) return { c, i }; } return null; };
  function catLabel(t) {
    if (!t.categoryId) return '<span class="bk-uncat">未分類</span>';
    const f = itemOf(t.itemId);
    const c = catOf(t.categoryId);
    return `${c ? esc(`${c.no} ${c.name}`) : '?'}<span class="bk-item">${f ? esc(`${f.i.no} ${f.i.name}`) : ''}</span>${t.auto ? '<i class="tag">自動</i>' : ''}${f && f.i.excluded ? '<i class="tag exc">対象外</i>' : ''}`;
  }

  /** 分類 → 内訳 を数字で選ぶ（2回のダイアログ）。first に数字が来ていれば、分類はそれで選ぶ */
  async function pickCategory(title, first) {
    let c = first != null ? cats().find((x) => x.no === first) : null;
    if (!c) {
      const id = await App.modal(`<h3>${esc(title)}</h3><p class="muted">分類を選んでください（数字キーでも選べます）</p>`,
        cats().map((x) => ({ label: `<b>${x.no}</b>${esc(x.name)}`, value: x.id, key: x.no, cls: `k-${x.kind}` })).concat([{ label: 'やめる', value: null, cls: 'm-cancel' }]), { keys: true });
      if (!id) return null;
      c = catOf(id);
    }
    const items = c.items.filter((i) => !i.hidden).sort((a, b) => a.no - b.no);
    const itemId = await App.modal(`<h3>${esc(title)}</h3><p class="muted">${esc(`${c.no} ${c.name}`)} の内訳を選んでください</p>`,
      items.map((i) => ({ label: `<b>${i.no}</b>${esc(i.name)}${i.excluded ? '（対象外）' : ''}`, value: i.id, key: i.no, cls: `k-${c.kind}` })).concat([{ label: 'やめる', value: null, cls: 'm-cancel' }]), { keys: true });
    if (!itemId) return null;
    return { categoryId: c.id, itemId };
  }

  // ───────── 表の行を作る ─────────
  function bankRows(acc) {
    const L = BankStore.ledger(acc.id);
    const bs = BankStore.bills();
    const start = B.month + '-01', end = B.month + '-31';
    const out = [];
    let opening = acc.openingBalance != null ? Number(acc.openingBalance) : 0;
    let inSum = 0, outSum = 0;
    const cardOfText = (t) => BankStore.accounts().find((c) => c.kind === 'card' && c.payFrom === acc.id && c.bankKeyword && BankImport.norm(t.text).includes(BankImport.norm(c.bankKeyword)));
    for (const { t, bal } of L.rows) {
      if (t.date < start) { opening = bal; continue; }
      if (t.date > end) break;
      if (t.dir === 'in') inSum += t.amount; else outSum += t.amount;
      const bill = t.billKey ? bs.get(t.billKey) : null;
      const parts = t.split ? BankStore.partsOf(t) : [];
      const uncat = !t.categoryId && !bill && !t.split;
      if (B.onlyUncat && !uncat) continue;
      out.push({ kind: 'bank', t, bal, bill, parts, card: bill ? BankStore.account(bill.cardId) : cardOfText(t) });
      if (bill) for (const l of bill.lines) out.push({ kind: 'line', t: l, parent: t, bill });
      for (const p of parts) out.push({ kind: 'part', t: p, parent: t });
    }
    return { rows: out, opening, closing: opening + inSum - outSum, inSum, outSum, mismatch: L.mismatch, hasOpening: L.hasOpening };
  }

  function cardRows(acc) {
    const bs = [...BankStore.bills().values()].filter((b) => b.cardId === acc.id && b.payMonth === B.month);
    const out = [];
    for (const b of bs) {
      out.push({ kind: 'bill', bill: b });
      for (const l of b.lines) {
        if (B.onlyUncat && l.categoryId) continue;
        out.push({ kind: 'line', t: l, bill: b });
      }
    }
    return { rows: out };
  }

  // ───────── 描画 ─────────
  function render() {
    const accs = visibleAccounts();
    if (!B.accId || !accs.some((a) => a.id === B.accId)) B.accId = accs.length ? accs[0].id : null;
    renderSide(accs);
    if (B.mode === 'settings') renderSettings();
    else renderMain();
  }

  function sideInfo(a) {
    if (a.kind === 'bank') {
      const L = BankStore.ledger(a.id);
      const n = L.rows.filter(({ t }) => !t.categoryId && !t.billKey && !t.split).length;
      const bal = L.rows.length ? `<b class="${L.balance < 0 ? 'neg' : ''}">${yen(L.balance)}</b>` : '<span class="muted">—</span>';
      return `${bal}${n ? `<span class="bk-badge">未分類 ${n}</span>` : ''}${L.mismatch ? '<span class="bk-badge warn">⚠残高</span>' : ''}`;
    }
    const bills = [...BankStore.bills().values()].filter((b) => b.cardId === a.id);
    const wait = bills.filter((b) => !b.bankTx).length;
    const n = bills.reduce((s, b) => s + b.lines.filter((l) => !l.categoryId).length, 0);
    return `${wait ? `<span class="bk-badge">照合待ち ${wait}</span>` : ''}${n ? `<span class="bk-badge">未分類 ${n}</span>` : ''}${!bills.length ? `<span class="muted small">${a.format === 'manual' ? '手入力' : '明細なし'}</span>` : ''}`;
  }

  function renderSide(accs) {
    let h = '';
    for (const kind of ['bank', 'card']) {
      const list = accs.filter((a) => a.kind === kind);
      if (!list.length) continue;
      h += `<div class="bk-kind">${kind === 'bank' ? '銀行口座' : 'クレジットカード'}</div>`;
      h += list.map((a) => `<button type="button" class="bk-acc ${a.id === B.accId && B.mode === 'list' ? 'on' : ''}" data-acc="${esc(a.id)}">
        <span class="nm">${esc(a.name)}</span><span class="info">${sideInfo(a)}</span></button>`).join('');
    }
    if (!accs.length) h += '<div class="muted bk-none">口座・カードがありません。「口座の設定」で足してください。</div>';
    h += `<div class="bk-side-btns">
      <button type="button" class="btn small pc-only" data-act="import">取り込み <kbd>Ctrl+O</kbd></button>
      <button type="button" class="btn small ${B.mode === 'settings' ? 'primary' : ''}" data-act="settings">口座の設定</button></div>`;
    $('#bk-side').innerHTML = h;
  }

  function renderMain() {
    const acc = BankStore.account(B.accId);
    const box = $('#bk-main');
    if (!acc) { box.innerHTML = '<div class="bk-empty muted">左で口座・カードを選んでください。</div>'; B.rows = []; return; }
    const edit = canEdit(acc);
    const [y, m] = B.month.split('-').map(Number);
    const isBank = acc.kind === 'bank';
    const data = isBank ? bankRows(acc) : cardRows(acc);
    B.rows = data.rows;
    if (B.sel >= B.rows.length) B.sel = B.rows.length - 1;

    const warnOld = BankStore.sync.serverOld ? '<div class="bk-warn">⚠ スプレッドシート側（GAS）のコードが古いため、口座の明細はこの端末にだけ保存しています。初期設定ガイドの手順で GAS を入れ替えてください。</div>' : '';
    let head = `<div class="bk-head">
      <h2>${esc(acc.name)}</h2>
      <div class="bk-month">
        <button type="button" class="nav" data-move="-1" aria-label="前の月">◀</button>
        <b>${y}年${m}月${isBank ? '' : '払い'}</b>
        <button type="button" class="nav" data-move="1" aria-label="次の月">▶</button>
      </div>
      <label class="bk-only"><input type="checkbox" id="bk-only" ${B.onlyUncat ? 'checked' : ''}> 未分類だけ</label>
      ${edit ? `<button type="button" class="btn small" data-act="manual">手入力 <kbd class="pc-only">Ins</kbd></button>` : ''}
    </div>${warnOld}`;

    let table;
    if (isBank) {
      const top = `<div class="bk-stats">
          <div class="st"><span>月初の残高</span><b class="${data.opening < 0 ? 'neg' : ''}">${yen(data.opening)}</b></div>
          <div class="st in"><span>入金</span><b>${yen(data.inSum)}</b></div>
          <div class="st out"><span>出金</span><b>${yen(data.outSum)}</b></div>
          <div class="st end"><span>月末の残高</span><b class="${data.closing < 0 ? 'neg' : ''}">${yen(data.closing)}</b></div>
        </div>
        <div class="bk-sum">${data.mismatch ? `<span class="neg">⚠ ${md(data.mismatch.t.date)} の行で、CSV の残高と ${yen(Math.abs(data.mismatch.diff))}円 ずれています（取り込みもれか、始めの残高の違い）</span>` : data.hasOpening ? '<span class="ok">✓ CSV の残高と合っています</span>' : ''}</div>`.replace('<div class="bk-sum"></div>', '');
      table = top + `<div class="bk-table" id="bk-table" tabindex="0">
        <div class="bk-tr bk-th"><span>日付</span><span>分類 / 内訳</span><span>摘要</span><span class="num">入金</span><span class="num">出金</span><span class="num">残高</span></div>
        ${B.rows.map((r, i) => bankRowHtml(r, i)).join('') || '<div class="bk-none muted">この月の明細はありません。</div>'}</div>`;
    } else {
      const card = acc;
      const from = BankStore.account(card.payFrom);
      table = `<div class="bk-sum bk-chips"><span>引き落とし口座 <b>${from ? esc(from.name) : '（未設定）'}</b></span><span>銀行の摘要 <b>${esc(card.bankKeyword || '—')}</b></span><span>取り込み <b>${esc(BANK_FORMATS[card.format] || card.format)}</b></span></div>
        <div class="bk-table card" id="bk-table" tabindex="0">
        <div class="bk-tr bk-th"><span>利用日</span><span>分類 / 内訳</span><span>店名</span><span class="num"></span><span class="num">金額</span><span class="num"></span></div>
        ${B.rows.map((r, i) => cardRowHtml(r, i)).join('') || '<div class="bk-none muted">この月払いの明細はありません。</div>'}</div>`;
    }
    box.innerHTML = head + table;
    const sel = document.querySelector('#bk-table .bk-tr.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  function bankRowHtml(r, i) {
    const t = r.t;
    const cls = `bk-tr ${i === B.sel ? 'sel' : ''}`;
    if (r.kind === 'bank') {
      let c;
      if (r.bill) c = `<span class="bk-card">▼ ${esc(r.card ? r.card.name : 'カード')}（${r.bill.lines.length}件${r.bill.total !== t.amount ? `・<span class="neg">差 ${yen(t.amount - r.bill.total)}</span>` : ''}）</span>`;
      else if (t.split) c = `<span class="bk-card">▼ 分けた（${r.parts.length}件）</span>${t.auto ? '<i class="tag">自動</i>' : ''}`;
      else c = catLabel(t) + (r.card ? `<i class="tag card">${esc(r.card.name)}・明細なし</i>` : '');
      const uncat = !t.categoryId && !r.bill && !t.split;
      const short = uncat && BankStore.splitShort(t) ? '<small class="neg" title="分けるルールの決まった額の合計より少ないので、自動では分けていません（口座の設定で額を直せます）">⚠ 決まった額より少ない</small>' : '';
      return `<div class="${cls} ${uncat ? 'uncat' : ''} ${r.bill || t.split ? 'group' : ''}" data-i="${i}">
        <span class="${App.dowClass(t.date)}">${App.fmtDate(t.date)}</span><span class="bk-c">${c}</span>
        <span class="bk-text" title="${esc(t.text)}">${esc(t.text)}${t.memo ? `<small>${esc(t.memo)}</small>` : ''}${short}</span>
        <span class="num income">${t.dir === 'in' ? yen(t.amount) : ''}</span><span class="num">${t.dir === 'out' ? yen(t.amount) : ''}</span>
        <span class="num ${r.bal < 0 ? 'neg' : ''}">${yen(r.bal)}</span></div>`;
    }
    // カードの明細・分けた行（字下げ）
    return `<div class="${cls} sub ${!t.categoryId ? 'uncat' : ''}" data-i="${i}">
      <span class="muted">${r.kind === 'line' ? '└ ' + md(t.date) : '└'}</span><span class="bk-c">${catLabel(t)}</span>
      <span class="bk-text" title="${esc(t.text)}">${esc(r.kind === 'line' ? t.text : t.memo || '')}${r.kind === 'line' && t.memo ? `<small>${esc(t.memo)}</small>` : ''}</span>
      <span class="num"></span><span class="num small">${amt(t.amount)}</span><span class="num"></span></div>`;
  }

  function cardRowHtml(r, i) {
    const cls = `bk-tr ${i === B.sel ? 'sel' : ''}`;
    if (r.kind === 'bill') {
      const b = r.bill;
      const st = b.bankTx ? `<span class="ok">✓ 照合済（${md(b.bankTx.date)} 引き落とし${b.bankTx.amount !== b.total ? `・<span class="neg">差 ${yen(b.bankTx.amount - b.total)}</span>` : ''}）</span>` : '<span class="bk-badge">照合待ち（月の集計には入りません）</span>';
      return `<div class="${cls} bill" data-i="${i}"><span></span><span class="bk-c"><b>${Number(b.payMonth.slice(5))}月払い</b> ${b.lines.length}件</span>
        <span class="bk-text">${st}</span><span class="num"></span><span class="num"><b>${yen(b.total)}</b></span><span class="num"></span></div>`;
    }
    const t = r.t;
    return `<div class="${cls} ${!t.categoryId ? 'uncat' : ''}" data-i="${i}">
      <span class="${App.dowClass(t.date)}">${App.fmtDate(t.date)}</span><span class="bk-c">${catLabel(t)}</span>
      <span class="bk-text" title="${esc(t.text)}">${esc(t.text)}${t.memo ? `<small>${esc(t.memo)}</small>` : ''}</span>
      <span class="num"></span><span class="num">${amt(t.amount)}</span><span class="num"></span></div>`;
  }

  // ───────── 行の操作 ─────────
  const selRow = () => B.rows[B.sel];
  /** 分類を付けられる行（明細の本体）。引き落とし行・分けた元の行・請求の見出しは付けられない */
  function classifiable(r) {
    if (!r) return null;
    if (r.kind === 'bill') return null;
    if (r.kind === 'bank' && (r.bill || r.t.split)) return null;
    return r.t;
  }

  async function classify(r, first) {
    const acc = BankStore.account(B.accId);
    const t = classifiable(r);
    if (!t || !canEdit(acc)) return;
    const pick = await pickCategory(`${md(t.date)} ${t.text}（${yen(t.amount)}円）`, first);
    if (!pick) return focusTable();
    BankStore.update(t.id, { ...pick, auto: false });
    // Amazon は店名がいつも同じで中身は毎回ちがうので、覚えない・まとめて付けない（分類は購入履歴から付ける）
    const amazon = acc.kind === 'card' && AmazonOrders.isAmazonTx(t);
    if (!amazon && !t.parentId && t.source !== 'split') BankStore.learn(t, pick.categoryId, pick.itemId);
    const same = t.parentId || amazon ? [] : BankStore.sameText(t);
    if (same.length) {
      const ok = await App.modal(`<p>同じ摘要「${esc(t.text)}」で分類のない明細が、ほかに <b>${same.length}件</b> あります。同じ分類を付けますか？</p>`,
        [{ label: '付ける', value: true }, { label: '付けない', value: false }]);
      if (ok) BankStore.updateMany(same.map((x) => ({ id: x.id, patch: { ...pick, auto: true } })));
    }
    // 次の未分類の行へ進む
    render();
    const next = B.rows.findIndex((x, i) => i > B.sel && classifiable(x) && !classifiable(x).categoryId);
    if (next >= 0) B.sel = next;
    render();
    focusTable();
  }

  async function rowMenu(r) {
    const acc = BankStore.account(B.accId);
    if (!r) return;
    if (!canEdit(acc)) { App.toast('ほかの人の口座は直せません'); return; }
    const t = r.kind === 'bill' ? null : r.t;
    const opts = [];
    if (classifiable(r)) opts.push({ label: '分類を付ける', value: 'cat' });
    if (t) opts.push({ label: '備考を書く', value: 'memo' });
    if (r.kind === 'bank' && !r.bill) opts.push({ label: r.t.split ? '分け方を直す' : 'いくつかの分類に分ける', value: 'split' });
    if (r.kind === 'bank' && r.t.dir === 'out' && !r.t.split) opts.push(r.bill ? { label: 'カードとの結びつきを外す', value: 'unlink' } : { label: 'カードの明細と結びつける', value: 'link' });
    if (r.kind === 'bill' && !r.bill.bankTx) opts.push({ label: '銀行の引き落としと結びつける', value: 'linkBill' });
    if (t && (t.source === 'manual')) opts.push({ label: '削除する', value: 'del', cls: 'danger' });
    opts.push({ label: 'やめる', value: false });
    const title = t ? `${md(t.date)} ${esc(t.text)}（${yen(t.amount)}円）` : `${Number(r.bill.payMonth.slice(5))}月払い（${yen(r.bill.total)}円）`;
    const v = await App.modal(`<h3>${title}</h3>`, opts);
    if (v === 'cat') return classify(r);
    if (v === 'memo') return editMemo(t);
    if (v === 'split') return splitRow(r.t);
    if (v === 'link') return linkBank(r.t);
    if (v === 'unlink') { BankStore.unlink(r.t.id); App.toast('結びつきを外しました'); render(); return focusTable(); }
    if (v === 'linkBill') return linkBill(r.bill);
    if (v === 'del') {
      const ok = await App.modal('<p>この明細を削除しますか？</p>', [{ label: '削除する', value: true, cls: 'danger' }, { label: 'やめる', value: false }]);
      if (ok) { BankStore.update(t.id, { deleted: true }); render(); App.toast('削除しました'); }
    }
    focusTable();
  }

  async function editMemo(t) {
    // 同じ摘要・店名に前に書いた備考を候補にする（新しい順に6つまで。頭の日付は外し、同じものは1つに）
    const sug = [...new Set(BankStore.ofAccount(BankStore.accOf(t).id)
      .filter((x) => x.id !== t.id && x.memo && BankImport.norm(x.text) === BankImport.norm(t.text))
      .sort((a, b) => (a.date < b.date ? 1 : -1)).map((x) => App.stripMemoDate(String(x.memo).trim())).filter(Boolean))].slice(0, 6);
    const pr = App.modal(`<h3>備考を書く</h3>
      ${linkSrc(t.dir === 'in' ? '入金' : '出金', `${md(t.date)} ${esc(t.text)}`, t.amount).replace('bk-link-src', `bk-link-src ${t.dir === 'in' ? 'is-in' : ''}`)}
      <p class="bk-link-label">備考</p>
      <input id="bk-memo-in" class="bk-in bk-memo-in" maxlength="60" placeholder="例: 〇〇の分" value="${esc(t.memo || '')}">
      ${sug.length ? `<p class="bk-memo-hint">前に書いた備考（押すと入ります）</p><div class="sh-memo-sug">${sug.map((m) => `<button type="button" class="memo-chip" data-memo="${esc(m)}">${esc(m)}</button>`).join('')}</div>` : ''}`,
      [{ label: '保存', value: true }, { label: 'やめる', value: false }]);
    const inp = document.getElementById('bk-memo-in');
    document.querySelectorAll('#modal-body [data-memo]').forEach((c) => c.addEventListener('click', () => { inp.value = c.dataset.memo; inp.focus(); }));
    const v = await pr;
    if (v) { BankStore.update(t.id, { memo: document.getElementById('bk-memo-in').value.trim() }); render(); }
    focusTable();
  }

  /** 引き落とし行に、照合待ちの請求を手で結びつける */
  /** 結びつける画面: 元の明細の札と、選ぶ行の中身 */
  function linkSrc(kind, text, amount) {
    return `<div class="bk-link-src"><span class="k">${kind}</span><span class="t">${text}</span><b>${yen(amount)}円</b></div>`;
  }
  function linkOpt(no, main, sub, amount, target) {
    const same = amount === target;
    return `<b>${no}</b><span class="l-main">${main}<small>${sub}</small></span><span class="l-amt">${yen(amount)}円
      <i class="tag ${same ? 'ok' : 'warn'}">${same ? '金額が同じ' : `差 ${yen(Math.abs(amount - target))}円`}</i></span>`;
  }

  async function linkBank(t) {
    const acc = BankStore.account(B.accId);
    const waiting = [...BankStore.bills().values()].filter((b) => !b.bankTx && (BankStore.account(b.cardId) || {}).payFrom === acc.id);
    if (!waiting.length) { App.toast('この口座から引き落とされる、照合待ちのカード明細はありません'); return focusTable(); }
    waiting.sort((x, y) => Math.abs(x.total - t.amount) - Math.abs(y.total - t.amount)); // 金額が近い順
    const key = await App.modal(`<h3>結びつけるカードの請求を選ぶ</h3>
      ${linkSrc('銀行の引き落とし', `${md(t.date)} ${esc(t.text)}`, t.amount)}<p class="bk-link-label">照合待ちのカードの請求（金額が近い順）</p>`,
      waiting.map((b, i) => ({ label: linkOpt(i + 1, `${esc((BankStore.account(b.cardId) || {}).name || '')}`, `${Number(b.payMonth.slice(5))}月払い`, b.total, t.amount), value: b.key, key: i + 1, cls: 'bk-link-opt' }))
        .concat([{ label: 'やめる', value: false, cls: 'm-cancel' }]), { keys: true });
    if (key) { BankStore.link(t.id, key); App.toast('結びつけました'); render(); }
    focusTable();
  }
  /** カードの請求に、引き落とし口座の行を手で結びつける */
  async function linkBill(b) {
    const card = BankStore.account(b.cardId);
    const from = card && card.payFrom;
    if (!from) { App.toast('このカードの引き落とし口座が決まっていません（口座の設定で決めてください）'); return; }
    const used = new Set(BankStore.all().filter((t) => t.billKey).map((t) => t.id));
    const cands = BankStore.ofAccount(from).filter((t) => t.dir === 'out' && !t.parentId && !t.split && !used.has(t.id)
      && Math.abs(new Date(t.date) - new Date(b.payMonth + '-15')) < 1000 * 60 * 60 * 24 * 50)
      .sort((x, y) => Math.abs(x.amount - b.total) - Math.abs(y.amount - b.total)).slice(0, 9);
    if (!cands.length) { App.toast('引き落とし口座に、近い月の出金がありません（先に銀行の明細を取り込んでください）'); return; }
    const id = await App.modal(`<h3>引き落としの行を選ぶ</h3>
      ${linkSrc('カードの請求', `${esc(card.name)} ${Number(b.payMonth.slice(5))}月払い`, b.total)}<p class="bk-link-label">引き落とし口座の出金（金額が近い順）</p>`,
      cands.map((t, i) => ({ label: linkOpt(i + 1, esc(t.text), md(t.date), t.amount, b.total), value: t.id, key: i + 1, cls: 'bk-link-opt' }))
        .concat([{ label: 'やめる', value: false, cls: 'm-cancel' }]), { keys: true });
    if (id) { BankStore.link(id, b.key); App.toast('結びつけました'); render(); }
    focusTable();
  }

  /** 1行をいくつかの分類に分ける（例: au PAY の引き落とし → 携帯・電気・ガス） */
  async function splitRow(t) {
    const cur = BankStore.partsOf(t);
    const hit = BankStore.ruleFor(t, BankStore.accOf(t));
    const rule = hit && hit.split ? hit : null;
    let learnOn = !!rule;
    let parts = cur.length ? cur.map((p) => ({ categoryId: p.categoryId, itemId: p.itemId, amount: p.amount, memo: p.memo })) : [];
    if (!parts.length && rule) {
      // 分けるルールがあれば、その分け方を初めの形にする（残りの行は最後）
      const rest = t.amount - rule.split.parts.reduce((a, p) => a + (Number(p.amount) || 0), 0);
      parts = [...rule.split.parts.map((p) => ({ ...p })), { ...rule.split.rest, amount: Math.max(0, rest) }];
    }
    if (!parts.length) {
      // 前の月に同じ摘要を分けていれば、その分け方（内訳だけ）を初めの形にする
      const prev = BankStore.ofAccount(BankStore.accOf(t).id).filter((x) => x.split && x.id !== t.id && x.date < t.date && BankImport.norm(x.text) === BankImport.norm(t.text))
        .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      if (prev) parts = BankStore.partsOf(prev).map((p) => ({ categoryId: p.categoryId, itemId: p.itemId, amount: 0, memo: p.memo }));
    }
    while (true) {
      const sum = parts.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const rest = t.amount - sum;
      const list = parts.map((p, i) => {
        const f = itemOf(p.itemId);
        return `<div class="bk-split-row ${f ? `k-${f.c.kind}` : ''}"><span class="nm">${f ? `<b>${esc(`${f.c.no} ${f.c.name}`)}</b> › ${esc(`${f.i.no} ${f.i.name}`)}` : '?'}</span>
          <span class="bk-amt"><input class="bk-in num" data-k="${i}" inputmode="numeric" value="${p.amount || ''}" placeholder="0"><span>円</span></span><input class="bk-in memo" data-m="${i}" placeholder="備考" value="${esc(p.memo || '')}"></div>`;
      }).join('');
      const pr = App.modal(`<h3>分ける</h3><p class="muted bk-split-src">${md(t.date)} ${esc(t.text)}</p>
        <div class="bk-split-sum"><div><span>元の金額</span><b>${yen(t.amount)}</b></div><div><span>分けた合計</span><b id="bk-split-total">${yen(sum)}</b></div>
          <div class="rest ${rest ? 'ng' : 'ok'}" id="bk-split-restbox"><span>残り</span><b id="bk-split-rest">${yen(rest)}</b></div></div>
        <div class="bk-split">${list || '<p class="muted">「＋ 分類を足す」で行を足してください。</p>'}</div>
        <label class="bk-split-learn"><input type="checkbox" id="bk-split-learn" ${learnOn ? 'checked' : ''}> 次から同じ分け方にする
          <small class="muted">最後の行は毎回の残り（0円の月は作らない）。ほかの行は決まった額です。</small></label>`,
      [{ label: '保存', value: 'save' }, { label: '＋ 分類を足す', value: 'add' },
        ...(parts.length ? [{ label: '最後の行を消す', value: 'pop' }] : []), ...(cur.length ? [{ label: '分けるのをやめる', value: 'clear', cls: 'danger' }] : []), { label: 'やめる', value: false }]);
      // 金額を打つと、合計と残りをその場で計算し直す
      const recalc = () => {
        const s2 = [...document.querySelectorAll('#modal-body [data-k]')].reduce((a, el) => a + (Number(el.value.normalize('NFKC').replace(/[^\d-]/g, '')) || 0), 0);
        document.getElementById('bk-split-total').textContent = yen(s2);
        document.getElementById('bk-split-rest').textContent = yen(t.amount - s2);
        document.getElementById('bk-split-restbox').className = `rest ${t.amount - s2 ? 'ng' : 'ok'}`;
      };
      document.querySelectorAll('#modal-body [data-k]').forEach((el) => el.addEventListener('input', recalc));
      const v = await pr;
      document.querySelectorAll('#modal-body [data-k]').forEach((el) => { parts[Number(el.dataset.k)].amount = Number(el.value.replace(/[^\d-]/g, '')) || 0; });
      document.querySelectorAll('#modal-body [data-m]').forEach((el) => { parts[Number(el.dataset.m)].memo = el.value.trim(); });
      const learnEl = document.getElementById('bk-split-learn');
      if (learnEl) learnOn = learnEl.checked;
      if (!v) break;
      if (v === 'add') {
        const p = await pickCategory('分ける: 分類を選ぶ');
        if (p) {
          const left = t.amount - parts.reduce((s, x) => s + (Number(x.amount) || 0), 0);
          parts.push({ ...p, amount: Math.max(0, left), memo: '' });
        }
        continue;
      }
      if (v === 'pop') { parts.pop(); continue; }
      if (v === 'calc') continue;
      if (v === 'clear') { BankStore.split(t, []); App.toast('分けるのをやめました'); break; }
      if (v === 'save') {
        const s = parts.reduce((a, p) => a + (Number(p.amount) || 0), 0);
        if (parts.length < 2) { App.toast('2つ以上に分けてください'); continue; }
        if (s !== t.amount) { App.toast(`合計（${yen(s)}円）が、元の金額（${yen(t.amount)}円）と合いません`); continue; }
        BankStore.split(t, parts.filter((p) => Number(p.amount)));
        if (learnOn) BankStore.learnSplit(t, parts);
        else if (rule && rule.learned) BankStore.removeRule(rule.id); // 印を外したら、分けるルールを忘れる
        App.toast(learnOn ? '分けました。次から同じ分け方で自動で分けます' : '分けました');
        if (learnOn) await applySplitRule(t);
        break;
      }
    }
    render();
    focusTable();
  }

  /** 覚えた分けるルールを、同じ摘要でまだ分けていない行にも当てはめる */
  async function applySplitRule(t) {
    const same = BankStore.sameTextUnsplit(t);
    if (!same.length) return;
    const ok = await App.modal(`<p>同じ摘要「${esc(t.text)}」で、分けていない明細が <b>${same.length}件</b> あります。同じ分け方（決まった額＋残り）で分けますか？</p>`,
      [{ label: '分ける', value: true }, { label: '分けない', value: false }]);
    if (!ok) return;
    const r = BankStore.ruleFor(t, BankStore.accOf(t));
    let n = 0;
    for (const x of same) if (BankStore.splitByRule(x, r)) n++;
    App.toast(`${n}件を分けました${same.length - n ? `（${same.length - n}件は決まった額より少ないので、分けていません）` : ''}`);
  }

  // ───────── 手入力 ─────────
  async function manual() {
    const acc = BankStore.account(B.accId);
    if (!canEdit(acc)) return;
    const isCard = acc.kind === 'card';
    const dflt = B.month === thisMonth ? `${today.getMonth() + 1}/${today.getDate()}` : `${Number(B.month.slice(5))}/1`;
    const pr = App.modal(`<h3>${esc(acc.name)} に手で入れる</h3>
      <div class="form-grid bk-form bk-manual is-out" id="mi-form">
        ${isCard ? `<label>支払いの月</label><div class="bk-pay">
          <button type="button" class="nav" data-pm="-1" aria-label="前の月">◀</button><b id="mi-pay-t"></b><button type="button" class="nav" data-pm="1" aria-label="次の月">▶</button>
          <input type="hidden" id="mi-pay" value="${B.month.replace('-', '/')}"></div>` : ''}
        <label>${isCard ? '利用日' : '日付'}</label><input id="mi-date" class="bk-in" value="${dflt}" placeholder="12/17">
        ${isCard ? '' : `<label>入金・出金</label><div class="seg bk-dir" role="group" aria-label="入金・出金">
          <button type="button" data-dir="out" class="on">出金</button><button type="button" data-dir="in">入金</button></div>
          <input type="hidden" id="mi-dir" value="out">`}
        <label>金額${isCard ? '<small class="bk-use">利用</small>' : ''}</label><div class="bk-amt"><input id="mi-amt" class="bk-in" inputmode="numeric" placeholder="0"><span>円</span></div>
        <label>${isCard ? '店名' : '摘要'}</label><input id="mi-text" class="bk-in" maxlength="40">
        <label>備考</label><input id="mi-memo" class="bk-in" maxlength="60">
      </div><p class="muted bk-manual-note">分類は、入れたあとに付けます（同じ${isCard ? '店名' : '摘要'}の分類を覚えていれば自動で入ります）。</p>`,
    [{ label: '入れる', value: true }, { label: 'やめる', value: false }]);
    // 入金・出金の切り替え（ボタンを押すと隠し欄に入れ、金額の色も変える）
    const form = document.getElementById('mi-form');
    form.querySelectorAll('[data-dir]').forEach((b) => b.addEventListener('click', () => {
      form.querySelectorAll('[data-dir]').forEach((x) => x.classList.toggle('on', x === b));
      document.getElementById('mi-dir').value = b.dataset.dir;
      form.classList.toggle('is-in', b.dataset.dir === 'in');
      form.classList.toggle('is-out', b.dataset.dir === 'out');
    }));
    // カード: 支払いの月を ◀ ▶ で動かす
    const payIn = document.getElementById('mi-pay');
    if (payIn) {
      const show = () => { const [y, m] = payIn.value.split('/'); document.getElementById('mi-pay-t').textContent = `${y}年${Number(m)}月払い`; };
      form.querySelectorAll('[data-pm]').forEach((b) => b.addEventListener('click', () => {
        payIn.value = addMonths(payIn.value.replace('/', '-'), Number(b.dataset.pm)).replace('-', '/');
        show();
      }));
      show();
    }
    const v = await pr;
    if (!v) return focusTable();
    const g = (id) => (document.getElementById(id) || {}).value || '';
    const base = isCard ? g('mi-pay').replace(/\D+/g, '-') : B.month;
    const pm = /^(\d{4})-(\d{1,2})$/.exec(base.replace(/-$/, ''));
    const payMonth = pm ? `${pm[1]}-${pad(pm[2])}` : B.month;
    const date = App.parseDateInput(g('mi-date'), (isCard ? addMonths(payMonth, -1) : B.month) + '-01');
    const amount = Number(g('mi-amt').normalize('NFKC').replace(/[^\d-]/g, ''));
    if (!date) { App.toast('日付が読めません。例: 12/17'); return manual(); }
    if (!amount) { App.toast('金額を入れてください'); return manual(); }
    const [t] = BankStore.addMany([{
      account: (isCard ? 'card:' : 'bank:') + acc.id, owner: acc.owner, date, payMonth: isCard ? payMonth : '',
      dir: isCard ? 'out' : g('mi-dir'), amount, text: g('mi-text').trim(), memo: g('mi-memo').trim(),
      billKey: isCard ? BankStore.billKeyOf(acc.id, payMonth) : '', source: 'manual',
    }]);
    BankStore.autoClassify([t]);
    const m = BankStore.matchAll();
    B.month = isCard ? payMonth : date.slice(0, 7);
    render();
    B.sel = B.rows.findIndex((r) => r.t && r.t.id === t.id);
    render();
    App.toast(m ? '入れました（銀行の引き落としと結びつけました）' : '入れました');
    focusTable();
  }

  // ───────── 取り込み ─────────
  function pickFiles() {
    $('#bk-file').value = '';
    $('#bk-file').click();
  }

  /** ファイル名の頭の部分（例:「〇〇・支店名_20261213.csv」→「〇〇・支店名」）。数字だけ（口座番号など）は使わない */
  function filePrefix(name) {
    const p = String(name || '').replace(/\.[^.]+$/, '').split(/[_\s(（]/)[0].replace(/\d+$/, '').trim();
    return p.length >= 2 && !/^[\d\-]+$/.test(p) ? p : '';
  }

  async function importFiles(files) {
    const items = [];
    for (const f of files) {
      try {
        const buf = await f.arrayBuffer();
        // Amazon の購入履歴（xlsx か、同じ見出しの CSV）。カードの明細に商品名と分類を付けるのに使う
        if (/\.xlsx$/i.test(f.name)) {
          const a = await AmazonOrders.parseXlsx(buf);
          items.push(a.ok ? { name: f.name, amazon: a.orders } : { name: f.name, error: a.reason });
          continue;
        }
        const p = /\.pdf$/i.test(f.name) ? await BankImport.parsePdf(f.name, buf) : BankImport.parse(f.name, BankImport.decode(buf));
        if (!p.ok) {
          const a = /\.csv$/i.test(f.name) ? AmazonOrders.parseRows(BankImport.parseCsv(BankImport.decode(buf))) : null;
          items.push(a ? { name: f.name, amazon: a.orders } : { name: f.name, error: p.reason });
          continue;
        }
        const acc = BankStore.guessAccount(p, f.name, me());
        items.push({ name: f.name, p, accId: acc ? acc.id : '', payMonth: p.kind === 'card' ? p.bills[0].payMonth || '' : '' });
      } catch (e) {
        items.push({ name: f.name, error: '読めませんでした（' + e.message + '）' });
      }
    }
    if (!items.length) return;
    // 確認画面
    const mine = BankStore.accounts().filter((a) => a.owner === me() && !a.hidden);
    const rowsHtml = items.map((it, i) => {
      if (it.error) return `<tr><td>${esc(it.name)}</td><td colspan="3" class="neg">${esc(it.error)}</td></tr>`;
      if (it.amazon) {
        return `<tr><td>${esc(it.name)}<br><small class="muted">Amazon の購入履歴</small></td>
          <td colspan="2"><small>Amazon のカード明細と金額・日付で結びつけ、商品名を備考に、分類を自動で付けます</small></td>
          <td class="num">注文 ${it.amazon.length}件</td></tr>`;
      }
      const p = it.p;
      const opts = mine.filter((a) => a.kind === p.kind)
        .map((a) => `<option value="${esc(a.id)}" ${a.id === it.accId ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
      const cnt = p.kind === 'bank' ? `${p.rows.length}行（${md(p.rows[0].date)}〜${md(p.rows[p.rows.length - 1].date)}）`
        : `${p.bills[0].lines.length}件 ${yen(p.bills[0].total)}円`;
      const g = BankStore.account(it.accId);
      const early = p.kind === 'card' && g && g.startMonth && it.payMonth && it.payMonth < g.startMonth
        ? `<br><small class="neg">取り込みません（${esc(g.name)}は ${esc(g.startMonth.replace('-', '/'))} 払いから）</small>` : '';
      return `<tr><td class="f">${esc(it.name)}<br><small class="muted">${esc(p.label)}${p.cardName ? '「' + esc(p.cardName) + '」' : ''}</small></td>
        <td data-label="口座・カード"><select class="bk-in" data-acc="${i}"><option value="">（選んでください）</option>${opts}</select></td>
        <td style="white-space:nowrap" data-label="支払いの月" class="${p.kind === 'card' ? '' : 'none'}">${p.kind === 'card' ? `<input class="bk-in small" data-pay="${i}" value="${esc((it.payMonth || '').replace('-', '/'))}" placeholder="2026/11">月払い` : ''}</td>
        <td class="num" data-label="中身">${cnt}${early}</td></tr>`;
    }).join('');
    const pr = App.modal(`<h3>取り込む明細の確認</h3>
      <p class="muted">口座・カードが違っていたら選び直してください。同じ明細がもう入っていれば、とばします。</p>
      <div class="bk-imp-wrap"><table class="bk-imp bk-imp-confirm"><tr><th>ファイル</th><th>口座・カード</th><th>支払いの月</th><th class="num">中身</th></tr>${rowsHtml}</table></div>`,
    [{ label: '取り込む', value: true }, { label: 'やめる', value: false }]);
    // 1つ選んだら、ファイル名の頭が同じで、まだ選んでいないファイルにも同じ口座を入れる
    document.querySelectorAll('#modal-body [data-acc]').forEach((el) => el.addEventListener('change', () => {
      const pre = filePrefix(items[Number(el.dataset.acc)].name);
      if (!pre || !el.value) return;
      document.querySelectorAll('#modal-body [data-acc]').forEach((o) => {
        const it = items[Number(o.dataset.acc)];
        if (o !== el && !o.value && filePrefix(it.name) === pre && [...o.options].some((x) => x.value === el.value)) o.value = el.value;
      });
    }));
    const go = await pr;
    if (!go) return focusTable();
    document.querySelectorAll('#modal-body [data-acc]').forEach((el) => { items[Number(el.dataset.acc)].accId = el.value; });
    document.querySelectorAll('#modal-body [data-pay]').forEach((el) => {
      const m = /^(\d{4})\D+(\d{1,2})/.exec(el.value.normalize('NFKC'));
      items[Number(el.dataset.pay)].payMonth = m ? `${m[1]}-${pad(m[2])}` : '';
    });
    let added = 0, skipped = 0, before = 0, lastAcc = null, lastMonth = null;
    const notDone = [];
    const newRows = [];
    for (const it of items) {
      if (it.error || it.amazon) continue;
      const acc = BankStore.account(it.accId);
      if (!acc || acc.owner !== me()) { notDone.push(`${it.name}（口座・カードが選ばれていない）`); continue; }
      if (it.p.kind === 'card' && !it.payMonth) { notDone.push(`${it.name}（支払いの月がない）`); continue; }
      const r = BankStore.importParsed(it.p, acc, { payMonth: it.payMonth });
      // 同じ形式の口座がほかにもあれば、ファイル名の頭を「見分ける印」として覚える（次から自動で選ばれる）
      const pre = filePrefix(it.name);
      if (!acc.matchHint && pre && BankStore.accounts().some((a) => a.id !== acc.id && a.owner === acc.owner && a.kind === acc.kind && a.format === acc.format && !a.hidden)) {
        BankStore.setAccount(acc.id, { matchHint: pre });
      }
      added += r.added; skipped += r.skipped; before += r.before;
      if (!r.added && !r.skipped && r.before) continue; // 全部が取り込み開始の月より前
      newRows.push(...r.list);
      lastAcc = acc.id;
      lastMonth = it.p.kind === 'card' ? it.payMonth : it.p.rows[it.p.rows.length - 1].date.slice(0, 7);
    }
    const auto = BankStore.autoClassify(newRows);
    const matched = BankStore.matchAll();
    // Amazon の購入履歴: 自分のカードの Amazon の明細と結びつける（カードの CSV を取り込んだあとに）
    const orders = items.filter((x) => x.amazon).flatMap((x) => x.amazon);
    let amz = null;
    if (orders.length) {
      const cards = BankStore.all().filter((t) => t.account.startsWith('card:') && t.owner === me());
      amz = AmazonOrders.plan(orders, cards);
      BankStore.updateMany(amz.patches);
      if (!lastAcc && amz.pairs.length) {
        const t = amz.pairs[amz.pairs.length - 1].tx;
        B.accId = t.account.slice(t.account.indexOf(':') + 1); B.month = t.payMonth || B.month; B.mode = 'list'; B.sel = -1;
      }
    }
    if (lastAcc) { B.accId = lastAcc; B.month = lastMonth; B.mode = 'list'; B.sel = -1; }
    render();
    const msg = items.some((x) => x.p) ? [`${added}件を取り込みました`] : [];
    if (amz) {
      msg.push(`Amazon の注文 ${amz.matched}件 を、カードの明細と結びつけました（商品名を備考に入れ、${amz.classified}件に分類を付けました）`);
      if (amz.unmatchedTxs.length) msg.push(`Amazon のカード明細のうち ${amz.unmatchedTxs.length}件 は、同じ金額の注文が見つかりませんでした（まとめて請求された注文など。手で分類してください）`);
    }
    if (skipped) msg.push(`取り込み済みの ${skipped}件 はとばしました`);
    if (before) msg.push(`取り込み開始の月より前の支払い分 ${before}件 は取り込みませんでした（口座の設定の「取り込み開始」）`);
    if (auto) msg.push(`${auto}件に自動で分類を付けました`);
    if (matched) msg.push(`カードの請求 ${matched}件 を銀行の引き落としと結びつけました`);
    const errs = items.filter((x) => x.error).map((x) => `${x.name}（${x.error}）`).concat(notDone);
    await App.modal(`<h3>取り込みました</h3><ul class="bk-done">${msg.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>${errs.length ? `<p class="neg">取り込めなかったファイル:</p><ul class="bk-done ng">${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}`,
      [{ label: 'OK', value: true }]);
    focusTable();
  }

  // ───────── 口座の設定 ─────────
  function renderSettings() {
    const mine = BankStore.accounts().filter((a) => a.owner === me());
    const banks = mine.filter((a) => a.kind === 'bank');
    const fmtOpts = (kind, cur) => Object.entries(BANK_FORMATS)
      .filter(([k]) => k === 'manual' || (kind === 'bank' ? ['mufg', 'mizuho', 'jibun', 'yucho'] : ['vpass', 'rakuten', 'aeon', 'jwest', 'nicos', 'paypay', 'aupay', 'uc', 'jcb', 'jaccs', 'toyota']).includes(k))
      .map(([k, l]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const row = (a) => `<tr data-id="${esc(a.id)}" class="${a.hidden ? 'is-hidden' : ''}">
      <td data-label="名前"><input class="bk-in" data-f="name" value="${esc(a.name)}" maxlength="20"></td>
      <td data-label="取り込みの形式"><select class="bk-in" data-f="format">${fmtOpts(a.kind, a.format)}</select></td>
      <td data-label="見分ける印"><input class="bk-in" data-f="matchHint" value="${esc(a.matchHint || '')}" placeholder="ファイル名などに含む文字"></td>
      ${a.kind === 'card'
    ? `<td data-label="引き落とし口座"><select class="bk-in" data-f="payFrom"><option value="">（なし）</option>${banks.map((b) => `<option value="${esc(b.id)}" ${b.id === a.payFrom ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></td>
         <td data-label="銀行の摘要に出る文字"><input class="bk-in" data-f="bankKeyword" value="${esc(a.bankKeyword || '')}" placeholder="例: ミツイスミトモカ"></td>
         <td data-label="取り込み開始"><input class="bk-in small" data-f="startMonth" value="${esc((a.startMonth || '').replace('-', '/'))}" placeholder="（なし）"></td>`
    : `<td colspan="3" data-label="始めの残高"><input class="bk-in num" data-f="openingBalance" value="${a.openingBalance == null ? '' : a.openingBalance}" placeholder="取り込むと自動で入ります" inputmode="numeric">${a.openingDate ? `<small class="muted">（${esc(a.openingDate)} の前）</small>` : ''}</td>`}
      <td class="bk-set-hide"><label><input type="checkbox" data-f="hidden" ${a.hidden ? 'checked' : ''}> 使わない</label></td></tr>`;
    const imps = BankStore.imports().filter((x) => x.owner === me()).slice(0, 30);
    const learned = BankStore.conf.rules.filter((r) => r.learned && r.owner === me());
    const itemName = (id) => { const f = itemOf(id); return f ? `${f.c.no} ${f.c.name} / ${f.i.name}` : '?'; };
    const ruleLabel = (r) => (r.split
      ? `<div class="bk-rule-split">${r.split.parts.map((p, k) => `<span>${esc(itemName(p.itemId))} <input class="bk-in num small" data-split-rule="${esc(r.id)}" data-k="${k}" value="${p.amount}" inputmode="numeric">円</span>`).join('')}
        <span>＋ ${esc(itemName(r.split.rest.itemId))}（残り）</span></div>`
      : esc(itemName(r.itemId)));
    const cards = mine.filter((a) => a.kind === 'card');
    const card = (title, count, body, extra = '') => `<div class="st-card ${extra}"><h3 class="st-title">${title}${count != null ? `<span class="st-count">${count}件</span>` : ''}</h3><div class="st-body">${body}</div></div>`;
    const table = (html) => `<div class="bk-set-wrap"><table class="bk-set">${html}</table></div>`;
    $('#bk-main').innerHTML = `<div class="bk-settings">
      <div class="bk-set-head">
        <h2>口座の設定<small>（${esc(me())}）</small></h2>
        <div class="row-buttons"><button type="button" class="btn primary" data-act="saveSettings">保存</button>
          <button type="button" class="btn" data-act="addBank">＋ 銀行口座</button><button type="button" class="btn" data-act="addCard">＋ カード</button>
          <button type="button" class="btn" data-act="closeSettings">閉じる</button></div>
      </div>
      ${card('銀行口座', banks.length, table(`<tr><th>名前</th><th>取り込みの形式</th><th>見分ける印</th><th colspan="3">始めの残高</th><th></th></tr>${banks.map(row).join('')}`)
        + '<p class="st-note">「見分ける印」: 同じ形式の口座・カードが複数あるとき、ファイル名やカード名にこの文字があればその口座にします（例: 支店名）。口座番号は入れないでください（末尾3桁までにしてください）。</p>', 'k-income')}
      ${card('クレジットカード', cards.length, table(`<tr><th>名前</th><th>取り込みの形式</th><th>見分ける印</th><th>引き落とし口座</th><th>銀行の摘要に出る文字</th><th>取り込み開始</th><th></th></tr>${cards.map(row).join('')}`)
        + `<p class="st-note">「銀行の摘要に出る文字」: 引き落とし口座の明細で、このカードの引き落としを見分けるのに使います。<br>
        「取り込み開始」: この月の支払い分から取り込みます（例: 2027/01）。それより前の明細ファイルは取り込みません。</p>`, 'k-expense')}
      ${card('取り込んだ回', imps.length, imps.length ? table(`<tr><th>取り込んだ日時</th><th>口座・カード</th><th>期間</th><th class="num">件数</th><th></th></tr>${imps.map((x) => {
    const a = BankStore.account(x.account.slice(x.account.indexOf(':') + 1));
    return `<tr><td data-label="取り込んだ日時">${new Date(x.at).toLocaleString('ja-JP')}</td><td data-label="口座・カード">${esc(a ? a.name : '?')}</td><td data-label="期間">${esc(x.from)}〜${esc(x.to)}</td><td class="num" data-label="件数">${x.count}</td>
          <td><button type="button" class="btn small danger" data-undo="${esc(x.importId)}">この回を消す</button></td></tr>`;
  }).join('')}`) : '<p class="muted">まだありません。</p>')}
      ${card('覚えた分類（自動分類のルール）', learned.length, learned.length ? table(`<tr><th>口座・カード</th><th>摘要・店名</th><th>入出金</th><th>分類</th><th></th></tr>${learned.map((r) => {
    const a = BankStore.account(r.account);
    return `<tr><td data-label="口座・カード">${esc(a ? a.name : '')}</td><td data-label="摘要・店名">${esc(r.text)}</td><td data-label="入出金">${r.dir === 'in' ? '<span class="income">入金</span>' : '<span class="bk-out">出金</span>'}</td><td data-label="分類">${ruleLabel(r)}</td>
          <td><button type="button" class="btn small" data-rule="${esc(r.id)}">忘れる</button></td></tr>`;
  }).join('')}`) : '<p class="muted">まだありません。口座の画面で分類を付けると、ここに覚えます。</p>')}
    </div>`;
  }

  function saveSettings() {
    let n = 0;
    document.querySelectorAll('.bk-set tr[data-id]').forEach((tr) => {
      const patch = {};
      tr.querySelectorAll('[data-f]').forEach((el) => {
        const f = el.dataset.f;
        if (f === 'hidden') patch.hidden = el.checked;
        else if (f === 'startMonth') { const m = /^(\d{4})\D+(\d{1,2})/.exec(el.value.normalize('NFKC')); patch.startMonth = m ? `${m[1]}-${pad(m[2])}` : ''; }
        else if (f === 'openingBalance') patch.openingBalance = el.value.trim() === '' ? null : Number(el.value.normalize('NFKC').replace(/[^\d-]/g, ''));
        else patch[f] = el.value.trim();
      });
      const cur = BankStore.account(tr.dataset.id);
      if (!patch.name) patch.name = cur.name;
      if ('openingBalance' in patch && patch.openingBalance !== cur.openingBalance) patch.openingAuto = false; // 手で直した
      BankStore.setAccount(tr.dataset.id, patch);
      n++;
    });
    // 分けるルールの決まった額
    const byRule = {};
    document.querySelectorAll('[data-split-rule]').forEach((el) => { (byRule[el.dataset.splitRule] = byRule[el.dataset.splitRule] || [])[Number(el.dataset.k)] = Number(el.value.normalize('NFKC').replace(/[^\d]/g, '')) || 0; });
    let resplit = 0;
    for (const [id, amounts] of Object.entries(byRule)) {
      if (!BankStore.setSplitAmounts(id, amounts)) continue;
      // 額を直したので、足りずに分けていなかった行をもう一度見る
      const r = BankStore.conf.rules.find((x) => x.id === id);
      for (const t of BankStore.all()) {
        if (t.categoryId || t.parentId || t.split || t.billKey) continue;
        if (BankStore.ruleFor(t, BankStore.accOf(t)) === r && BankStore.splitByRule(t, r)) resplit++;
      }
    }
    const m = BankStore.matchAll();
    App.toast(`保存しました${m ? `（カードの請求 ${m}件 を結びつけました）` : ''}${resplit ? `（${resplit}件を分けるルールで分けました）` : ''}`);
    render();
  }

  async function addAccount(kind) {
    saveSettings();
    const v = await App.modal(`<h3>${kind === 'bank' ? '銀行口座' : 'クレジットカード'}を足す</h3><div class="form-grid bk-form bk-manual"><label>名前</label><input id="na-name" class="bk-in" maxlength="20" placeholder="${kind === 'bank' ? '例: 〇〇銀行' : '例: 〇〇カード'}"></div>`,
      [{ label: '足す', value: true }, { label: 'やめる', value: false }]);
    const name = (document.getElementById('na-name') || {}).value;
    if (!v || !name || !name.trim()) return;
    BankStore.addAccount({ kind, name: name.trim(), owner: me() });
    render();
  }

  // ───────── キー・クリック ─────────
  function focusTable() { if (!App.isNarrow()) { const t = $('#bk-table'); if (t) t.focus(); } }
  function moveSel(d) {
    if (!B.rows.length) return;
    B.sel = Math.max(0, Math.min(B.rows.length - 1, (B.sel < 0 ? (d > 0 ? -1 : B.rows.length) : B.sel) + d));
    renderMain();
    focusTable();
  }
  function moveMonth(n) { B.month = addMonths(B.month, n); B.sel = -1; renderMain(); focusTable(); }
  function moveAcc(d) {
    const accs = visibleAccounts();
    const i = accs.findIndex((a) => a.id === B.accId);
    const next = accs[(i + d + accs.length) % accs.length];
    if (next) { B.accId = next.id; B.sel = -1; B.mode = 'list'; render(); focusTable(); }
  }

  function keydown(e) {
    if (B.mode === 'settings') { if (e.key === 'Escape') { B.mode = 'list'; render(); } return; }
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); pickFiles(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const n = App.digitOf(e);
    if (n !== null && B.sel >= 0) { e.preventDefault(); classify(selRow(), n); return; }
    switch (e.key) {
      case 'ArrowUp': e.preventDefault(); moveSel(-1); break;
      case 'ArrowDown': e.preventDefault(); moveSel(1); break;
      case 'ArrowLeft': e.preventDefault(); moveAcc(-1); break;
      case 'ArrowRight': e.preventDefault(); moveAcc(1); break;
      case 'PageUp': e.preventDefault(); moveMonth(-1); break;
      case 'PageDown': e.preventDefault(); moveMonth(1); break;
      case 'Enter': if (e.target.closest && e.target.closest('button')) return; e.preventDefault(); rowMenu(selRow()); break;
      case 'Insert': e.preventDefault(); manual(); break;
      case 'Home': e.preventDefault(); B.sel = 0; renderMain(); focusTable(); break;
      case 'End': e.preventDefault(); B.sel = B.rows.length - 1; renderMain(); focusTable(); break;
    }
  }

  function bind() {
    $('#bk-side').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.acc) { B.accId = b.dataset.acc; B.mode = 'list'; B.sel = -1; render(); focusTable(); }
      if (b.dataset.act === 'import') pickFiles();
      if (b.dataset.act === 'settings') { B.mode = B.mode === 'settings' ? 'list' : 'settings'; render(); }
    });
    $('#bk-main').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) {
        if (b.dataset.move) moveMonth(Number(b.dataset.move));
        else if (b.dataset.act === 'manual') manual();
        else if (b.dataset.act === 'saveSettings') saveSettings();
        else if (b.dataset.act === 'addBank') addAccount('bank');
        else if (b.dataset.act === 'addCard') addAccount('card');
        else if (b.dataset.act === 'closeSettings') { B.mode = 'list'; render(); }
        else if (b.dataset.undo) {
          App.modal('<p>この回に取り込んだ明細を消します（付けた分類も消えます）。よろしいですか？</p>', [{ label: '消す', value: true, cls: 'danger' }, { label: 'やめる', value: false }])
            .then((ok) => { if (ok) { const n = BankStore.removeImport(b.dataset.undo); App.toast(`${n}件を消しました`); render(); } });
        } else if (b.dataset.rule) { BankStore.removeRule(b.dataset.rule); render(); }
        return;
      }
      const tr = e.target.closest('.bk-tr[data-i]');
      if (!tr) return;
      const i = Number(tr.dataset.i);
      if (B.sel === i || App.isNarrow() || e.detail > 1) { B.sel = i; renderMain(); rowMenu(selRow()); return; }
      B.sel = i;
      renderMain();
      focusTable();
    });
    $('#bk-main').addEventListener('change', (e) => {
      if (e.target.id === 'bk-only') { B.onlyUncat = e.target.checked; B.sel = -1; renderMain(); focusTable(); }
    });
    $('#bk-file').addEventListener('change', (e) => { const fs = [...e.target.files]; if (fs.length) importFiles(fs); });
    const scr = $('#screen-bank');
    scr.addEventListener('dragover', (e) => { e.preventDefault(); scr.classList.add('drop'); });
    scr.addEventListener('dragleave', (e) => { if (e.target === scr) scr.classList.remove('drop'); });
    scr.addEventListener('drop', (e) => {
      e.preventDefault();
      scr.classList.remove('drop');
      const fs = [...(e.dataTransfer && e.dataTransfer.files || [])];
      if (fs.length) importFiles(fs);
    });
  }

  function open() { render(); focusTable(); }

  bind();
  return { open, keydown, refresh: render, show: (accId, month) => { B.accId = accId; if (month) B.month = month; B.mode = 'list'; } };
})();
