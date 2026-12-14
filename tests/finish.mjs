// Cielené E2E testy pre Food pass + Dopozerať a zavrieť (Finish video) v headless Chrome.
// Spustenie: node tests/finish.mjs "$PWD"
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TMP = mkdtempSync(join(tmpdir(), 'breather-finish-'));
const VIDEO_PATH = join(TMP, 'v.mp4');
execFileSync('ffmpeg', [
  '-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=12',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', VIDEO_PATH,
], { stdio: 'ignore' });
const VIDEO_BYTES = readFileSync(VIDEO_PATH);

const HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Test YT</title></head><body>
  <!-- Skrytý starší video.html5-main-video ako #c4-player z kanála -->
  <div id="c4-player" class="html5-video-player" style="display:none">
    <video class="video-stream html5-main-video"></video>
  </div>
  <!-- Hlavný prehrávač ako #movie_player na /watch -->
  <div id="movie_player" class="html5-video-player">
    <video class="video-stream html5-main-video" width="640" height="360" muted playsinline src="/v.mp4"></video>
  </div>
</body></html>`;

const DELAYED_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Delayed Video</title></head><body>
  <div id="movie_player" class="html5-video-player">
    <video class="video-stream html5-main-video" width="640" height="360" muted playsinline></video>
  </div>
</body></html>`;

