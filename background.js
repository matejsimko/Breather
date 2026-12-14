import { matchSite, lastEntered, sessionState, applyBeat, originsFor, extendWait, capMin, todayMs, localDate, GRACE_MS } from './core.js';
import { getSettings, saveSettings, getRecords, putRecord } from './store.js';
import { translator } from './i18n.js';

const gateUrl = (url) => chrome.runtime.getURL('gate.html') + '?to=' + encodeURIComponent(url);

async function stateFor(url) {
  const settings = await getSettings();
  const site = matchSite(url, settings.sites);
  if (!site) return null;
  const records = await getRecords();
  const rec = lastEntered(records, site);
  const now = Date.now();
  const cap = capMin(settings.cap, now);
  const usedToday = todayMs(records, now);
  // Denný strop platí pre všetko okrem „idem po konkrétnu vec“.
  const capLeftMs = !rec || rec.reasonId === 'find' ? Infinity : cap * 60e3 - usedToday;
  const capped = capLeftMs <= 0;
  let state = sessionState(rec, now);
  if (state === 'ok' && capped) state = 'expired';
  return { rec, state, capped, cap, capLeftMs, usedToday, now };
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
    await chrome.scripting.unregisterContentScripts({ ids: ['breather', 'nadych'] }).catch(() => {});
    if (granted.length) {
      await chrome.scripting.registerContentScripts([
        { id: 'breather', js: ['content.js'], matches: granted, runAt: 'document_start' },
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
  const targetUrl = (msg.type === 'finish' && msg.url) ? msg.url : sender.url;
  const targetTabId = (msg.type === 'finish' && msg.tabId) ? msg.tabId : sender.tab?.id;
  const s = await stateFor(targetUrl);
  if (!s) return { state: 'off' };
  const { rec, now, cap } = s;

  if (msg.type === 'end') {
    if (!rec) return {};
    // Koniec videa v starom režime „Dopozerať“ nesmie ukončiť novšiu reláciu (napr. pass z inej karty).
    if (msg.fromFinish && (rec.ended || rec.finishTab !== sender.tab.id)) return { state: s.state };
    rec.ended = true;
    delete rec.finishTab;
    await putRecord(rec);
    // alternatíva s odkazom (napr. prednášky) sa otvorí v tej istej karte
    if (msg.go) chrome.tabs.update(sender.tab.id, { url: msg.go });
    else chrome.tabs.remove(sender.tab.id);
    return {};
  }
  if (msg.type === 'extend') {
    if (!rec || rec.ended) {
      chrome.tabs.update(sender.tab.id, { url: gateUrl(sender.url) });
      return { state: 'gate' };
    }
    if (s.capped) return { state: 'expired' };
    rec.budgetMs = rec.usedMs + msg.min * 60e3;
    rec.ext += 1;
    rec.extMin = (rec.extMin ?? 0) + msg.min;
    rec.lastBeat = now;
    delete rec.finishTab;
    await putRecord(rec);
    return { state: 'ok' };
  }

  // Dopozerať a zavrieť: najprv 30 s dychu v karte brány vedľa, tá potom vráti kartu s videom.
  if (msg.type === 'breathe') {
    if (!rec || rec.ended) {
      chrome.tabs.update(sender.tab.id, { url: gateUrl(sender.url) });
      return { state: 'gate' };
    }
    // Ak medzitým začala nová aktívna relácia alebo predĺženie z inej karty, netreba dýchať.
    if (s.state === 'ok') return { state: 'ok', focus: rec.focus, leftMs: Math.min(rec.budgetMs - rec.usedMs, s.capLeftMs) };
    rec.lastBeat = now; // počas 30 s dychu nevyprší GRACE_MS
    await putRecord(rec);
    const url = gateUrl(sender.url) + '&finish=' + sender.tab.id;
    const existing = (await chrome.tabs.query({ url: chrome.runtime.getURL('gate.html') + '*' }))
      .find((t) => new URL(t.url).searchParams.get('finish') === String(sender.tab.id));
    if (existing) chrome.tabs.update(existing.id, { active: true });
    else chrome.tabs.create({ url, index: sender.tab.index + 1, openerTabId: sender.tab.id });
    return { state: 'breathe' };
  }

  // Po dychu: táto karta ide bez limitu, kým video neskončí (potom pošle 'end').
  if (msg.type === 'finish') {
    if (!rec || rec.ended) {
      if (targetTabId) chrome.tabs.update(targetTabId, { url: gateUrl(targetUrl) });
      return { state: 'gate' };
    }
    // Ak medzitým začala nová aktívna relácia alebo predĺženie z inej karty, neprepíname do finish.
    if (s.state === 'ok') return { state: 'ok', focus: rec.focus, leftMs: Math.min(rec.budgetMs - rec.usedMs, s.capLeftMs) };
    rec.finishTab = targetTabId;
    rec.lastBeat = now;
    await putRecord(rec);
    return { state: 'finish', focus: rec.focus };
  }

  // msg.type === 'beat' (počíta čas) alebo 'peek' (len stav, kým visí check-in)
  if (rec && !rec.ended && rec.finishTab === sender.tab.id) {
    if (msg.type === 'beat') {
      if (msg.resume || now - rec.lastBeat > GRACE_MS) rec.lastBeat = now;
      else applyBeat(rec, now);
      await putRecord(rec);
    }
    return { state: 'finish', focus: rec.focus };
  }
  if (s.state === 'gate') {
    chrome.tabs.update(sender.tab.id, { url: gateUrl(sender.url) });
    return { state: 'gate' };
  }
  if (msg.type === 'peek' && msg.busy) {
    rec.lastBeat = now; // počas aktívneho odpočtu v check-ine nevyprší GRACE_MS
    await putRecord(rec);
  }
  if (s.state === 'ok' && msg.type === 'beat') {
    if (msg.resume) rec.lastBeat = now; // čas, keď karta nebola v popredí, sa nepočíta
    else applyBeat(rec, now);
    await putRecord(rec);
  }
  const usedToday = s.state === 'ok' && msg.type === 'beat' ? todayMs(await getRecords(), now) : s.usedToday;
  const left = rec.reasonId === 'find' ? Infinity : cap * 60e3 - usedToday;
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
    todayMin: state === 'expired' ? Math.round(usedToday / 60e3) : 0,
  };
}
