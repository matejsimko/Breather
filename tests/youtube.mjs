// Skúška na živom YouTube (sieť, ~4 min, bez zvuku): node tests/youtube.mjs "$PWD"
// Sledovaná stránka je youtube.com, profil je dočasný a po skončení zmizne.
import { spawn } from 'node:child_process';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Kópia rozšírenia s vopred povoleným localhost: dialóg s povolením sa v teste nedá odkliknúť.
const EXT = mkdtempSync(join(tmpdir(), 'breather-ext-'));
cpSync(process.argv[2], EXT, { recursive: true, filter: (src) => !/\/(\.git|\.claude|tests|node_modules)(\/|$)/.test(src) });
const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
writeFileSync(join(EXT, 'manifest.json'), JSON.stringify(manifest));
const SITE = 'http://localhost:4173/tests/';
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--window-size=1280,800', '--no-default-browser-check',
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
const evalIn = async (sessionId, expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const attach = async (targetId) => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? '  → ' + detail : ''}`); if (!ok) failed++; };
const evalG = async (s, expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, s)).result?.value;
const shot = async (s, name) => { const { data } = await send('Page.captureScreenshot', { format: 'png' }, s); writeFileSync(join(tmpdir(), 'breather-' + name) + '.png', Buffer.from(data, 'base64')); };
const YT = 'https://www.youtube.com/';
const VIDEO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const t0 = Date.now();
const log = (m) => console.log(`[${Math.round((Date.now() - t0) / 1000)} s] ${m}`);

try {
  const { id } = await send('Extensions.loadUnpacked', { path: EXT });
  let sw;
  for (let i = 0; i < 40 && !sw; i++) {
    await sleep(250);
    sw = (await send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(id));
  }
  const swS = await attach(sw.targetId);
  await sleep(500);
  const bg = (expr) => evalIn(swS, expr);
  await bg(`chrome.storage.local.get('settings').then(({settings}) => {
    settings.sites = ['youtube.com']; settings.budgets = [1, 5];
    settings.reasons[0].waitS = 3; settings.reasons[2].waitS = 1; settings.reasons[2].alts = [{ label: 'Prednášky', url: 'https://prednasky.hamper.dev/' }]; settings.reasons[3].waitS = 1;
    return chrome.storage.local.set({ settings });
  })`);
  await sleep(800);
  const rec = () => bg(`chrome.storage.local.get(null).then(all => Object.values(all).filter(r => r.outcome === 'entered').sort((a,b) => b.t - a.t)[0])`);
  // Test zapisuje mimo rozšírenia, takže sa môže zraziť s tiknutím z karty: zápis zopakujeme, kým nedrží.
  const setRec = async (patch, holds = (r, want) => r.usedMs >= want) => {
    for (let i = 0; i < 5; i++) {
      const want = await bg(`chrome.storage.local.get(null).then(async all => { const r = Object.values(all).filter(r => r.outcome === 'entered').sort((a,b) => b.t - a.t)[0]; const n = { ...r, ...${patch} }; await chrome.storage.local.set({ ['v:' + r.id]: n }); return n.usedMs; })`);
      await sleep(1500);
      if (holds(await rec(), want)) return;
    }
  };

  const targetOf = new Map();
  const tab = async (url = 'about:blank') => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const s = await attach(targetId);
    targetOf.set(s, targetId);
    await send('Page.enable', {}, s);
    await send('Network.enable', {}, s);
    await send('Network.setCookie', { name: 'SOCS', value: 'CAI', domain: '.youtube.com', path: '/', secure: true }, s);
    if (url !== 'about:blank') await send('Page.navigate', { url }, s);
    return { s, targetId };
  };
  const href = (s) => evalIn(s, 'location.href').catch(() => 'n/a');
  const isGate = async (s) => (await href(s)).includes('/gate.html');
  const passGate = async (s, reasonIdx, note) => {
    await send('Target.activateTarget', { targetId: targetOf.get(s) }); // bránu môže mať otvorenú aj iná karta
    await evalIn(s, `document.querySelectorAll('.reason')[${reasonIdx}].click()`);
    await sleep(400);
    if (note) await evalIn(s, `document.getElementById('note').value = ${JSON.stringify(note)}; document.getElementById('note-form').requestSubmit()`);
    await sleep(2500);
    await evalG(s, `document.querySelector('#budgets button').click()`); // 1 min
  };
  const ytState = (s) => evalIn(s, `(() => {
    const shown = (sel) => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length).length + '/' + document.querySelectorAll(sel).length;
    const v = document.querySelector('video');
    return { url: location.pathname + location.search, focus: document.documentElement.hasAttribute('data-breather-focus'),
      grid: shown('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer'), related: shown('#related'),
      shorts: shown('ytd-guide-entry-renderer:has(a[title="Shorts"]), ytd-mini-guide-entry-renderer:has(a[title="Shorts"])'),
      overlay: !!document.querySelector('html > [data-breather-checkin]'),
      video: v ? (v.paused ? 'paused' : 'playing') : 'none', fs: !!document.fullscreenElement, vis: document.visibilityState };
  })()`);

  const nodes = async (s) => {
    const { root } = await send('DOM.getDocument', { depth: -1, pierce: true }, s);
    const out = [];
    const text = (n) => (n.nodeValue ?? '') + (n.children ?? []).map(text).join('');
    const walk = (n) => { out.push({ n, text: text(n) }); for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) walk(c); };
    walk(root);
    return out;
  };
  const pillText = async (s) => {
    const host = (await nodes(s)).find(({ n }) => n.attributes?.includes('data-breather-left'))?.n;
    const div = host?.shadowRoots?.[0]?.children?.find((c) => c.nodeName === 'DIV');
    const t = (n) => (n.nodeValue ?? '') + (n.children ?? []).map(t).join('');
    return div && t(div);
  };

  // --- 1: brána a povolenie
  const A = await tab(YT);
  await sleep(2500);
  check('youtube.com → brána', await isGate(A.s), await href(A.s));
  await passGate(A.s, 0, 'jedno video');
  await sleep(4000);
  check('po bráne som na YouTube', !(await isGate(A.s)), await href(A.s));
  const p1 = await pillText(A.s);
  check('v rohu je vidieť zostávajúci čas (limit 1 min)', /^0:[0-5]\d$|^1:00$/.test(p1 ?? ''), p1);
  await shot(A.s, 'e6-zostava');
  let st = await ytState(A.s);
  check('domov: režim bez feedu zapnutý, mriežka skrytá', st.focus && st.grid.startsWith('0/'), JSON.stringify(st));
  await shot(A.s, 'e1-domov');
  check('domov: Shorts v menu skryté', st.shorts.startsWith('0/'), st.shorts);

  // --- 2: video priamo, potom logo (SPA)
  await send('Page.navigate', { url: VIDEO }, A.s);
  await sleep(5000);
  st = await ytState(A.s);
  check('video v relácii bez brány', st.url.startsWith('/watch'), st.url);
  await shot(A.s, 'e2-video');
  check('video: odporúčania skryté', st.related.startsWith('0/') || st.related === '0/0', st.related);
  const autonav = await evalIn(A.s, `document.querySelector('.ytp-autonav-toggle-button')?.getAttribute('aria-checked') ?? 'none'`);
  check('automatické prehrávanie ďalšieho videa je vypnuté', autonav === 'false', autonav);
  await evalIn(A.s, `document.querySelector('ytd-topbar-logo-renderer a, a#logo')?.click()`);
  await sleep(3500);
  st = await ytState(A.s);
  check('klik na logo (bez načítania stránky): domov, feed stále skrytý', st.url === '/' && st.grid.startsWith('0/'), JSON.stringify(st));
  await send('Page.navigate', { url: VIDEO }, A.s);
  await sleep(4000);

  // --- 3: druhá karta naraz, čas sa nesmie zdvojiť
  const B = await tab(YT);
  await sleep(3000);
  check('druhá karta počas relácie bez brány', !(await isGate(B.s)), await href(B.s));
  const r0 = await rec(); const w0 = Date.now();
  await sleep(31000);
  const r1 = await rec();
  const gained = r1.usedMs - r0.usedMs, wall = Date.now() - w0;
  check('dve karty naraz: čas sa nepočíta dvakrát', gained <= wall + 2000, `${Math.round(gained/1000)} s za ${Math.round(wall/1000)} s`);
  log(`vizibilita A=${(await ytState(A.s)).vis} B=${(await ytState(B.s)).vis}`);

  // Tlačidlá a texty v zatvorenom shadow DOM check-inu (CDP ho vidí cez pierce).
  const button = async (s, test) => (await nodes(s)).find(({ n, text }) => n.nodeName === 'BUTTON' && test(text.trim()))?.n;
  const visible = async (s, n) => !!n && (await send('DOM.getBoxModel', { nodeId: n.nodeId }, s).then(() => true, () => false));
  const click = async (s, test) => {
    const b = await button(s, test);
    if (!b || !(await visible(s, b))) return false;
    const { model } = await send('DOM.getBoxModel', { nodeId: b.nodeId }, s);
    const [x1, y1, , , x3, y3] = model.content;
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: (x1 + x3) / 2, y: (y1 + y3) / 2, button: 'left', clickCount: 1 }, s);
    return true;
  };
  const countText = async (s) => (await nodes(s)).find(({ n }) => n.nodeName === 'DIV' && n.attributes?.[0] === 'class' && n.attributes?.[1] === 'count')?.text;
  const waitOverlay = async (s, max = 20) => { for (let i = 0; i < max; i++) { if ((await ytState(s)).overlay) return true; await sleep(1000); } return false; };
  const MORE = (x) => x === 'Pokračovať' || x === 'Keep going';
  const END = (x) => x === 'Končím' || x === 'I’m done';
  const END_RATHER = (x) => x === 'Radšej končím' || x === 'Actually, I’m done';
  const MIN = (m) => (x) => x === `${m}min`;

  // --- 4: fullscreen v karte A, potom reálne vypršanie 1 min
  await send('Target.activateTarget', { targetId: A.targetId });
  await evalG(A.s, `document.querySelector('#movie_player')?.requestFullscreen().then(() => 'ok', e => e.message)`);
  await evalIn(A.s, `document.querySelector('video')?.play()`).catch(() => {});
  for (let i = 0; i < 60; i++) { await sleep(1000); if ((await ytState(A.s)).overlay) break; }
  st = await ytState(A.s);
  const r2 = await rec();
  log(`check-in po ${Math.round((Date.now() - r2.t) / 1000)} s od vstupu, usedMs=${(r2.usedMs/1000).toFixed(1)} s`);
  await shot(A.s, 'e3-checkin');
  check('po 1 min príde check-in', st.overlay, JSON.stringify(st));
  check('check-in príde presne (nie o 15 s neskôr)', r2.usedMs >= 60e3 && r2.usedMs < 62e3, `${(r2.usedMs/1000).toFixed(1)} s nameraných`);
  check('check-in zastaví video', st.video === 'paused', st.video);
  const top = await evalIn(A.s, `(() => { const e = document.elementFromPoint(innerWidth/2, innerHeight/2); return e?.matches?.('[data-breather-checkin]') ? 'overlay' : (e?.tagName + (e?.id ? '#' + e.id : '')); })()`);
  check('check-in je navrchu', top === 'overlay', `navrchu: ${top}, fs=${st.fs}`);

  // --- 5: pustiť video pod check-inom (mediálny kláves)
  await evalIn(A.s, `document.querySelector('video').play()`).catch(() => {});
  await sleep(1500);
  check('video sa pod check-inom nedá rozbehnúť', (await ytState(A.s)).video === 'paused', (await ytState(A.s)).video);

  // --- 6: karta na pozadí
  log('karta B na pozadí: ' + JSON.stringify({ vis: (await ytState(B.s)).vis, overlay: (await ytState(B.s)).overlay }));
  await send('Target.activateTarget', { targetId: B.targetId });
  check('karta na pozadí dostane check-in hneď po prepnutí', await waitOverlay(B.s, 5), JSON.stringify(await ytState(B.s)));
  await send('Target.activateTarget', { targetId: A.targetId });
  await sleep(500);

  // --- 7: Pokračovať → čakanie podľa dôvodu → výber času
  check('„Pokračovať“ sa dá stlačiť', await click(A.s, MORE));
  await sleep(1200);
  const c1 = await countText(A.s);
  check('pred pokračovaním je odpočet (dôvod „konkrétna vec“ = 3 s)', /^[123]s$/.test(c1 ?? ''), c1);
  await shot(A.s, 'e4-cakanie');
  check('počas odpočtu ešte nejde vybrať čas', !(await visible(A.s, await button(A.s, MIN(5)))));
  check('počas odpočtu sa dá skončiť', await visible(A.s, await button(A.s, END_RATHER)));
  await sleep(3500);
  await shot(A.s, 'e5-kolko');
  check('po odpočte príde „Na koľko?“ s časmi', await visible(A.s, await button(A.s, MIN(5))));
  const before = (await rec()).usedMs;
  check('výber 5 min', await click(A.s, MIN(5)));
  await sleep(2500);
  st = await ytState(A.s);
  const r3 = await rec();
  check('check-in zmizne a video ide ďalej', !st.overlay && st.video === 'playing', JSON.stringify(st));
  check('predĺženie: +5 min od teraz, ext=1', r3.ext === 1 && r3.extMin === 5 && Math.abs(r3.budgetMs - before - 5 * 60e3) < 20e3, `ext=${r3.ext} extMin=${r3.extMin} zostáva=${((r3.budgetMs - r3.usedMs)/60e3).toFixed(1)} min`);
  const p2 = await pillText(A.s);
  check('po predĺžení ukazuje roh nový čas (~5 min)', /^(4:[45]\d|5:00)$/.test(p2 ?? ''), p2);
  await send('Target.activateTarget', { targetId: B.targetId });
  await sleep(2500);
  check('predĺženie v karte A zavrie check-in aj v karte B', !(await ytState(B.s)).overlay, JSON.stringify(await ytState(B.s)));
  await send('Target.activateTarget', { targetId: A.targetId });

  // --- 8: druhé predĺženie je dlhšie, potom „Radšej končím“
  await setRec(`{ usedMs: r.budgetMs }`);
  const ok2 = await waitOverlay(A.s, 20);
  check('znova vypršané → check-in', ok2, JSON.stringify({ a: await ytState(A.s), rec: await rec(), html: await evalIn(A.s, `[...document.documentElement.children].map(e => e.tagName + (e.attributes.length ? '[' + [...e.attributes].map(a => a.name).join(',') + ']' : '')).join(' ')`) }));
  await click(A.s, MORE);
  await sleep(300);
  const c2 = await countText(A.s);
  check('druhé predĺženie čaká dvakrát dlhšie (6 s)', /^[56]s$/.test(c2 ?? ''), c2);
  const targetsBefore = (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').length;
  await click(A.s, END_RATHER);
  await sleep(1500);
  const targetsAfter = (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').length;
  check('„Radšej končím“ zavrie kartu', targetsAfter === targetsBefore - 1, `${targetsBefore} → ${targetsAfter}`);
  check('relácia je ukončená', (await rec()).ended === true);
  await send('Target.activateTarget', { targetId: B.targetId });
  await sleep(3000);
  check('ostatná karta po konci skončí na bráne', await isGate(B.s), await href(B.s));

  // --- 9a: youtu.be skratka, music.youtube.com, m.youtube.com
  const C = await tab('https://youtu.be/jNQXAC9IVRw');
  await sleep(6000);
  check('youtu.be odkaz skončí na bráne', await isGate(C.s), await href(C.s));
  await send('Page.navigate', { url: 'https://music.youtube.com/' }, C.s);
  await sleep(2500);
  log('music.youtube.com → ' + await href(C.s));
  await send('Page.navigate', { url: 'https://m.youtube.com/' }, C.s);
  await sleep(2500);
  check('m.youtube.com → brána', await isGate(C.s), await href(C.s));

  // --- 9b: jedlo → vypršanie → alternatíva s odkazom
  await passGate(C.s, 2);
  await sleep(4000);
  check('relácia „jem“', !(await isGate(C.s)), await href(C.s));
  const food = await ytState(C.s);
  check('„jem“: feed vidno, Shorts nie', !food.focus && !food.grid.startsWith('0/') && food.shorts.startsWith('0/'), JSON.stringify(food));
  const fsReq = await evalG(C.s, `document.querySelector('ytd-app').requestFullscreen().then(() => 'ok', (e) => 'err ' + e.message)`);
  await sleep(1500);
  const inFs = await evalIn(C.s, `({ fs: !!document.fullscreenElement, pill: !!document.fullscreenElement?.querySelector(':scope > [data-breather-left]') })`);
  check('vo fullscreene je odpočet vidieť', inFs.fs && inFs.pill, JSON.stringify({ fsReq, ...inFs }));
  await shot(C.s, 'e7-fullscreen');
  await setRec(`{ usedMs: r.budgetMs }`);
  check('vypršané → check-in', await waitOverlay(C.s, 20));
  check('check-in vyhodí z fullscreenu', (await ytState(C.s)).fs === false, JSON.stringify(await ytState(C.s)));
  await click(C.s, MORE);
  await sleep(300);
  const alt = await button(C.s, (x) => x.startsWith('Radšej:') || x.startsWith('Instead:'));
  check('počas čakania ponúkne alternatívu', !!alt, alt && (await nodes(C.s)).find((x) => x.n === alt)?.text);
  await click(C.s, (x) => x.startsWith('Radšej:') || x.startsWith('Instead:'));
  await sleep(3000);
  check('alternatíva s odkazom otvorí odkaz namiesto YouTube', (await href(C.s)).includes('hamper.dev'), await href(C.s));
  check('a relácia je ukončená', (await rec()).ended === true);

  // --- 10: dlhá pauza (uspatý notebook) uprostred relácie
  await send('Page.navigate', { url: YT }, C.s);
  await sleep(2500);
  await passGate(C.s, 3);
  await sleep(4000);
  check('nová relácia po bráne', !(await isGate(C.s)), await href(C.s));
  await setRec(`{ lastBeat: Date.now() - 11 * 60e3 }`, (r) => r.lastBeat < Date.now() - 10 * 60e3);
  await send('Target.activateTarget', { targetId: C.targetId }); // tiká len karta vpredu
  for (let i = 0; i < 20 && !(await isGate(C.s)); i++) await sleep(1000);
  const r4 = await rec();
  check('po >10 min pauze → brána, pauza sa do času nezapočíta', (await isGate(C.s)) && r4.usedMs < 60e3, `${await href(C.s)} used=${Math.round(r4.usedMs/1000)} s`);

  // --- 11: karta bez skriptu (napr. otvorená pred reloadom rozšírenia) ho do 30 s dostane späť
  await passGate(C.s, 3);
  await sleep(4000);
  await bg(`chrome.scripting.unregisterContentScripts({ ids: ['breather'] })`);
  await tab(VIDEO);
  await sleep(3000);
  const alive = () => bg(`chrome.tabs.query({ url: '*://www.youtube.com/watch*' }).then(([t]) => chrome.tabs.sendMessage(t.id, { type: 'ping' }).catch(() => false))`);
  const fresh = await alive();
  let healed = false;
  for (let i = 0; i < 40 && !healed; i++) { await sleep(1000); healed = (await alive()) === true; }
  check('karta bez skriptu ho do 30 s dostane späť', healed, 'hneď po otvorení: ' + fresh);

  await bg(`chrome.scripting.registerContentScripts([{ id: 'breather', js: ['content.js'], matches: ['*://youtube.com/*', '*://*.youtube.com/*'], runAt: 'document_start' }])`);

  // --- 12: Short sa otvorí ako obyčajné video
  await send('Target.activateTarget', { targetId: C.targetId });
  await send('Page.navigate', { url: 'https://www.youtube.com/shorts/jNQXAC9IVRw' }, C.s);
  await sleep(4000);
  check('odkaz na Short → obyčajné video', (await href(C.s)).includes('/watch?v=jNQXAC9IVRw'), await href(C.s));

  // --- 13: denný strop (tu 1 min, dnes je už minutý)
  await bg(`chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({ settings: { ...settings, cap: { startMin: 1, stepMin: 0, floorMin: 1, since: null } } }))`);
  check('po strope príde check-in', await waitOverlay(C.s, 25));
  const capTexts = (await nodes(C.s)).map((x) => x.text).join(' ');
  check('check-in hovorí o strope a nedá sa pokračovať', (await ytState(C.s)).overlay && /strop|cap/i.test(capTexts) && !(await button(C.s, MORE).then((b) => b && visible(C.s, b))));
  await shot(C.s, 'e8-strop');
  await click(C.s, END);
  await sleep(1500);
  const D = await tab(YT);
  await sleep(3000);
  const gateCap = await evalIn(D.s, `({ text: document.getElementById('cap').textContent, enabled: [...document.querySelectorAll('.reason')].map(b => !b.disabled) })`);
  check('brána po strope pustí len „konkrétnu vec“', JSON.stringify(gateCap.enabled) === '[true,false,false,false]', JSON.stringify(gateCap));
  await shot(D.s, 'e9-brana-strop');

  // --- 14: Dopozerať a zavrieť (aj po strope): limit nepreruší video, po jeho konci sa karta zavrie
  await send('Target.activateTarget', { targetId: D.targetId });
  await passGate(D.s, 0, 'dopozerať');
  await sleep(3000);
  await send('Page.navigate', { url: VIDEO }, D.s);
  await sleep(5000);
  await evalIn(D.s, `(() => { const v = document.querySelector('video'); v.pause(); v.currentTime = 0; })()`);
  await setRec(`{ usedMs: r.budgetMs }`);
  check('vypršané počas videa → check-in', await waitOverlay(D.s, 20));
  const FINISH = (x) => /^(Dopozerať|Finish video)/.test(x);
  const fin = await button(D.s, FINISH);
  check('check-in ponúkne „Dopozerať a zavrieť“ so zostávajúcim časom', await visible(D.s, fin), fin && (await nodes(D.s)).find((x) => x.n === fin)?.text);
  await shot(D.s, 'e10-dopozerat');
  await click(D.s, FINISH);
  await sleep(2500);
  const breathTab = (await send('Target.getTargets')).targetInfos.find((x) => x.url.includes('/gate.html') && x.url.includes('finish='));
  check('Dopozerať najprv otvorí kartu s dychom', !!breathTab, breathTab?.url);
  if (breathTab) {
    const B = await attach(breathTab.targetId);
    check('v nej beží rovno dych', await evalIn(B, `!document.getElementById('s-breath').hidden`));
    st = await ytState(D.s);
    check('počas dychu video stojí a check-in visí', st.overlay && st.video === 'paused', JSON.stringify(st));
    let gone = false;
    for (let i = 0; i < 45 && !gone; i++) {
      await sleep(1000);
      gone = !(await send('Target.getTargets')).targetInfos.some((x) => x.targetId === breathTab.targetId);
    }
    check('po 30 s sa karta s dychom zavrie', gone);
    await sleep(1500);
  }
  st = await ytState(D.s);
  check('po kliknutí check-in zmizne a video hrá', !st.overlay && st.video === 'playing', JSON.stringify(st));
  check('roh ukazuje zostatok videa', /^▶ 0:[01]\d$/.test((await pillText(D.s)) ?? ''), await pillText(D.s));
  await sleep(16000);
  check('počas dopozerania sa check-in nevráti', !(await ytState(D.s)).overlay, JSON.stringify(await ytState(D.s)));
  let closed = false;
  for (let i = 0; i < 30 && !closed; i++) {
    await sleep(1000);
    closed = !(await send('Target.getTargets')).targetInfos.some((x) => x.targetId === D.targetId);
  }
  check('po konci videa sa karta sama zavrie', closed);
  check('a relácia je ukončená', (await rec()).ended === true);
} catch (e) {
  check('skúška dobehla', false, e.stack);
} finally {
  chrome.kill();
}
process.exit(failed ? 1 : 0);