const server = createServer((req, res) => {
  if (req.url.startsWith('/v.mp4')) {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': VIDEO_BYTES.length, 'Accept-Ranges': 'bytes' });
    res.end(VIDEO_BYTES);
    return;
  }
  if (req.url.startsWith('/delayed')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(DELAYED_HTML);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(HTML);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const BASE = `http://localhost:${port}`;

const EXT = mkdtempSync(join(tmpdir(), 'breather-ext-'));
cpSync(process.argv[2] ?? process.cwd(), EXT, { recursive: true, filter: (src) => !/\/(\.git|\.claude|tests|node_modules)(\/|$)/.test(src) });
const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['*://localhost/*', '*://*.localhost/*'];
writeFileSync(join(EXT, 'manifest.json'), JSON.stringify(manifest));

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio',
  '--window-size=1280,800', '--no-default-browser-check',
  '--user-data-dir=' + mkdtempSync(join(tmpdir(), 'breather-e2e-')), 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

let seq = 0, buf = '';
const pending = new Map();
chrome.stdio[4].on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\0')) >= 0) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    const p = pending.get(msg.id);
    if (p) { pending.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
  }
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evalIn = async (s, expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const attach = async (targetId) => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? '  → ' + detail : ''}`);
  if (!ok) failed++;
};

try {
  const { id } = await send('Extensions.loadUnpacked', { path: EXT });
  let sw;
  for (let i = 0; i < 40 && !sw; i++) {
    await sleep(250);
    sw = (await send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(id));
  }
  const swS = await attach(sw.targetId);
  await sleep(400);
  const bg = (expr) => evalIn(swS, expr);

  await bg(`chrome.storage.local.get('settings').then(({settings}) => {
    settings.sites = ['localhost'];
    settings.lang = 'sk';
    settings.reasons[2].waitS = 5;
    settings.finishWaitS = 1;
    return chrome.storage.local.set({ settings });
  })`);
  await sleep(500);

  const lastRec = () => bg(`chrome.storage.local.get(null).then(all => Object.values(all).filter(r => r.outcome === 'entered').sort((a,b) => b.t - a.t)[0])`);
  const patchRec = (patch) => bg(`chrome.storage.local.get(null).then(async all => {
    const r = Object.values(all).filter(x => x.outcome === 'entered').sort((a,b) => b.t - a.t)[0];
    const n = { ...r, ...${patch} };
    await chrome.storage.local.set({ ['v:' + r.id]: n });
    return n;
  })`);

  const targetOf = new Map();
  const openTab = async (url) => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const s = await attach(targetId);
    targetOf.set(s, targetId);
    await send('Page.enable', {}, s);
    await send('Page.navigate', { url }, s);
    return { s, targetId };
  };
  const activate = (tab) => send('Target.activateTarget', { targetId: tab.targetId });
  const href = (s) => evalIn(s, 'location.href').catch(() => 'closed');
  const nodes = async (s) => {
    const { root } = await send('DOM.getDocument', { depth: -1, pierce: true }, s);
    const out = [];
    const text = (n) => (n.nodeValue ?? '') + (n.children ?? []).map(text).join('');
    const walk = (n) => { out.push({ n, text: text(n) }); for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) walk(c); };
    walk(root);
    return out;
  };
  const button = async (s, test) => (await nodes(s)).find(({ n, text }) => n.nodeName === 'BUTTON' && test(text.trim()));
  const visible = async (s, n) => !!n && (await send('DOM.getBoxModel', { nodeId: n.nodeId }, s).then(() => true, () => false));
  const clickBtn = async (s, test) => {
    const hit = await button(s, test);
    if (!hit || !(await visible(s, hit.n))) return false;
    const { model } = await send('DOM.getBoxModel', { nodeId: hit.n.nodeId }, s);
    const [x1, y1, , , x3, y3] = model.content;
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: (x1 + x3) / 2, y: (y1 + y3) / 2, button: 'left', clickCount: 1 }, s);
    }
    return true;
  };
  const hasOverlay = (s) => evalIn(s, `!!document.querySelector('[data-breather-checkin]')`);
  const waitFor = async (fn, ms = 12000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await sleep(250);
    }
    return false;
  };
  const pillText = async (s) => {
    const host = (await nodes(s)).find(({ n }) => n.attributes?.includes('data-breather-left'))?.n;
    const div = host?.shadowRoots?.[0]?.children?.find((c) => c.nodeName === 'DIV');
    const t = (n) => (n.nodeValue ?? '') + (n.children ?? []).map(t).join('');
    return div && t(div);
  };
  const FINISH = (x) => /^Dopozerať/.test(x);
  const MORE = (x) => x === 'Pokračovať';

  // --- 1: Food pass -> skrytý #c4-player pred #movie_player -> vypršanie -> Pokračovať -> rozmyslí si -> Dopozerať -> pauza >10 min -> koniec videa
  const A = await openTab(`${BASE}/watch?v=vid1`);
  await waitFor(async () => (await href(A.s)).includes('/gate.html'));
  check('1. presmerovanie na bránu', (await href(A.s)).includes('/gate.html'));

  // Otvoríme aj druhú kartu B na bráne (zostane čakať ako „stará brána“ pre test 4)
  const B = await openTab(`${BASE}/watch?v=vid2`);
  await waitFor(async () => (await href(B.s)).includes('/gate.html'));

  await activate(A);
  await evalIn(A.s, `document.querySelectorAll('.reason')[2].click()`); // Food pass!
  await waitFor(async () => (await href(A.s)) === `${BASE}/watch?v=vid1`);
  const r1 = await lastRec();
  check('1. Food pass pustí hneď bez dychu (20 min, pass=true)', r1?.pass === true && r1.plannedMin === 20 && r1.reasonId === 'food', JSON.stringify(r1));

  await waitFor(() => evalIn(A.s, `Number.isFinite(document.querySelector('#movie_player video')?.duration)`));
  await evalIn(A.s, `const v = document.querySelector('#movie_player video'); v.currentTime = 1; v.play();`);

  // Vyprší čas Food passu
  await patchRec(`{ usedMs: r.budgetMs }`);
  // Trigger visibilitychange alebo počkaj na beat
  await evalIn(A.s, `document.dispatchEvent(new Event('visibilitychange'))`);
  check('1. po vypršaní Food passu príde check-in', await waitFor(() => hasOverlay(A.s), 5000));

  const finBtn1 = await button(A.s, FINISH);
  check('1. napriek skrytému #c4-player v DOM sa zobrazí „Dopozerať“ pre #movie_player', !!finBtn1 && await visible(A.s, finBtn1.n), finBtn1?.text);

  // Klik na Pokračovať (spustí odpočet), potom rozmyslenie a klik na Dopozerať -> otvorí kartu dychu -> vráti sa na video
  await clickBtn(A.s, MORE);
  await sleep(300);
  check('1. klik na Dopozerať počas odpočtu otvorí dych', await clickBtn(A.s, FINISH));
  const breathFound = await waitFor(async () => (await send('Target.getTargets')).targetInfos.some((x) => x.url.includes('/gate.html') && x.url.includes('finish=')), 5000);
  check('1. karta s dychom pred Dopozerať sa otvorila', breathFound);
  await waitFor(async () => !(await hasOverlay(A.s)), 6000);
  const breathGone = await waitFor(async () => !(await send('Target.getTargets')).targetInfos.some((x) => x.url.includes('/gate.html') && x.url.includes('finish=')), 5000);
  const pFinish = await pillText(A.s);
  const moviePlaying = await evalIn(A.s, `!document.querySelector('#movie_player video').paused`);
  check('1. po dychu sa karta dychu zavrie, check-in zmizne, video hrá a pill ukazuje ▶', breathGone && !(await hasOverlay(A.s)) && moviePlaying && /^▶ 0:/.test(pFinish ?? ''), `breathGone=${breathGone} playing=${moviePlaying} pill=${pFinish}`);

  // Pauza > GRACE_MS (11 min) počas režimu Dopozerať -> nesmie vyhodiť na bránu!
  await evalIn(A.s, `document.querySelector('#movie_player video').pause()`);
  await patchRec(`{ lastBeat: Date.now() - 11 * 60e3 }`);
  await evalIn(A.s, `document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(1000);
  check('1. po >10 min pauze v režime Dopozerať zostane na videu (nevyhodí na bránu)', (await href(A.s)) === `${BASE}/watch?v=vid1` && !(await hasOverlay(A.s)), await href(A.s));

  // --- 2: Krátka reklama (<= 5s) + koniec reklamy NESMIE zavrieť kartu
  await evalIn(A.s, `(() => {
    const p = document.getElementById('movie_player');
    const v = p.querySelector('video');
    p.classList.add('ad-showing');
    v.currentTime = v.duration - 0.5;
    v.play();
  })()`);
  await sleep(1200);
  let aliveA = (await send('Target.getTargets')).targetInfos.some((x) => x.targetId === A.targetId);
  check('2. koniec reklamy (.ad-showing) nezavrie kartu v režime Dopozerať', aliveA);

  // Skutočný koniec videa zavrie kartu a ukončí reláciu
  await evalIn(A.s, `(() => {
    const p = document.getElementById('movie_player');
    const v = p.querySelector('video');
    p.classList.remove('ad-showing');
    p.classList.add('ended-mode');
    v.currentTime = v.duration - 0.2;
    v.play();
  })()`);
  const closedA = await waitFor(async () => !(await send('Target.getTargets')).targetInfos.some((x) => x.targetId === A.targetId), 5000);
  check('2. skutočný koniec videa zavrie kartu a ukončí reláciu', closedA && (await lastRec()).ended === true);

  // --- 3: Stará otvorená karta B s bránou -> Food pass musí aktualizovať rec.t (nesmie vrátiť starú ukončenú reláciu!)
  await activate(B);
  await evalIn(B.s, `document.querySelectorAll('.reason')[2].click()`); // 2. Food pass zo starej gate karty!
  await waitFor(async () => (await href(B.s)) === `${BASE}/watch?v=vid2`, 5000);
  await sleep(1000);
  const r2 = await lastRec();
  check('3. Food pass zo staršej karty brány nezlyhá v lastEntered', (await href(B.s)) === `${BASE}/watch?v=vid2` && r2.id !== r1.id && r2.pass === true && !r2.ended, `href=${await href(B.s)} ended=${r2?.ended}`);

  // --- 4: Denný strop zasiahne počas Food passu (usedMs < budgetMs, ale todayMs >= cap)
  // Nastavíme krátku reklamu (2s) v karte B ešte pred zásahom stropu
  await evalIn(B.s, `(() => {
    const p = document.getElementById('movie_player');
    const v = p.querySelector('video');
    p.classList.add('ad-showing');
    v.currentTime = v.duration - 2; // len 2s do konca reklamy!
  })()`);
  await bg(`chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({ settings: { ...settings, cap: { startMin: 1, stepMin: 0, floorMin: 1, since: null } } }))`);
  await patchRec(`{ usedMs: 2 * 60e3 }`); // 2 min < 20 min budget, ale >= 1 min strop!

  // 4a) Nová karta musí ísť na bránu (stateFor musí poznať strop!)
  const C = await openTab(`${BASE}/watch?v=vid3`);
  await waitFor(async () => (await href(C.s)).includes('/gate.html'), 5000);
  check('4a. po strope počas Food passu presmeruje nová karta na bránu', (await href(C.s)).includes('/gate.html'), await href(C.s));

  // 4b) Existujúca karta B ukáže stropový check-in S tlačidlom Dopozerať (aj počas krátkej reklamy <= 5s!)
  await activate(B);
  await evalIn(B.s, `document.dispatchEvent(new Event('visibilitychange'))`);
  check('4b. stropový check-in sa zobrazí', await waitFor(() => hasOverlay(B.s), 5000));
  const finAd = await button(B.s, FINISH);
  check('4b. počas krátkej reklamy (2s) a po strope je „Dopozerať a zavrieť“ viditeľné bez minút reklamy', finAd?.text.trim() === 'Dopozerať a zavrieť' && await visible(B.s, finAd.n), finAd?.text);
  // Dvojklik na Dopozerať nesmie otvoriť duplicitnú kartu dychu ani pokaziť stav
  await clickBtn(B.s, FINISH);
  await clickBtn(B.s, FINISH);
  const breathCount = (await send('Target.getTargets')).targetInfos.filter((x) => x.url.includes('/gate.html') && x.url.includes('finish=')).length;
  check('4b. dvojklik neotvorí duplicitnú kartu dychu', breathCount <= 1, `count=${breathCount}`);
  check('4b. Dopozerať funguje aj po strope (cez dych)', await waitFor(async () => !(await hasOverlay(B.s)), 6000));

  // --- 5: Nová relácia v karte C (find) -> koniec videa v starom finish režime karty B NESMIE zabiť novú reláciu v karte C!
  await activate(C);
  await evalIn(C.s, `document.querySelectorAll('.reason')[0].click()`); // find (jediný povolený po strope)
  await waitFor(() => evalIn(C.s, `!document.getElementById('s-note').hidden`), 3000);
  await bg(`chrome.storage.local.get('settings').then(({settings}) => { settings.reasons[0].waitS = 1; return chrome.storage.local.set({ settings }); })`);
  // Zjednodušene vytvoríme novú reláciu priamo cez storage (ako keby C práve vstúpila)
  const rNewId = 'new-session-' + Date.now();
  await bg(`chrome.storage.local.set({ ['v:${rNewId}']: { id: '${rNewId}', t: Date.now(), site: 'localhost', outcome: 'entered', reasonId: 'find', waitS: 10, plannedMin: 10, budgetMs: 600000, usedMs: 0, lastBeat: Date.now(), ext: 0, focus: true } })`);
  // V karte B skončí video skôr než stihne beat() -> pošle end s fromFinish: true
  await evalIn(B.s, `(() => {
    const p = document.getElementById('movie_player');
    const v = p.querySelector('video');
    p.classList.remove('ad-showing');
    p.classList.add('ended-mode');
    v.currentTime = v.duration - 0.1;
    v.play();
  })()`);
  await sleep(1000);
  const rAfter = await lastRec();
  check('5. koniec videa zo starého finish režimu nezabije novú reláciu', rAfter.id === rNewId && !rAfter.ended, JSON.stringify({ id: rAfter.id, ended: rAfter.ended }));

  // --- 6: Video bez src/duration pri otvorení check-inu -> tlačidlo Dopozerať sa dynamicky objaví po načítaní metadát
  const D = await openTab(`${BASE}/delayed?v=vid4`);
  await waitFor(async () => (await href(D.s)) === `${BASE}/delayed?v=vid4`, 5000);
  await patchRec(`{ usedMs: r.budgetMs }`);
  await evalIn(D.s, `document.dispatchEvent(new Event('visibilitychange'))`);
  check('6. check-in sa zobrazí na stránke bez načítaného videa', await waitFor(() => hasOverlay(D.s), 5000));
  const finBefore = await button(D.s, FINISH);
  check('6. pred načítaním videa je Dopozerať skryté', !finBefore || !(await visible(D.s, finBefore.n)));
  await evalIn(D.s, `document.querySelector('#movie_player video').src = '/v.mp4'`);
  const finAppeared = await waitFor(async () => {
    const b = await button(D.s, FINISH);
    return !!b && await visible(D.s, b.n);
  }, 5000);
  check('6. po načítaní metadát videa sa Dopozerať samo zobrazí', finAppeared);

  // --- 7: Predĺženie z inej karty zruší finishTab, takže koniec videa nezabije predĺženú reláciu
  await bg(`chrome.storage.local.get('settings').then(({settings}) => {
    settings.cap = { startMin: 120, stepMin: 0, floorMin: 30, since: null };
    settings.reasons[0].waitS = 1;
    return chrome.storage.local.set({ settings });
  })`);
  const rExtId = 'ext-session-' + Date.now();
  await bg(`chrome.storage.local.set({ ['v:${rExtId}']: { id: '${rExtId}', t: Date.now(), site: 'localhost', outcome: 'entered', reasonId: 'find', waitS: 1, plannedMin: 5, budgetMs: 300000, usedMs: 0, lastBeat: Date.now(), ext: 0, focus: false } })`);
  const F = await openTab(`${BASE}/watch?v=vid6`);
  await waitFor(async () => (await href(F.s)) === `${BASE}/watch?v=vid6`, 5000);
  await activate(D);
  await evalIn(D.s, `document.dispatchEvent(new Event('visibilitychange'))`);
  await waitFor(async () => !(await hasOverlay(D.s)), 5000);
  // Teraz necháme reláciu vypršať
  await patchRec(`{ usedMs: r.budgetMs }`);
  await evalIn(D.s, `document.dispatchEvent(new Event('visibilitychange'))`);
  check('7. karta D má check-in', await waitFor(() => hasOverlay(D.s), 5000));
  await clickBtn(D.s, FINISH);
  check('7. karta D je v režime Dopozerať', await waitFor(async () => !(await hasOverlay(D.s)), 6000));
  await activate(F);
  await evalIn(F.s, `document.dispatchEvent(new Event('visibilitychange'))`);
  check('7. karta F má check-in', await waitFor(() => hasOverlay(F.s), 5000));
  await clickBtn(F.s, MORE);
  await sleep(1600);
  await clickBtn(F.s, (x) => x === '5min');
  await waitFor(async () => !(await hasOverlay(F.s)), 5000);
  const rExtAfter = await lastRec();
  check('7. predĺženie v karte F zmaže finishTab', rExtAfter.id === rExtId && rExtAfter.ext === 1 && !rExtAfter.finishTab, JSON.stringify({ ext: rExtAfter.ext, finishTab: rExtAfter.finishTab }));
  // Ak teraz skončí video v karte D (skôr než stihne beat), NESMIE ukončiť predĺženú reláciu v F!
  await evalIn(D.s, `(() => {
    const p = document.getElementById('movie_player');
    const v = p.querySelector('video');
    p.classList.add('ended-mode');
    v.currentTime = v.duration - 0.1;
    v.play();
  })()`);
  await sleep(1000);
  check('7. koniec videa v karte D nezabije predĺženú reláciu v karte F', !(await lastRec()).ended);
} catch (e) {
  check('test dobehol bez výnimky', false, e.stack ?? e.message);
} finally {
  chrome.kill();
  server.close();
}
process.exit(failed ? 1 : 0);
