// 口座・カードの初期設定と、最初から入れておく自動分類のルール（追加仕様書 2章・6.1、分類の読み替え表）
// id は変えないこと（家族の端末で同じ id を使うので、二重にならない）。名前などは口座の設定で変えられる。
'use strict';

/** 取り込みの形式（bank-import.js の format） */
const BANK_FORMATS = {
  mufg: '三菱UFJ銀行（CSV）',
  mizuho: 'みずほ銀行（CSV）',
  jibun: 'auじぶん銀行（CSV）',
  yucho: 'ゆうちょ銀行（CSV）',
  vpass: '三井住友カード Vpass（CSV）',
  rakuten: '楽天カード e-NAVI（CSV）',
  aeon: 'イオンカード（CSV）',
  jwest: 'J-WEST カード（CSV）',
  nicos: 'JAL カード 三菱UFJニコス（CSV）',
  paypay: 'PayPayカード（CSV）',
  aupay: 'au PAY カード（CSV）',
  uc: 'UCカード（CSV）',
  jcb: 'JCB カード MyJCB（CSV）',
  jaccs: 'ジャックス（CSV）',
  toyota: 'トヨタファイナンス（PDF）',
  manual: '手入力だけ',
};

const DEFAULT_BANK_CONF = (() => {
  // [id, 種類, 名前, 持ち主, 形式, 見分ける印（ファイル名・カード名に含む文字）, 引き落とし口座, 銀行の摘要に出る文字]
  const A = [
    ['a-wa-ufj', 'bank', 'UFJ（和）', '和', 'mufg', '', '', ''],
    ['a-wa-mizuho', 'bank', 'みずほ', '和', 'mizuho', '', '', ''],
    ['a-wa-jibun', 'bank', 'じぶん銀行', '和', 'jibun', '', '', ''],
    ['a-wa-yucho', 'bank', 'ゆうちょ', '和', 'yucho', '', '', ''],
    ['a-sa-ufj-osaka', 'bank', 'UFJ①（智）', '智', 'mufg', '', '', ''],
    ['a-sa-ufj-hirakata', 'bank', 'UFJ②（智）', '智', 'mufg', '', '', ''],
    ['c-wa-amazon', 'card', 'Amazonマスター', '和', 'vpass', 'AMAZON', 'a-wa-ufj', 'ミツイスミトモカ'],
    ['c-wa-gp', 'card', 'ゴールドポイント', '和', 'vpass', 'ゴールドポイント', 'a-wa-ufj', 'GPマ'],
    ['c-wa-rakuten', 'card', '楽天カード', '和', 'rakuten', '', 'a-wa-ufj', 'ラクテンカ'],
    ['c-wa-aeon', 'card', 'イオン', '和', 'aeon', '', 'a-wa-ufj', 'イオンフイナンシヤル'],
    ['c-wa-jwest', 'card', 'J-WEST', '和', 'jwest', '', 'a-wa-ufj', 'J-WEST'],
    ['c-wa-eneos', 'card', 'ENEOS（トヨタファイナンス）', '和', 'toyota', '', 'a-wa-ufj', 'トヨタフアイナンス'],
    ['c-wa-jal', 'card', 'JAL（三菱UFJニコス）', '和', 'nicos', '', 'a-wa-ufj', 'ミツビシUFJニコス'],
    ['c-wa-paypay', 'card', 'PayPayカード', '和', 'paypay', '', 'a-wa-ufj', 'PAYPAYカ'],
    ['c-wa-uc', 'card', 'ヤマダLABI（UC）', '和', 'uc', '', 'a-wa-mizuho', 'UC'],
    ['c-wa-aupay', 'card', 'au PAY カード', '和', 'aupay', '', 'a-wa-jibun', 'AUPAYカ'],
    ['c-sa-jcb', 'card', 'JCB', '智', 'jcb', '', 'a-sa-ufj-osaka', 'JCBカ'],
    ['c-sa-jwest', 'card', 'J-WEST（智）', '智', 'jwest', '', 'a-sa-ufj-osaka', 'J-WEST'],
    ['c-sa-jaccs', 'card', 'ジャックス', '智', 'jaccs', '', 'a-sa-ufj-osaka', 'ジヤツクス'],
  ];
  const accounts = A.map(([id, kind, name, owner, format, matchHint, payFrom, bankKeyword], i) => ({
    id, kind, name, owner, format, matchHint, payFrom, bankKeyword,
    order: i + 1, openingBalance: null, openingDate: '', hidden: false,
    // この月の支払い分から取り込む（'' は制限なし）。2026年の智のカードは Zaim から財布に取り込み済みなので 2027年1月から（追加仕様書 4.3）
    startMonth: id.startsWith('c-sa-') ? '2027-01' : '',
  }));

  // [摘要に含む文字, 分類, 内訳, 入金/出金（'' はどちらでも）, 持ち主（'' は2人とも）, この日まで]
  // 文字は BankImport.norm した形（全角英数→半角、ー→-、空白なし）で書く
  // このファイルは公開されるので、名前・住所・勤め先などが分かる決まりは書かない（口座の画面で分類を付けると覚える）
  const R = [
    ['アフラツクAPS', 'c8', 'c8-9', 'out', '', ''],
    ['アフラツク', 'c1', 'c1-3', 'in', '', ''],
    ['コクミンコウセイネンキン', 'c1', 'c1-2', 'in', '', ''],
    ['利息', 'c1', 'c1-3', '', '', ''],
    ['利子', 'c1', 'c1-3', '', '', ''],
    ['マトメテキンリユウグウ', 'c1', 'c1-3', 'in', '', ''],
    ['RTKペイペイ', 'c0', 'c0-2', 'out', '', ''],
    ['ラクテンシヨウケン', 'c0', 'c0-2', '', '', ''],
    ['ノムラシヨウケン', 'c0', 'c0-2', '', '', ''],
    ['セブンギンコウATM', 'c0', 'c0-2', 'out', '', ''],
    ['手数料', 'c0', 'c0-1', 'out', '', ''],
    // 2026年の智のカードの引き落としは対象外（中身は Zaim から財布に取り込み済み。追加仕様書 4.3）
    ['JCBカ', 'c0', 'c0-2', 'out', '智', '2026-12-31'],
    ['J-WEST', 'c0', 'c0-2', 'out', '智', '2026-12-31'],
    ['ジヤツクス', 'c0', 'c0-2', 'out', '智', '2026-12-31'],
    // ガソリンスタンドの明細（トヨタファイナンスの PDF は品名が付く）
    ['レギユラ-', 'c6', 'c6-2', '', '', ''],
    ['レギュラ-', 'c6', 'c6-2', '', '', ''],
    ['ハイオク', 'c6', 'c6-2', '', '', ''],
    ['軽油', 'c6', 'c6-2', '', '', ''],
    ['センシヤ', 'c6', 'c6-6', '', '', ''],
    ['センシャ', 'c6', 'c6-6', '', '', ''],
  ];
  const rules = R.map(([text, categoryId, itemId, dir, owner, until], i) => ({
    id: 'r-default-' + (i + 1), type: 'contains', text, categoryId, itemId, dir, owner, until, account: '',
  }));
  // ATM で引き出したとき（摘要が「カード」だけ）は対象外
  rules.push({ id: 'r-default-atm', type: 'exact', text: 'カ-ド', categoryId: 'c0', itemId: 'c0-2', dir: 'out', owner: '', until: '', account: '' });

  return { version: 1, accounts, rules, memos: {}, updatedAt: null };
})();
