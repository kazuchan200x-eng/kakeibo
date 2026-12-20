// 集計画面（仕様書 5章）
// 縦に分類・内訳・人、横に期間（月・年・日）を並べた表を出す。対象外の明細は数えない。
'use strict';

const ReportScreen = (() => {
  const $ = (s) => document.querySelector(s);
  const pad = (n) => String(n).padStart(2, '0');
  const DOW = '日月火水木金土';
  const yen = (n) => Number(n).toLocaleString('ja-JP');
  const noKey = (n) => (n === 0 ? 10 : n);

  const UNITS = { month: '月別', year: '年別', day: '日別' };
  const AXES = { cat: '分類別', item: '内訳別', who: '人別' };
  const RANGES = { all: '財布＋口座', cash: '財布だけ' };

  const now = new Date();
  const R = {
    unit: 'month', // 'month' | 'year' | 'day'
    axis: 'cat', // 'cat' | 'item' | 'who'
    year: now.getFullYear(), // 月別で見る年
    month: `${now.getFullYear()}-${pad(now.getMonth() + 1)}`, // 日別で見る月
    who: 'all', // 家族全体のときの絞り込み: 'all' | 記入者名
    range: 'all', // 'all' 財布＋口座・カード / 'cash' 財布だけ（追加仕様書 8.1）
    compare: false, // 前年と比べる（月別のとき。追加仕様書 8.2）
    all: [], // 表のもとにした明細（金額を押したときの一覧に使う）
    uncat: { n: 0, inAmt: 0, outAmt: 0 }, // 分類のない口座の明細（数えていない）
    expanded: new Set(), // 内訳を開いている分類の ID
    sel: -1,
    rows: [],
    ps: [],
  };

  const isFamily = () => App.view() === 'family';
  const cats = () => Store.master.categories.slice().sort((a, b) => noKey(a.no) - noKey(b.no));
  function findItem(id) {
    for (const c of Store.master.categories) {
      const i = c.items.find((x) => x.id === id);
      if (i) return { c, i };
    }
    return null;
  }

  // ───────── 計算 ─────────
  function scopeTxs() {
    const whoOk = (r) => (!isFamily() ? r === App.me() : R.who === 'all' || r === R.who);
    let list = Store.all();
    R.uncat = { n: 0, inAmt: 0, outAmt: 0 };
    if (R.range === 'all') {
      const b = BankStore.reportTxs();
      list = list.concat(b.txs);
      for (const u of b.uncategorized) {
        if (!whoOk(u.owner)) continue;
        R.uncat.n++;
        if (u.t.dir === 'in') R.uncat.inAmt += u.t.amount; else R.uncat.outAmt += u.t.amount;
      }
    }
    return list.filter((t) => whoOk(t.recorder));
  }

  function periods(list) {
    if (R.unit === 'month') {
      return Array.from({ length: 12 }, (_, i) => ({ key: `${R.year}-${pad(i + 1)}`, label: `${i + 1}月` }));
    }
    if (R.unit === 'day') {
      const [y, m] = R.month.split('-').map(Number);
      const n = new Date(y, m, 0).getDate();
      return Array.from({ length: n }, (_, i) => {
        const w = new Date(y, m - 1, i + 1).getDay();
        return { key: `${R.month}-${pad(i + 1)}`, label: `${i + 1}`, sub: DOW[w], dow: w };
      });
    }
    const years = list.map((t) => Number(t.date.slice(0, 4)));
    const cur = now.getFullYear();
    const lo = Math.min(cur, ...years), hi = Math.max(cur, ...years);
    return Array.from({ length: hi - lo + 1 }, (_, i) => ({ key: String(lo + i), label: `${lo + i}年` }));
  }
  const keyOf = (t) => (R.unit === 'month' ? t.date.slice(0, 7) : R.unit === 'year' ? t.date.slice(0, 4) : t.date);

  function build() {
    const all = scopeTxs();
    R.all = all;
    const ps = periods(all);
    const cmp = R.compare && R.unit === 'month';
    const pps = cmp ? ps.map((p) => ({ key: `${R.year - 1}-${p.key.slice(5)}` })) : [];
    const keys = new Set(ps.concat(pps).map((p) => p.key));
    const add = (map, id, k, v) => {
      let m = map.get(id);
      if (!m) { m = new Map(); map.set(id, m); }
      m.set(k, (m.get(k) || 0) + v);
    };
    const byCat = new Map(), byItem = new Map(), byWho = new Map(), byKind = new Map();
    for (const t of all) {
      const k = keyOf(t);
      if (!keys.has(k)) continue;
      const f = findItem(t.itemId);
      if (!f || f.i.excluded) continue; // 対象外は数えない
      const kind = f.c.kind;
      add(byCat, f.c.id, k, t.amount);
      add(byItem, t.itemId, k, t.amount);
      add(byWho, kind + ':' + t.recorder, k, t.amount);
      add(byKind, kind, k, t.amount);
    }

    const row = (type, label, map, extra = {}) => {
      const get = (list) => list.map((p) => (map ? map.get(p.key) || 0 : 0));
      const vals = get(ps);
      const prev = cmp ? get(pps) : null;
      return { type, label, vals, total: vals.reduce((a, b) => a + b, 0), prev, prevTotal: prev ? prev.reduce((a, b) => a + b, 0) : 0, ...extra };
    };
    const netRow = (label, inc, exp, extra = {}) => {
      const get = (list) => list.map((p) => ((inc && inc.get(p.key)) || 0) - ((exp && exp.get(p.key)) || 0));
      const vals = get(ps);
      const prev = cmp ? get(pps) : null;
      return { type: 'net', label, vals, total: vals.reduce((a, b) => a + b, 0), prev, prevTotal: prev ? prev.reduce((a, b) => a + b, 0) : 0, ...extra };
    };
    const kinds = [['income', '収入'], ['expense', '支出']];
    const rows = [];

    if (R.axis === 'who') {
      const people = isFamily() && R.who === 'all' ? PEOPLE : [isFamily() ? R.who : App.me()];
      for (const [kind, name] of kinds) {
        rows.push({ type: 'section', label: name });
        for (const p of people) rows.push(row('person', p, byWho.get(kind + ':' + p), { who: p, kind }));
        if (people.length > 1) rows.push(row('sum', name + '合計', byKind.get(kind), { kind }));
      }
      rows.push({ type: 'section', label: '収支（収入 − 支出）' });
      for (const p of people) rows.push(netRow(p, byWho.get('income:' + p), byWho.get('expense:' + p), { who: p }));
      if (people.length > 1) rows.push(netRow('合計', byKind.get('income'), byKind.get('expense')));
    } else {
      for (const [kind, name] of kinds) {
        rows.push({ type: 'section', label: name });
        for (const c of cats().filter((x) => x.kind === kind)) {
          const has = byCat.has(c.id);
          if (c.hidden && !has) continue; // 非表示で、明細もない分類は出さない
          const items = c.items.slice().sort((a, b) => a.no - b.no)
            .filter((i) => !i.excluded && (!i.hidden || byItem.has(i.id)));
          const open = R.axis === 'item' || R.expanded.has(c.id);
          rows.push(row('cat', `${c.no} ${c.name}`, byCat.get(c.id), { catId: c.id, open, expandable: items.length > 0 && R.axis === 'cat' }));
          if (open) for (const i of items) rows.push(row('item', `${i.no} ${i.name}`, byItem.get(i.id), { catId: c.id, itemId: i.id }));
        }
        rows.push(row('sum', name + '合計', byKind.get(kind), { kind }));
      }
      rows.push(netRow('収支（収入 − 支出）', byKind.get('income'), byKind.get('expense')));
    }
    R.rows = rows;
    R.ps = ps;
    if (R.sel >= rows.length || (R.sel >= 0 && rows[R.sel].type === 'section')) R.sel = firstSelectable();
  }

  const selectable = (i) => i >= 0 && i < R.rows.length && R.rows[i].type !== 'section';
  function firstSelectable() {
    for (let i = 0; i < R.rows.length; i++) if (selectable(i)) return i;
    return -1;
  }

  // ───────── 描画 ─────────
  function title() {
    const period = R.unit === 'month' ? `${R.year}年` : R.unit === 'day' ? `${Number(R.month.slice(0, 4))}年${Number(R.month.slice(5))}月` : '全期間';
    const whom = isFamily() ? (R.who === 'all' ? '家族全体' : R.who) : App.me();
    return { period, whom, text: `${period} ${UNITS[R.unit]} × ${AXES[R.axis]}（${whom}・${RANGES[R.range]}）` };
  }

  function seg(group, list, cur, keys) {
    return `<div class="seg rp-seg" data-group="${group}">` + Object.entries(list).map(([v, l]) =>
      `<button type="button" data-v="${App.esc(v)}" class="${v === cur ? 'on' : ''}">${App.esc(l)}${keys[v] ? `<kbd class="pc-only">${keys[v]}</kbd>` : ''}</button>`).join('') + '</div>';
  }

  function renderControls() {
    const fam = isFamily();
    const t = title();
    const canMove = R.unit !== 'year';
    let h = `<div class="rp-line">
      <div class="rp-period">
        <button type="button" class="nav" data-move="-1" ${canMove ? '' : 'disabled'} aria-label="前の期間">◀</button>
        <h2>${t.period}</h2>
        <button type="button" class="nav" data-move="1" ${canMove ? '' : 'disabled'} aria-label="次の期間">▶</button>
      </div>
      ${seg('range', RANGES, R.range, { all: 'G', cash: '' })}
      ${seg('unit', UNITS, R.unit, { month: 'M', year: 'Y', day: 'D' })}
      ${seg('axis', AXES, R.axis, { cat: 'B', item: 'U', who: 'H' })}
      ${fam ? seg('who', Object.fromEntries([['all', '全員'], ...PEOPLE.map((p) => [p, p])]), R.who, Object.fromEntries([['all', 'K'], ...PEOPLE.map((p) => [p, ''])])) : ''}
      <span class="rp-right">
        ${R.unit === 'month' ? `<button type="button" class="btn ${R.compare ? 'primary' : ''}" data-compare="1">前年と比べる <kbd class="pc-only">C</kbd></button>` : ''}
        <button type="button" class="btn pc-only" data-print="1">印刷 <kbd>P</kbd></button>
        <button type="button" class="btn rp-csv" data-csv="1">CSV に書き出す <kbd class="pc-only">E</kbd></button>
      </span>
    </div>
    <div class="rp-caption"><span class="print-only">ささおけの家計簿　</span>${t.text}${R.compare && R.unit === 'month' ? `　<span class="muted">小さい数字は ${R.year - 1}年（前年）と前年比</span>` : ''}　<span class="muted">対象外の明細${R.range === 'all' ? '・照合待ちのカード明細' : ''}は含みません</span>
      ${R.range === 'all' && R.uncat.n ? `<button type="button" class="btn small rp-uncat" data-uncat="1">⚠ 分類のない口座の明細 ${R.uncat.n}件（入金 ${yen(R.uncat.inAmt)} / 出金 ${yen(R.uncat.outAmt)}）は含みません → 口座の画面で付ける</button>` : ''}
      <span class="print-only muted">　印刷日 ${new Date().toLocaleDateString('ja-JP')}</span></div>`;
    $('#rp-controls').innerHTML = h;
    document.querySelectorAll('#screen-report .fam-only').forEach((el) => { el.hidden = !fam; });
  }

  /** 前年比（%）。前年が 0 やマイナスなら出さない */
  const ratio = (v, p) => (p > 0 ? `${Math.round((v / p) * 100)}%` : '');
  function cell(v, type, prev, j) {
    const blank = !v && type !== 'sum' && type !== 'net';
    const main = blank ? '' : yen(v);
    const sub = prev == null || (!prev && !v) ? '' : `<small class="rp-prev">${prev ? yen(prev) : '—'}${ratio(v, prev) ? `<b>${ratio(v, prev)}</b>` : ''}</small>`;
    return `<td class="num ${v < 0 ? 'neg' : ''} ${main ? 'has' : ''}" data-p="${j}">${main}${sub}</td>`;
  }

  function renderTable() {
    const ps = R.ps;
    const nameHead = R.axis === 'who' ? '記入者' : R.axis === 'item' ? '分類・内訳' : '分類';
    const thisKey = R.unit === 'month' ? `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
      : R.unit === 'year' ? String(now.getFullYear())
        : `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const head = `<thead><tr><th class="rp-name">${nameHead}</th>`
      + ps.map((p) => `<th class="num ${p.dow === 0 ? 'sun' : p.dow === 6 ? 'sat' : ''} ${p.key === thisKey ? 'now' : ''}">${p.label}${p.sub ? `<small>${p.sub}</small>` : ''}</th>`).join('')
      + '<th class="num rp-total">合計</th></tr></thead>';
    const body = R.rows.map((r, i) => {
      if (r.type === 'section') return `<tr class="rp-section"><th class="rp-name">${r.label}</th><td colspan="${ps.length + 1}"></td></tr>`;
      const caret = r.expandable ? `<span class="caret">${r.open ? '▾' : '▸'}</span>` : (r.type === 'cat' ? '<span class="caret"></span>' : '');
      return `<tr class="rp-${r.type} ${i === R.sel ? 'sel' : ''}" data-i="${i}">
        <th class="rp-name">${caret}${App.esc(r.label)}</th>
        ${r.vals.map((v, j) => cell(v, r.type, r.prev ? r.prev[j] : null, j)).join('')}
        <td class="num rp-total ${r.total < 0 ? 'neg' : ''}">${yen(r.total)}${r.prev && (r.prevTotal || r.total) ? `<small class="rp-prev">${yen(r.prevTotal)}${ratio(r.total, r.prevTotal) ? `<b>${ratio(r.total, r.prevTotal)}</b>` : ''}</small>` : ''}</td>
      </tr>`;
    }).join('') + memoRow();
    $('#rp-table').className = 'rp-table unit-' + R.unit + (R.compare && R.unit === 'month' ? ' compare' : '');
    $('#rp-table').innerHTML = head + '<tbody>' + body + '</tbody>';
    const sel = document.querySelector('#rp-table tr.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  /** 月ごとの備考の行（月別のときだけ。家族共通） */
  function memoRow() {
    if (R.unit !== 'month') return '';
    return `<tr class="rp-memo"><th class="rp-name">備考 <small class="muted pc-only">N</small></th>${R.ps.map((p, j) => {
      const m = BankStore.memo(p.key);
      return `<td class="memo" data-memo="${p.key}" title="${App.esc(m || '押すと書けます')}">${App.esc(m)}</td>`;
    }).join('')}<td class="rp-total"></td></tr>`;
  }

  async function editMemo(ym) {
    if (!ym) {
      const v = await App.modal('<h3>どの月の備考を書きますか？</h3>', R.ps.map((p, j) => ({ label: `${j + 1}月${BankStore.memo(p.key) ? '（あり）' : ''}`, value: p.key })).concat([{ label: 'やめる', value: false }]));
      if (!v) return focus();
      ym = v;
    }
    const cur = BankStore.memo(ym);
    const ok = await App.modal(`<h3>${Number(ym.slice(0, 4))}年${Number(ym.slice(5))}月の備考</h3><p class="muted">家族で共通です（例: 自動車税、ノートPC）。空にすると消えます。</p>
      <input id="rp-memo-in" class="bk-in" maxlength="40" value="${App.esc(cur)}">`, [{ label: '保存', value: true }, { label: 'やめる', value: false }]);
    if (ok) { BankStore.setMemo(ym, document.getElementById('rp-memo-in').value.trim()); renderTable(); }
    focus();
  }

  /** 金額を押したとき、そのもとになった明細を出す（追加仕様書 8.2） */
  function detail(i, j) {
    const r = R.rows[i];
    const p = R.ps[j];
    if (!r || !p) return;
    const ok = (t) => {
      if (keyOf(t) !== p.key) return false;
      const f = findItem(t.itemId);
      if (!f || f.i.excluded) return false;
      if (r.type === 'cat') return f.c.id === r.catId;
      if (r.type === 'item') return t.itemId === r.itemId;
      if (r.type === 'person') return t.recorder === r.who && f.c.kind === r.kind;
      if (r.type === 'sum') return f.c.kind === r.kind;
      if (r.type === 'net') return !r.who || t.recorder === r.who;
      return false;
    };
    const list = R.all.filter(ok).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (!list.length) return;
    const fam = isFamily();
    const lines = list.slice(0, 300).map((t) => {
      const f = findItem(t.itemId);
      const neg = r.type === 'net' && f.c.kind === 'expense';
      const amt = neg ? -t.amount : t.amount;
      const text = t.bank ? [t.text, t.memo].filter(Boolean).join(' / ') : t.memo || '';
      return `<tr><td>${Number(t.date.slice(5, 7))}/${Number(t.date.slice(8))}${t.useDate && t.useDate !== t.date ? `<br><small class="muted">利用 ${Number(t.useDate.slice(5, 7))}/${Number(t.useDate.slice(8))}</small>` : ''}</td>
        ${fam ? `<td>${App.esc(t.recorder)}</td>` : ''}<td>${App.esc(t.bank ? t.where : '財布')}</td>
        <td>${App.esc(f.c.name)}<br><small class="muted">${App.esc(f.i.name)}</small></td><td>${App.esc(text)}</td><td class="num ${amt < 0 ? 'neg' : ''}">${yen(amt)}</td></tr>`;
    }).join('');
    const sum = list.reduce((s, t) => { const f = findItem(t.itemId); return s + (r.type === 'net' && f.c.kind === 'expense' ? -t.amount : t.amount); }, 0);
    const when = R.unit === 'month' ? `${Number(p.key.slice(0, 4))}年${p.label}` : R.unit === 'day' ? `${Number(R.month.slice(5))}月${p.label}日` : p.label;
    App.modal(`<h3>${App.esc(r.label)}　${when}</h3><p class="muted">${list.length}件　合計 <b>${yen(sum)}</b>円${list.length > 300 ? '（初めの300件だけ出しています）' : ''}</p>
      <div class="bk-imp-wrap"><table class="bk-imp"><tr><th>日付</th>${fam ? '<th>人</th>' : ''}<th>財布・口座</th><th>分類</th><th>摘要・備考</th><th class="num">金額</th></tr>${lines}</table></div>`,
    [{ label: '閉じる', value: true }]).then(focus);
  }

  /** 行数に合わせて文字の大きさと行間を決め、A4 横（余白 8mm）の1枚に収める */
  function fitPrint() {
    const table = document.querySelector('#screen-report .rp-table') || document.querySelector('.rp-table');
    if (!table) return;
    const rows = table.querySelectorAll('tr').length;
    // 使える高さ: 210mm − 余白 16mm − 表題 6mm − 予備（和文の行の高さ・罫線のずれ）＝ 約 173mm ≒ 490pt
    const avail = 490;
    const two = R.compare && R.unit === 'month'; // 前年の数字が下に付き2段になる
    const lines = two ? 1.95 : 1;
    const pad = rows > 45 ? 0 : 1; // 行が多いときは上下の余白をなくす（px）
    const perRow = avail / Math.max(rows, 1) - pad * 2 * 0.75 - 0.5; // 0.5pt は罫線
    const fs = Math.max(4, Math.min(7.5, perRow / (1.15 * lines)));
    document.body.style.setProperty('--pr-fs', fs.toFixed(2) + 'pt');
    document.body.style.setProperty('--pr-pad', pad + 'px');
  }

  /** A4 横1枚に収まる形で印刷する（追加仕様書 8.2） */
  function print() {
    const t = title();
    const old = document.title;
    document.title = `集計_${t.period}_${t.whom}`;
    fitPrint();
    document.body.classList.add('print-report');
    const done = () => { document.body.classList.remove('print-report'); document.body.style.removeProperty('--pr-fs'); document.body.style.removeProperty('--pr-pad'); document.title = old; window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
    setTimeout(done, 1000);
  }

  function render() {
    if (isFamily() && R.who !== 'all' && !PEOPLE.includes(R.who)) R.who = 'all';
    build();
    if (R.sel < 0) R.sel = firstSelectable();
    renderControls();
    renderTable();
    scrollToNow();
  }

  /** 今月（今日）の列が見えるように横へ送る */
  function scrollToNow() {
    const wrap = $('#rp-wrap');
    const th = document.querySelector('#rp-table thead th.now');
    if (!th) { wrap.scrollLeft = 0; return; }
    const nameW = document.querySelector('#rp-table thead .rp-name').offsetWidth;
    const totalW = document.querySelector('#rp-table thead .rp-total').offsetWidth;
    const right = th.offsetLeft + th.offsetWidth + totalW;
    wrap.scrollLeft = Math.max(0, right - wrap.clientWidth + 8);
    if (th.offsetLeft - wrap.scrollLeft < nameW) wrap.scrollLeft = Math.max(0, th.offsetLeft - nameW - 8);
  }

  // ───────── 操作 ─────────
  function setUnit(u) { R.unit = u; render(); }
  function setAxis(a) {
    R.axis = a;
    R.sel = -1;
    render();
  }
  function setWho(w) { R.who = w; render(); }
  function cycleWho() {
    if (!isFamily()) return;
    const list = ['all', ...PEOPLE];
    setWho(list[(list.indexOf(R.who) + 1) % list.length]);
  }
  function shift(n) {
    if (R.unit === 'month') R.year += n;
    else if (R.unit === 'day') {
      const [y, m] = R.month.split('-').map(Number);
      const d = new Date(y, m - 1 + n, 1);
      R.month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    } else return;
    render();
  }
  function moveSel(d) {
    let i = R.sel;
    do { i += d; } while (i >= 0 && i < R.rows.length && !selectable(i));
    if (selectable(i)) { R.sel = i; renderTable(); }
  }
  function toggle(open) {
    const r = R.rows[R.sel];
    if (!r || R.axis !== 'cat') return;
    if (r.type === 'item' && open === false) {
      // 内訳の行で ← を押したら、親の分類を閉じてそこを選ぶ
      R.expanded.delete(r.catId);
      build();
      R.sel = R.rows.findIndex((x) => x.type === 'cat' && x.catId === r.catId);
      renderTable();
      return;
    }
    if (r.type !== 'cat' || !r.expandable) return;
    const next = open === undefined ? !r.open : open;
    if (next) R.expanded.add(r.catId); else R.expanded.delete(r.catId);
    build();
    renderTable();
  }

  function exportCsv() {
    const t = title();
    const q = (v) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const nameHead = R.axis === 'who' ? '記入者' : R.axis === 'item' ? '分類・内訳' : '分類';
    const cmp = R.compare && R.unit === 'month';
    const heads = R.ps.map((p) => (R.unit === 'day' ? `${p.label}日(${p.sub})` : p.label));
    const lines = [[t.text], [nameHead, ...(cmp ? heads.flatMap((h) => [h, `${h}前年`, `${h}前年比`]) : heads), '合計', ...(cmp ? ['合計前年', '合計前年比'] : [])]];
    R.rows.forEach((r) => {
      if (r.type === 'section') lines.push([`【${r.label}】`]);
      else if (cmp) lines.push([(r.type === 'item' ? '　' : '') + r.label, ...r.vals.flatMap((v, j) => [v, r.prev[j], ratio(v, r.prev[j])]), r.total, r.prevTotal, ratio(r.total, r.prevTotal)]);
      else lines.push([(r.type === 'item' ? '　' : '') + r.label, ...r.vals, r.total]);
    });
    if (R.unit === 'month') lines.push(['備考', ...R.ps.flatMap((p) => (cmp ? [BankStore.memo(p.key), '', ''] : [BankStore.memo(p.key)]))]);
    const csv = '\uFEFF' + lines.map((l) => l.map(q).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `集計_${t.period}_${UNITS[R.unit]}_${AXES[R.axis]}_${t.whom}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    App.toast('CSV を書き出しました');
  }

  function keydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const byCode = {
      KeyM: () => setUnit('month'), KeyY: () => setUnit('year'), KeyD: () => setUnit('day'),
      KeyB: () => setAxis('cat'), KeyU: () => setAxis('item'), KeyH: () => setAxis('who'),
      KeyK: cycleWho, KeyE: exportCsv, KeyP: print, KeyN: () => editMemo(),
      KeyC: () => { if (R.unit === 'month') { R.compare = !R.compare; render(); } },
      KeyG: () => { R.range = R.range === 'all' ? 'cash' : 'all'; render(); },
    };
    if (byCode[e.code]) { e.preventDefault(); byCode[e.code](); return; }
    switch (e.key) {
      case 'ArrowUp': e.preventDefault(); moveSel(-1); break;
      case 'ArrowDown': e.preventDefault(); moveSel(1); break;
      case 'ArrowRight': e.preventDefault(); toggle(true); break;
      case 'ArrowLeft': e.preventDefault(); toggle(false); break;
      case 'Enter': if (e.target.closest && e.target.closest('button')) return; e.preventDefault(); toggle(); break;
      case 'PageUp': e.preventDefault(); shift(-1); break;
      case 'PageDown': e.preventDefault(); shift(1); break;
      case 'Home': e.preventDefault(); R.sel = firstSelectable(); renderTable(); break;
      case 'End': e.preventDefault(); R.sel = R.rows.length - 1; renderTable(); break;
    }
  }

  function bind() {
    $('#rp-controls').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.move) shift(Number(b.dataset.move));
      else if (b.dataset.csv) exportCsv();
      else if (b.dataset.print) { print(); return; }
      else if (b.dataset.compare) { R.compare = !R.compare; render(); }
      else if (b.dataset.uncat) { App.showScreen('bank'); return; }
      else {
        const g = b.closest('[data-group]');
        if (g && g.dataset.group === 'unit') setUnit(b.dataset.v);
        if (g && g.dataset.group === 'axis') setAxis(b.dataset.v);
        if (g && g.dataset.group === 'who') setWho(b.dataset.v);
        if (g && g.dataset.group === 'range') { R.range = b.dataset.v; render(); }
      }
      focus();
    });
    $('#rp-table').addEventListener('click', (e) => {
      const mc = e.target.closest('td[data-memo]');
      if (mc) { editMemo(mc.dataset.memo); return; }
      const tr = e.target.closest('tr[data-i]');
      if (!tr) return;
      R.sel = Number(tr.dataset.i);
      const td = e.target.closest('td.has[data-p]');
      if (td) { renderTable(); detail(R.sel, Number(td.dataset.p)); return; }
      if (R.rows[R.sel].type === 'cat' && R.rows[R.sel].expandable) toggle();
      else renderTable();
      focus();
    });
  }

  function focus() { if (!App.isNarrow()) $('#rp-wrap').focus(); }

  function open() {
    render();
    focus();
  }

  bind();
  return { open, keydown, refresh: render };
})();
