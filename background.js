import { matchSite, lastEntered, sessionState, applyBeat, originsFor } from './core.js';
import { getSettings, saveSettings, getRecords, putRecord } from './store.js';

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
  if (reason === 'install') chrome.tabs.create({ url: 'welcome.html' });
  syncScripts();
});

// content.js beží len na pridaných stránkach, ku ktorým používateľ povolil prístup.
// Bez povolenia brána funguje (stačí webNavigation), len sa nemeria čas a nepríde check-in.
let queue = Promise.resolve();
function syncScripts() {
  queue = queue.then(async () => {
    const granted = [];
    for (const site of (await getSettings()).sites) {
      if (await chrome.permissions.contains({ origins: originsFor(site) })) granted.push(...originsFor(site));
    }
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

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(reply);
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

  if (msg.type === 'end') {
    rec.ended = true;
    await putRecord(rec);
    chrome.tabs.remove(sender.tab.id);
    return {};
  }
  if (msg.type === 'extend') {
    rec.budgetMs += 5 * 60e3;
    rec.ext += 1;
    rec.lastBeat = now;
    await putRecord(rec);
    return { state: 'ok' };
  }

  // msg.type === 'beat'
  if (s.state === 'gate') {
    chrome.tabs.update(sender.tab.id, { url: gateUrl(sender.url) });
    return { state: 'gate' };
  }
  if (s.state === 'ok') {
    if (msg.resume) rec.lastBeat = now; // čas, keď karta nebola v popredí, sa nepočíta
    else applyBeat(rec, now);
    await putRecord(rec);
  }
  return {
    state: sessionState(rec, now),
    focus: rec.focus,
    note: rec.note,
    ext: rec.ext,
    plannedMin: rec.plannedMin,
    usedMin: Math.round(rec.usedMs / 60e3),
  };
}
