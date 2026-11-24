// Beží na každej stránke, na nesledovaných hneď končí.
// Na sledovaných: hlási čas, po vypršaní ukáže check-in a na YouTube vie schovať feed.
(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  const host = location.hostname;
  if (!settings?.sites.some((d) => host === d || host.endsWith('.' + d))) return;

  const root = document.documentElement;
  let overlay = null;

  // Content script nevie importovať moduly, preto má vlastné krátke preklady.
  const T = {
    sk: {
      expired: 'Čas vypršal.', here: 'Si tu už {u} min.', said: 'Povedal si <b>{p} min</b>.',
      ext: ' Pridal si si už <b>{e}×</b>.', note: 'Hľadal si: „{n}“. Máš to?',
      end: 'Končím', more: 'Ešte 5 min', breathe: 'Nadýchni sa… {s} s',
    },
    en: {
      expired: 'Time’s up.', here: 'You’ve been here {u} min.', said: 'You said <b>{p} min</b>.',
      ext: ' You’ve extended <b>{e}×</b>.', note: 'You were looking for “{n}”. Got it?',
      end: 'I’m done', more: '5 more min', breathe: 'Breathe in… {s} s',
    },
  };
  const lang = settings.lang ?? (/^(sk|cs)/i.test(navigator.language) ? 'sk' : 'en');
  const t = (key, vars = {}) => (T[lang] ?? T.en)[key].replace(/\{(\w+)\}/g, (_, k) => vars[k]);

  if (host.endsWith('youtube.com')) {
    const hide = [
      'ytd-browse[page-subtype="home"] ytd-rich-grid-renderer',
      'ytd-rich-shelf-renderer', 'ytd-reel-shelf-renderer', 'grid-shelf-view-model', 'ytd-shorts',
      '#related', 'ytd-watch-next-secondary-results-renderer',
      '.html5-endscreen', '.ytp-ce-element', '.ytp-fullscreen-grid',
      'ytd-guide-entry-renderer:has(a[title="Shorts"])', 'ytd-mini-guide-entry-renderer:has(a[title="Shorts"])',
      'a[href^="/shorts"]',
    ];
    const style = document.createElement('style');
    style.textContent = hide.map((s) => `html[data-nadych-focus] ${s}`).join(',') + '{display:none!important}';
    root.append(style);
  }

  // resume = karta sa práve vrátila do popredia, čas mimo nej sa nepočíta
  async function beat(resume = false) {
    if (overlay) return;
    let r;
    try {
      r = await chrome.runtime.sendMessage({ type: 'beat', resume });
    } catch {
      return clearInterval(timer); // rozšírenie sa medzitým reloadlo
    }
    root.toggleAttribute('data-nadych-focus', !!r.focus);
    if (r.state === 'expired') checkIn(r);
  }

  beat();
  // Obraz v obraze beží aj zo skrytej karty, preto sa počíta tiež.
  const timer = setInterval(() => (document.visibilityState === 'visible' || document.pictureInPictureElement) && beat(), 15000);
  document.addEventListener('visibilitychange', () => beat(document.visibilityState === 'visible'));

  // Kým je check-in hore, klávesové skratky stránky (napr. K = prehrať) nefungujú.
  addEventListener('keydown', (e) => overlay && e.stopImmediatePropagation(), true);
  // Ani mediálne klávesy či slúchadlá nesmú video pod check-inom rozbehnúť.
  document.addEventListener('play', (e) => overlay && e.target.pause(), true);

  function checkIn(r) {
    const paused = [...document.querySelectorAll('video')].filter((v) => !v.paused);
    paused.forEach((v) => v.pause());
    // Vo fullscreene a v obraze v obraze by check-in nebolo vidieť.
    document.exitFullscreen?.().catch(() => {});
    document.exitPictureInPicture?.().catch(() => {});

    overlay = document.createElement('div');
    const shadow = overlay.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        .back {
          position: fixed; inset: 0; z-index: 2147483647;
          display: grid; place-items: center; padding: 32px;
          background: rgb(12 12 14 / .86);
          -webkit-backdrop-filter: blur(24px); backdrop-filter: blur(24px);
          font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
          color: #f6f4ef; -webkit-font-smoothing: antialiased;
          animation: in .35s ease both;
        }
        @keyframes in { from { opacity: 0 } }
        @media (prefers-reduced-transparency: reduce) { .back { background: #0c0c0e; backdrop-filter: none } }
        .box { width: min(640px, 100%); text-align: center; }
        h1 { margin: 0; font-size: clamp(44px, 7vw, 76px); font-weight: 800; line-height: .98; letter-spacing: -.03em; }
        h1 span { display: block; }
        h1 .hot { color: #ff6b3d; }
        p { margin: 20px 0 0; font-size: 20px; color: #9b9ba5; }
        b { color: #f6f4ef; }
        .row { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; margin-top: 40px; }
        button {
          font: inherit; font-weight: 600; color: inherit; cursor: pointer;
          padding: 13px 24px; border-radius: 999px; border: 1px solid #2e2e36; background: #17171b;
        }
        button:active { transform: scale(.97); }
        button:focus-visible { outline: 2px solid #7be0b0; outline-offset: 3px; }
        button:disabled { cursor: default; color: #9b9ba5; }
        .primary { background: #7be0b0; border-color: #7be0b0; color: #06281a; font-weight: 700; font-size: 19px; padding: 15px 30px; }
      </style>
      <div class="back" role="dialog" aria-modal="true">
        <div class="box">
          <h1><span class="top"></span><span class="hot"></span></h1>
          <p id="said"></p>
          <p id="note" hidden></p>
          <div class="row">
            <button class="primary" id="end"></button>
            <button id="more"></button>
          </div>
        </div>
      </div>`;
    const $ = (sel) => shadow.querySelector(sel);
    $('h1 .top').textContent = t('expired');
    $('h1 .hot').textContent = t('here', { u: r.usedMin });
    $('#end').textContent = t('end');
    $('#more').textContent = t('more');
    $('#said').innerHTML = t('said', { p: r.plannedMin }) + (r.ext ? t('ext', { e: r.ext }) : '');
    if (r.note) {
      $('#note').textContent = t('note', { n: r.note });
      $('#note').hidden = false;
    }

    $('#end').onclick = () => chrome.runtime.sendMessage({ type: 'end' });

    // Pridanie času stojí jeden pomalý nádych.
    $('#more').onclick = () => {
      let left = 10;
      $('#more').disabled = true;
      const tick = async () => {
        $('#more').textContent = t('breathe', { s: left });
        if (left-- > 0) return setTimeout(tick, 1000);
        await chrome.runtime.sendMessage({ type: 'extend' });
        overlay.remove();
        overlay = null;
        paused.forEach((v) => v.play());
      };
      tick();
    };

    root.append(overlay);
    $('#end').focus();
  }
})();
