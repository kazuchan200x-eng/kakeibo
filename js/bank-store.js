// 口座・カードの明細の保存（localStorage）、照合、自動分類、集計用の計算（追加仕様書 3〜6章）
// 財布の明細（store.js）とは別に持つ。古い版のアプリが口座の明細を財布の明細と取り違えないようにするため。
'use strict';

const BankStore = (() => {
  const K = {
    tx: 'kakeibo.v1.btx', // 口座・カードの明細
    conf: 'kakeibo.v1.bconf', // 口座・カードの設定、自動分類のルール、月の備考
    pending: 'kakeibo.v1.bpending', // 送信待ちの id
    sync: 'kakeibo.v1.bsync', // { since, confPending, serverOld }
  };
  const read = (key, fb) => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } };
  const write = (key, v) => localStorage.setItem(key, JSON.stringify(v));
  const now = () => new Date().toISOString();
  const stampAfter = (prev) => { const n = now(); return !prev || n > prev ? n : new Date(new Date(prev).getTime() + 1).toISOString(); };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const norm = BankImport.norm;

  let txs = read(K.tx, []);
  let conf = read(K.conf, null) || clone(DEFAULT_BANK_CONF);
  let pending = new Set(read(K.pending, []));
  let bsync = Object.assign({ since: 0, confPending: false, serverOld: false }, read(K.sync, {}));

  // 版が上がって初期設定に口座・ルールが足されたときは、まだ無いものだけ足す
  (function mergeDefaults() {
    let added = false;
    for (const a of DEFAULT_BANK_CONF.accounts) if (!conf.accounts.some((x) => x.id === a.id)) { conf.accounts.push(clone(a)); added = true; }
    // あとから足した項目（取り込み開始の月）を、前からある口座にも入れる
    for (const a of conf.accounts) {
      if (a.startMonth !== undefined) continue;
      const d = DEFAULT_BANK_CONF.accounts.find((x) => x.id === a.id);
      a.startMonth = d ? d.startMonth : '';
      added = true;
    }
    // 手入力だけだったカードが、あとから読めるようになったとき（トヨタファイナンスの PDF、JAL・PayPay・au PAY の CSV）
    for (const a of conf.accounts) {
      const d = DEFAULT_BANK_CONF.accounts.find((x) => x.id === a.id);
      if (a.format === 'manual' && d && ['toyota', 'nicos', 'paypay', 'aupay'].includes(d.format)) { a.format = d.format; added = true; }
    }
    for (const r of DEFAULT_BANK_CONF.rules) if (!conf.rules.some((x) => x.id === r.id) && !(conf.removedRules || []).includes(r.id)) { conf.rules.push(clone(r)); added = true; }
    if (added) write(K.conf, conf);
  })();

  const saveTx = () => write(K.tx, txs);
  const changed = () => window.dispatchEvent(new Event('kakeibo:local-change'));
  const find = (id) => txs.find((t) => t.id === id);
  function markPending(list) {
    list.forEach((t) => pending.add(t.id));
    write(K.pending, [...pending]);
  }
  function saveConf() {
    conf.updatedAt = stampAfter(conf.updatedAt);
    write(K.conf, conf);
    bsync.confPending = true;
    write(K.sync, bsync);
    changed();
  }

  // ───────── 口座・カード ─────────
  const accounts = () => conf.accounts.slice().sort((a, b) => a.order - b.order);
  const account = (id) => conf.accounts.find((a) => a.id === id);
  const accOf = (t) => account(t.account.slice(t.account.indexOf(':') + 1));

  // ───────── 明細 ─────────
  function makeTx(f) {
    return {
      id: Store.newId(),
      account: f.account, // 'bank:<口座id>' | 'card:<カードid>'
      owner: f.owner,
      date: f.date, // 銀行: 取引日 / カード: 利用日
      payMonth: f.payMonth || '', // カード: 支払いの月（YYYY-MM）
      dir: f.dir || 'out', // 'in' 入金 / 'out' 出金
      amount: f.amount, // 0 以上（カードの返品はマイナス）
      text: f.text || '', // 摘要・店名（元の文字）
      memo: f.memo || '',
      categoryId: f.categoryId || '',
      itemId: f.itemId || '',
      auto: !!f.auto, // 自動分類で入った
      billKey: f.billKey || '', // カード: 請求の印 / 銀行: 結びついた請求の印
      parentId: f.parentId || '', // 分けた行の元の行
      balance: f.balance == null ? '' : f.balance, // CSV にあった残高
      externalId: f.externalId || '',
      importId: f.importId || '',
      seqInFile: f.seqInFile || 0, // ファイルの中の並び（同じ日の中の順番）
      split: false, // 分けた（中身は parentId の付いた行）
      source: f.source || 'manual',
      createdAt: now(),
      updatedAt: now(),
      deleted: false,
      deviceId: Store.device.deviceId,
    };
  }

  function addMany(list) {
    const out = list.map(makeTx);
    txs.push(...out);
    saveTx();
    markPending(out);
    changed();
    return out;
  }
  function update(id, patch) {
    const t = find(id);
    if (!t) return null;
    Object.assign(t, patch, { updatedAt: stampAfter(t.updatedAt), deviceId: Store.device.deviceId });
    saveTx();
    markPending([t]);
    changed();
    return t;
  }
  function updateMany(list) {
    // list: [{ id, patch }]
    const done = [];
    for (const { id, patch } of list) {
      const t = find(id);
      if (!t) continue;
      Object.assign(t, patch, { updatedAt: stampAfter(t.updatedAt), deviceId: Store.device.deviceId });
      done.push(t);
    }
    if (done.length) { saveTx(); markPending(done); changed(); }
    return done;
  }
  const all = () => txs.filter((t) => !t.deleted);
  const ofAccount = (id) => all().filter((t) => t.account.endsWith(':' + id));

  // ───────── 請求（カードの1回の引き落とし分） ─────────
  /** billKey → { key, card, payMonth, lines, total, bankTx } */
  function bills() {
    const map = new Map();
    for (const t of all()) {
      if (!t.account.startsWith('card:') || !t.billKey) continue;
      let b = map.get(t.billKey);
      if (!b) {
        b = { key: t.billKey, cardId: t.account.slice(5), payMonth: t.payMonth, lines: [], total: 0, bankTx: null };
        map.set(t.billKey, b);
      }
      b.lines.push(t);
      b.total += t.amount;
    }
    for (const t of all()) {
      if (t.account.startsWith('bank:') && t.billKey && map.has(t.billKey)) map.get(t.billKey).bankTx = t;
    }
    for (const b of map.values()) b.lines.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    return map;
  }
  const billKeyOf = (cardId, payMonth) => `${cardId}|${payMonth}`;

  /** 照合: 結びついていない請求ごとに、引き落とし口座の「同じ月・同じ金額」の出金を探す。結びつけた件数を返す */
  function matchAll() {
    const bs = bills();
    const used = new Set(all().filter((t) => t.billKey && t.account.startsWith('bank:')).map((t) => t.id));
    const patches = [];
    for (const b of bs.values()) {
      if (b.bankTx) continue;
      const card = account(b.cardId);
      if (!card || !card.payFrom || !b.payMonth) continue;
      const cands = ofAccount(card.payFrom).filter((t) => !used.has(t.id) && !t.parentId && t.dir === 'out'
        && t.amount === b.total && t.date.slice(0, 7) === b.payMonth);
      let pick = cands;
      if (cands.length > 1 && card.bankKeyword) {
        const kw = norm(card.bankKeyword);
        pick = cands.filter((t) => norm(t.text).includes(kw));
      }
      if (pick.length !== 1) continue;
      used.add(pick[0].id);
      patches.push({ id: pick[0].id, patch: { billKey: b.key, categoryId: '', itemId: '', auto: false } });
    }
    updateMany(patches);
    return patches.length;
  }

  /** 手で結びつける / 外す */
  function link(bankTxId, billKey) { return update(bankTxId, { billKey, categoryId: '', itemId: '', auto: false }); }
  function unlink(bankTxId) { return update(bankTxId, { billKey: '' }); }

  // ───────── 自動分類 ─────────
  function ruleFor(t, acc) {
    const text = norm(t.text);
    if (!text) return null;
    const owner = acc ? acc.owner : t.owner;
    const ok = (r) => (!r.owner || r.owner === owner) && (!r.dir || r.dir === t.dir) && (!r.until || t.date <= r.until)
      && (!r.account || r.account === (acc && acc.id));
    const hit = (list) => list.filter(ok).sort((a, b) => (b.account ? 1 : 0) - (a.account ? 1 : 0) || b.text.length - a.text.length)[0];
    return hit(conf.rules.filter((r) => r.type === 'exact' && r.text === text))
      || hit(conf.rules.filter((r) => r.type === 'contains' && text.includes(r.text)))
      || null;
  }
  /** 分類が付いていない行に、ルールで分類を入れる。入れた件数を返す */
  function autoClassify(list) {
    const patches = [];
    let n = 0;
    for (const t of list || all()) {
      if (t.categoryId || t.parentId || t.split) continue;
      if (t.account.startsWith('bank:') && t.billKey) continue; // カードの引き落とし（中身はカードの明細）
      const r = ruleFor(t, accOf(t));
      if (!r) continue;
      if (r.split) { if (splitByRule(t, r)) n++; continue; }
      patches.push({ id: t.id, patch: { categoryId: r.categoryId, itemId: r.itemId, auto: true } });
    }
    updateMany(patches);
    return patches.length + n;
  }
  /** 手で分類を付けたときに覚える（同じ口座・同じ摘要・同じ向き） */
  function learn(t, categoryId, itemId) {
    const text = norm(t.text);
    if (!text) return;
    const acc = accOf(t);
    const accountId = acc ? acc.id : '';
    const cur = conf.rules.find((r) => r.type === 'exact' && r.text === text && r.account === accountId && r.dir === t.dir);
    if (cur) { if (!cur.split && cur.categoryId === categoryId && cur.itemId === itemId) return; cur.categoryId = categoryId; cur.itemId = itemId; delete cur.split; }
    else conf.rules.push({ id: 'r-' + Store.newId(), type: 'exact', text, categoryId, itemId, dir: t.dir, owner: acc ? acc.owner : '', until: '', account: accountId, learned: true });
    saveConf();
  }
  /** 同じ口座で同じ摘要の、まだ分類のない行 */
  const sameText = (t) => ofAccount(accOf(t).id).filter((x) => x.id !== t.id && !x.categoryId && !x.parentId && !x.billKey && norm(x.text) === norm(t.text) && x.dir === t.dir);

  // ───────── 分ける ─────────
  /** 1行を、いくつかの分類に分ける。parts: [{ categoryId, itemId, amount, memo }] */
  function split(t, parts) {
    ofAccount(accOf(t).id).filter((x) => x.parentId === t.id).forEach((x) => update(x.id, { deleted: true }));
    if (!parts.length) { update(t.id, { split: false }); return; }
    addMany(parts.map((p) => ({
      account: t.account, owner: t.owner, date: t.date, payMonth: t.payMonth, dir: t.dir, amount: p.amount, text: t.text,
      memo: p.memo || '', categoryId: p.categoryId, itemId: p.itemId, parentId: t.id, source: 'split',
    })));
    update(t.id, { split: true, categoryId: '', itemId: '', auto: false });
  }
  const partsOf = (t) => all().filter((x) => x.parentId === t.id);

  // ───────── 分けるルール ─────────
  // 例: 管理費 40,740 ＋ 駐車場 20,000 ＋ 残り（水道。0円の月は作らない）。
  // rule.split = { parts: [{ categoryId, itemId, amount, memo }], rest: { categoryId, itemId, memo } }
  const splitFixed = (r) => r.split.parts.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  /** ルールの分け方で、この金額を分けた形。決まった額の合計に足りなければ null */
  function splitPlan(r, amount) {
    const rest = amount - splitFixed(r);
    if (rest < 0) return null;
    const parts = r.split.parts.filter((p) => Number(p.amount) > 0).map((p) => ({ ...p, amount: Number(p.amount) }));
    if (rest > 0) parts.push({ ...r.split.rest, amount: rest });
    return parts;
  }
  function splitByRule(t, r) {
    const parts = splitPlan(r, t.amount);
    if (!parts) return false;
    split(t, parts);
    update(t.id, { auto: true });
    return true;
  }
  /** 分けるルールに当たるのに、金額が決まった額の合計より少ない行なら、そのルールを返す（画面で ⚠ を出す） */
  function splitShort(t) {
    if (t.categoryId || t.parentId || t.split || t.billKey) return null;
    const r = ruleFor(t, accOf(t));
    return r && r.split && t.amount < splitFixed(r) ? r : null;
  }
  /** 手で分けたときに、その分け方を覚える。parts の最後の行が「毎回の残り」になる */
  function learnSplit(t, parts) {
    const text = norm(t.text);
    if (!text || parts.length < 2) return;
    const acc = accOf(t);
    const accountId = acc ? acc.id : '';
    const pick = (p) => ({ categoryId: p.categoryId, itemId: p.itemId, memo: p.memo || '' });
    const sp = { parts: parts.slice(0, -1).map((p) => ({ ...pick(p), amount: Number(p.amount) || 0 })), rest: pick(parts[parts.length - 1]) };
    const cur = conf.rules.find((r) => r.type === 'exact' && r.text === text && r.account === accountId && r.dir === t.dir);
    if (cur) { cur.categoryId = ''; cur.itemId = ''; cur.split = sp; }
    else conf.rules.push({ id: 'r-' + Store.newId(), type: 'exact', text, categoryId: '', itemId: '', dir: t.dir, owner: acc ? acc.owner : '', until: '', account: accountId, learned: true, split: sp });
    saveConf();
  }
  /** 分けるルールの決まった額を直す。amounts は parts と同じ順 */
  function setSplitAmounts(id, amounts) {
    const r = conf.rules.find((x) => x.id === id);
    if (!r || !r.split) return false;
    let changedAny = false;
    r.split.parts.forEach((p, i) => { const v = Number(amounts[i]); if (Number.isFinite(v) && v >= 0 && v !== p.amount) { p.amount = v; changedAny = true; } });
    if (changedAny) saveConf();
    return changedAny;
  }
  /** この行と同じ口座・同じ摘要で、まだ分けていない・分類のない行 */
  const sameTextUnsplit = (t) => sameText(t).filter((x) => !x.split);

  // ───────── 残高 ─────────
  /** 口座の明細を古い順に並べ、残高を付ける */
  function ledger(accountId) {
    const acc = account(accountId);
    const list = ofAccount(accountId).filter((t) => !t.parentId)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.seqInFile || 0) - (b.seqInFile || 0) || (a.createdAt < b.createdAt ? -1 : 1)));
    let bal = acc && acc.openingBalance != null ? Number(acc.openingBalance) : 0;
    let mismatch = null;
    const rows = list.map((t) => {
      bal += t.dir === 'in' ? t.amount : -t.amount;
      if (t.balance !== '' && t.balance != null && Number(t.balance) !== bal && !mismatch) mismatch = { t, diff: Number(t.balance) - bal };
      return { t, bal };
    });
    return { rows, balance: bal, mismatch, hasOpening: acc && acc.openingBalance != null };
  }

  // ───────── 集計用（集計画面から使う） ─────────
  /**
   * 月間一覧に数える明細を、財布の明細と同じ形 { date, categoryId, itemId, amount, recorder } で返す。
   * - カードの明細は、照合済みのものだけ、引き落とし日で数える（照合待ちは数えない）
   * - 照合済みの引き落とし行は数えない（中身のカード明細を数える）
   * - 分けた行は、分けた後の行を数える
   * - 金額の向き: 収入の分類は 入金＝＋、出金＝−。支出の分類は 出金＝＋、入金＝−（戻り）
   * 分類のない行は uncategorized に入れて返す。
   */
  function reportTxs() {
    const out = [], uncategorized = [];
    const bs = bills();
    const kindOf = (catId) => { const c = Store.master.categories.find((x) => x.id === catId); return c ? c.kind : null; };
    const push = (t, date, owner) => {
      if (!t.categoryId) { uncategorized.push({ t, date, owner }); return; }
      const kind = kindOf(t.categoryId);
      const plus = kind === 'income' ? t.dir === 'in' : t.dir === 'out';
      const acc = accOf(t);
      out.push({
        id: t.id, date, categoryId: t.categoryId, itemId: t.itemId, amount: plus ? t.amount : -t.amount, recorder: owner, bank: true,
        where: acc ? acc.name : '', text: t.source === 'split' ? (find(t.parentId) || {}).text || '' : t.text, memo: t.memo || '', useDate: t.date,
      });
    };
    for (const t of all()) {
      const acc = accOf(t);
      if (!acc) continue;
      if (t.account.startsWith('bank:')) {
        if (t.parentId) { const p = find(t.parentId); if (p && !p.deleted) push(t, p.date, acc.owner); continue; }
        if (t.billKey && bs.has(t.billKey)) continue;
        if (t.split) continue;
        push(t, t.date, acc.owner);
      } else {
        if (t.parentId) continue; // カードの明細は分けない
        const b = bs.get(t.billKey);
        if (!b || !b.bankTx) continue; // 照合待ちは数えない
        push(t, b.bankTx.date, acc.owner);
      }
    }
    return { txs: out, uncategorized };
  }

  // ───────── 取り込み ─────────
  const existingKeys = () => new Set(all().filter((t) => t.externalId).map((t) => t.externalId));

  /**
   * 読んだファイルを取り込む。parsed は BankImport.parse の結果。acc は取り込む先の口座・カード。
   * 返す値: { added, skipped }
   */
  function importParsed(parsed, acc, opts = {}) {
    const keys = existingKeys();
    const importId = opts.importId || Store.newId();
    const rows = [];
    let skipped = 0;
    let before = 0; // 取り込み開始の月より前なので取り込まなかった件数
    if (parsed.kind === 'bank') {
      const ks = BankImport.bankKeys(parsed.rows);
      parsed.rows.forEach((r, i) => {
        const ext = `${acc.id}|${ks[i]}`;
        if (keys.has(ext)) { skipped++; return; }
        rows.push({
          account: 'bank:' + acc.id, owner: acc.owner, date: r.date, dir: r.inAmt ? 'in' : 'out', amount: r.inAmt || r.outAmt,
          text: r.text, memo: r.memo, balance: r.balance, externalId: ext, importId, source: 'import:' + parsed.format,
        });
      });
      // 始めの残高がまだなく、CSV に残高があれば、いちばん古い行から逆算して入れる。
      // 自動で入れた残高なら、もっと古い月を取り込んだときに計算し直す（手で入れた残高は変えない）
      const first = parsed.rows.find((r) => r.balance != null);
      const auto = acc.openingBalance == null || (acc.openingAuto && acc.openingDate && parsed.rows[0].date < acc.openingDate);
      if (auto && first && rows.length) {
        const older = ofAccount(acc.id).some((t) => t.date < parsed.rows[0].date);
        if (!older) {
          const idx = parsed.rows.indexOf(first);
          let b = first.balance;
          for (let i = idx; i >= 0; i--) b = b - parsed.rows[i].inAmt + parsed.rows[i].outAmt;
          setAccount(acc.id, { openingBalance: b, openingDate: parsed.rows[0].date, openingAuto: true });
        }
      }
      const last = [...parsed.rows].reverse().find((r) => r.balance != null);
      if (last) setAccount(acc.id, { lastBalance: last.balance }, true);
    } else {
      for (const bill of parsed.bills) {
        const payMonth = opts.payMonth || bill.payMonth;
        if (acc.startMonth && payMonth < acc.startMonth) { before += bill.lines.length; continue; }
        const ks = BankImport.cardKeys({ ...bill, payMonth });
        bill.lines.forEach((l, i) => {
          const ext = `${acc.id}|${ks[i]}`;
          if (keys.has(ext)) { skipped++; return; }
          rows.push({
            account: 'card:' + acc.id, owner: acc.owner, date: l.useDate, payMonth, dir: 'out', amount: l.amount,
            text: l.text, memo: l.memo, billKey: billKeyOf(acc.id, payMonth), externalId: ext, importId, source: 'import:' + parsed.format,
          });
        });
      }
    }
    // ファイルの中の並び（同じ日の中の順番）を残す
    rows.forEach((r, i) => { r.seqInFile = i + 1; });
    const added = rows.length ? addMany(rows) : [];
    return { added: added.length, skipped, before, importId, list: added };
  }

  /** どの口座・カードのファイルかを推し量る（追加仕様書 7.2）。自分の口座・カードだけから選ぶ */
  function guessAccount(parsed, fileName, owner) {
    const kind = parsed.kind;
    const list = accounts().filter((a) => a.kind === kind && a.owner === owner && !a.hidden && a.format === parsed.format);
    if (list.length <= 1) return list[0] || null;
    const name = norm(fileName + ' ' + (parsed.cardName || '') + ' ' + (parsed.hint || ''));
    const byHint = list.filter((a) => a.matchHint && name.includes(norm(a.matchHint)));
    if (byHint.length === 1) return byHint[0];
    if (kind === 'bank') {
      const r0 = parsed.rows.find((r) => r.balance != null);
      if (r0) {
        const i = parsed.rows.indexOf(r0);
        let before = r0.balance;
        for (let k = i; k >= 0; k--) before = before - parsed.rows[k].inAmt + parsed.rows[k].outAmt;
        const byBal = list.filter((a) => a.lastBalance != null && (a.lastBalance === before || ledger(a.id).balance === before));
        if (byBal.length === 1) return byBal[0];
      }
    }
    return null;
  }

  // ───────── 設定 ─────────
  function setAccount(id, patch, quiet) {
    const a = account(id);
    if (!a) return;
    Object.assign(a, patch);
    if (quiet) write(K.conf, conf); else saveConf();
  }
  function addAccount(a) {
    const id = (a.kind === 'card' ? 'c-' : 'a-') + Store.newId().slice(0, 8);
    conf.accounts.push({ id, order: Math.max(0, ...conf.accounts.map((x) => x.order)) + 1, openingBalance: null, openingDate: '', hidden: false, matchHint: '', payFrom: '', bankKeyword: '', format: 'manual', ...a });
    saveConf();
    return account(id);
  }
  function removeRule(id) {
    conf.rules = conf.rules.filter((r) => r.id !== id);
    if (id.startsWith('r-default-')) conf.removedRules = [...(conf.removedRules || []), id];
    saveConf();
  }
  function setMemo(ym, text) {
    conf.memos = conf.memos || {};
    if (text) conf.memos[ym] = text; else delete conf.memos[ym];
    saveConf();
  }

  /** 取り込んだ回ごとに消す（やり直し用） */
  function removeImport(importId) {
    const list = all().filter((t) => t.importId === importId);
    const ids = new Set(list.map((t) => t.id));
    const parts = all().filter((t) => ids.has(t.parentId));
    const linked = all().filter((t) => t.billKey && t.account.startsWith('bank:') && list.some((x) => x.billKey === t.billKey));
    updateMany([...list, ...parts].map((t) => ({ id: t.id, patch: { deleted: true } })).concat(linked.filter((t) => !ids.has(t.id)).map((t) => ({ id: t.id, patch: { billKey: '' } }))));
    return list.length;
  }
  function imports() {
    const m = new Map();
    for (const t of all()) {
      if (!t.importId || t.parentId) continue;
      let x = m.get(t.importId);
      if (!x) { x = { importId: t.importId, account: t.account, owner: t.owner, count: 0, from: t.date, to: t.date, at: t.createdAt }; m.set(t.importId, x); }
      x.count++;
      if (t.date < x.from) x.from = t.date;
      if (t.date > x.to) x.to = t.date;
    }
    return [...m.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
  }

  // ───────── 同期（sync.js から使う） ─────────
  return {
    get conf() { return conf; },
    accounts, account, accOf, all, ofAccount, get: find, addMany, update, updateMany,
    bills, billKeyOf, matchAll, link, unlink,
    ruleFor, autoClassify, learn, sameText, split, partsOf,
    splitPlan, splitByRule, splitShort, learnSplit, setSplitAmounts, sameTextUnsplit,
    ledger, reportTxs, importParsed, guessAccount,
    setAccount, addAccount, removeRule, setMemo, removeImport, imports,
    memo: (ym) => (conf.memos || {})[ym] || '',

    get sync() { return bsync; },
    pendingCount: () => pending.size,
    pendingTxs: () => [...pending].map(find).filter(Boolean),
    clearPending(sent) {
      sent.forEach((u, id) => { const t = find(id); if (!t || t.updatedAt === u) pending.delete(id); });
      write(K.pending, [...pending]);
    },
    applyRemote(list) {
      let n = 0;
      for (const r of list) {
        const { seq, ...t } = r;
        const cur = find(t.id);
        if (!cur) { txs.push(t); n++; continue; }
        if (t.updatedAt > cur.updatedAt) { Object.assign(cur, t); pending.delete(t.id); n++; }
      }
      if (n) { saveTx(); write(K.pending, [...pending]); }
      return n;
    },
    applyRemoteConf(c) {
      conf = c;
      write(K.conf, conf);
    },
    setSync(patch) { Object.assign(bsync, patch); write(K.sync, bsync); },
    /** 同期先を変えたとき: 受け取り直し、この端末の明細を送り直す */
    resetSyncTarget() {
      bsync.since = 0;
      bsync.confPending = !!conf.updatedAt;
      txs.forEach((t) => pending.add(t.id));
      write(K.pending, [...pending]);
      write(K.sync, bsync);
    },
    clearAll() {
      txs = [];
      pending = new Set();
      bsync.since = 0;
      saveTx();
      write(K.pending, []);
      write(K.sync, bsync);
    },
  };
})();
