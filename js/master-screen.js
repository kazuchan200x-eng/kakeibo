// 分類設定画面（仕様書 6.2）
// 画面の中では下書き（draft）を直し、「保存」で確定する。保存までは Esc で取り消せる。
'use strict';

const MasterScreen = (() => {
  const $ = (s) => document.querySelector(s);
  const CAT_ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]; // 画面に並べる順（0 は最後）
  const ITEM_SLOTS = 9;
  const MAX_NAME = 20;

  const M = {
    draft: null, // 直している途中の分類設定
    base: '', // 保存済みの内容（変更があるかの判定用）
    pane: 'cat', // 'cat' | 'item'
    cs: 0, // 分類の選択位置（CAT_ORDER の添字）
    is: 0, // 内訳の選択位置（0〜8 = 番号1〜9）
    renaming: null,
    used: new Set(),
  };

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const strip = (m) => { const c = clone(m); delete c.updatedAt; return JSON.stringify(c); };
  const esc = (s) => App.esc(s);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const catAt = (s) => M.draft.categories.find((c) => c.no === CAT_ORDER[s]);
  const curCat = () => catAt(M.cs);
  const itemAt = (c, s) => (c ? c.items.find((i) => i.no === s + 1) : null);
  const curItem = () => itemAt(curCat(), M.is);
  const usedCat = (c) => M.used.has(c.id) || c.items.some((i) => M.used.has(i.id));
  const usedItem = (i) => M.used.has(i.id);
  const isDirty = () => !!M.draft && strip(M.draft) !== M.base;

  // ───────── 開く・閉じる ─────────
  function reset() {
    M.draft = clone(Store.master);
    M.base = strip(Store.master);
    M.renaming = null;
  }

  function open() {
    reset();
    M.used = Store.usedIds();
    render();
    focus();
  }

  function focus() {
    if (!App.isNarrow()) $('#ms-panes').focus();
  }

  /** 画面を離れてよいか。保存していない変更があれば聞く */
  async function confirmLeave() {
    if (!M.draft) return true;
    if (M.renaming) finishRename(true, true);
    if (!isDirty()) { M.draft = null; return true; }
    const v = await App.modal('<p>分類設定に、保存していない変更があります。</p>', [
      { label: '保存して移る', value: 'save' },
      { label: '保存せずに移る', value: 'discard', cls: 'danger' },
      { label: '戻る', value: false },
    ]);
    if (v === 'save') { save(); M.draft = null; return true; }
    if (v === 'discard') { M.draft = null; return true; }
    focus();
    return false;
  }

  // ───────── 描画 ─────────
  function render() {
    if (!M.draft) return;
    const r = M.renaming;

    $('#ms-cat-list').innerHTML = CAT_ORDER.map((no, s) => {
      const c = catAt(s);
      const cls = ['ms-slot'];
      if (s === M.cs) cls.push(M.pane === 'cat' ? 'sel' : 'cur');
      if (!c) cls.push('empty');
      else { cls.push('k-' + c.kind); if (c.hidden) cls.push('is-hidden'); }
      let body;
      if (r && r.kind === 'cat' && r.slot === s) body = renameInput(r);
      else if (c) {
        body = `<span class="nm">${esc(c.name)}</span>`
          + (c.kind === 'income' ? '<span class="tag inc">収入</span>' : '')
          + (c.hidden ? '<span class="tag">非表示</span>' : '')
          + `<span class="cnt">内訳 ${c.items.length}</span>`;
      } else body = '<span class="nm">＋ 空き</span>';
      return `<div class="${cls.join(' ')}" data-pane="cat" data-slot="${s}"><b class="no">${no}</b>${body}</div>`;
    }).join('');

    const c = curCat();
    $('#ms-item-title').textContent = c ? `内訳（${c.no} ${c.name}）` : '内訳';
    // 内訳の欄も、選んでいる分類の区分（収入は青・支出は橙）の色にする
    $('#ms-item-pane').classList.toggle('k-income', !!c && c.kind === 'income');
    $('#ms-item-pane').classList.toggle('k-expense', !!c && c.kind === 'expense');
    if (!c) {
      $('#ms-item-list').innerHTML = '<div class="ms-none">この番号には分類がありません。<br>左で Enter を押すと分類を追加できます。</div>';
    } else {
      $('#ms-item-list').innerHTML = Array.from({ length: ITEM_SLOTS }, (_, s) => {
        const i = itemAt(c, s);
        const cls = ['ms-slot'];
        if (s === M.is && M.pane === 'item') cls.push('sel');
        if (!i) cls.push('empty');
        else if (i.hidden) cls.push('is-hidden');
        let body;
        if (r && r.kind === 'item' && r.slot === s) body = renameInput(r);
        else if (i) {
          body = `<span class="nm">${esc(i.name)}</span>`
            + (i.excluded ? '<span class="tag exc">対象外</span>' : '')
            + (i.hidden ? '<span class="tag">非表示</span>' : '');
        } else body = '<span class="nm">＋ 空き</span>';
        return `<div class="${cls.join(' ')}" data-pane="item" data-slot="${s}"><b class="no">${s + 1}</b>${body}</div>`;
      }).join('');
    }

    $('#ms-cat-pane').classList.toggle('active', M.pane === 'cat');
    $('#ms-item-pane').classList.toggle('active', M.pane === 'item');

    const dirty = isDirty();
    const st = $('#ms-status');
    st.textContent = dirty ? '● 保存していない変更があります' : '✓ 保存済み';
    st.classList.toggle('dirty', dirty);
    $('#ms-save').disabled = !dirty;
    $('#ms-cancel').disabled = !dirty;

    renderDetail();

    if (r) {
      const inp = $('#ms-rename');
      inp.focus();
      inp.select();
      inp.addEventListener('keydown', renameKeydown);
      inp.addEventListener('blur', () => { if (M.renaming) finishRename(true, true); });
    } else {
      const sel = document.querySelector('.ms-slot.sel');
      if (sel) sel.scrollIntoView({ block: 'nearest' });
    }
  }

  function renameInput(r) {
    const what = r.kind === 'cat' ? '分類' : '内訳';
    return `<input class="ms-rename" id="ms-rename" maxlength="${MAX_NAME}" value="${esc(r.obj.name)}" placeholder="${what}の名前" aria-label="${what}の名前" autocomplete="off">`;
  }

  function btn(act, text, key, extra = '') {
    return `<button type="button" class="btn ${extra}" data-act="${act}">${text}${key ? ` <kbd class="pc-only">${key}</kbd>` : ''}</button>`;
  }

  function renderDetail() {
    let h = '';
    if (M.pane === 'cat') {
      const c = curCat(), no = CAT_ORDER[M.cs];
      if (!c) {
        h = `<h3>分類 ${no}（空き）</h3><p class="muted">ここに新しい分類を作れます。</p>
          <div class="ms-btns">${btn('rename', '分類を追加', 'Enter', 'primary')}</div>`;
      } else {
        const used = usedCat(c);
        h = `<h3>分類 ${no}「${esc(c.name)}」</h3>
          <p class="muted">${used ? '明細で使われています。削除はできませんが、非表示にできます。' : 'まだ明細で使われていません。'}</p>
          <div class="ms-btns">
            ${btn('rename', '名前を変える', 'Enter')}
            ${btn('up', '▲ 上へ', 'Alt+↑')}
            ${btn('down', '▼ 下へ', 'Alt+↓')}
            ${btn('hide', used ? (c.hidden ? '表示に戻す' : '非表示にする') : '削除する', 'Delete', 'danger')}
          </div>
          <div class="ms-field"><span>区分</span>
            <div class="seg">
              <button type="button" data-act="kind-income" class="${c.kind === 'income' ? 'on' : ''}">収入</button>
              <button type="button" data-act="kind-expense" class="${c.kind === 'expense' ? 'on' : ''}">支出</button>
            </div><kbd class="pc-only">Space</kbd></div>`;
      }
    } else {
      const c = curCat(), i = curItem();
      if (!c) {
        h = '<h3>内訳</h3><p class="muted">先に分類を作ってください。</p>';
      } else if (!i) {
        h = `<h3>内訳 ${c.no}-${M.is + 1}（空き）</h3><p class="muted">「${esc(c.name)}」に新しい内訳を作れます。</p>
          <div class="ms-btns">${btn('rename', '内訳を追加', 'Enter', 'primary')}</div>`;
      } else {
        const used = usedItem(i);
        h = `<h3>内訳 ${c.no}-${i.no}「${esc(i.name)}」</h3>
          <p class="muted">${used ? '明細で使われています。削除はできませんが、非表示にできます。' : 'まだ明細で使われていません。'}</p>
          <div class="ms-btns">
            ${btn('rename', '名前を変える', 'Enter')}
            ${btn('up', '▲ 上へ', 'Alt+↑')}
            ${btn('down', '▼ 下へ', 'Alt+↓')}
            ${btn('hide', used ? (i.hidden ? '表示に戻す' : '非表示にする') : '削除する', 'Delete', 'danger')}
          </div>
          <label class="ms-field check"><input type="checkbox" data-act="excluded" ${i.excluded ? 'checked' : ''}>
            <span>対象外にする<small>残高には入れて、合計・集計には数えない</small></span><kbd class="pc-only">Space</kbd></label>`;
      }
    }
    h += `<div class="ms-keys pc-only">
      <div><kbd>↑</kbd><kbd>↓</kbd> 選ぶ　<kbd>←</kbd><kbd>→</kbd>/<kbd>Tab</kbd> 分類と内訳を行き来</div>
      <div><kbd>数字</kbd> その番号へ移動　<kbd>Enter</kbd> 名前を変える・追加</div>
      <div><kbd>Alt</kbd>+<kbd>↑</kbd><kbd>↓</kbd> 隣の番号と入れ替え</div>
      <div><kbd>Delete</kbd> 非表示・削除　<kbd>Space</kbd> 区分・対象外の切替</div>
      <div><kbd>Ctrl</kbd>+<kbd>S</kbd> 保存　<kbd>Esc</kbd> 変更を取り消す</div>
    </div>`;
    $('#ms-detail').innerHTML = h;
  }

  // ───────── 操作 ─────────
  function select(pane, slot) {
    M.pane = pane;
    if (pane === 'cat') {
      if (slot !== M.cs) { M.cs = slot; M.is = 0; }
    } else M.is = slot;
    render();
  }

  function moveSel(delta) {
    if (M.pane === 'cat') {
      const s = clamp(M.cs + delta, 0, CAT_ORDER.length - 1);
      if (s !== M.cs) { M.cs = s; M.is = 0; }
    } else M.is = clamp(M.is + delta, 0, ITEM_SLOTS - 1);
    render();
  }

  function setPane(p) {
    if (p === 'item' && !curCat()) { App.toast('この番号には分類がありません'); return; }
    M.pane = p;
    render();
  }

  /** 隣の番号と入れ替える（隣が空きなら、その番号へ移す） */
  function swap(delta) {
    if (M.pane === 'cat') {
      const s2 = M.cs + delta;
      const a = catAt(M.cs), b = catAt(s2);
      if (!a || s2 < 0 || s2 >= CAT_ORDER.length) return;
      a.no = CAT_ORDER[s2];
      if (b) b.no = CAT_ORDER[M.cs];
      M.cs = s2;
    } else {
      const c = curCat();
      const s2 = M.is + delta;
      const a = itemAt(c, M.is), b = itemAt(c, s2);
      if (!a || s2 < 0 || s2 >= ITEM_SLOTS) return;
      a.no = s2 + 1;
      if (b) b.no = M.is + 1;
      M.is = s2;
    }
    render();
  }

  function startRename() {
    if (M.pane === 'cat') {
      let c = curCat(), isNew = false;
      if (!c) {
        c = { id: Store.newId(), no: CAT_ORDER[M.cs], name: '', kind: 'expense', hidden: false, items: [] };
        M.draft.categories.push(c);
        isNew = true;
      }
      M.renaming = { kind: 'cat', slot: M.cs, obj: c, isNew, list: M.draft.categories };
    } else {
      const c = curCat();
      if (!c) return;
      let i = curItem(), isNew = false;
      if (!i) {
        i = { id: Store.newId(), no: M.is + 1, name: '', excluded: false, hidden: false };
        c.items.push(i);
        isNew = true;
      }
      M.renaming = { kind: 'item', slot: M.is, obj: i, isNew, list: c.items };
    }
    render();
  }

  /** 名前の入力を終える。fromBlur のときは、おかしな値なら取り消して閉じる */
  function finishRename(commit, fromBlur = false) {
    const r = M.renaming;
    if (!r) return;
    const inp = $('#ms-rename');
    const name = inp ? inp.value.trim() : '';
    let problem = null;
    if (commit) {
      if (!name) problem = r.isNew ? 'cancel' : '名前を空にはできません';
      else if (r.list.some((x) => x !== r.obj && x.name === name)) problem = `「${name}」はもうあります`;
    }
    if (commit && problem && problem !== 'cancel' && !fromBlur) {
      App.toast(problem);
      inp.select();
      return; // 入力を続けてもらう
    }
    if (problem && problem !== 'cancel') App.toast(problem + '（元の名前に戻しました）');
    M.renaming = null;
    if (commit && !problem) r.obj.name = name;
    else if (r.isNew) r.list.splice(r.list.indexOf(r.obj), 1);
    render();
    if (!fromBlur) focus();
  }

  function renameKeydown(e) {
    e.stopPropagation(); // 画面全体のキー操作に渡さない
    if (e.isComposing) return;
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); finishRename(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finishRename(false); }
  }

  async function hideOrDelete() {
    if (M.pane === 'cat') {
      const c = curCat();
      if (!c) return;
      if (usedCat(c)) {
        c.hidden = !c.hidden;
        App.toast(c.hidden ? '非表示にしました（入力の一覧に出なくなります）' : '表示に戻しました');
      } else {
        const ok = await App.modal(
          `<p>分類「${esc(c.no + ' ' + c.name)}」${c.items.length ? `と、その内訳 ${c.items.length}個` : ''}を削除しますか？</p>
           <p class="muted">まだ明細で使われていないので削除できます。保存する前なら「変更を取り消す」で戻せます。</p>`,
          [{ label: '削除する', value: true, cls: 'danger' }, { label: 'やめる', value: false }]);
        if (ok) M.draft.categories.splice(M.draft.categories.indexOf(c), 1);
      }
    } else {
      const c = curCat(), i = curItem();
      if (!i) return;
      if (usedItem(i)) {
        i.hidden = !i.hidden;
        App.toast(i.hidden ? '非表示にしました（入力の一覧に出なくなります）' : '表示に戻しました');
      } else {
        c.items.splice(c.items.indexOf(i), 1);
        App.toast('削除しました（保存する前なら取り消せます）');
      }
    }
    render();
    focus();
  }

  async function setKind(kind) {
    const c = curCat();
    if (!c || c.kind === kind) return;
    if (usedCat(c)) {
      const ok = await App.modal(
        `<p>分類「${esc(c.name)}」を<b>${kind === 'income' ? '収入' : '支出'}</b>に変えますか？</p>
         <p class="muted">この分類を使った過去の明細も、${kind === 'income' ? '収入' : '支出'}として残高を計算し直します。</p>`,
        [{ label: '変える', value: true }, { label: 'やめる', value: false }]);
      if (!ok) { focus(); return; }
    }
    c.kind = kind;
    render();
    focus();
  }

  function toggleSpace() {
    if (M.pane === 'cat') {
      const c = curCat();
      if (c) setKind(c.kind === 'income' ? 'expense' : 'income');
    } else {
      toggleExcluded();
    }
  }

  function toggleExcluded() {
    const i = curItem();
    if (!i) return;
    i.excluded = !i.excluded;
    if (usedItem(i)) App.toast(i.excluded ? 'この内訳の過去の明細も、集計から外れます（残高には入ります）' : 'この内訳の過去の明細も、集計に入ります');
    render();
  }

  function save() {
    if (M.renaming) finishRename(true, true);
    if (!isDirty()) { App.toast('変更はありません'); return; }
    if (!M.draft.categories.some((c) => !c.hidden)) { App.toast('表示する分類が1つもありません'); return; }
    Store.saveMaster(clone(M.draft));
    M.base = strip(M.draft);
    App.refresh();
    render();
    App.toast('分類設定を保存しました');
  }

  async function discard() {
    if (!isDirty()) return;
    const ok = await App.modal('<p>保存していない変更を取り消して、保存済みの内容に戻しますか？</p>',
      [{ label: '取り消す', value: true, cls: 'danger' }, { label: 'やめる', value: false }]);
    if (ok) { reset(); render(); App.toast('変更を取り消しました'); }
    focus();
  }

  // ───────── キー・クリック ─────────
  function keydown(e) {
    if (M.renaming || !M.draft) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) { e.preventDefault(); swap(k === 'ArrowUp' ? -1 : 1); return; }
    // 右側のボタンにフォーカスがあるときは、Enter・Space をボタンに任せる
    if ((k === 'Enter' || k === ' ') && e.target.closest && e.target.closest('#ms-detail, .ms-head')) return;
    switch (k) {
      case 'ArrowUp': e.preventDefault(); moveSel(-1); break;
      case 'ArrowDown': e.preventDefault(); moveSel(1); break;
      case 'ArrowRight': e.preventDefault(); setPane('item'); break;
      case 'ArrowLeft': e.preventDefault(); setPane('cat'); break;
      case 'Tab': e.preventDefault(); setPane(M.pane === 'cat' ? 'item' : 'cat'); break;
      case 'Enter': e.preventDefault(); startRename(); break;
      case 'Delete': case 'Backspace': e.preventDefault(); hideOrDelete(); break;
      case ' ': e.preventDefault(); toggleSpace(); break;
      case 'Escape': e.preventDefault(); discard(); break;
      default: {
        const n = App.digitOf(e);
        if (n === null || e.ctrlKey || e.altKey || e.metaKey) return;
        e.preventDefault();
        if (M.pane === 'cat') select('cat', CAT_ORDER.indexOf(n));
        else if (n >= 1) select('item', n - 1);
      }
    }
  }

  function bind() {
    const onSlot = (e, dbl) => {
      const el = e.target.closest('.ms-slot');
      if (!el || e.target.id === 'ms-rename') return;
      if (M.renaming) finishRename(true, true);
      if (el.dataset.pane === 'item' && !curCat()) return;
      select(el.dataset.pane, Number(el.dataset.slot));
      if (dbl) startRename();
      else if (App.isNarrow()) $('#ms-detail').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      else focus();
    };
    ['#ms-cat-list', '#ms-item-list'].forEach((s) => {
      $(s).addEventListener('click', (e) => onSlot(e, false));
      $(s).addEventListener('dblclick', (e) => onSlot(e, true));
    });
    $('#ms-detail').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'rename') startRename();
      else if (act === 'up') { swap(-1); focus(); }
      else if (act === 'down') { swap(1); focus(); }
      else if (act === 'hide') hideOrDelete();
      else if (act === 'kind-income') setKind('income');
      else if (act === 'kind-expense') setKind('expense');
      else if (act === 'excluded') { e.preventDefault(); toggleExcluded(); focus(); }
    });
    $('#ms-save').addEventListener('click', () => { save(); focus(); });
    $('#ms-cancel').addEventListener('click', discard);
  }

  bind();

  return { open, keydown, confirmLeave, isDirty };
})();
