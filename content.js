// Beží na každej stránke, na nesledovaných hneď končí.
// Na sledovaných: hlási čas, po vypršaní ukáže check-in a na YouTube vie schovať feed.
(async () => {
  if (globalThis.breather) return; // background ho môže vložiť znova, beží len raz
  globalThis.breather = true;
  let { settings } = await chrome.storage.local.get('settings');
  const host = location.hostname;
  if (!settings?.sites.some((d) => host === d || host.endsWith('.' + d))) return;
  chrome.runtime.onMessage.addListener((m, _, reply) => {
    if (m.type === 'ping') reply(true);
    // Dopozerať: po 30 s dychu v karte brány (background už nastavil finishTab) pustíme video bez limitu.
    if (m.type === 'breathed') {
      activateFinish();
      reply(true);
    }
  });

  const root = document.documentElement;
  let overlay = null;
  // Po reloade rozšírenia ostane v karte starý, odpojený skript. Jeho check-in a odpočet by viseli
  // pod novými (check-in by sa po „Dopozerať“ vracal), preto ich nový skript hneď zmaže.
  document.querySelectorAll('[data-breather-checkin], [data-breather-left], [data-nadych-checkin], [data-nadych-left]').forEach((el) => el.remove());

  // Content script nevie importovať moduly, preto má vlastné krátke preklady.
  const T = {
    sk: {
      expired: 'Čas vypršal.', here: 'Si tu už {u} min.', said: 'Povedal si <b>{p} min</b>.',
      ext: ' Predlžoval si <b>{e}×</b>.', note: 'Hľadal si: „{n}“. Máš to?',
      end: 'Končím', more: 'Pokračovať', end_rather: 'Radšej končím',
      rather: 'Radšej: {a}', today: 'Dnes už {t} min na týchto stránkach.',
      promise: 'Sľub {p} min. Realita {u} min.', breathe: 'Nadýchni sa. Pomaly vydýchni.',
      how_long: 'Na koľko?', next_wait: 'Ďalšie predĺženie: {s} s čakania.', min: 'min',
      capped: 'Dnešný strop je minutý.', capped_here: '{t} z {c} min.',
      capped_said: 'Ďalej už len po konkrétnu vec. Zajtra je strop o kúsok nižšie.',
      finish: 'Dopozerať a zavrieť', finish_min: 'Dopozerať ({m} min) a zavrieť',
    },
    en: {
      expired: 'Time’s up.', here: 'You’ve been here {u} min.', said: 'You said <b>{p} min</b>.',
      ext: ' You’ve extended <b>{e}×</b>.', note: 'You were looking for “{n}”. Got it?',
      end: 'I’m done', more: 'Keep going', end_rather: 'Actually, I’m done',
      rather: 'Instead: {a}', today: '{t} min on these sites today.',
      promise: 'Promised {p} min. Reality {u} min.', breathe: 'Breathe in. Slowly out.',
      how_long: 'How long?', next_wait: 'Next extension: {s} s wait.', min: 'min',
      capped: 'Daily cap reached.', capped_here: '{t} of {c} min.',
      capped_said: 'From here, only for one specific thing. Tomorrow’s cap is a bit lower.',
      finish: 'Finish video, then close', finish_min: 'Finish video ({m} min), then close',
    },
    cs: {
      expired: 'Čas vypršel.', here: 'Jsi tu už {u} min.', said: 'Řekl jsi <b>{p} min</b>.',
      ext: ' Prodlužoval jsi <b>{e}×</b>.', note: 'Hledal jsi: „{n}“. Máš to?',
      end: 'Končím', more: 'Pokračovat', end_rather: 'Radši končím',
      rather: 'Radši: {a}', today: 'Dnes už {t} min na těchto stránkách.',
      promise: 'Slib {p} min. Realita {u} min.', breathe: 'Nadechni se. Pomalu vydechni.',
      how_long: 'Na jak dlouho?', next_wait: 'Další prodloužení: {s} s čekání.', min: 'min',
      capped: 'Denní strop je vyčerpaný.', capped_here: '{t} z {c} min.',
      capped_said: 'Dál už jen pro konkrétní věc. Zítra je strop o kousek níž.',
      finish: 'Dokoukat a zavřít', finish_min: 'Dokoukat ({m} min) a zavřít',
    },
    de: {
      expired: 'Zeit ist um.', here: 'Du bist schon {u} min hier.', said: 'Du hast <b>{p} min</b> gesagt.',
      ext: ' Verlängert hast du <b>{e}×</b>.', note: 'Du hast „{n}“ gesucht. Gefunden?',
      end: 'Ich hör auf', more: 'Weitermachen', end_rather: 'Doch aufhören',
      rather: 'Lieber: {a}', today: 'Heute schon {t} min auf diesen Seiten.',
      promise: 'Versprochen {p} min. Realität {u} min.', breathe: 'Einatmen. Langsam ausatmen.',
      how_long: 'Wie lange?', next_wait: 'Nächste Verlängerung: {s} s warten.', min: 'min',
      capped: 'Tageslimit erreicht.', capped_here: '{t} von {c} min.',
      capped_said: 'Ab jetzt nur noch für eine bestimmte Sache. Morgen ist das Limit etwas niedriger.',
      finish: 'Zu Ende schauen, dann schließen', finish_min: 'Zu Ende schauen ({m} min), dann schließen',
    },
  };
  const lang = settings.lang ?? (Object.keys(T).find((l) => navigator.language.toLowerCase().startsWith(l)) ?? 'en');
  const t = (key, vars = {}) => (T[lang] ?? T.en)[key].replace(/\{(\w+)\}/g, (_, k) => vars[k]);

  let autoplayTimer;
  if (host.endsWith('youtube.com')) {
    // Shorts vždy preč. Feed a odporúčania len v režime bez feedu (podľa dôvodu).
    const shorts = [
      'ytd-rich-shelf-renderer', 'ytd-reel-shelf-renderer', 'grid-shelf-view-model', 'ytd-shorts',
      'ytd-rich-item-renderer:has(a[href^="/shorts"])', 'ytd-video-renderer:has(a[href^="/shorts"])',
      'ytd-guide-entry-renderer:has(a[title="Shorts"])', 'ytd-mini-guide-entry-renderer:has(a[title="Shorts"])',
      'a[href^="/shorts"]',
    ];
    const feed = [
      'ytd-browse[page-subtype="home"] ytd-rich-grid-renderer',
      '#related', 'ytd-watch-next-secondary-results-renderer',
      '.html5-endscreen', '.ytp-ce-element', '.ytp-fullscreen-grid',
    ];
    const style = document.createElement('style');
    style.textContent = [...shorts, ...feed.map((s) => `html[data-breather-focus] ${s}`)].join(',') + '{display:none!important}';
    root.append(style);

    // Odkaz na Short sa otvorí ako obyčajné video, bez nekonečného scrollu.
    const unshort = () => {
      const id = location.pathname.match(/^\/shorts\/([\w-]+)/)?.[1];
      if (id) location.replace('/watch?v=' + id);
    };
    unshort();
    document.addEventListener('yt-navigate-finish', unshort);

    // Automatické prehrávanie ďalšieho videa vždy vypnuté.
    const noAutoplay = () => document.querySelector('.ytp-autonav-toggle-button[aria-checked="true"]')?.click();
    autoplayTimer = setInterval(noAutoplay, 2000); // prepínač sa objaví až s prehrávačom
  }

  // Čas beží, kým je karta vpredu, v obraze v obraze alebo kým v nej niečo hrá (aj na pozadí).
  const active = () => document.visibilityState === 'visible' || !!document.pictureInPictureElement
    || [...document.querySelectorAll('video, audio')].some((m) => !m.paused);
  let lastSent = 0;
  let exact;
  let beatSeq = 0;

  // Dopozerať a zavrieť: limit pre toto jedno video neplatí, po jeho konci sa karta zavrie.
  // Prechod na iné video (alebo inú stránku) v tejto karte ju zavrie tiež.
  const videoArea = (v) => {
    const r = v.getBoundingClientRect();
    return r.width * r.height;
  };
  const mainVideo = () => {
    const all = [...document.querySelectorAll('video')];
    if (!all.length) return null;
    // Na YouTube môže byť v DOM viac video.html5-main-video naraz (skrytý #c4-player, #inline-preview-player, #movie_player).
    const visible = (v) => videoArea(v) > 0 || document.pictureInPictureElement === v;
    const loaded = (v) => v.readyState > 0 || !!v.currentSrc || !!v.src;
    const movie = document.querySelector('#movie_player video.html5-main-video');
    if (movie && visible(movie) && loaded(movie)) return movie;
    const pool = all.filter((v) => visible(v) && loaded(v));
    const list = pool.length ? pool : all.filter(loaded);
    if (!list.length) return movie ?? all[0];
    const score = (v) => (v.paused ? 0 : 1e12) + videoArea(v) * 1e4 + (Number.isFinite(v.duration) ? v.duration : 0);
    return list.sort((a, b) => score(b) - score(a))[0];
  };
  const videoKey = () => new URLSearchParams(location.search).get('v') ?? location.pathname;
  const videoLeftS = (v) => (v.duration - v.currentTime) / (v.playbackRate || 1);
  // Reklama hrá v tom istom <video>; sledujeme triedy na príslušnom prehrávači.
  const adShowing = (v = mainVideo()) => {
    const player = v?.closest?.('.html5-video-player');
    return player
      ? player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')
      : !!document.querySelector('.ad-showing, .ad-interrupting');
  };
  const canFinish = (v) => !!(v && (adShowing(v) || (Number.isFinite(v.duration) && !v.ended && videoLeftS(v) > 2)));
  let finishing = null; // kľúč dopozeraného videa
  const finishNow = () => {
    finishing = null;
    chrome.runtime.sendMessage({ type: 'end', fromFinish: true }).catch(() => {});
  };
  document.addEventListener('ended', (e) => {
    if (!finishing) return;
    const v = mainVideo();
    if (e.target !== v || adShowing(v)) return;
    // Pri prechode z YouTube reklamy na video môže krátko prísť ended bez ended-mode; overíme po chvíli.
    const player = v.closest?.('.html5-video-player');
    if (player && !player.classList.contains('ended-mode')) {
      setTimeout(() => finishing && v.ended && !adShowing(v) && finishNow(), 500);
      return;
    }
    finishNow();
  }, true);

  // Zostávajúci čas v rohu. Medzi tiknutiami sa odpočítava lokálne, klikať cezeň sa dá.
  const pill = document.createElement('div');
  pill.setAttribute('data-breather-left', '');
  const pillShadow = pill.attachShadow({ mode: 'closed' });
  pillShadow.innerHTML = `<style>
      div { position: fixed; left: 16px; bottom: 16px; z-index: 2147483646; pointer-events: none;
        padding: 6px 12px; border-radius: 999px; background: rgb(12 12 14 / .82); color: #7be0b0;
        -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
        font: 700 14px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; font-variant-numeric: tabular-nums; }
      .low { color: #ff6b3d; }
    </style><div></div>`;
  const pillText = pillShadow.querySelector('div');
  let deadline = 0;
  const paint = () => {
    const v = finishing && mainVideo(); // pri dopozeraní ukazuje, koľko zostáva z videa
    const s = Math.max(0, Math.ceil(v ? videoLeftS(v) : (deadline - Date.now()) / 1000) || 0);
    pillText.textContent = `${v ? '▶ ' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    pillText.classList.toggle('low', !v && s < 60);
  };
  // Odpojený starý skript sa vypne a upratá po sebe: inak by jeho strážca pod check-inom
  // zastavoval video. Uvoľní aj značku, aby background vložil do karty nový skript.
  const orphaned = () => !chrome.runtime?.id;
  function teardown() {
    clearInterval(timer);
    clearInterval(clock);
    clearInterval(autoplayTimer);
    clearTimeout(exact);
    finishing = null;
    overlay?.remove();
    overlay = null;
    pill.remove();
    globalThis.breather = false;
  }
  const clock = setInterval(() => {
    if (orphaned()) return teardown();
    if (finishing && videoKey() !== finishing) return finishNow();
    if (overlay?.updateFinish) overlay.updateFinish();
    if ((deadline || finishing) && active()) paint();
  }, 1000);
  // Vo fullscreene je vidieť len fullscreen prvok, tak odpočet ide s ním.
  document.addEventListener('fullscreenchange', () => pill.isConnected && (document.fullscreenElement ?? root).append(pill));

  // Pri odchode zo stránky sa karta „skryje“: to tiknutie nesmie hodiť bránu do novej stránky.
  let leaving = false;
  addEventListener('pagehide', () => { leaving = true; });
  addEventListener('pageshow', () => { leaving = false; });

  async function beat(resume = false) {
    if (leaving) return;
    const seq = ++beatSeq;
    let r;
    try {
      // Kým visí check-in, len sa pýtame na stav: čas sa nepočíta, ale predĺženie z inej karty ho zavrie.
      r = await chrome.runtime.sendMessage({ type: overlay ? 'peek' : 'beat', resume, busy: !!overlay?.busy });
    } catch {
      return orphaned() ? teardown() : undefined; // prechodná chyba SW nezabije časovač, reload áno
    }
    if (!r || seq !== beatSeq) return; // medzitým prebehla novšia akcia (napr. finish/extend)
    lastSent = Date.now();
    root.toggleAttribute('data-breather-focus', !!r.focus);
    clearTimeout(exact);
    finishing = r.state === 'finish' ? finishing ?? videoKey() : null;
    if (r.state === 'finish') {
      if (overlay) {
        closeOverlay(true); // karta dopozerá: check-in v nej nemá čo visieť
        mainVideo()?.play().catch(() => {});
      }
      paint();
      if (!pill.isConnected) (document.fullscreenElement ?? root).append(pill);
    }
    if (r.state === 'ok' || r.state === 'expired') {
      deadline = Date.now() + Math.max(0, r.leftMs);
      paint();
      if (!pill.isConnected) (document.fullscreenElement ?? root).append(pill);
    }
    if (r.state === 'ok') {
      if (overlay && !overlay.busy) closeOverlay(false);
      // presne na konci limitu, nie až pri ďalšom 15 s tiknutí
      if (r.leftMs < 15000) exact = setTimeout(() => active() && beat(), Math.max(0, r.leftMs) + 250);
    }
    if (r.state === 'expired' && !overlay) checkIn(r);
  }

  beat();
  const timer = setInterval(() => active() && beat(), 15000);
  // Návrat do karty po dlhšej dobe bez tiknutia: čas mimo nej sa nepočíta.
  document.addEventListener('visibilitychange', () => {
    beat(document.visibilityState === 'visible' && Date.now() - lastSent > 15000);
  });

  // Kým je check-in hore, klávesové skratky stránky (napr. K = prehrať) nefungujú, naše tlačidlá áno.
  addEventListener('keydown', (e) => overlay && !e.composedPath().includes(overlay) && e.stopImmediatePropagation(), true);
  // Ani mediálne klávesy či slúchadlá nesmú video pod check-inom rozbehnúť.
  document.addEventListener('play', (e) => overlay && e.target.pause(), true);

  function closeOverlay(resumeVideo) {
    const o = overlay;
    if (!o) return;
    overlay = null; // až potom play, inak by ho strážca vyššie hneď zastavil
    o.remove();
    if (resumeVideo) o.paused.forEach((v) => v.play().catch(() => {}));
  }

  function activateFinish() {
    beatSeq++;
    finishing = videoKey();
    closeOverlay(true);
    paint();
    if (!pill.isConnected) (document.fullscreenElement ?? root).append(pill);
    mainVideo()?.play().catch(() => {});
    beat();
  }

  async function checkIn(r) {
    const el = document.createElement('div');
    overlay = el;
    el.setAttribute('data-breather-checkin', '');
    el.paused = [...document.querySelectorAll('video, audio')].filter((v) => !v.paused);
    el.paused.forEach((v) => v.pause());
    // Vo fullscreene a v obraze v obraze by check-in nebolo vidieť.
    document.exitFullscreen?.().catch(() => {});
    document.exitPictureInPicture?.().catch(() => {});

    ({ settings } = await chrome.storage.local.get('settings'));
    if (overlay !== el) return; // medzitým zavreté inou kartou alebo teardownom
    const reason = settings.reasons.find((x) => x.id === r.reasonId);
    const alts = (reason?.alts ?? []).filter((a) => a.label);

    const shadow = el.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        .back {
          position: fixed; inset: 0; z-index: 2147483647;
          display: grid; place-items: center; padding: 32px;
          /* svetlý/tmavý podľa nastavenia, 'auto' podľa prehliadača */
          color-scheme: ${{ light: 'light', dark: 'dark' }[settings.theme] ?? 'light dark'};
          --bg: light-dark(#f4f2ec, #0c0c0e); --surface: light-dark(#ffffff, #17171b); --line: light-dark(#d6d3ca, #2e2e36);
          --text: light-dark(#111114, #f6f4ef); --muted: light-dark(#5c5c66, #9b9ba5);
          --hot: light-dark(#cc4310, #ff6b3d); --calm-text: light-dark(#13804f, #7be0b0);
          background: color-mix(in srgb, var(--bg) 86%, transparent);
          -webkit-backdrop-filter: blur(24px); backdrop-filter: blur(24px);
          font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
          color: var(--text); -webkit-font-smoothing: antialiased;
          animation: in .35s ease both;
        }
        @keyframes in { from { opacity: 0 } }
        @media (prefers-reduced-motion: reduce) { .back { animation: none } }
        @media (prefers-reduced-transparency: reduce) { .back { background: var(--bg); backdrop-filter: none } }
        .box { width: min(640px, 100%); text-align: center; }
        [hidden] { display: none !important; }
        h1 { margin: 0; font-size: clamp(44px, 7vw, 76px); font-weight: 800; line-height: .98; letter-spacing: -.03em; }
        h1 span { display: block; }
        .hot { color: var(--hot); }
        p { margin: 20px 0 0; font-size: 20px; color: var(--muted); }
        b { color: var(--text); }
        .count { font-size: clamp(110px, 18vw, 180px); font-weight: 800; line-height: 1; letter-spacing: -.04em; color: var(--calm-text); font-variant-numeric: tabular-nums; }
        .count small { font-size: .3em; letter-spacing: 0; margin-left: .1em; }
        #line { min-height: 2lh; font-size: 22px; color: var(--text); }
        .row { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; margin-top: 40px; }
        .row + .row { margin-top: 16px; }
        button {
          font: inherit; font-weight: 600; color: inherit; cursor: pointer;
          padding: 13px 24px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface);
        }
        button:active { transform: scale(.97); }
        button:focus-visible { outline: 2px solid #7be0b0; outline-offset: 3px; }
        .primary { background: #7be0b0; border-color: #7be0b0; color: #06281a; font-weight: 700; font-size: 19px; padding: 15px 30px; }
        .alt { border-color: #7be0b0; color: var(--calm-text); }
        .min { min-width: 76px; padding: 10px 16px; color: var(--muted); font-size: 15px; }
        .min b { display: block; font-size: 24px; line-height: 1.1; }
      </style>
      <div class="back" role="dialog" aria-modal="true">
        <div class="box">
          <section id="ask">
            <h1><span id="top"></span><span class="hot" id="here"></span></h1>
            <p id="said"></p>
            <p id="note" hidden></p>
          </section>
          <section id="wait" hidden>
            <div class="count" aria-live="off"><span id="count"></span><small>s</small></div>
            <p id="line" aria-live="polite"></p>
            <div class="row" id="alts"></div>
          </section>
          <section id="pick" hidden>
            <h1 id="how"></h1>
            <p id="next"></p>
            <div class="row" id="mins"></div>
          </section>
          <div class="row">
            <button class="primary" id="end"></button>
            <button id="finish" hidden></button>
            <button id="more"></button>
          </div>
        </div>
      </div>`;
    const $ = (sel) => shadow.getElementById(sel);
    const show = (id) => ['ask', 'wait', 'pick'].forEach((s) => { $(s).hidden = s !== id; });

    $('top').textContent = t(r.capped ? 'capped' : 'expired');
    $('here').textContent = r.capped ? t('capped_here', { t: r.todayMin, c: r.capMin }) : t('here', { u: r.usedMin });
    $('said').innerHTML = r.capped ? t('capped_said') : t('said', { p: r.plannedMin }) + (r.ext ? t('ext', { e: r.ext }) : '');
    if (r.note) {
      $('note').textContent = t('note', { n: r.note });
      $('note').hidden = false;
    }
    $('end').textContent = t('end');
    $('more').textContent = t('more');
    $('more').hidden = !!r.capped; // po strope sa nepredlžuje

    // Dopozerať ide vždy (aj po strope), len pri videu s koncom (nie live).
    // Aktualizujeme priebežne, ak sa video práve načítavalo alebo bežala reklama.
    const finishBtn = $('finish');
    let finishPending = false;
    const updateFinish = () => {
      const v = mainVideo();
      if (!canFinish(v)) {
        finishBtn.hidden = true;
        return;
      }
      finishBtn.hidden = false;
      finishBtn.textContent = adShowing(v) ? t('finish') : t('finish_min', { m: Math.max(1, Math.ceil(videoLeftS(v) / 60)) });
    };
    updateFinish();
    el.updateFinish = updateFinish;
    finishBtn.onclick = async () => {
      if (finishPending) return;
      finishPending = true;
      let res;
      try {
        res = await chrome.runtime.sendMessage({ type: 'breathe' });
      } catch {
        finishPending = false;
        return orphaned() ? teardown() : undefined;
      }
      finishPending = false;
      if (res?.state === 'ok') {
        beatSeq++;
        closeOverlay(true);
        beat();
      } else if (res?.state === 'gate') {
        closeOverlay(false);
      }
    };

    // Koniec: alternatíva s odkazom otvorí odkaz v tejto karte, inak sa karta zavrie.
    const end = (go) => chrome.runtime.sendMessage({ type: 'end', go }).catch(() => {});
    $('end').onclick = () => end();
    for (const a of alts) {
      const b = document.createElement('button');
      b.className = 'alt';
      b.textContent = t('rather', { a: a.label });
      b.onclick = () => end(a.url);
      $('alts').append(b);
    }

    // Pokračovanie: najprv čakanie (podľa dôvodu, s každým predĺžením dlhšie), potom nový čas.
    $('more').onclick = () => {
      el.busy = true;
      $('more').hidden = true;
      $('end').textContent = t('end_rather');
      show('wait');
      const lines = [
        t('breathe'),
        ...(settings.why ? [`„${settings.why}“`] : []),
        ...alts.map((a) => t('rather', { a: a.label })),
        t('promise', { p: r.plannedMin, u: r.usedMin }),
        ...(r.todayMin ? [t('today', { t: r.todayMin })] : []),
      ];
      let left = r.waitS;
      let n = 0;
      const tick = () => {
        if (overlay !== el) return;
        $('count').textContent = left;
        if (n % 5 === 0) $('line').textContent = lines[(n / 5) % lines.length];
        if (left <= 0) return pick();
        // Odpočet beží, len keď je táto karta aj jej okno vo fokuse (viditeľné okno na druhom monitore nestačí).
        if (document.hasFocus()) { left--; n++; }
        setTimeout(tick, 1000);
      };
      tick();
    };

    function pick() {
      show('pick');
      $('how').textContent = t('how_long');
      $('next').textContent = t('next_wait', { s: r.nextWaitS });
      $('end').textContent = t('end');
      let extending = false;
      for (const m of settings.budgets) {
        const b = document.createElement('button');
        b.className = 'min';
        b.innerHTML = `<b>${m}</b>${t('min')}`;
        b.onclick = async () => {
          if (extending) return;
          extending = true;
          let res;
          try {
            res = await chrome.runtime.sendMessage({ type: 'extend', min: m });
          } catch {
            extending = false;
            return orphaned() ? teardown() : undefined;
          }
          if (res?.state === 'ok') {
            beatSeq++;
            closeOverlay(true);
            beat();
          } else {
            extending = false;
            if (res?.state === 'gate') closeOverlay(false);
          }
        };
        $('mins').append(b);
      }
      $('end').focus();
    }

    root.append(el);
    $('end').focus();
  }
})();
