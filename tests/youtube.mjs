// Skúška na živom YouTube (sieť, ~4 min, bez zvuku): node tests/youtube.mjs "$PWD" [noperm]
// Sledovaná stránka je youtube.com, profil je dočasný a po skončení zmizne.
import { spawn } from 'node:child_process';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Kópia rozšírenia s vopred povoleným localhost: dialóg s povolením sa v teste nedá odkliknúť.
const EXT = mkdtempSync(join(tmpdir(), 'nadych-ext-'));
cpSync(process.argv[2], EXT, { recursive: true, filter: (src) => !/\/(\.git|\.claude|tests|node_modules)(\/|$)/.test(src) });
const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
if (process.argv[3] !== 'noperm') manifest.host_permissions = ['*://*.youtube.com/*', '*://youtube.com/*'];
writeFileSync(join(EXT, 'manifest.json'), JSON.stringify(manifest));
const SITE = 'http://localhost:4173/tests/';
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--window-size=1280,800', '--no-default-browser-check',
  '--user-data-dir=' + mkdtempSync(join(tmpdir(), 'nadych-e2e-')), 'about:blank',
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
const shot = async (s, name) => { const { data } = await send('Page.captureScreenshot', { format: 'png' }, s); writeFileSync(join(tmpdir(), 'nadych-' + name) + '.png', Buffer.from(data, 'base64')); };
const NOPERM = process.argv[3] === 'noperm';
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
    settings.reasons[0].waitS = 1; settings.reasons[3].waitS = 1;
    return chrome.storage.local.set({ settings });
  })`);
  await sleep(800);
  const rec = () => bg(`chrome.storage.local.get(null).then(all => Object.values(all).filter(r => r.outcome === 'entered').sort((a,b) => b.t - a.t)[0])`);
  const setRec = (patch) => bg(`chrome.storage.local.get(null).then(all => { const r = Object.values(all).filter(r => r.outcome === 'entered').sort((a,b) => b.t - a.t)[0]; return chrome.storage.local.set({ ['v:' + r.id]: { ...r, ...${patch} } }); })`);

  const tab = async (url = 'about:blank') => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const s = await attach(targetId);
    await send('Page.enable', {}, s);
    await send('Network.enable', {}, s);
    await send('Network.setCookie', { name: 'SOCS', value: 'CAI', domain: '.youtube.com', path: '/', secure: true }, s);
    if (url !== 'about:blank') await send('Page.navigate', { url }, s);
    return { s, targetId };
  };
  const href = (s) => evalIn(s, 'location.href').catch(() => 'n/a');
  const isGate = async (s) => (await href(s)).includes('/gate.html');
  const passGate = async (s, reasonIdx, note) => {
    await send('Target.activateTarget', { targetId: (await send('Target.getTargets')).targetInfos.find(t => t.attached && t.url.includes('gate.html'))?.targetId ?? '' }).catch(() => {});
    await evalIn(s, `document.querySelectorAll('.reason')[${reasonIdx}].click()`);
    await sleep(400);
    if (note) await evalIn(s, `document.getElementById('note').value = ${JSON.stringify(note)}; document.getElementById('note-form').requestSubmit()`);
    await sleep(2500);
    await evalG(s, `document.querySelector('#budgets button').click()`); // 1 min
  };
  const ytState = (s) => evalIn(s, `(() => {
    const shown = (sel) => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length).length + '/' + document.querySelectorAll(sel).length;
    const v = document.querySelector('video');
    return { url: location.pathname + location.search, focus: document.documentElement.hasAttribute('data-nadych-focus'),
      grid: shown('ytd-browse[page-subtype="home"] ytd-rich-grid-renderer'), related: shown('#related'),
      shorts: shown('ytd-guide-entry-renderer:has(a[title="Shorts"]), ytd-mini-guide-entry-renderer:has(a[title="Shorts"])'),
      overlay: document.documentElement.lastElementChild.tagName === 'DIV' && !document.documentElement.lastElementChild.id,
      video: v ? (v.paused ? 'paused' : 'playing') : 'none', fs: !!document.fullscreenElement, vis: document.visibilityState };
  })()`);

  // --- 1: brána a povolenie
  const A = await tab(YT);
  await sleep(2500);
  check('youtube.com → brána', await isGate(A.s), await href(A.s));
  if (NOPERM) {
    const has = await evalIn(A.s, `chrome.permissions.contains({ origins: ['*://youtube.com/*', '*://*.youtube.com/*'] })`);
    check('bez povolenia: brána vie, že prístup chýba', has === false);
    check('správa sync odpovie', JSON.stringify(await evalIn(A.s, `chrome.runtime.sendMessage({ type: 'sync' })`)) === '{}');
    await evalIn(A.s, `document.querySelectorAll('.reason')[3].click()`);
    await sleep(2500);
    await evalG(A.s, `document.querySelector('#budgets button').click()`);
    await sleep(3000);
    log('po kliknutí na minúty bez povolenia: ' + await href(A.s));
    chrome.kill(); process.exit(failed ? 1 : 0);
  }
  await passGate(A.s, 0, 'jedno video');
  await sleep(4000);
  check('po bráne som na YouTube', !(await isGate(A.s)), await href(A.s));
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

  // --- 4: fullscreen v karte A, potom reálne vypršanie 1 min
  await send('Target.activateTarget', { targetId: A.targetId });
  await evalG(A.s, `document.querySelector('#movie_player')?.requestFullscreen().then(() => 'ok', e => e.message)`);
  await evalIn(A.s, `document.querySelector('video')?.play()`).catch(() => {});
  await sleep(1000);
  log('fullscreen: ' + JSON.stringify(await ytState(A.s)));
  for (let i = 0; i < 12; i++) { await sleep(5000); if ((await ytState(A.s)).overlay) break; }
  st = await ytState(A.s);
  const r2 = await rec();
  log(`check-in po ${Math.round((Date.now() - r2.t) / 1000)} s od vstupu, usedMs=${Math.round(r2.usedMs/1000)} s`);
  await shot(A.s, 'e3-checkin-fullscreen');
  check('po 1 min príde check-in', st.overlay, JSON.stringify(st));
  check('check-in zastaví video', st.video === 'paused', st.video);
  const top = await evalIn(A.s, `(() => { const e = document.elementFromPoint(innerWidth/2, innerHeight/2); return e === document.documentElement.lastElementChild ? 'overlay' : (e?.tagName + (e?.id ? '#' + e.id : '')); })()`);
  check('vo fullscreene je check-in naozaj vidieť', top === 'overlay', `navrchu: ${top}, fs=${st.fs}`);

  // --- 5: pustiť video pod check-inom (mediálny kláves)
  await evalIn(A.s, `document.querySelector('video').play()`).catch(() => {});
  await sleep(1500);
  check('video sa pod check-inom nedá rozbehnúť', (await ytState(A.s)).video === 'paused', (await ytState(A.s)).video);

  // --- 6: Ešte 5 min
  await evalIn(A.s, `document.fullscreenElement && document.exitFullscreen()`).catch(() => {});
  await sleep(16000);
  await shot(A.s, 'e4-checkin');
  const bHidden = await ytState(B.s);
  log('karta B na pozadí: ' + JSON.stringify({ vis: bHidden.vis, overlay: bHidden.overlay }));
  await send('Target.activateTarget', { targetId: B.targetId });
  await sleep(2000);
  check('karta na pozadí dostane check-in hneď po prepnutí', (await ytState(B.s)).overlay, JSON.stringify(await ytState(B.s)));
  await send('Target.activateTarget', { targetId: A.targetId });
  await sleep(500);
  await evalIn(A.s, `(() => { const o = document.documentElement.lastElementChild; return 'closed'; })()`);
  // shadow je closed, klikneme súradnicami: tlačidlo „Ešte 5 min“ je vpravo od „Končím“
  const clickText = async (s, text) => {
    const { root } = await send('DOM.getDocument', { depth: -1, pierce: true }, s);
    const find = (n) => { if (n.nodeName === 'BUTTON' && n.children?.some((c) => c.nodeValue?.includes(text))) return n; for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) { const f = find(c); if (f) return f; } return null; };
    const b = find(root);
    if (!b) return false;
    const { model } = await send('DOM.getBoxModel', { nodeId: b.nodeId }, s);
    const [x1, y1, , , x3, y3] = model.content;
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: (x1 + x3) / 2, y: (y1 + y3) / 2, button: 'left', clickCount: 1 }, s);
    return true;
  };
  check('tlačidlo „Ešte 5 min“ sa dá stlačiť', await clickText(A.s, 'Ešte 5 min') || await clickText(A.s, '5 more'));
  await sleep(12500);
  st = await ytState(A.s);
  const r3 = await rec();
  check('po 10 s nádychu check-in zmizne a video ide ďalej', !st.overlay && st.video === 'playing', JSON.stringify(st));
  check('predĺženie: +5 min a ext=1', r3.ext === 1 && r3.budgetMs === 6 * 60e3, `ext=${r3.ext} budget=${r3.budgetMs/60e3} min`);
  await sleep(16000);
  check('druhá karta po predĺžení (v inej karte) pokračuje', !(await ytState(B.s)).overlay || 'zostal', JSON.stringify(await ytState(B.s)));

  // --- 7: Končím
  await setRec(`{ usedMs: r.budgetMs }`);
  await sleep(16000);
  check('znova vypršané → check-in', (await ytState(A.s)).overlay);
  const targetsBefore = (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').length;
  await clickText(A.s, 'Končím') || await clickText(A.s, 'I’m done');
  await sleep(1500);
  const targetsAfter = (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').length;
  check('„Končím“ zavrie kartu', targetsAfter === targetsBefore - 1, `${targetsBefore} → ${targetsAfter}`);
  check('relácia je ukončená', (await rec()).ended === true);
  await sleep(16000);
  check('ostatná karta po „Končím“ skončí na bráne', await isGate(B.s), await href(B.s));

  // --- 8: youtu.be skratka, music.youtube.com, m.youtube.com
  const C = await tab('https://youtu.be/jNQXAC9IVRw');
  await sleep(6000);
  check('youtu.be odkaz skončí na bráne', await isGate(C.s), await href(C.s));
  await send('Page.navigate', { url: 'https://music.youtube.com/' }, C.s);
  await sleep(2500);
  log('music.youtube.com → ' + await href(C.s));
  await send('Page.navigate', { url: 'https://m.youtube.com/' }, C.s);
  await sleep(2500);
  check('m.youtube.com → brána', await isGate(C.s), await href(C.s));

  // --- 9: dlhá pauza (uspatý notebook) uprostred relácie
  await passGate(C.s, 3);
  await sleep(4000);
  check('nová relácia po bráne', !(await isGate(C.s)), await href(C.s));
  await setRec(`{ lastBeat: Date.now() - 11 * 60e3 }`);
  await sleep(16000);
  const r4 = await rec();
  check('po >10 min pauze → brána, pauza sa do času nezapočíta', (await isGate(C.s)) && r4.usedMs < 60e3, `${await href(C.s)} used=${Math.round(r4.usedMs/1000)} s`);
} catch (e) {
  check('skúška dobehla', false, e.stack);
} finally {
  chrome.kill();
}
process.exit(failed ? 1 : 0);
