import { matchSite, lastEntered, sessionState, applyBeat, originsFor, extendWait, capMin, todayMs, localDate } from './core.js';
import { getSettings, saveSettings, getRecords, putRecord } from './store.js';
import { translator } from './i18n.js';

const gateUrl = (url) => chrome.runtime.getURL('gate.html') + '?to=' + encodeURIComponent(url);

async function stateFor(url) {
  const site = matchSite(url, (await getSettings()).sites);
  if (!site) return null;
  const rec = lastEntered(await getRecords(), site);
  return { rec, state: sessionState(rec, Date.now()) };
}

// content.js číta nastavenia priamo zo storage, preto tam musia byť od inštalácie.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) await saveSettings(await getSettings());
  // Denný strop začne klesať odo dňa, keď sa objavil.
  const s = await getSettings();
  if (!s.cap.since) await saveSettings({ ...s, cap: { ...s.cap, since: localDate(Date.now()) } });
  if (reason === 'install') chrome.tabs.create({ url: 'welcome.html' });
  syncScripts();
  startHeal();
});
chrome.runtime.onStartup.addListener(() => { syncScripts(); startHeal(); });

// Karta otvorená pred reloadom rozšírenia (alebo kde skript inak nebeží) by nemala limit.
// Každých 30 s sa ozveme každej sledovanej karte; ktorá neodpovie, dostane content.js znova.
function startHeal() {
  chrome.alarms.create('heal', { periodInMinutes: 0.5 });
  heal();
}
chrome.alarms.onAlarm.addListener((a) => a.name === 'heal' && heal());
async function heal() {
  const { sites } = await getSettings();
  const tabs = await chrome.tabs.query({ url: sites.flatMap(originsFor) });
  for (const tab of tabs) {
    const alive = await chrome.tabs.sendMessage(tab.id, { type: 'ping' }).catch(() => false);
    if (!alive) chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] }).catch(console.error);
  }
}

// content.js beží len na pridaných stránkach, ku ktorým používateľ povolil prístup.
// Bez povolenia brána funguje (stačí webNavigation), len sa nemeria čas a nepríde check-in.
let queue = Promise.resolve();
function syncScripts() {
  queue = queue.then(async () => {
    const granted = [];
    const missing = [];
    const settings = await getSettings();
    for (const site of settings.sites) {
      if (await chrome.permissions.contains({ origins: originsFor(site) })) granted.push(...originsFor(site));
      else missing.push(site);
    }
    // Výkričník na ikone: bez prístupu limit ticho neplatí.
    chrome.action.setBadgeBackgroundColor({ color: '#ff6b3d' });
    chrome.action.setBadgeText({ text: missing.length ? '!' : '' });
    chrome.action.setTitle({ title: missing.length ? translator(settings.lang)('badge_missing', { d: missing.join(', ') }) : 'Breather' });
    await chrome.scripting.unregisterContentScripts({ ids: ['nadych'] }).catch(() => {});
    if (granted.length) {
      await chrome.scripting.registerContentScripts([
        { id: 'nadych', js: ['content.js'], matches: granted, runAt: 'document_start' },
      ]);
    }
  }).catch(console.error);
}

chrome.storage.onChanged.addListener((changes) => changes.settings && syncScripts());
chrome.permissions.onAdded.addListener(syncScripts);
chrome.permissions.onRemoved.addListener(syncScripts);

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// Brána ešte pred načítaním stránky. Prerender preskakujeme, zachytí ho tiknutie z content.js.
chrome.webNavigation.onBeforeNavigate.addListener(async (d) => {
  if (d.frameId !== 0 || d.documentLifecycle !== 'active') return;
  const s = await stateFor(d.url);
  if (s && s.state !== 'ok') chrome.tabs.update(d.tabId, { url: gateUrl(d.url) });
});

// Správy z viacerých kariet spracúvame po jednej: čítanie a zápis záznamu sa nesmú prekrývať,
// inak by tiknutie z jednej karty prepísalo predĺženie z druhej.
let lock = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const run = lock.then(() => handle(msg, sender));
  lock = run.catch(console.error);
  run.then(reply, () => reply({ state: 'off' }));
  return true;
});

async function handle(msg, sender) {
  if (msg.type === 'sync') {
    syncScripts();
    await queue;
    return {};
  }
  const s = await stateFor(sender.url);
  if (!s) return { state: 'off' };
  const { rec } = s;
  const now = Date.now();
  // Denný strop platí pre všetko okrem „idem po konkrétnu vec“.
  const cap = capMin((await getSettings()).cap, now);
  const capLeft = async () => (rec.reasonId === 'find' ? Infinity : cap * 60e3 - todayMs(await getRecords(), now));

  if (msg.type === 'end') {
    rec.ended = true;
    await putRecord(rec);
    // alternatíva s odkazom (napr. prednášky) sa otvorí v tej istej karte
    if (msg.go) chrome.tabs.update(sender.tab.id, { url: msg.go });
    else chrome.tabs.remove(sender.tab.id);
    return {};
  }
  if (msg.type === 'extend') {
    if ((await capLeft()) <= 0) return { state: 'expired' };
    rec.budgetMs = rec.usedMs + msg.min * 60e3;
    rec.ext += 1;
    rec.extMin = (rec.extMin ?? 0) + msg.min;
    rec.lastBeat = now;
    await putRecord(rec);
    return { state: 'ok' };
  }

  // Dopozerať a zavrieť: táto karta ide bez limitu, kým video neskončí (potom pošle 'end').
  if (msg.type === 'finish') {
    rec.finishTab = sender.tab.id;
    rec.lastBeat = now;
    await putRecord(rec);
    return { state: 'finish' };
  }

  // msg.type === 'beat' (počíta čas) alebo 'peek' (len stav, kým visí check-in)
  if (s.state !== 'gate' && rec.finishTab === sender.tab.id) {
    if (msg.type === 'beat') {
      if (msg.resume) rec.lastBeat = now;
      else applyBeat(rec, now);
      await putRecord(rec);
    }
    return { state: 'finish', focus: rec.focus };
  }
  if (s.state === 'gate') {
    chrome.tabs.update(sender.tab.id, { url: gateUrl(sender.url) });
    return { state: 'gate' };
  }
  if (s.state === 'ok' && msg.type === 'beat') {
    if (msg.resume) rec.lastBeat = now; // čas, keď karta nebola v popredí, sa nepočíta
    else applyBeat(rec, now);
    await putRecord(rec);
  }
  const left = await capLeft();
  const capped = left <= 0;
  let state = sessionState(rec, now);
  if (state === 'ok' && capped) state = 'expired';
  return {
    state,
    capped,
    capMin: cap,
    leftMs: Math.min(rec.budgetMs - rec.usedMs, left),
    focus: rec.focus,
    note: rec.note,
    ext: rec.ext,
    plannedMin: rec.plannedMin,
    usedMin: Math.round(rec.usedMs / 60e3),
    reasonId: rec.reasonId,
    waitS: extendWait(rec, rec.ext),
    nextWaitS: extendWait(rec, rec.ext + 1),
    todayMin: state === 'expired' ? Math.round(todayMs(await getRecords(), now) / 60e3) : 0,
  };
}
