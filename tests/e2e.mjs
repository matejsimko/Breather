// Skúška naživo: načíta rozšírenie do Chrome s dočasným profilom (headless) a prejde celý tok.
// Sledovaná stránka je localhost (lokálny náhľadový server), takže nič nejde von.
import { spawn } from 'node:child_process';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Kópia rozšírenia s vopred povoleným localhost: dialóg s povolením sa v teste nedá odkliknúť.
const EXT = mkdtempSync(join(tmpdir(), 'breather-ext-'));
cpSync(process.argv[2], EXT, { recursive: true, filter: (src) => !/\/(\.git|\.claude|tests|node_modules)(\/|$)/.test(src) });
const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['*://localhost/*', '*://*.localhost/*'];
writeFileSync(join(EXT, 'manifest.json'), JSON.stringify(manifest));
const SITE = 'http://localhost:4173/tests/';
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--no-first-run', '--no-default-browser-check', '--mute-audio',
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

try {
  const { id } = await send('Extensions.loadUnpacked', { path: EXT });
  check('rozšírenie sa načítalo', !!id, id);

  let sw;
  for (let i = 0; i < 40 && !sw; i++) {
    await sleep(250);
    sw = (await send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(id));
  }
  const swS = await attach(sw.targetId);
  await sleep(500);
  const storage = (expr) => evalIn(swS, expr);
  check('predvolené nastavenia sa uložili pri inštalácii', (await storage(`chrome.storage.local.get('settings').then(s => s.settings.reasons.length)`)) === 4);
  const welcome = (await send('Target.getTargets')).targetInfos.find((x) => x.url.endsWith('/welcome.html'));
  check('po inštalácii sa otvorí úvodné nastavenie', !!welcome);
  check('bez povolenia (youtube.com) sa skript na stránky neregistruje', (await storage(`chrome.scripting.getRegisteredContentScripts().then(s => s.length)`)) === 0);
  check('bez povolenia svieti na ikone výkričník', (await storage(`chrome.action.getBadgeText({})`)) === '!');

  await storage(`chrome.storage.local.get('settings').then(({settings}) => {
    settings.sites = ['localhost'];
    settings.reasons[1].waitS = 1;
    return chrome.storage.local.set({ settings });
  })`);
  await sleep(500);
  const scripts = await storage(`chrome.scripting.getRegisteredContentScripts().then(s => s.map(x => [...x.matches].sort().join(' ')))`);
  check('po pridaní povolenej stránky sa skript zaregistruje len pre ňu', scripts.length === 1 && scripts[0] === '*://*.localhost/* *://localhost/*', JSON.stringify(scripts));
  check('s povolením výkričník zmizne', (await storage(`chrome.action.getBadgeText({})`)) === '');

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const page = await attach(targetId);
  await send('Page.enable', {}, page);
  const href = () => evalIn(page, 'location.href');

  // 1) vstup na sledovanú stránku presmeruje na bránu
  await send('Page.navigate', { url: SITE }, page);
  await sleep(1500);
  const gate = await href();
  check('sledovaná stránka presmeruje na bránu', gate.startsWith(`chrome-extension://${id}/gate.html?to=`), gate);
  check('brána ukáže dôvody', (await evalIn(page, `document.querySelectorAll('.reason').length`)) === 4);

  // 2) dôvod → dych (1 s) → rozhodnutie → vstup na 5 min
  await evalIn(page, `document.querySelectorAll('.reason')[1].click()`);
  await sleep(2500);
  check('po dychu príde rozhodnutie', (await evalIn(page, `!document.getElementById('s-choose').hidden`)) === true);
  await evalIn(page, `document.querySelector('#budgets button').click()`);
  await sleep(2000);
  check('po výbere času pustí na stránku', (await href()) === SITE, await href());

  const rec = () => storage(`chrome.storage.local.get(null).then(all => Object.values(all).find(r => r.outcome === 'entered'))`);
  let r = await rec();
  check('relácia je zapísaná', r?.plannedMin === 5 && r.reasonId === 'work', JSON.stringify(r));

  // 3) v tej istej relácii už brána neotravuje
  await send('Page.navigate', { url: SITE + '?druha' }, page);
  await sleep(1500);
  check('počas relácie sa brána neopakuje', (await href()) === SITE + '?druha');

  // 4) čas sa meria
  await sleep(16000);
  const used = (await rec()).usedMs;
  check('čas na stránke sa pripočítava', used > 10000, `${Math.round(used / 1000)} s`);

  // 5) po vypršaní rozpočtu príde check-in
  await storage(`chrome.storage.local.set({ ['v:${r.id}']: { ...${JSON.stringify(r)}, usedMs: ${r.budgetMs}, lastBeat: Date.now() } })`);
  await sleep(16000);
  check('po vypršaní času sa ukáže check-in', (await evalIn(page, `document.documentElement.lastElementChild.tagName`)) === 'DIV');

  // 6) nový pokus po vypršaní ide znova cez bránu
  await send('Page.navigate', { url: SITE + '?tretia' }, page);
  await sleep(1500);
  check('po vypršaní je nový vstup znova cez bránu', (await href()).includes('/gate.html?to='));
  check('brána ukáže zrkadlo (2. pokus dnes)', /2/.test(await evalIn(page, `document.getElementById('dots').ariaLabel`)), await evalIn(page, `document.querySelector('h1').innerText`));

  // 7) prehľad sa otvorí bez chyby
  await send('Page.navigate', { url: `chrome-extension://${id}/dashboard.html` }, page);
  await sleep(1500);
  check('prehľad sa vykreslí', (await evalIn(page, `document.getElementById('today').textContent`)).length > 0, await evalIn(page, `document.getElementById('today').textContent`));
} catch (e) {
  check('skúška dobehla', false, e.message);
} finally {
  chrome.kill();
}
process.exit(failed ? 1 : 0);
