// PWA: Service Worker の登録と「新しい版があります」の知らせ、ホーム画面への追加の案内
'use strict';

const PWA = (() => {
  const standalone = () =>
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIOS = () =>
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  let waiting = null;
  let installPrompt = null; // Android / PC の Chrome・Edge の「インストール」

  function showUpdate(worker) {
    waiting = worker;
    let bar = document.getElementById('update-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'update-bar';
      bar.className = 'update-bar';
      bar.innerHTML = '<span>新しい版があります</span><button type="button" class="btn primary small">更新する</button>';
      bar.querySelector('button').addEventListener('click', applyUpdate);
      document.body.appendChild(bar);
    }
    bar.hidden = false;
  }

  function applyUpdate() {
    if (!waiting) return;
    // 送信待ちが残っていても、端末に保存してあるので更新して大丈夫
    waiting.postMessage('skipWaiting');
  }

  async function register() {
    if (!('serviceWorker' in navigator)) return;
    // file:// で開いたときは使えない
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
    try {
      const reg = await navigator.serviceWorker.register('sw.js');
      if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w.addEventListener('statechange', () => {
          // 前の版が動いている（＝初めてではない）ときだけ知らせる
          if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(w);
        });
      });
      // 新しい版に切り替わったら読み込み直す
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloaded) return;
        reloaded = true;
        location.reload();
      });
      // 開き直したとき・1時間ごとに新しい版を確かめる
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
      setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
    } catch (e) {
      console.warn('Service Worker を登録できませんでした', e);
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    renderInstall();
  });
  window.addEventListener('appinstalled', () => { installPrompt = null; renderInstall(); });

  /** 設定画面の「ホーム画面に追加」の欄 */
  function renderInstall() {
    const box = document.getElementById('install-info');
    if (!box) return;
    if (standalone()) {
      box.innerHTML = '<p class="muted">ホーム画面のアプリとして開いています。</p>';
    } else if (installPrompt) {
      box.innerHTML = '<p>この端末にアプリとして入れると、ホーム画面やスタートメニューから開けます。</p>' +
        '<button type="button" class="btn primary" id="btn-install">アプリとして入れる</button>';
      document.getElementById('btn-install').addEventListener('click', async () => {
        installPrompt.prompt();
        await installPrompt.userChoice;
        installPrompt = null;
        renderInstall();
      });
    } else if (isIOS()) {
      box.innerHTML = '<p>Safari の下にある <b>共有ボタン（□に↑）</b> を押し、<b>「ホーム画面に追加」</b> を選ぶと、アプリのように開けます。</p>' +
        '<p class="muted">ホーム画面から開いたアプリと、Safari で開いたページは、データの置き場所が別になります。ホーム画面から開く方で同期を設定してください。</p>';
    } else {
      box.innerHTML = '<p class="muted">ブラウザのメニューの「アプリをインストール」「ホーム画面に追加」から、アプリとして入れられます。</p>';
    }
  }

  register();
  renderInstall();
  return { renderInstall, standalone };
})();
