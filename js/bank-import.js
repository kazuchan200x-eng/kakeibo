// 銀行・カードの明細ファイルを読む（追加仕様書 7章）
// ファイルの中身から形式を見分けて、銀行は「入出金の行」、カードは「請求（支払いの月・合計）と明細の行」にする。
// 画面やデータには触らない（Node でも試せるようにしてある: tools/test-bank-import.js）。
'use strict';

const BankImport = (() => {
  // ───────── 文字・数の道具 ─────────
  /** 比べるための形にそろえる（全角・半角、空白、長音などの違いをなくす） */
  const norm = (s) => String(s || '')
    .normalize('NFKC')
    .replace(/[\u2212\u2010-\u2015\uff0d\u30fc\uff70]/g, '-') // − ‐ ― ー ｰ をそろえる
    .replace(/\s+/g, '')
    .toUpperCase();
  /** 画面に出すための形（半角カナを全角に、全角英数を半角に） */
  const show = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  const num = (s) => {
    const t = String(s == null ? '' : s).normalize('NFKC').replace(/[,円\s]/g, '');
    if (!t || t === '-') return 0;
    const n = Number(t);
    return Number.isFinite(n) ? Math.round(n) : NaN;
  };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

  /** いろいろな日付の書き方を YYYY-MM-DD に。読めなければ null */
  function date(s, baseYear) {
    const t = String(s || '').normalize('NFKC').trim();
    let m;
    if ((m = /^(\d{4})[\/.\-年](\d{1,2})[\/.\-月](\d{1,2})日?$/.exec(t))) return ymd(+m[1], +m[2], +m[3]);
    if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(t))) return ymd(+m[1], +m[2], +m[3]);
    if ((m = /^(\d{2})(\d{2})(\d{2})$/.exec(t))) return ymd(2000 + +m[1], +m[2], +m[3]); // YYMMDD
    if (baseYear && (m = /^(\d{1,2})[\/月](\d{1,2})日?$/.exec(t))) return ymd(baseYear, +m[1], +m[2]);
    return null;
  }

  // ───────── CSV ─────────
  function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.map((r) => r.map((x) => x.trim()));
  }

  /** バイト列を文字にする。UTF-8 として読めなければ Shift-JIS */
  function decode(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(u8).replace(/^\uFEFF/, '');
    } catch (e) {
      return new TextDecoder('shift_jis').decode(u8).replace(/^\uFEFF/, '');
    }
  }

  /** 行を探す。test には norm した値が渡るので、比べる文字は is() を通す */
  const findRow = (rows, test) => rows.findIndex((r) => test(r.map(norm)));
  const is = (a, b) => norm(a) === norm(b);
  const val = (rows, label) => { const r = rows.find((x) => norm(x[0]) === norm(label)); return r ? r[1] : ''; };
  /** ファイル名の「202611」から支払いの月。なければ null */
  const monthFromName = (name) => { const m = /(20\d{2})(0[1-9]|1[0-2])/.exec(name || ''); return m ? `${m[1]}-${m[2]}` : null; };

  // ───────── 銀行 ─────────
  // 返す形: { kind: 'bank', format, label, rows: [{ date, inAmt, outAmt, text, memo, balance, extId }] }
  const BANKS = [
    {
      format: 'mufg', label: '三菱UFJ銀行',
      test: (rows) => rows.length && norm(rows[0].join(',')).startsWith(norm('日付,摘要,摘要内容,支払い金額,預かり金額,差引残高')),
      read(rows) {
        return rows.slice(1).filter((r) => date(r[0])).map((r) => ({
          date: date(r[0]), outAmt: num(r[3]), inAmt: num(r[4]),
          text: show(r[2] || r[1]), sub: show(r[1]), memo: show(r[6]), balance: r[5] ? num(r[5]) : null, extId: '',
        }));
      },
    },
    {
      format: 'mizuho', label: 'みずほ銀行',
      test: (rows) => findRow(rows, (r) => r[0] === norm('明細通番') && r.includes(norm('お引出金額'))) >= 0,
      read(rows) {
        const h = findRow(rows, (r) => r[0] === norm('明細通番'));
        const head = rows[h].map(norm);
        const c = (name) => head.indexOf(norm(name));
        const iBal = c('残高');
        return rows.slice(h + 1).filter((r) => /^\d{8,}$/.test(r[0]) && date(r[c('日付')])).map((r) => ({
          date: date(r[c('日付')]), outAmt: num(r[c('お引出金額')]), inAmt: num(r[c('お預入金額')]),
          text: show(r[c('お取引内容')]), sub: '', memo: '', balance: iBal >= 0 && r[iBal] ? num(r[iBal]) : null, extId: 'mizuho:' + r[0],
        }));
      },
      hint: (rows) => val(rows, '口座番号'),
    },
    {
      format: 'jibun', label: 'auじぶん銀行',
      test: (rows) => findRow(rows, (r) => r[0] === norm('年月日') && r[1] === norm('お取引内容') && r[2] === norm('出金')) >= 0,
      read(rows) {
        const h = findRow(rows, (r) => r[0] === norm('年月日'));
        return rows.slice(h + 1).filter((r) => date(r[0])).map((r) => ({
          date: date(r[0]), outAmt: num(r[2]), inAmt: num(r[3]),
          text: show(r[1]), sub: '', memo: show(r[5]), balance: r[4] ? num(r[4]) : null, extId: '',
        }));
      },
    },
    {
      format: 'yucho', label: 'ゆうちょ銀行',
      test: (rows) => findRow(rows, (r) => r[0] === norm('取引日') && r[1].startsWith(norm('入出金明細ID'))) >= 0,
      read(rows) {
        const h = findRow(rows, (r) => r[0] === norm('取引日'));
        // 現在高のない行は、直前の行（受取利子など）の内訳（利子・税金）なので数えない
        return rows.slice(h + 1).filter((r) => date(r[0]) && r[6] !== '').map((r) => ({
          date: date(r[0]), inAmt: num(r[2]), outAmt: num(r[3]),
          text: show([r[4], r[5]].filter(Boolean).join(' ')), sub: '', memo: '', balance: r[6] ? num(r[6]) : null, extId: 'yucho:' + r[1],
        }));
      },
    },
  ];

  // ───────── カード ─────────
  // 返す形: { kind: 'card', format, label, cardName, bills: [{ payMonth, payDate, total, lines: [{ useDate, text, amount, memo }] }] }
  const CARDS = [
    {
      // 三井住友カード（Vpass）。Amazonマスター・ゴールドポイントカードプラスも同じ形
      format: 'vpass', label: '三井住友カード（Vpass）',
      test: (rows) => rows.length > 1 && /様$/.test(rows[0][0]) && /\*\*/.test(rows[0][1] || '') && date(rows[1][0]),
      read(rows, name) {
        const lines = rows.slice(1).filter((r) => date(r[0])).map((r) => ({
          useDate: date(r[0]), text: show(r[1]), amount: num(r[5] !== '' ? r[5] : r[2]), memo: show(r[6]),
        }));
        const totalRow = rows.slice(1).find((r) => !r[0] && !r[1] && r[5]);
        return {
          cardName: show(rows[0][2]),
          bills: [{ payMonth: monthFromName(name), payDate: null, total: totalRow ? num(totalRow[5]) : null, lines }],
          needMonth: !monthFromName(name),
        };
      },
    },
    {
      format: 'rakuten', label: '楽天カード（e-NAVI）',
      test: (rows) => rows.length && is(rows[0][0], '利用日') && is(rows[0][1], '利用店名・商品名'),
      read(rows, name) {
        const head = rows[0].map(norm);
        const iPay = head.findIndex((h) => /^\d{1,2}月支払金額$/.test(h));
        const payM = iPay >= 0 ? Number(/^(\d{1,2})/.exec(head[iPay])[1]) : null;
        const fm = monthFromName(name);
        let payMonth = fm;
        if (payM && fm) {
          let y = Number(fm.slice(0, 4));
          if (payM < Number(fm.slice(5)) - 6) y += 1;
          payMonth = `${y}-${pad(payM)}`;
        }
        const lines = rows.slice(1).filter((r) => date(r[0])).map((r) => ({
          useDate: date(r[0]), text: show(r[1]), amount: num(iPay >= 0 ? r[iPay] : r[4]), memo: show(r[3] === '1回払い' ? '' : r[3]),
        }));
        return { cardName: '楽天カード', bills: [{ payMonth, payDate: null, total: lines.reduce((s, l) => s + l.amount, 0), lines }], needMonth: !payMonth };
      },
    },
    {
      format: 'aeon', label: 'イオンカード',
      test: (rows) => rows.length && is(rows[0][0], 'ご利用カード') && findRow(rows, (r) => r[0] === norm('今回ご請求金額')) >= 0,
      read(rows) {
        const payDate = date(String(val(rows, 'お支払い日')).replace(/\s/g, ''));
        const total = num(val(rows, '今回ご請求金額'));
        const lines = [];
        const h1 = findRow(rows, (r) => r[0] === norm('ご利用日') && r[1] === norm('利用者区分'));
        const h2 = findRow(rows, (r) => r[0] === norm('ご利用日') && r[2] === norm('支払回数'));
        if (h1 >= 0) {
          for (let i = h1 + 1; i < rows.length && i !== h2 - 1; i++) {
            const r = rows[i];
            if (!date(r[0])) { if (r[0]) break; continue; }
            lines.push({ useDate: date(r[0]), text: show(r[2]), amount: num(r[6]), memo: show(r[7]) });
          }
        }
        if (h2 >= 0) {
          for (let i = h2 + 1; i < rows.length; i++) {
            const r = rows[i];
            if (!date(r[0])) continue;
            lines.push({ useDate: date(r[0]), text: show(r[1]), amount: num(r[6]), memo: show(`分割 ${r[8] || ''}/${r[2] || ''}回`) });
          }
        }
        return { cardName: show(val(rows, 'ご利用カード')), bills: [{ payMonth: payDate ? payDate.slice(0, 7) : null, payDate, total, lines }] };
      },
    },
    {
      format: 'jwest', label: 'J-WEST カード',
      test: (rows) => rows.length && is(rows[0][0], '確定情報') && is(rows[0][1], 'お支払日') && is(rows[0][3], 'ご利用者'),
      read(rows) {
        const lines = [];
        let payDate = null;
        let total = 0;
        rows.slice(1).forEach((r) => {
          if (!r[0] || !date(r[4])) return;
          payDate = payDate || date(r[1]);
          lines.push({ useDate: date(r[4]), text: show(r[2]), amount: num(r[5]), memo: '' });
          total += num(r[5]);
        });
        return { cardName: 'J-WEST カード', bills: [{ payMonth: payDate ? payDate.slice(0, 7) : null, payDate, total, lines }] };
      },
    },
    {
      // 三菱UFJニコス（JAL カードなど）。J-WEST と似ているが「支払回数・何回目」の欄がある
      format: 'nicos', label: 'JAL カード（三菱UFJニコス）',
      test: (rows) => rows.length && is(rows[0][0], '確定情報') && is(rows[0][1], 'お支払日') && rows[0].some((h) => is(h, '何回目')),
      read(rows) {
        const head = rows[0].map(norm);
        const c = (n) => head.findIndex((h) => h.startsWith(norm(n)));
        const iDate = c('ご利用日'), iShop = c('ご利用店名'), iAmt = c('ご利用金額'), iTimes = c('支払回数'), iNth = c('何回目');
        const lines = [];
        let payDate = null;
        rows.slice(1).forEach((r) => {
          if (!r[0] || !date(r[iDate])) return; // 名前の行・合計の行はとばす
          payDate = payDate || date(r[1]);
          const times = num(r[iTimes]);
          lines.push({
            useDate: date(r[iDate]), text: show(r[iShop]), amount: num(r[iAmt]),
            memo: times > 1 ? `分割 ${show(r[iNth])}/${times}回` : '',
          });
        });
        return { cardName: 'JAL カード', bills: [{ payMonth: payDate ? payDate.slice(0, 7) : null, payDate, total: null, lines }] };
      },
    },
    {
      // PayPayカードの「ご利用明細」CSV
      format: 'paypay', label: 'PayPayカード',
      test: (rows) => rows.length && is(rows[0][0], '利用日/キャンセル日') && rows[0].some((h) => is(h, '当月支払金額')),
      read(rows) {
        const head = rows[0].map(norm);
        const c = (n) => head.indexOf(norm(n));
        const iPay = c('当月支払金額'), iKubun = c('支払区分'), iPayDate = c('当月お支払日');
        let payDate = null;
        const lines = rows.slice(1).filter((r) => date(r[0])).map((r) => {
          payDate = payDate || date(r[iPayDate]);
          const kubun = show(r[iKubun]);
          return { useDate: date(r[0]), text: show(r[1]), amount: num(r[iPay]), memo: /^1回$/.test(kubun) ? '' : kubun };
        });
        return { cardName: 'PayPayカード', bills: [{ payMonth: payDate ? payDate.slice(0, 7) : null, payDate, total: null, lines }] };
      },
    },
    {
      // au PAY カードの「ご利用履歴」CSV。支払日が書いていないので、ファイル名の「202611」を支払いの月にする
      format: 'aupay', label: 'au PAY カード',
      test: (rows) => rows.length && norm(rows[0].join(',')) === norm('ご利用者,支払区分,利用日,利用店名,利用金額,摘要'),
      read(rows, name) {
        const payMonth = monthFromName(name);
        const lines = rows.slice(1).filter((r) => date(r[2])).map((r) => {
          const kubun = show(r[1]);
          return { useDate: date(r[2]), text: show(r[3]), amount: num(r[4]), memo: [kubun === '通常払い' ? '' : kubun, show(r[5])].filter(Boolean).join(' ') };
        });
        return { cardName: 'au PAY カード', bills: [{ payMonth, payDate: null, total: null, lines }], needMonth: !payMonth };
      },
    },
    {
      format: 'uc', label: 'UCカード',
      test: (rows) => rows.length && is(rows[0][0], 'カード名') && findRow(rows, (r) => r[0] === norm('ご利用区分')) >= 0,
      read(rows) {
        const payDate = date(val(rows, 'お支払日'));
        const total = num(val(rows, '当月お支払い額合計'));
        const h = findRow(rows, (r) => r[0] === norm('ご利用区分'));
        const head = rows[h].map(norm);
        const c = (n) => head.indexOf(norm(n));
        const lines = rows.slice(h + 1).filter((r) => date(r[c('ご利用日')])).map((r) => ({
          useDate: date(r[c('ご利用日')]), text: show(r[c('ご利用店')]), amount: num(r[c('今回のお支払い金額')]),
          memo: show(is(r[0], '1回払い') ? r[c('備考')] : [r[0], r[c('備考')]].filter(Boolean).join(' ')),
        }));
        return { cardName: show(val(rows, 'カード名')), bills: [{ payMonth: payDate ? payDate.slice(0, 7) : null, payDate, total, lines }] };
      },
    },
    {
      // MyJCB の「ご利用代金明細」CSV
      format: 'jcb', label: 'JCB カード（MyJCB）',
      test: (rows) => findRow(rows, (r) => r[2] === norm('今回のお支払日')) >= 0
        && findRow(rows, (r) => r[0] === norm('ご利用者') && r[2] === norm('ご利用日')) >= 0,
      read(rows) {
        const v = (label) => { const r = rows.find((x) => norm(x[2]) === norm(label)); return r ? r[3] : ''; };
        const payDate = date(v('今回のお支払日'));
        const total = num(v('今回のお支払金額合計(￥)'));
        const lines = [];
        let cardName = '';
        let head = null;
        for (const r of rows) {
          if (norm(r[0]) === norm('ご利用者') && norm(r[2]) === norm('ご利用日')) { head = r.map(norm); continue; }
          if (!head) continue;
          const c = (n) => head.indexOf(norm(n));
          const d = date(r[c('ご利用日')]);
          if (!d) continue;
          // ご利用者の欄は「番号（伏せ字）・カード名・名前・様」。番号と名前は残さない
          if (!cardName) { const w = show(r[0]).split(' ').filter((x) => !/^[*\d-]+$/.test(x)); cardName = w.length > 3 ? w.slice(0, -3).join(' ') : ''; }
          const kubun = show(r[c('支払区分')]);
          lines.push({
            useDate: d, text: show(r[c('ご利用先など')]), amount: num(r[c('お支払い金額(￥)')]),
            memo: [/^1回$/.test(kubun) ? '' : `${kubun}${r[c('今回回数')] ? ' ' + show(r[c('今回回数')]) + '回目' : ''}`, show(r[c('備考')])].filter(Boolean).join(' '),
          });
        }
        return { cardName: cardName || 'JCB カード', bills: [{ payMonth: payDate ? payDate.slice(0, 7) : null, payDate, total, lines }] };
      },
    },
    {
      // ジャックスの「ご利用代金明細」CSV（WebDetail）
      format: 'jaccs', label: 'ジャックス（WebDetail）',
      test: (rows) => rows.length && is(rows[0][0], 'ダウンロード日') && findRow(rows, (r) => r[0] === norm('ご利用年月日')) >= 0,
      read(rows) {
        const payDate = date(val(rows, 'お支払い日'));
        const total = num(val(rows, '(A)+(B)お支払金額'));
        const h = findRow(rows, (r) => r[0] === norm('ご利用年月日'));
        const head = rows[h].map(norm);
        const c = (n) => head.indexOf(norm(n));
        const lines = rows.slice(h + 1).filter((r) => date(r[0])).map((r) => {
          const times = num(r[c('支払回数')]);
          return {
            useDate: date(r[0]), text: show(r[c('ご利用店名/現地通貨額ご利用都市名など/円換算レート')] || r[1]),
            amount: num(r[c('今回のお支払金額(円)')]),
            memo: times > 1 ? `分割 ${show(r[c('今回何回目')])}/${times}回` : '',
          };
        });
        return { cardName: show(val(rows, 'カード名')).replace(/^\*/, ''), bills: [{ payMonth: payDate ? payDate.slice(0, 7) : null, payDate, total, lines }] };
      },
    },
  ];

  /**
   * ファイル1つを読む。
   * @param {string} name ファイル名
   * @param {string} text 中身（文字にしたもの）
   * @returns {{ ok: true, kind, format, label, ... } | { ok: false, reason }}
   */
  function parse(name, text) {
    const rows = parseCsv(text).filter((r) => r.some((x) => x !== ''));
    if (!rows.length) return { ok: false, reason: '中身がありません' };
    for (const b of BANKS) {
      if (!b.test(rows)) continue;
      const list = b.read(rows);
      if (list.some((r) => isNaN(r.inAmt) || isNaN(r.outAmt))) return { ok: false, reason: `${b.label}の形ですが、金額を読めない行があります` };
      // 古い順にそろえる（同じ日の中では、ファイルの並びを残す）
      const newestFirst = list.length > 1 && list[0].date > list[list.length - 1].date;
      const rowsOut = newestFirst ? list.reverse() : list;
      return { ok: true, kind: 'bank', format: b.format, label: b.label, rows: rowsOut, hint: b.hint ? b.hint(rows) : '' };
    }
    for (const c of CARDS) {
      if (!c.test(rows)) continue;
      return finishCard(c, c.read(rows, name));
    }
    return { ok: false, reason: '知っている形の明細ではありません' };
  }

  /** カードの読み取りの結果に、合計を付けて返す */
  function finishCard(c, out) {
    for (const bill of out.bills) {
      if (!bill.lines.length) return { ok: false, reason: `${c.label}の形ですが、明細の行がありません` };
      if (bill.lines.some((l) => isNaN(l.amount) || !l.useDate)) return { ok: false, reason: `${c.label}の形ですが、金額や日付を読めない行があります` };
      const sum = bill.lines.reduce((s, l) => s + l.amount, 0);
      bill.sum = sum;
      if (bill.total == null || isNaN(bill.total)) bill.total = sum;
    }
    return { ok: true, kind: 'card', format: c.format, label: c.label, ...out };
  }

  // ───────── PDF（追加仕様書 7.6） ─────────
  // 外の部品は使わず、PDF の中の文字（Shift-JIS で書かれたもの）と、その位置だけを読む。
  // 決まった会社の明細書だけを読むためのもので、どんな PDF でも読めるわけではない。

  /** 圧縮された中身を戻す。後ろに余りがあっても、戻せたところまでを使う */
  async function inflate(u8) {
    const r = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const parts = [];
    let n = 0;
    try {
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        parts.push(value);
        n += value.length;
      }
    } catch (e) { /* 余りや壊れたところは気にしない */ }
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const latin = (u8) => {
    let s = '';
    for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
    return s;
  };

  /** PDF の文字を、行ごとにまとめる。返す形: [{ page, y, x, text }]（ページ・上から順） */
  async function pdfLines(buf) {
    const d = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const s = latin(d);
    if (!s.startsWith('%PDF')) return [];
    const sjis = new TextDecoder('shift_jis');
    const items = [];
    let page = 0;
    const re = /(?<!end)stream\r?\n/g;
    let m;
    while ((m = re.exec(s))) {
      const head = s.slice(Math.max(0, m.index - 400), m.index);
      const dict = head.slice(head.lastIndexOf('<<'));
      const end = s.indexOf('endstream', m.index + m[0].length);
      if (end < 0) break;
      re.lastIndex = end + 9;
      if (!/FlateDecode/.test(dict) || /\/Subtype\s*\/Image|\/Length1/.test(dict)) continue;
      const st = m.index + m[0].length;
      const L = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      const z = latin(await inflate(d.subarray(st, L ? Math.min(end, st + Number(L[1])) : end)));
      if (!/\bT[jJ]\b/.test(z)) continue;
      page++;
      let x = 0, y = 0, t;
      const tok = /(-?[\d.]+)\s+(-?[\d.]+)\s+Tm\b|\(((?:\\[\s\S]|[^\\)])*)\)/g;
      while ((t = tok.exec(z))) {
        if (t[1] != null) { x = Number(t[1]); y = Number(t[2]); continue; }
        const raw = t[3].replace(/\\([0-7]{1,3}|[\s\S])/g, (_, c) => (/^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8) & 255) : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[c] || (c === '\n' || c === '\r' ? '' : c))));
        items.push({ page, x, y, s: sjis.decode(Uint8Array.from(raw, (ch) => ch.charCodeAt(0))) });
      }
    }
    const groups = new Map();
    for (const it of items) {
      const k = it.page + '|' + Math.round(it.y);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    }
    return [...groups.values()].map((a) => {
      a.sort((p, q) => p.x - q.x);
      let text = '', px = null;
      for (const it of a) {
        if (px != null && it.x - px > 14) text += '  '; // 離れた文字は、別の欄として空白2つで分ける
        text += it.s;
        px = it.x;
      }
      return { page: a[0].page, y: Math.round(a[0].y), x: a[0].x, text };
    }).sort((p, q) => p.page - q.page || p.y - q.y || p.x - q.x);
  }

  // 返す形はカードの CSV と同じ
  const PDFS = [
    {
      // トヨタファイナンスの「カードご利用代金明細書兼請求書」（ENEOS カードなど）。
      // 「今回ご請求金額」の列を使う（値引きがあるので、ご利用金額の合計と請求額が違う）。
      format: 'toyota', label: 'トヨタファイナンス（PDF）',
      test: (lines) => lines.some((l) => norm(l.text).includes('トヨタファイナンス')) && lines.some((l) => norm(l.text).includes('ご請求金額合計')),
      read(lines) {
        let payDate = null, total = null;
        for (const l of lines) {
          const mm = /^(20\d{2})\s+(\d{1,2})\s+(\d{1,2})$/.exec(l.text.trim());
          if (mm) { payDate = ymd(+mm[1], +mm[2], +mm[3]); break; }
        }
        const lab = lines.filter((l) => norm(l.text).includes('ご請求金額合計'));
        for (const a of lab) {
          const v = lines.find((l) => l.page === a.page && Math.abs(l.y - a.y) <= 10 && /^[\d,]+$/.test(l.text.trim()));
          if (v) { total = num(v.text); break; }
        }
        const nameLine = lines.find((l) => /^\S+カード[\s\u3000]/.test(l.text.trim()) && l.text.trim().length <= 30);
        const cardName = nameLine ? show(nameLine.text) : 'トヨタファイナンス';
        // 明細：「YYMMDD（空きは空白）  ご利用金額  回数  今回ご請求金額」の行と、その下の数行（品名・店名）
        const head = /^(\d{2})([\d ]{2})([\d ]{2})((?:\s{2,}[\d,]+)+)\s*$/;
        const starts = [];
        lines.forEach((l, i) => { if (l.x < 60 && head.test(l.text)) starts.push(i); });
        const out = starts.map((i, k) => {
          const l = lines[i];
          const mm = head.exec(l.text);
          const nums = mm[4].trim().split(/\s{2,}/).map(num);
          const times = nums.length >= 3 ? nums[1] : 1;
          const amount = nums[nums.length - 1];
          const stop = k + 1 < starts.length ? starts[k + 1] : lines.length;
          let product = '', store = [], memo = [];
          for (let j = i + 1; j < stop; j++) {
            const o = lines[j];
            if (o.page !== l.page || norm(o.text).includes('合計')) break;
            if (/^[\d,\s]+$/.test(o.text)) continue; // 合計の数だけの行
            for (const tk of o.text.trim().split(/ {2,}/)) { // 欄の区切り（全角の空白は区切りにしない）
              if (!tk || /^[☆◎◇※]/.test(tk) || /回払/.test(tk)) continue;
              const q = /^(.+?)[\s\u3000]+[0-9０-９.．,，]+$/.exec(tk);
              if (q && !product) { product = q[1].trim(); continue; }
              const v = /^(.*?)[\s\u3000]*(値引[0-9０-９,，]+円)$/.exec(tk);
              if (v) { if (v[1]) store.push(v[1]); memo.push(v[2]); } else store.push(tk);
            }
          }
          if (times > 1) memo.push(`分割 ${times}回`);
          return {
            useDate: ymd(2000 + Number(mm[1]), Number(mm[2].trim()), Number(mm[3].trim())),
            text: show([store.join(' '), product].filter(Boolean).join(' ')),
            amount, memo: show(memo.join(' ')),
          };
        });
        return { cardName, bills: [{ payMonth: payDate ? payDate.slice(0, 7) : null, payDate, total, lines: out }] };
      },
    },
  ];

  /** PDF のファイル1つを読む（返す形は parse と同じ） */
  async function parsePdf(name, buf) {
    let lines;
    try { lines = await pdfLines(buf); } catch (e) { return { ok: false, reason: 'PDF の中の文字を読めませんでした' }; }
    if (!lines.length) return { ok: false, reason: 'PDF の中に読める文字がありません' };
    for (const c of PDFS) {
      if (!c.test(lines)) continue;
      return finishCard(c, c.read(lines, name));
    }
    return { ok: false, reason: '知っている形の明細書ではありません（PDF はトヨタファイナンスだけ読めます）' };
  }

  // ───────── 二重取り込みを防ぐ印 ─────────
  /** 銀行の行の印。番号がない形は「日付・金額・摘要・残高」と、同じものが並んだときの順番から作る */
  function bankKeys(rows) {
    const seen = new Map();
    return rows.map((r) => {
      if (r.extId) return r.extId;
      const base = [r.date, r.inAmt, r.outAmt, norm(r.text), r.balance == null ? '' : r.balance].join('|');
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      return base + '|' + n;
    });
  }
  /** カードの明細の印 */
  function cardKeys(bill) {
    const seen = new Map();
    return bill.lines.map((l) => {
      const base = [bill.payMonth || '', l.useDate, norm(l.text), l.amount].join('|');
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      return base + '|' + n;
    });
  }

  return { parse, parsePdf, parseCsv, pdfLines, decode, norm, show, bankKeys, cardKeys, monthFromName };
})();

if (typeof module !== 'undefined') module.exports = BankImport;
