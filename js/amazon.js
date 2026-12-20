// Amazon の購入履歴（注文日・商品・注文合計の表。xlsx か CSV）を読み、Amazon のカード明細と結びつける。
// 結びついた明細には、商品名を備考に入れ、商品名から推し量った分類を付ける。
// 画面やデータには触らない（Node でも試せるようにしてある: tools/test-amazon.js）。
'use strict';

const AmazonOrders = (() => {
  const norm = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  const pad = (n) => String(n).padStart(2, '0');
  const WINDOW = 40; // 注文日からカードの利用日（発送日）までのずれ（日）。定期便は2〜3週間あとになる

  // ───────── xlsx（zip の中の XML）を読む ─────────
  async function inflateRaw(u8) {
    const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  /** zip の中のファイル: { 名前: Uint8Array } */
  async function unzip(buf) {
    const d = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    let e = -1;
    for (let i = d.length - 22; i >= Math.max(0, d.length - 65558); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('xlsx の形ではありません');
    const count = v.getUint16(e + 10, true);
    let p = v.getUint32(e + 16, true);
    const out = {};
    const dec = new TextDecoder();
    for (let k = 0; k < count; k++) {
      if (v.getUint32(p, true) !== 0x02014b50) break;
      const method = v.getUint16(p + 10, true);
      const size = v.getUint32(p + 20, true);
      const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true);
      const lh = v.getUint32(p + 42, true);
      const name = dec.decode(d.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + xl + cl;
      if (!/\.xml$/i.test(name)) continue;
      const st = lh + 30 + v.getUint16(lh + 26, true) + v.getUint16(lh + 28, true);
      const raw = d.subarray(st, st + size);
      out[name] = method === 8 ? await inflateRaw(raw) : raw;
    }
    return out;
  }
  const unxml = (s) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, c) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[c.toLowerCase()]
    || String.fromCodePoint(c[1] === 'x' || c[1] === 'X' ? parseInt(c.slice(2), 16) : Number(c.slice(1)))));
  const texts = (s) => [...s.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join('');
  const colIndex = (ref) => { let n = 0; for (const ch of /^[A-Z]+/.exec(ref)[0]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

  /** xlsx のシートを、それぞれ行の配列（セルは文字か数）にする */
  async function xlsxSheets(buf) {
    const files = await unzip(buf);
    const dec = new TextDecoder();
    const ss = files['xl/sharedStrings.xml'] ? [...dec.decode(files['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1])) : [];
    return Object.keys(files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort().map((n) => {
      const x = dec.decode(files[n]);
      return [...x.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((m) => {
        const row = [];
        for (const c of m[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const ref = /\br="([A-Z]+)\d+"/.exec(c[1]);
          const t = (/\bt="(\w+)"/.exec(c[1]) || [])[1];
          const body = c[2] || '';
          const vv = /<v>([\s\S]*?)<\/v>/.exec(body);
          let val = '';
          if (t === 's') val = vv ? ss[Number(vv[1])] || '' : '';
          else if (t === 'inlineStr') val = texts(body);
          else if (t === 'str' || t === 'b' || t === 'e') val = vv ? unxml(vv[1]) : '';
          else val = vv ? Number(vv[1]) : '';
          row[ref ? colIndex(ref[1]) : row.length] = val;
        }
        return Array.from(row, (x) => (x === undefined ? '' : x));
      });
    });
  }

  // ───────── 購入履歴の表 ─────────
  /** 日付（文字、または Excel の日付の数）を YYYY-MM-DD に */
  function toDate(x) {
    if (typeof x === 'number' && x > 20000 && x < 80000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(x) * 86400000);
      return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
    }
    const m = /^(\d{4})[\/.\-年](\d{1,2})[\/.\-月](\d{1,2})/.exec(String(x || '').normalize('NFKC').trim());
    return m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : null;
  }
  const toNum = (x) => (typeof x === 'number' ? Math.round(x) : Number(String(x || '').normalize('NFKC').replace(/[,円\s]/g, '')) || 0);

  /** 行の配列から注文を取り出す。見出し（注文日・商品・注文合計）がなければ null */
  function fromRows(rows) {
    const h = rows.findIndex((r) => r.some((x) => norm(x) === '注文日') && r.some((x) => norm(x) === '注文合計'));
    if (h < 0) return null;
    const head = rows[h].map(norm);
    const c = (n) => head.indexOf(n);
    const iDate = c('注文日'), iTitle = head.findIndex((x) => x === '商品' || x === '商品名'), iAmt = c('注文合計');
    const iKind = c('区分'), iState = c('状況'), iTo = c('お届け先'), iNo = c('注文番号');
    if (iTitle < 0) return null;
    const out = [];
    for (const r of rows.slice(h + 1)) {
      const date = toDate(r[iDate]);
      const amount = toNum(r[iAmt]);
      const state = iState >= 0 ? String(r[iState] || '') : '';
      if (!date || amount <= 0 || /キャンセル/.test(state)) continue;
      out.push({
        date, amount, title: String(r[iTitle] || '').normalize('NFKC').trim(),
        kind: iKind >= 0 ? String(r[iKind] || '') : '', state, to: iTo >= 0 ? String(r[iTo] || '') : '', orderNo: iNo >= 0 ? String(r[iNo] || '') : '',
      });
    }
    return out;
  }

  /** xlsx のファイルを読む。返す形: { ok, orders } | { ok: false, reason } */
  async function parseXlsx(buf) {
    let sheets;
    try { sheets = await xlsxSheets(buf); } catch (e) { return { ok: false, reason: 'xlsx を読めませんでした（' + e.message + '）' }; }
    for (const rows of sheets) {
      const orders = fromRows(rows);
      if (orders) return orders.length ? { ok: true, orders } : { ok: false, reason: 'Amazon の購入履歴の形ですが、注文の行がありません' };
    }
    return { ok: false, reason: '「注文日・商品・注文合計」の見出しがある表が見つかりません' };
  }
  /** CSV の行（BankImport の parseCsv と同じ形）から読む。購入履歴でなければ null */
  function parseRows(rows) {
    const orders = fromRows(rows);
    return orders && orders.length ? { ok: true, orders } : null;
  }

  // ───────── 商品名から分類を推し量る ─────────
  // [商品名に含む文字（norm した形）…, 内訳の id]。上から順に見て、最初に当たったもの
  const GUESS = [
    [['カセットコンロ用', 'ボンベ'], 'c3-1'],
    [['ゴルフ', 'キャディ', 'パター', 'ウェッジ', 'ユーティリティ', '距離計', 'キャロウェイ', 'CALLAWAY', 'ヘッドカバー'], 'c5-5'],
    [['YONEX', 'ヨネックス', 'ラケット', 'テニス', 'グリップ'], 'c5-2'],
    [['ブルーレイ', 'BLU-RAY', 'DVD', '4KUHD'], 'c7-1'],
    [['サプリ', 'ルテイン', 'ビタミン', '軟膏', 'キズパワーパッド', 'バンドエイド', '目薬'], 'c4-2'],
    [['ビオレ', 'シャンプー', 'リンス', 'ボディソープ', 'ボディウォッシュ', '洗顔', '歯ブラシ', '歯磨', 'リステリン', 'バイオクレン', '口腔ケア', 'アネッサ', 'UV', 'デオドラント'], 'c4-5'],
    [['シューズ', 'スニーカー', 'ウェア', 'タイツ', 'ソックス', '靴下', 'シャツ', 'パンツ', '手袋'], 'c3-3'],
    [['IPAD', 'PAD', 'イヤホン', 'EARPODS', 'ヘッドホン', 'ケーブル', 'HDD', 'SSD', 'MICROSD', 'SDカード', 'カードリーダー', 'ケトル', 'コンロ',
      'デスクライト', 'LED', 'アダプター', '充電', 'USB', 'スマホ', 'タブレット', '製品保証', 'WINBOT', '電池'], 'c3-2'],
    [['コーヒー', 'ネスカフェ', 'ご飯', 'ごはん', 'シーチキン', 'みそ汁', '味噌', '酢', 'アマニ油', 'オイル', 'シナモン', '麦茶', '緑茶', 'カレー',
      'ようかん', '野菜', 'シュガー', 'パルスイート', 'チャージウォーター', 'ケーキ', 'お菓子', '米', 'パスタ', 'ラーメン'], 'c2-1'],
    [['洗剤', 'アタック', 'ジョイ', '消臭', '脱臭', '除菌', 'ラップ', 'アルミホイル', '袋', 'まな板', 'ムシューダ', 'トイレ', 'パイプユニッシュ',
      'バスタブ', 'ハイター', '凝固剤', 'フィルター', '物干し', '便座', 'ピッチャー', '冷水筒', '弁当箱', 'ファスナー', '精製水', 'シャワー',
      'ティッシュ', 'ペーパー', 'ジャグ', 'バッグ'], 'c3-1'],
  ].map(([words, item]) => [words.map(norm), item]);

  /** 商品名（「 / 」で区切った最初の商品を優先）から { categoryId, itemId }。分からなければ null */
  function guess(title) {
    const parts = String(title || '').split(/\s\/\s/);
    for (const p of parts) {
      const t = norm(p);
      for (const [words, item] of GUESS) if (words.some((w) => t.includes(w))) return { categoryId: item.split('-')[0], itemId: item };
    }
    return null;
  }

  // ───────── カード明細と結びつける ─────────
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  /** Amazon のカード明細か */
  const isAmazonTx = (t) => /AMAZON|アマゾン/.test(norm(t.text));

  /**
   * 注文とカード明細を、同じ金額・注文日から WINDOW 日以内で1対1に結びつける（日のずれが小さい組から順に）。
   * @returns [{ tx, order }]
   */
  function match(orders, txs) {
    const cands = [];
    txs.forEach((t, ti) => orders.forEach((o, oi) => {
      if (o.amount !== t.amount) return;
      const g = days(o.date, t.date);
      if (g >= -1 && g <= WINDOW) cands.push({ ti, oi, g });
    }));
    cands.sort((a, b) => a.g - b.g || a.ti - b.ti || a.oi - b.oi);
    const usedT = new Set(), usedO = new Set(), out = [];
    for (const c of cands) {
      if (usedT.has(c.ti) || usedO.has(c.oi)) continue;
      usedT.add(c.ti); usedO.add(c.oi);
      out.push({ tx: txs[c.ti], order: orders[c.oi] });
    }
    return out;
  }

  const memoOf = (o) => {
    const s = (o.to === '別の方' ? '［別の方宛て］' : '') + o.title;
    return s.length > 60 ? s.slice(0, 59) + '…' : s;
  };

  /**
   * 明細に入れる変更を作る。備考は空のときだけ、分類はまだないか自動で入ったときだけ入れる。
   * @returns {{ patches: [{ id, patch }], matched, classified, unmatchedOrders: [], unmatchedTxs: [] }}
   */
  function plan(orders, txs) {
    const list = txs.filter((t) => isAmazonTx(t) && t.amount > 0 && !t.parentId);
    // 履歴の期間（最初の注文日〜最後の注文日＋WINDOW）にあるカード明細だけを比べる
    const from = orders.reduce((m, o) => (o.date < m ? o.date : m), '9999');
    const pairs = match(orders, list);
    const patches = [];
    let classified = 0;
    for (const { tx, order } of pairs) {
      const patch = {};
      const memo = memoOf(order);
      if (!tx.memo) patch.memo = memo;
      const g = guess(order.title);
      if (g && (!tx.categoryId || tx.auto) && (tx.categoryId !== g.categoryId || tx.itemId !== g.itemId)) {
        Object.assign(patch, g, { auto: true });
      }
      if (g && (!tx.categoryId || tx.auto)) classified++;
      if (Object.keys(patch).length) patches.push({ id: tx.id, patch });
    }
    const mT = new Set(pairs.map((p) => p.tx)), mO = new Set(pairs.map((p) => p.order));
    return {
      patches, pairs, matched: pairs.length, classified,
      unmatchedOrders: orders.filter((o) => !mO.has(o)),
      unmatchedTxs: list.filter((t) => !mT.has(t) && t.date >= from),
    };
  }

  return { parseXlsx, parseRows, fromRows, xlsxSheets, guess, match, plan, isAmazonTx };
})();

if (typeof module !== 'undefined') module.exports = AmazonOrders;
