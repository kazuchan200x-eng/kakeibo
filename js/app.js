// ささおけの家計簿 Web — 入力画面と全体の操作
'use strict';

(() => {
  // ───────── 小さな道具 ─────────
  const $ = (s, r = document) => r.querySelector(s);
  const DOW = '日月火水木金土';
  const pad = (n) => String(n).padStart(2, '0');
  const toYmd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fromYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const todayYmd = () => toYmd(new Date());
  const fmtDate = (s) => { const d = fromYmd(s); return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})`; };
  const dowClass = (s) => { const w = fromYmd(s).getDay(); return w === 0 ? 'sun' : w === 6 ? 'sat' : ''; };
  const yen = (n) => Number(n).toLocaleString('ja-JP');
  const addDays = (s, n) => { const d = fromYmd(s); d.setDate(d.getDate() + n); return toYmd(d); };
  const monthOf = (s) => s.slice(0, 7);
  const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const lastDayOf = (ym) => { const [y, m] = ym.split('-').map(Number); return toYmd(new Date(y, m, 0)); };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toHalf = (s) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const isNarrow = () => window.matchMedia('(max-width: 767px)').matches;
  /** 指で触る端末（iPad など）。日付欄に勝手にフォーカスするとキーボードが出て一覧が隠れるので、自動では移さない */
  const isTouch = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;

  /** 押された数字（IME がオンでも e.code から読む） */
  const digitOf = (e) => {
    if (/^[0-9]$/.test(e.key)) return Number(e.key);
    const m = /^(?:Digit|Numpad)([0-9])$/.exec(e.code || '');
    return m && !e.shiftKey ? Number(m[1]) : null;
  };

  /** 「1217」「17」「12/17」「20261217」などを日付にする */
  function parseDateInput(text, baseYmd) {
    const t = toHalf(text).replace(/\(.*?\)/g, '').trim();
    if (!t) return null;
    const base = fromYmd(baseYmd);
    let y = base.getFullYear(), m = base.getMonth() + 1, d;
    if (/[\/\-.]/.test(t)) {
      const p = t.split(/[\/\-.]/).filter(Boolean).map(Number);
      if (p.some(isNaN)) return null;
      if (p.length === 3) [y, m, d] = p;
      else if (p.length === 2) [m, d] = p;
      else [d] = p;
    } else {
      if (!/^\d+$/.test(t)) return null;
      if (t.length === 8) { y = +t.slice(0, 4); m = +t.slice(4, 6); d = +t.slice(6); }
      else if (t.length === 3 || t.length === 4) { m = +t.slice(0, -2); d = +t.slice(-2); }
      else if (t.length <= 2) d = +t;
      else return null;
    }
    if (y < 100) y += 2000;
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return toYmd(dt);
  }

  // ───────── 分類・内訳 ─────────
  const noKey = (n) => (n === 0 ? 10 : n); // 0 は最後に並べる
  const cats = () => Store.master.categories.filter((c) => !c.hidden).sort((a, b) => noKey(a.no) - noKey(b.no));
  const cat = (id) => Store.master.categories.find((c) => c.id === id);
  const itemsOf = (c) => (c ? c.items.filter((i) => !i.hidden).sort((a, b) => a.no - b.no) : []);
  const item = (id) => { for (const c of Store.master.categories) { const i = c.items.find((x) => x.id === id); if (i) return i; } return null; };
  const label = (x) => (x ? `${x.no} ${x.name}` : '');
  /** 残高への向き: +1 収入 / -1 支出（対象外も残高には入る）/ 0 分類が見つからない */
  const sign = (t) => {
    const c = cat(t.categoryId), i = item(t.itemId);
    if (!c || !i) return 0;
    return c.kind === 'income' ? 1 : -1;
  };
  /** 対象外（残高には入るが、合計・集計には数えない） */
  const isExcluded = (t) => { const i = item(t.itemId); return !!(i && i.excluded); };
  /** 金額の表示。マイナス（戻り）は「−」を付ける */
  const amt = (n) => (n < 0 ? '−' + yen(-n) : yen(n));

  // ───────── 状態 ─────────
  const S = {
    screen: 'input',
    view: 'me', // 'me' | 'family'
    month: monthOf(todayYmd()),
    sel: -1, // 一覧で選んでいる行（-1 = 入力行にいる）
    editingId: null,
    entry: { date: todayYmd(), catId: null, itemId: null },
    undo: [],
    rows: [], // 今の表示に出ている行
  };
  const me = () => Store.device.recorder;

  // ───────── 明細の計算 ─────────
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
  const scope = () => {
    const all = Store.all();
    return S.view === 'me' ? all.filter((t) => t.recorder === me()) : all;
  };
  const balanceOf = (list) => list.reduce((s, t) => s + sign(t) * t.amount, 0);

  function ledgerData() {
    const list = scope().sort(byDate);
    const start = S.month + '-01', end = lastDayOf(S.month);
    let bal = 0;
    for (const t of list) if (t.date < start) bal += sign(t) * t.amount;
    const opening = bal;
    const rows = [];
    let income = 0, expense = 0, excluded = 0;
    for (const t of list) {
      if (t.date < start || t.date > end) continue;
      const sg = sign(t), ex = isExcluded(t);
      bal += sg * t.amount;
      if (ex) excluded += sg * t.amount; // 対象外: 残高には入るが、月の合計には数えない
      else if (sg > 0) income += t.amount;
      else if (sg < 0) expense += t.amount; // 戻り（マイナス）は支出から差し引かれる
      rows.push({ t, bal, sg, ex });
    }
    return { rows, opening, closing: bal, income, expense, excluded };
  }

  // ───────── 描画 ─────────
  const F = {
    date: $('#f-date'), cat: $('#f-cat'), item: $('#f-item'),
    amount: $('#f-amount'), memo: $('#f-memo'), state: $('#f-state'),
  };

  function render() {
    const fam = S.view === 'family';
    document.body.classList.toggle('family', fam);
    document.querySelectorAll('.viewtoggle button').forEach((b) => b.classList.toggle('on', b.dataset.view === S.view));
    $('#who').textContent = me() ? `記入者: ${me()}` : '';
    const [y, m] = S.month.split('-').map(Number);
    $('#m-title').textContent = `${y}年${m}月`;

    const data = ledgerData();
    S.rows = data.rows.slice().reverse(); // 新しい順（入力行が上にあるため）
    if (S.sel >= S.rows.length) S.sel = S.rows.length - 1;

    renderBalances();
    renderLedger(data, fam);
    renderMobile(data, fam);
    $('#entry').hidden = fam;
    $('#family-note').hidden = !fam;
    $('#fab').hidden = fam;
    renderSettings();
  }

  function renderBalances() {
    const all = Store.all();
    const box = $('#balances');
    if (S.view === 'me') {
      const b = balanceOf(all.filter((t) => t.recorder === me()));
      box.innerHTML = `<div class="bal-item main"><span>財布の残高</span><b class="${b < 0 ? 'neg' : ''}">${yen(b)}円</b></div>`;
    } else {
      let total = 0;
      const parts = PEOPLE.map((p) => {
        const b = balanceOf(all.filter((t) => t.recorder === p));
        total += b;
        return `<div class="bal-item"><span><i class="who-badge p${PEOPLE.indexOf(p)}">${esc(p)}</i>の財布</span><b class="${b < 0 ? 'neg' : ''}">${yen(b)}円</b></div>`;
      });
      box.innerHTML = parts.join('') + `<div class="bal-item main"><span>合計</span><b class="${total < 0 ? 'neg' : ''}">${yen(total)}円</b></div>`;
    }
  }

  function renderLedger(data, fam) {
    $('#ledger').classList.toggle('fam', fam);
    $('#l-head').innerHTML =
      ['日付', fam ? '記入者' : null, '分類', '内訳', '収入', '支出', '残高', '備考']
        .filter((x) => x !== null)
        .map((h) => `<div class="cell ${['収入', '支出', '残高'].includes(h) ? 'num' : ''} ${h === '残高' ? 'bal' : ''}">${h}</div>`).join('');

    const html = [];
    let prevDate = null;
    let day = -1; // 日ごとに地の色を交互にする
    if (!data.rows.length) {
      html.push(`<div class="empty">この月の明細はまだありません。${fam ? '' : '上の行から入力できます。'}</div>`);
    }
    S.rows.forEach((r, idx) => {
      const t = r.t, c = cat(t.categoryId), i = item(t.itemId);
      const repeat = t.date === prevDate;
      prevDate = t.date;
      if (!repeat) day++;
      const cls = ['grid', 'row'];
      if (day % 2 === 1) cls.push('oddday');
      if (!repeat && idx > 0) cls.push('newday');
      if (idx === S.sel) cls.push('sel');
      if (t.id === S.editingId) cls.push('editing');
      if (r.ex) cls.push('excluded');
      const isIncome = c && c.kind === 'income';
      const back = t.amount < 0 ? 'back' : '';
      html.push(`<div class="${cls.join(' ')}" data-idx="${idx}">
        <div class="cell date ${dowClass(t.date)} ${repeat ? 'repeat' : ''}">${fmtDate(t.date)}</div>
        ${fam ? `<div class="cell who-cell">${esc(t.recorder)}</div>` : ''}
        <div class="cell">${esc(label(c))}</div>
        <div class="cell">${esc(label(i))}</div>
        <div class="cell num income ${back}">${isIncome ? amt(t.amount) : ''}</div>
        <div class="cell num out ${back}">${isIncome ? '' : amt(t.amount)}</div>
        <div class="cell num bal ${r.bal < 0 ? 'neg' : ''}">${yen(r.bal)}</div>
        <div class="cell memo">${r.ex ? '<span class="tag">対象外</span>' : ''}${!isIncome && t.amount < 0 ? '<span class="tag back">戻り</span>' : ''}${esc(t.memo)}</div>
      </div>`);
    });
    const rowsEl = $('#rows');
    rowsEl.innerHTML = html.join('');

    $('#l-foot').innerHTML = `
      <div class="cell">月の合計</div>
      ${fam ? '<div class="cell"></div>' : ''}
      <div class="cell"></div>
      <div class="cell muted">前月からの残高 ${yen(data.opening)}</div>
      <div class="cell num income">${amt(data.income)}</div>
      <div class="cell num out">${amt(data.expense)}</div>
      <div class="cell num bal ${data.closing < 0 ? 'neg' : ''}">${yen(data.closing)}</div>
      <div class="cell muted">← 月末の残高${data.excluded ? `（対象外 ${data.excluded > 0 ? '+' : '−'}${yen(Math.abs(data.excluded))} を含む）` : ''}</div>`;

    // 選んでいる行を見える所へ
    requestAnimationFrame(() => {
      const sel = rowsEl.querySelector('.row.sel');
      if (sel) sel.scrollIntoView({ block: 'nearest' });
      else rowsEl.scrollTop = 0;
    });
  }

  function renderMobile(data, fam) {
    const groups = new Map();
    data.rows.slice().reverse().forEach((r) => {
      if (!groups.has(r.t.date)) groups.set(r.t.date, []);
      groups.get(r.t.date).push(r);
    });
    const out = [`<div class="m-summary">
      <div class="in"><span>収入</span><b class="income">${amt(data.income)}</b></div>
      <div class="out"><span>支出</span><b>${amt(data.expense)}</b></div>
      <div class="end"><span>月末の残高</span><b class="${data.closing < 0 ? 'neg' : ''}">${yen(data.closing)}</b></div>
    </div>`];
    if (fam) out.push('<div class="m-famnote">👪 家族全体の表示です。見るだけで、直すことはできません。</div>');
    if (!groups.size) out.push(`<div class="empty">この月の明細はまだありません。${fam ? '' : '右下の ＋ から入力できます。'}</div>`);
    for (const [date, list] of groups) {
      // その日の合計（対象外は数えない）
      let dIn = 0, dOut = 0;
      for (const r of list) {
        if (r.ex) continue;
        const c = cat(r.t.categoryId);
        if (c && c.kind === 'income') dIn += r.t.amount; else dOut += r.t.amount;
      }
      const sums = (dIn ? `<span class="income">収入 ${yen(dIn)}</span>` : '') + (dOut ? `<span class="out">支出 ${yen(dOut)}</span>` : '');
      out.push(`<div class="m-group"><div class="m-day ${dowClass(date)}"><span class="d">${fmtDate(date)}</span><span class="m-daysum">${sums}</span></div>`);
      for (const r of list) {
        const t = r.t, c = cat(t.categoryId), i = item(t.itemId);
        const isIncome = c && c.kind === 'income';
        out.push(`<button type="button" class="m-card ${isIncome ? 'k-income' : 'k-expense'} ${r.ex ? 'excluded' : ''}" data-id="${t.id}">
          <div class="m-left">
            <div class="m-cat">${fam ? `<span class="who-badge p${PEOPLE.indexOf(t.recorder)}">${esc(t.recorder)}</span>` : ''}<b>${esc(label(c))}</b> <span class="sep">›</span> ${esc(label(i))}</div>
            <div class="m-memo">${r.ex ? '<span class="tag">対象外</span>' : ''}${!isIncome && t.amount < 0 ? '<span class="tag back">戻り</span>' : ''}${esc(t.memo)}</div>
          </div>
          <div class="m-right">
            <div class="m-amt ${(isIncome ? t.amount > 0 : t.amount < 0) ? 'income' : ''}">${isIncome ? (t.amount < 0 ? '−' : '+') : (t.amount < 0 ? '+' : '')}${yen(Math.abs(t.amount))}</div>
            <div class="m-bal ${r.bal < 0 ? 'neg' : ''}">残 ${yen(r.bal)}</div>
          </div>
        </button>`);
      }
      out.push('</div>');
    }
    $('#mlist').innerHTML = out.join('');
  }

  function renderSettings() {
    $('#who-buttons').innerHTML = PEOPLE.map((p) =>
      `<button type="button" class="btn ${p === me() ? 'primary' : ''}" data-who="${esc(p)}">${esc(p)}</button>`).join('');
    const ns = Store.sampleCount();
    $('#btn-clear-sample').hidden = !ns;
    $('#btn-clear-sample').textContent = `見本の明細を消す（${ns}件）`;
    renderFontSize();
    renderSyncInfo();
    if (typeof PWA !== 'undefined') PWA.renderInstall();
  }

  // ───────── 文字の大きさ（端末ごと） ─────────
  const FS_KEY = 'kakeibo.fontSize';
  const FS_NAME = { s: '小さめ', m: 'ふつう', l: '大きめ' };
  function fontSize() { try { return localStorage.getItem(FS_KEY) || 'm'; } catch (e) { return 'm'; } }
  function renderFontSize() {
    const cur = fontSize();
    document.querySelectorAll('#fs-buttons button').forEach((b) => b.classList.toggle('on', b.dataset.fs === cur));
  }
  function setFontSize(v) {
    if (!FS_NAME[v]) return;
    try { if (v === 'm') localStorage.removeItem(FS_KEY); else localStorage.setItem(FS_KEY, v); } catch (e) { /* 保存できなくても今の表示は変える */ }
    if (v === 'm') delete document.documentElement.dataset.fs; else document.documentElement.dataset.fs = v;
    renderFontSize();
    toast(`文字の大きさを「${FS_NAME[v]}」にしました`);
  }

  // ───────── 入力行（PC） ─────────
  function setEntryDate(ymd) {
    S.entry.date = ymd;
    F.date.value = fmtDate(ymd);
    F.date.className = dowClass(ymd);
  }
  function setEntryCat(id) {
    S.entry.catId = id;
    F.cat.value = label(cat(id));
    const c = cat(id);
    if (S.entry.itemId && !(c && c.items.some((i) => i.id === S.entry.itemId))) setEntryItem(null);
    $('#entry').classList.toggle('is-income', !!(c && c.kind === 'income'));
  }
  function setEntryItem(id) {
    S.entry.itemId = id;
    F.item.value = label(item(id));
  }
  function setAmountText(el, n) {
    el.value = n ? (n < 0 ? '-' : '') + yen(Math.abs(n)) : '';
  }
  /** 金額欄の文字 → 数（先頭に「-」があればマイナス＝戻り） */
  const NEG_MARK = /^\s*[-−－ー‐]/;
  function parseAmount(text) {
    const v = toHalf(String(text));
    const n = Number(v.replace(/\D/g, '').slice(0, 9));
    return NEG_MARK.test(v) ? -n : n;
  }
  /** 分類設定が変わったとき、入力中の分類・内訳の表示を新しい名前にする */
  function refreshEntryLabels() {
    const c = cat(S.entry.catId), i = item(S.entry.itemId);
    setEntryCat(c ? c.id : null);
    setEntryItem(i && c && c.items.includes(i) ? i.id : null);
  }
  function clearEntry() {
    setEntryCat(null);
    setEntryItem(null);
    F.amount.value = '';
    F.memo.value = '';
    hideMemoDD();
    S.editingId = null;
    $('#entry').classList.remove('editing');
    F.state.textContent = '';
  }
  function defaultDateForMonth() {
    if (monthOf(S.entry.date) === S.month) return S.entry.date;
    if (monthOf(todayYmd()) === S.month) return todayYmd();
    return S.month + '-01';
  }

  // ───────── 備考の候補 ─────────
  /** 自分が同じ分類・内訳で使った備考を、よく使った順（同じ回数なら新しい順）に。typed があればそれを含むものだけ */
  function memoCandidates(catId, itemId, typed, limit = 8) {
    if (!catId || !itemId || !me()) return [];
    const q = String(typed || '').trim().toLowerCase();
    const m = new Map();
    for (const t of Store.all()) {
      if (t.recorder !== me() || t.categoryId !== catId || t.itemId !== itemId) continue;
      const memo = String(t.memo || '').trim();
      if (!memo) continue;
      const x = m.get(memo) || { memo, n: 0, last: '' };
      x.n++;
      if (t.date > x.last) x.last = t.date;
      m.set(memo, x);
    }
    return [...m.values()]
      .filter((x) => !q || (x.memo.toLowerCase().includes(q) && x.memo.toLowerCase() !== q))
      .sort((a, b) => b.n - a.n || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0))
      .slice(0, limit)
      .map((x) => x.memo);
  }

  // PC の備考欄の候補一覧
  const MD = { list: [], idx: -1 };
  function showMemoDD() {
    const dd = $('#dd-memo');
    MD.list = memoCandidates(S.entry.catId, S.entry.itemId, F.memo.value);
    MD.idx = -1;
    if (!MD.list.length) { dd.hidden = true; return; }
    dd.innerHTML = '<div class="dd-title">前に使った備考</div>'
      + MD.list.map((x, i) => `<div class="opt" data-i="${i}">${esc(x)}</div>`).join('')
      + '<div class="dd-hint">↓↑ で選んで Enter</div>';
    dd.hidden = false;
  }
  function hideMemoDD() { $('#dd-memo').hidden = true; MD.list = []; MD.idx = -1; }
  const memoDDOpen = () => !$('#dd-memo').hidden && MD.list.length > 0;
  function moveMemoSel(d) {
    MD.idx = Math.max(-1, Math.min(MD.list.length - 1, MD.idx + d));
    $('#dd-memo').querySelectorAll('.opt').forEach((o, i) => o.classList.toggle('on', i === MD.idx));
  }
  function pickMemo(text) {
    F.memo.value = text;
    hideMemoDD();
    F.memo.focus();
  }

  // コンボ（一覧）の表示
  function showDD(kind) {
    const dd = kind === 'cat' ? $('#dd-cat') : $('#dd-item');
    let html;
    if (kind === 'cat') {
      html = cats().map((c) => `<div class="opt ${c.id === S.entry.catId ? 'on' : ''}" data-id="${c.id}"><b>${c.no}</b>${esc(c.name)}</div>`).join('');
    } else {
      const c = cat(S.entry.catId);
      html = c
        ? `<div class="dd-title">${esc(label(c))} の内訳</div>` + itemsOf(c).map((i) => `<div class="opt ${i.id === S.entry.itemId ? 'on' : ''}" data-id="${i.id}"><b>${i.no}</b>${esc(i.name)}${i.excluded ? ' <span class="tag">対象外</span>' : ''}</div>`).join('')
        : '<div class="dd-title">先に分類を選んでください</div>';
    }
    dd.innerHTML = html + '<div class="dd-hint">数字キーで選ぶ</div>';
    dd.hidden = false;
  }
  const hideDD = (kind) => { (kind === 'cat' ? $('#dd-cat') : $('#dd-item')).hidden = true; };

  function pickCat(c) { setEntryCat(c.id); hideDD('cat'); F.item.focus(); }
  function pickItem(i) { setEntryItem(i.id); hideDD('item'); F.amount.focus(); }

  function commitDateField() {
    const v = parseDateInput(F.date.value, S.entry.date);
    if (!v) {
      toast('日付が読めません。例: 1217 / 17 / 12/17');
      setEntryDate(S.entry.date);
      F.date.select();
      return false;
    }
    setEntryDate(v);
    return true;
  }

  function commitEntry() {
    if (!commitDateField()) { F.date.focus(); return; }
    const amount = parseAmount(F.amount.value);
    if (!S.entry.catId) { shake(F.cat); F.cat.focus(); return; }
    if (!S.entry.itemId) { shake(F.item); F.item.focus(); return; }
    if (!amount) { shake(F.amount); F.amount.focus(); return; }
    const data = { date: S.entry.date, categoryId: S.entry.catId, itemId: S.entry.itemId, amount, memo: F.memo.value.trim() };
    if (S.editingId) {
      const before = Store.snapshot(S.editingId);
      Store.update(S.editingId, data);
      S.undo.push({ type: 'edit', before });
      toast('修正しました');
    } else {
      const t = Store.add(data);
      S.undo.push({ type: 'add', id: t.id });
    }
    S.month = monthOf(data.date);
    S.sel = -1;
    clearEntry();
    render();
    autoFocusDate();
  }

  function startEdit(t) {
    if (S.view !== 'me' || t.recorder !== me()) return;
    S.editingId = t.id;
    setEntryDate(t.date);
    setEntryCat(t.categoryId);
    setEntryItem(t.itemId);
    setAmountText(F.amount, t.amount);
    F.memo.value = t.memo;
    $('#entry').classList.add('editing');
    F.state.textContent = '修正中（Esc で取消）';
    render();
    autoFocusDate();
  }

  function cancelEntry() {
    const wasEditing = !!S.editingId;
    clearEntry();
    if (wasEditing) { S.sel = -1; render(); }
    autoFocusDate();
  }

  function shake(el) {
    el.classList.remove('shake');
    void el.offsetWidth;
    el.classList.add('shake');
  }

  function bindEntry() {
    F.date.addEventListener('focus', () => setTimeout(() => { if (document.activeElement === F.date) F.date.select(); }, 0));
    F.date.addEventListener('blur', () => { if (!parseDateInput(F.date.value, S.entry.date)) setEntryDate(S.entry.date); else commitDateField(); });

    [['cat', F.cat], ['item', F.item]].forEach(([kind, el]) => {
      el.addEventListener('focus', () => showDD(kind));
      el.addEventListener('click', () => showDD(kind));
      el.addEventListener('blur', () => hideDD(kind));
    });
    // 一覧をタップ・クリックで選ぶ（フォーカスを外さないよう mousedown で処理）
    $('#dd-cat').addEventListener('mousedown', (e) => {
      e.preventDefault();
      const o = e.target.closest('.opt'); if (o) pickCat(cat(o.dataset.id));
    });
    $('#dd-item').addEventListener('mousedown', (e) => {
      e.preventDefault();
      const o = e.target.closest('.opt'); if (o) pickItem(item(o.dataset.id));
    });

    F.memo.addEventListener('focus', showMemoDD);
    F.memo.addEventListener('input', showMemoDD);
    F.memo.addEventListener('blur', hideMemoDD);
    $('#dd-memo').addEventListener('mousedown', (e) => {
      e.preventDefault();
      const o = e.target.closest('.opt'); if (o) pickMemo(MD.list[Number(o.dataset.i)]);
    });

    F.amount.addEventListener('focus', () => setTimeout(() => { if (document.activeElement === F.amount) F.amount.select(); }, 0));
    F.amount.addEventListener('input', () => {
      const v = toHalf(F.amount.value);
      const digits = v.replace(/\D/g, '').slice(0, 9);
      const neg = NEG_MARK.test(v);
      F.amount.value = (neg ? '-' : '') + (digits ? yen(Number(digits)) : '');
    });

    $('#entry').addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const id = e.target.id;
      if (id === 'f-memo' && memoDDOpen()) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveMemoSel(e.key === 'ArrowDown' ? 1 : -1); return; }
        if (e.key === 'Enter' && MD.idx >= 0) { e.preventDefault(); pickMemo(MD.list[MD.idx]); return; }
        if (e.key === 'Escape') { e.preventDefault(); hideMemoDD(); return; }
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        enterListMode();
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); cancelEntry(); return; }

      if (id === 'f-date') {
        if (e.key === '+' || e.key === '-') {
          e.preventDefault();
          commitDateField();
          setEntryDate(addDays(S.entry.date, e.key === '+' ? 1 : -1));
          F.date.select();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (commitDateField()) F.cat.focus();
        } else if (e.key === 'Tab' && !e.shiftKey) {
          if (!commitDateField()) e.preventDefault();
        }
        return;
      }
      if (id === 'f-cat' || id === 'f-item') {
        const n = digitOf(e);
        if (n !== null && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault();
          if (id === 'f-cat') {
            const c = cats().find((x) => x.no === n);
            if (c) pickCat(c); else shake(F.cat);
          } else {
            const i = itemsOf(cat(S.entry.catId)).find((x) => x.no === n);
            if (i) pickItem(i); else shake(F.item);
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (id === 'f-cat' && S.entry.catId) F.item.focus();
          else if (id === 'f-item' && S.entry.itemId) F.amount.focus();
          else shake(e.target);
        } else if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          if (id === 'f-cat') setEntryCat(null); else setEntryItem(null);
          showDD(id === 'f-cat' ? 'cat' : 'item');
        }
        return;
      }
      if (id === 'f-amount' && e.key === 'Enter') { e.preventDefault(); F.memo.focus(); return; }
      if (id === 'f-memo' && e.key === 'Enter') { e.preventDefault(); commitEntry(); }
    });
  }

  // ───────── 一覧の行を選ぶ（PC） ─────────
  function enterListMode() {
    if (!S.rows.length) return;
    const editingIdx = S.rows.findIndex((r) => r.t.id === S.editingId);
    S.sel = editingIdx >= 0 ? editingIdx : 0;
    render();
    $('#rows').focus();
  }
  function leaveListMode() {
    S.sel = -1;
    render();
    if (S.view === 'me') autoFocusDate();
  }

  function bindRows() {
    const rowsEl = $('#rows');
    rowsEl.addEventListener('keydown', (e) => {
      if (!S.rows.length) return;
      if (S.sel < 0) S.sel = 0;
      const fam = S.view === 'family';
      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          if (S.sel <= 0 && !fam) leaveListMode();
          else { S.sel = Math.max(0, S.sel - 1); render(); }
          break;
        case 'ArrowDown': e.preventDefault(); S.sel = Math.min(S.rows.length - 1, S.sel + 1); render(); break;
        case 'Home': e.preventDefault(); S.sel = 0; render(); break;
        case 'End': e.preventDefault(); S.sel = S.rows.length - 1; render(); break;
        case 'Enter': e.preventDefault(); if (!fam) startEdit(S.rows[S.sel].t); break;
        case 'Delete':
        case 'Backspace': e.preventDefault(); if (!fam) confirmDelete(S.rows[S.sel].t, () => rowsEl.focus()); break;
        case 'Escape': e.preventDefault(); leaveListMode(); break;
      }
    });
    rowsEl.addEventListener('click', (e) => {
      const r = e.target.closest('.row');
      if (!r) return;
      const t = S.rows[Number(r.dataset.idx)].t;
      if (S.view === 'family') { S.sel = Number(r.dataset.idx); render(); return; }
      openSheet(t);
    });
  }

  // ───────── 削除・元に戻す ─────────
  function confirmDelete(t, after) {
    const c = cat(t.categoryId), i = item(t.itemId);
    modal(`<p>この明細を削除しますか？</p>
      <div class="confirm-row">${fmtDate(t.date)}　${esc(label(c))} › ${esc(label(i))}　<b>${amt(t.amount)}円</b>${t.memo ? `<br><small>${esc(t.memo)}</small>` : ''}</div>`,
    [{ label: isNarrow() ? '削除する' : 'はい（Enter）', value: true, cls: 'danger' }, { label: isNarrow() ? 'やめる' : 'いいえ（Esc）', value: false }]).then((ok) => {
      if (ok) doDelete(t.id);
      if (after) after();
    });
  }
  function doDelete(id) {
    Store.update(id, { deleted: true });
    S.undo.push({ type: 'delete', id });
    if (S.editingId === id) clearEntry();
    render();
    toast('削除しました', '元に戻す', undo);
  }
  function undo() {
    const u = S.undo.pop();
    if (!u) { toast('元に戻せる操作はありません'); return; }
    if (u.type === 'add') Store.update(u.id, { deleted: true });
    if (u.type === 'delete') Store.update(u.id, { deleted: false });
    if (u.type === 'edit') {
      const b = u.before;
      Store.update(b.id, { date: b.date, categoryId: b.categoryId, itemId: b.itemId, amount: b.amount, memo: b.memo, deleted: b.deleted });
    }
    render();
    toast('元に戻しました');
  }

  // ───────── 入力シート（スマホ・タッチ） ─────────
  const SH = { open: false, id: null, date: null, catId: null, itemId: null, amount: '', neg: false, memo: '', step: 'cat' };

  function openSheet(t) {
    if (S.view !== 'me') return;
    Object.assign(SH, t
      ? { open: true, id: t.id, date: t.date, catId: t.categoryId, itemId: t.itemId, amount: String(Math.abs(t.amount)), neg: t.amount < 0, memo: t.memo, step: 'amount' }
      : { open: true, id: null, date: defaultDateForMonth(), catId: null, itemId: null, amount: '', neg: false, memo: '', step: 'cat' });
    $('#sheet').hidden = false;
    document.body.classList.add('sheet-open');
    renderSheet();
  }
  function closeSheet() {
    SH.open = false;
    $('#sheet').hidden = true;
    document.body.classList.remove('sheet-open');
  }

  function renderSheet() {
    $('#sh-title').textContent = SH.id ? '明細を修正' : '明細を追加';
    $('#sh-del').style.visibility = SH.id ? 'visible' : 'hidden';
    $('#sheet .sheet-panel').classList.toggle('editing', !!SH.id);
    $('#sh-dtext').textContent = fmtDate(SH.date);
    $('#sh-dtext').className = dowClass(SH.date);
    $('#sh-date').value = SH.date;
    const c = cat(SH.catId), i = item(SH.itemId);
    const chipCat = $('#sh-cat'), chipItem = $('#sh-item');
    chipCat.textContent = c ? label(c) : '分類';
    chipCat.classList.toggle('empty', !c);
    chipCat.classList.toggle('on', SH.step === 'cat');
    chipItem.textContent = i ? label(i) : '内訳';
    chipItem.classList.toggle('empty', !i);
    chipItem.classList.toggle('on', SH.step === 'item');

    const body = $('#sh-body');
    if (SH.step === 'cat') {
      // 電話のキー配置に合わせて 1〜9、最後に 0
      body.innerHTML = '<div class="sh-label">分類を選ぶ</div><div class="pick-grid">' + cats().map((x) =>
        `<button type="button" class="pick ${x.id === SH.catId ? 'on' : ''} ${x.kind === 'income' ? 'income' : ''}" data-cat="${x.id}"><b>${x.no}</b><span>${esc(x.name)}</span></button>`).join('') + '</div>';
    } else if (SH.step === 'item') {
      body.innerHTML = `<div class="sh-label">${esc(label(c))} の内訳を選ぶ</div><div class="pick-grid">` + itemsOf(c).map((x) =>
        `<button type="button" class="pick ${x.id === SH.itemId ? 'on' : ''} ${c && c.kind === 'income' ? 'income' : ''}" data-item="${x.id}"><b>${x.no}</b><span>${esc(x.name)}</span>${x.excluded ? '<em class="tag">対象外</em>' : ''}</button>`).join('') + '</div>';
    } else {
      const isIncome = c && c.kind === 'income';
      const kindLabel = isIncome ? (SH.neg ? '収入のマイナス' : '収入') : (SH.neg ? '戻り（財布に戻ったお金）' : '支出');
      body.innerHTML = `
        <div class="amount-display ${(isIncome ? !SH.neg : SH.neg) ? 'income' : ''}"><small>${kindLabel}</small><span id="sh-amount">${SH.neg ? '−' : ''}${SH.amount ? yen(Number(SH.amount)) : '0'}</span><small>円</small></div>
        <button type="button" class="neg-toggle ${SH.neg ? 'on' : ''}" id="sh-neg" aria-pressed="${SH.neg}">${isIncome ? '− マイナスにする' : '− 戻り（立て替えの回収など）'}</button>
        <input class="sh-memo" id="sh-memo" placeholder="備考（なくても可）" autocomplete="off">
        <div class="sh-memo-sug" id="sh-memo-sug"></div>
        <div class="keypad">
          ${['7', '8', '9', '4', '5', '6', '1', '2', '3', '00', '0', '⌫'].map((k) => `<button type="button" data-key="${k}" class="${k === '⌫' ? 'bs' : ''}">${k}</button>`).join('')}
        </div>
        <button type="button" class="btn primary save" id="sh-save">${SH.id ? '修正を保存' : '保存'}</button>`;
      $('#sh-memo').value = SH.memo;
      renderSheetMemoSug();
    }
  }
  /** スマホの備考の候補（押すと入る） */
  function renderSheetMemoSug() {
    const el = $('#sh-memo-sug');
    if (!el) return;
    const list = memoCandidates(SH.catId, SH.itemId, SH.memo, 6);
    el.innerHTML = list.map((x) => `<button type="button" class="memo-chip" data-memo="${esc(x)}">${esc(x)}</button>`).join('');
    el.hidden = !list.length;
  }

  function sheetKey(k) {
    if (k === '⌫') SH.amount = SH.amount.slice(0, -1);
    else if ((SH.amount + k).length <= 9) SH.amount = String(Number(SH.amount + k) || '');
    if (SH.amount === '0') SH.amount = '';
    const el = $('#sh-amount');
    if (el) el.textContent = (SH.neg ? '−' : '') + (SH.amount ? yen(Number(SH.amount)) : '0');
  }

  function saveSheet() {
    const amount = (SH.neg ? -1 : 1) * Number(SH.amount);
    if (!SH.catId) { SH.step = 'cat'; renderSheet(); return; }
    if (!SH.itemId) { SH.step = 'item'; renderSheet(); return; }
    if (!amount) { shake($('#sh-amount')); return; }
    const data = { date: SH.date, categoryId: SH.catId, itemId: SH.itemId, amount, memo: SH.memo.trim() };
    if (SH.id) {
      const before = Store.snapshot(SH.id);
      Store.update(SH.id, data);
      S.undo.push({ type: 'edit', before });
      toast('修正しました', '元に戻す', undo);
    } else {
      const t = Store.add(data);
      S.undo.push({ type: 'add', id: t.id });
      toast('保存しました', '元に戻す', undo);
    }
    S.entry.date = data.date;
    S.month = monthOf(data.date);
    S.sel = -1;
    closeSheet();
    render();
  }

  function bindSheet() {
    $('#fab').addEventListener('click', () => openSheet(null));
    $('#sh-close').addEventListener('click', closeSheet);
    $('#sh-backdrop').addEventListener('click', closeSheet);
    $('#sh-dprev').addEventListener('click', () => { SH.date = addDays(SH.date, -1); renderSheet(); });
    $('#sh-dnext').addEventListener('click', () => { SH.date = addDays(SH.date, 1); renderSheet(); });
    $('#sh-date').addEventListener('change', (e) => { if (e.target.value) { SH.date = e.target.value; renderSheet(); } });
    $('#sh-cat').addEventListener('click', () => { SH.step = 'cat'; renderSheet(); });
    $('#sh-item').addEventListener('click', () => { if (SH.catId) { SH.step = 'item'; renderSheet(); } });
    $('#sh-del').addEventListener('click', () => {
      const t = Store.get(SH.id);
      if (!t) return;
      confirmDelete(t, () => { if (Store.get(SH.id).deleted) closeSheet(); });
    });
    $('#sh-body').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.cat) {
        if (SH.catId !== b.dataset.cat) SH.itemId = null;
        SH.catId = b.dataset.cat; SH.step = 'item'; renderSheet();
      } else if (b.dataset.item) {
        SH.itemId = b.dataset.item; SH.step = 'amount'; renderSheet();
      } else if (b.dataset.key) {
        sheetKey(b.dataset.key);
      } else if (b.id === 'sh-neg') {
        SH.memo = ($('#sh-memo') || {}).value ?? SH.memo;
        SH.neg = !SH.neg; renderSheet();
      } else if (b.dataset.memo !== undefined) {
        SH.memo = b.dataset.memo;
        $('#sh-memo').value = SH.memo;
        renderSheetMemoSug();
      } else if (b.id === 'sh-save') {
        saveSheet();
      }
    });
    $('#sh-body').addEventListener('input', (e) => { if (e.target.id === 'sh-memo') { SH.memo = e.target.value; renderSheetMemoSug(); } });
  }

  /** シートを開いているときのキー操作（iPad の外付けキーボードなど） */
  function sheetKeydown(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeSheet(); return; }
    const inMemo = e.target.id === 'sh-memo';
    if (e.key === 'Enter' && SH.step === 'amount' && !e.isComposing) { e.preventDefault(); saveSheet(); return; }
    if (inMemo) return;
    const n = digitOf(e);
    if (SH.step === 'cat' && n !== null) {
      const c = cats().find((x) => x.no === n);
      if (c) { e.preventDefault(); if (SH.catId !== c.id) SH.itemId = null; SH.catId = c.id; SH.step = 'item'; renderSheet(); }
    } else if (SH.step === 'item' && n !== null) {
      const i = itemsOf(cat(SH.catId)).find((x) => x.no === n);
      if (i) { e.preventDefault(); SH.itemId = i.id; SH.step = 'amount'; renderSheet(); }
    } else if (SH.step === 'amount') {
      if (n !== null) { e.preventDefault(); sheetKey(String(n)); }
      else if (e.key === 'Backspace') { e.preventDefault(); sheetKey('⌫'); }
      else if (e.key === '-') { e.preventDefault(); SH.neg = !SH.neg; renderSheet(); }
    }
  }

  // ───────── 確認ダイアログ・お知らせ ─────────
  let modalResolve = null;
  function modal(html, buttons, opts = {}) {
    return new Promise((resolve) => {
      modalResolve = (v) => { $('#modal').hidden = true; modalResolve = null; resolve(v); };
      $('#modal-body').innerHTML = html;
      const box = $('#modal-buttons');
      box.innerHTML = buttons.map((b, i) => `<button type="button" class="btn ${b.cls || ''} ${i === 0 ? 'primary' : ''}" data-i="${i}">${b.label}</button>`).join('');
      box.onclick = (e) => { const b = e.target.closest('button'); if (b) modalResolve(buttons[Number(b.dataset.i)].value); };
      $('#modal').dataset.keys = opts.keys ? '1' : '';
      // 外側（暗いところ）を押すと閉じる（スマホでは Esc がないため）
      $('#modal').onclick = (e) => { if (e.target === $('#modal') && !opts.noCancel && modalResolve) modalResolve(false); };
      $('#modal').onkeydown = (e) => {
        e.stopPropagation(); // 後ろの画面にキーを渡さない
        if (opts.keys) { const n = digitOf(e); const hit = buttons.find((b) => b.key === n); if (hit) { e.preventDefault(); modalResolve(hit.value); return; } }
        if (e.key === 'Escape' && !opts.noCancel) { e.preventDefault(); modalResolve(false); }
      };
      $('#modal').hidden = false;
      box.querySelector('button').focus();
    });
  }

  let toastTimer = null;
  function toast(msg, btnLabel, onBtn) {
    const el = $('#toast');
    $('#toast-msg').textContent = msg;
    const b = $('#toast-btn');
    b.hidden = !btnLabel;
    b.textContent = btnLabel ? `${btnLabel}${isNarrow() ? '' : '（Ctrl+Z）'}` : '';
    b.onclick = () => { el.hidden = true; if (onBtn) onBtn(); };
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, btnLabel ? 6000 : 2500);
  }

  // ───────── 画面の切替・全体のキー ─────────
  /** 使い方を開く（分類設定に保存していない変更があれば先に聞く） */
  async function openGuide() {
    if (S.screen === 'master' && !(await MasterScreen.confirmLeave())) return;
    location.href = 'guide.html';
  }

  async function showScreen(name) {
    if (S.screen === name) { if (name === 'input') focusHome(); return; }
    if (S.screen === 'master' && !(await MasterScreen.confirmLeave())) return;
    S.screen = name;
    ['input', 'bank', 'report', 'master', 'settings'].forEach((n) => { $('#screen-' + n).hidden = n !== name; });
    // 分類と内訳は設定の中のタブ。下のボタンは「設定」を選んだ形にする
    const tab = name === 'master' ? 'settings' : name;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.screen === tab));
    $('#screen-name').textContent = { input: '入力', bank: '口座', report: '集計', master: '設定 › 分類と内訳', settings: '設定' }[name];
    if (name === 'bank') BankScreen.open();
    if (name === 'input') { refreshEntryLabels(); render(); focusHome(); }
    if (name === 'master') MasterScreen.open();
    if (name === 'report') ReportScreen.open();
  }
  /** 日付欄へ自動でフォーカス（タッチ端末ではしない。開いていたキーボードも閉じる） */
  function autoFocusDate() {
    if (isTouch()) { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); return; }
    F.date.focus();
  }
  function focusHome() {
    if (isNarrow() || isTouch()) return;
    if (S.view === 'me') F.date.focus();
    else { if (S.sel < 0) S.sel = 0; render(); $('#rows').focus(); }
  }
  function setView(v) {
    S.view = v;
    S.sel = -1;
    clearEntry();
    setEntryDate(defaultDateForMonth());
    render();
    if (S.screen === 'input') focusHome();
    if (S.screen === 'report') ReportScreen.refresh();
    if (S.screen === 'bank') BankScreen.refresh();
  }
  function moveMonth(n) {
    S.month = addMonths(S.month, n);
    S.sel = -1;
    if (!S.editingId) setEntryDate(defaultDateForMonth());
    render();
  }

  function bindGlobal() {
    document.addEventListener('keydown', (e) => {
      if (!$('#modal').hidden) return; // ダイアログが受け持つ
      if (SH.open) { sheetKeydown(e); return; }

      const alt = e.altKey && !e.ctrlKey && !e.metaKey ? digitOf(e) : null;
      const go = (fn) => { e.preventDefault(); fn(); };
      if (e.key === 'F1') return go(openGuide);
      if (e.key === 'F2' || alt === 1) return go(() => showScreen('input'));
      if (e.key === 'F3' || alt === 2) return go(() => showScreen('bank'));
      if (e.key === 'F4' || alt === 4) return go(() => setView(S.view === 'me' ? 'family' : 'me'));
      if (e.key === 'F5' || alt === 3) return go(() => showScreen('report'));
      if (e.key === 'F9' || alt === 5) return go(() => showScreen('settings'));
      if (S.screen === 'master') { MasterScreen.keydown(e); return; }
      if (S.screen === 'report') { ReportScreen.keydown(e); return; }
      if (S.screen === 'bank') { BankScreen.keydown(e); return; }
      if (S.screen !== 'input') return;
      if (e.key === 'PageUp' || e.key === 'PageDown') return go(() => moveMonth(e.key === 'PageUp' ? -1 : 1));

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        const t = e.target;
        const typing = (t === F.memo || t === F.amount) && t.value;
        if (!typing) go(undo);
      }
    });

    document.querySelectorAll('.viewtoggle button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
    document.querySelectorAll('#tabs button, .subtabs button').forEach((b) => b.addEventListener('click', () => showScreen(b.dataset.screen)));
    $('#m-prev').addEventListener('click', () => moveMonth(-1));
    $('#m-next').addEventListener('click', () => moveMonth(1));
    $('#mlist').addEventListener('click', (e) => {
      const c = e.target.closest('.m-card');
      if (!c) return;
      if (S.view === 'family') { toast('家族全体の表示では修正できません'); return; }
      openSheet(Store.get(c.dataset.id));
    });

    $('#fs-buttons').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) setFontSize(b.dataset.fs);
    });
    $('#who-buttons').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.dataset.who === me()) return;
      modal(`<p>この端末の記入者を「${esc(b.dataset.who)}」に変えますか？</p>`, [{ label: '変える', value: true }, { label: 'やめる', value: false }])
        .then((ok) => { if (ok) { Store.setRecorder(b.dataset.who); clearEntry(); render(); toast(`記入者を「${b.dataset.who}」にしました`); } });
    });
    // 試作のころに入れた見本の明細が残っている端末だけに出る
    $('#btn-clear-sample').addEventListener('click', () => {
      const n = Store.sampleCount();
      modal(`<p>試作のころに入れた見本の明細 ${n}件 を消します。自分で入れた明細は消えません。</p>`, [{ label: '消す', value: true, cls: 'danger' }, { label: 'やめる', value: false }])
        .then((ok) => { if (ok) { Store.removeSamples(); S.undo = []; render(); toast('見本の明細を消しました'); } });
    });
    $('#btn-clear').addEventListener('click', () => {
      const n = Store.pendingCount() + BankStore.pendingCount();
      const msg = Sync.configured()
        ? `<p>この端末の明細を消して、スプレッドシートから受け取り直します。</p>${n ? `<p class="neg">まだ送っていない明細 ${n}件 は失われます。</p>` : ''}<p>よろしいですか？</p>`
        : '<p>この端末の明細をすべて消します。元に戻せません。よろしいですか？</p>';
      modal(msg, [{ label: '消す', value: true, cls: 'danger' }, { label: 'やめる', value: false }])
        .then((ok) => {
          if (!ok) return;
          Store.clearAll(); BankStore.clearAll(); S.undo = []; clearEntry(); render(); toast('消しました');
          if (Sync.configured()) Sync.run();
        });
    });

    bindSyncSettings();
    $('#help-btn').addEventListener('click', (e) => { e.preventDefault(); openGuide(); });
  }

  // ───────── 同期の設定（設定画面） ─────────
  function renderSyncInfo() {
    const s = Store.sync;
    const box = $('#sync-info');
    if (!box) return;
    const lines = [];
    if (!Sync.configured()) lines.push('<span class="muted">まだ設定されていません。この端末の中だけに保存しています。</span>');
    else {
      lines.push(`最後に同期した時刻: <b>${s.lastSyncAt ? new Date(s.lastSyncAt).toLocaleString('ja-JP') : 'まだ'}</b>`);
      lines.push(`送信待ち: <b>${Store.pendingCount() + BankStore.pendingCount()}件</b>`);
      if (BankStore.sync.serverOld) lines.push('<span class="neg">⚠ スプレッドシート側（GAS）のコードが古いため、口座・カードの明細を送れません。初期設定ガイドの手順で GAS のコードを入れ替えてください</span>');
      if (s.lastError && Sync.state === 'error') lines.push(`<span class="neg">⚠ ${esc(s.lastError)}</span>`);
    }
    box.innerHTML = lines.map((l) => `<div>${l}</div>`).join('');
    box.hidden = !lines.length;
    $('#sync-now').disabled = !Sync.configured();
    // 見出しの横に、いまの状態を札で出す
    const badge = $('#sync-badge');
    if (badge) {
      const err = Sync.configured() && ((s.lastError && Sync.state === 'error') || BankStore.sync.serverOld);
      const [text, cls] = !Sync.configured() ? ['未設定', 'off'] : err ? ['⚠ 問題あり', 'err'] : Sync.state === 'offline' ? ['オフライン', 'warn'] : ['同期しています', 'ok'];
      badge.textContent = text;
      badge.className = 'st-badge ' + cls;
    }
  }

  function bindSyncSettings() {
    const url = $('#sync-url'), key = $('#sync-key');
    url.value = Store.sync.url;
    key.value = Store.sync.key;
    $('#sync-key-show').addEventListener('click', (e) => {
      key.type = key.type === 'password' ? 'text' : 'password';
      e.target.textContent = key.type === 'password' ? '表示' : '隠す';
    });
    $('#sync-save').addEventListener('click', async () => {
      const u = url.value.trim(), k = key.value.trim();
      if (!u && !k) {
        Store.resetSyncTarget('', '');
        Sync.renderStatus(); renderSyncInfo();
        toast('同期を止めました（この端末の中だけに保存します）');
        return;
      }
      // https のほか、試験用に手元のサーバー（http://localhost・127.0.0.1）も許す
      if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/)\S*$/.test(u)) { toast('URL は https:// で始まるものを入れてください'); url.focus(); return; }
      if (!k) { toast('合言葉を入れてください'); key.focus(); return; }
      const btn = $('#sync-save');
      btn.disabled = true;
      btn.textContent = '確かめています…';
      try {
        await Sync.ping(u, k);
        if (u !== Store.sync.url) BankStore.resetSyncTarget();
        Store.resetSyncTarget(u, k);
        toast('つながりました。同期します');
        await Sync.run();
      } catch (e) {
        toast('つながりませんでした: ' + e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '保存して接続を確かめる';
        renderSyncInfo();
      }
    });
    $('#sync-now').addEventListener('click', () => Sync.run());
    window.addEventListener('kakeibo:sync-status', renderSyncInfo);
    // 他の端末で入れた明細が届いたら、今の画面を描き直す
    window.addEventListener('kakeibo:remote-change', (e) => {
      refreshEntryLabels();
      render();
      if (S.screen === 'report') ReportScreen.refresh();
      if (S.screen === 'bank') BankScreen.refresh();
      if (e.detail && e.detail.txs) toast(`ほかの端末の変更を ${e.detail.txs}件 受け取りました`);
    });
  }

  // ───────── はじめに ─────────
  function askRecorder() {
    return modal(`<h3>この端末で入力する人を選んでください</h3><p class="muted">あとから「設定」で変えられます。</p>`,
      PEOPLE.map((p, i) => ({ label: `<b>${i + 1}</b> ${esc(p)}`, value: p, key: i + 1, cls: `who-pick p${i}` })), { keys: true, noCancel: true });
  }

  /** 財布の「口座引出し」を対象外にする（追加仕様書 4.2。分類設定は家族共通なので、一度だけ） */
  function migrateWithdrawal() {
    const m = Store.master;
    if (m.flags && m.flags.withdrawalExcluded) return;
    // 同期している端末では、スプレッドシートの分類設定を受け取ってから直す（初期の分類設定で上書きしないように）
    if (Sync.configured() && !Store.sync.since) return;
    const next = JSON.parse(JSON.stringify(m));
    const c1 = next.categories.find((c) => c.id === 'c1');
    const w = c1 && c1.items.find((i) => i.id === 'c1-1');
    if (w) w.excluded = true;
    next.flags = Object.assign({}, next.flags, { withdrawalExcluded: true });
    Store.saveMaster(next);
  }

  async function init() {
    migrateWithdrawal();
    window.addEventListener('kakeibo:sync-status', () => { if (Sync.state === 'idle') migrateWithdrawal(); });
    bindEntry();
    bindRows();
    bindSheet();
    bindGlobal();
    setEntryDate(todayYmd());
    render();
    if (!me()) {
      const who = await askRecorder();
      Store.setRecorder(who);
      render();
      toast('使い方は右上の ？ から見られます');
    }
    focusHome();
    Sync.start();
  }

  // 分類設定画面（master-screen.js）から使う道具
  window.App = { modal, toast, esc, digitOf, isNarrow, view: () => S.view, me, refresh: () => { refreshEntryLabels(); render(); }, showScreen, parseDateInput, fmtDate, dowClass };

  init();
})();
