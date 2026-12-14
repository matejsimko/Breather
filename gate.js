import { matchSite, lastEntered, summarize, breath, originsFor, capMin, todayMs, PASS, passesLeft } from './core.js';
import { getSettings, getRecords, putRecord, applyTheme } from './store.js';
import { translator, translatePage } from './i18n.js';
import { addFigure } from './visual.js';

const $ = (id) => document.getElementById(id);
const mins = (ms) => Math.round(ms / 60e3);
const show = (id) => document.querySelectorAll('.step').forEach((s) => { s.hidden = s.id !== id; });

const to = new URLSearchParams(location.search).get('to');
// Dopozerať: brána otvorená z check-inu na videu, len 30 s dychu a potom späť na video.
const finishTab = +new URLSearchParams(location.search).get('finish');
const FINISH_WAIT_S = 30;
const settings = await getSettings();
const records = await getRecords();
const site = matchSite(to, settings.sites);
const t = translator(settings.lang);
translatePage(t, settings.lang);
applyTheme(settings.theme);
await addFigure($('stage'));

// Bez prístupu k stránke nebeží content.js: nemeria sa čas, nepríde check-in ani režim bez feedu.
// Preto si ho vypýtame tu, pri výbere minút. request() musí ísť synchrónne z kliknutia.
const perms = globalThis.chrome?.permissions;
const hasAccess = !perms || await perms.contains({ origins: originsFor(site) });

// Pokus sa uloží až po výbere dôvodu. Kým nezvolíš čas, počíta sa ako odchod.
const rec = { id: crypto.randomUUID(), t: Date.now(), site, outcome: 'left' };
let reason;
let altIndex = 0;

// Krok 1: zrkadlo a dôvody
const today = summarize(records, Date.now()).today;
const spent = today.usedMs >= 60e3;
$('spent').className = spent ? 'hot' : 'calm';
$('spent').textContent = spent
  ? t('spent', { m: mins(today.usedMs) })
  : t(today.attempts ? 'clean_left' : 'clean_day');

// Dnešné skóre: bodka za každý pokus (✓ odišiel, – išiel tam) a prázdna bodka pre toto rozhodnutie.
const midnight = new Date().setHours(0, 0, 0, 0);
const todays = records.filter((r) => r.t >= midnight).sort((a, b) => a.t - b.t);
const MAX_DOTS = 10;
for (const r of todays.slice(-MAX_DOTS)) {
  const win = r.outcome === 'left';
  $('dots').append(Object.assign(document.createElement('i'), { className: win ? 'win' : 'loss', textContent: win ? '✓' : '–' }));
}
$('dots').append(Object.assign(document.createElement('i'), { className: 'now' }));
if (todays.length > MAX_DOTS) $('dots').prepend(Object.assign(document.createElement('span'), { className: 'more', textContent: `+${todays.length - MAX_DOTS}` }));
$('dots').ariaLabel = today.attempts ? t('count_n', { n: today.attempts + 1 }) : t('count_first');

// Sľub verzus realita z minulej návštevy.
const prev = lastEntered(records, site);
if (prev && prev.usedMs > (prev.plannedMin + 1) * 60e3) {
  $('gap-said').textContent = t('gap_said', { p: prev.plannedMin });
  $('gap-real').textContent = t('gap_real', { u: mins(prev.usedMs) });
  $('gap').hidden = false;
}

// Denný strop: koľko zostáva, a keď je minutý, dnu už len po konkrétnu vec.
const cap = capMin(settings.cap, Date.now());
const capLeftMs = cap * 60e3 - todayMs(records, Date.now());
const capped = capLeftMs <= 0;
const capLeft = capped ? 0 : Math.max(1, mins(capLeftMs));
$('cap').textContent = t(capped ? 'cap_hit' : 'cap_left', { c: cap, l: capLeft });
$('cap').classList.toggle('hot', capped);
const allowed = (r) => !capped || r.id === 'find';
const passes = passesLeft(records, Date.now());
const hasPass = (r) => r.id === PASS.reasonId && passes > 0;

const ICONS = {
  find: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>',
  work: '<path d="M3 5.5c3-1.4 6-1.4 9 .5v14c-3-1.9-6-1.9-9-.5zM21 5.5c-3-1.4-6-1.4-9 .5v14c3-1.9 6-1.9 9-.5z"/>',
  food: '<path d="M3 12h18a9 9 0 0 1-18 0z"/><path d="M9 8.5c-1-1.5 1-2.5 0-4.5M14 8.5c-1-1.5 1-2.5 0-4.5"/>',
  bored: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  other: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
};
const maxWait = Math.max(...settings.reasons.map((r) => r.waitS), 1);

settings.reasons.forEach((r, i) => {
  const card = document.createElement('button');
  card.className = 'reason';
  card.innerHTML = `
    <kbd>${i + 1}</kbd>
    <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[r.id] ?? ICONS.other}</svg>
    <span class="label"></span>
    <span class="meta">
      <span class="wait"></span>
      <span class="wait-bar"><i style="width:${(r.waitS / maxWait) * 100}%"></i></span>
    </span>`;
  card.querySelector('.label').textContent = r.label;
  card.querySelector('.wait').textContent = `${r.waitS} s`;
  card.querySelector('.wait').ariaLabel = t('wait_aria', { s: r.waitS });
  if (r.focus) card.querySelector('.meta').prepend(Object.assign(document.createElement('span'), { className: 'tag', textContent: t('focus_tag') }));
  if (hasPass(r)) {
    card.querySelector('.wait').textContent = t('pass_now', { p: PASS.min });
    card.querySelector('.wait').ariaLabel = '';
    card.querySelector('.wait-bar i').style.width = '0';
    card.querySelector('.meta').prepend(Object.assign(document.createElement('span'), { className: 'tag', textContent: t('pass_tag', { n: passes, m: PASS.perDay }) }));
  }
  card.disabled = !allowed(r);
  card.onclick = () => pick(r);
  $('reasons').append(card);
});

addEventListener('keydown', (e) => {
  const r = settings.reasons[e.key - 1];
  if (!r || !allowed(r) || $('s-why').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault(); // inak by sa číslica napísala do poľa s poznámkou
  pick(r);
});

let entering = false;
function pick(r) {
  if (entering) return;
  reason = { ...r, alts: r.alts.filter((a) => a.label) }; // rozpísané prázdne riadky z nastavení preskoč
  rec.reasonId = r.id;
  rec.waitS = r.waitS;
  // Pass: hneď dnu, bez dychu a kamery. request() musí ísť synchrónne z kliknutia.
  if (hasPass(r)) {
    entering = true;
    rec.pass = true;
    return (hasAccess ? Promise.resolve() : perms.request({ origins: originsFor(site) })).finally(() => enter(PASS.min));
  }
  if (!r.needsNote) return startBreath();
  show('s-note');
  $('note').focus();
}

$('note-form').onsubmit = (e) => {
  e.preventDefault();
  rec.note = $('note').value.trim();
  startBreath();
};

const SAY = t('say');

// Krok 2: dych. Čas plynie len keď je táto karta aj jej okno vo fokuse (pri dvoch monitoroch nestačí, že je okno viditeľné).
async function startBreath() {
  if (!finishTab) await putRecord(rec); // dych pred dopozeraním nie je nový pokus o vstup
  show('s-breath');
  const stage = $('stage');
  const total = reason.waitS * 1000;

  let stream;
  if (settings.visual === 'camera') {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: true });
      $('cam').srcObject = stream;
      stage.classList.add('cam');
    } catch { /* bez povolenia kamery ostane postavička */ }
  }

  let elapsed = 0;
  let last = performance.now();
  let said = -1;
  const offset = Math.floor(Math.random() * SAY.length);
  requestAnimationFrame(function frame(now) {
    if (document.hasFocus()) elapsed += Math.min(now - last, 100);
    last = now;
    const { phase, b } = breath(elapsed);
    const cycle = Math.floor(elapsed / 10000);
    if (cycle !== said) { // s každým nádychom nová veta
      said = cycle;
      $('say').textContent = SAY[(offset + cycle) % SAY.length];
      $('say').animate([{ opacity: 0 }, { opacity: 1 }], 700);
    }
    stage.style.setProperty('--b', b.toFixed(3));
    $('s-breath').dataset.phase = phase;
    $('fill').style.transform = `scaleX(${Math.min(1, elapsed / total)})`;
    $('left').textContent = t('left', { s: Math.max(0, Math.ceil((total - elapsed) / 1000)) });
    if (elapsed < total) return requestAnimationFrame(frame);
    stream?.getTracks().forEach((t) => t.stop());
    finishTab ? backToVideo() : choose();
  });
}

// Krok 3: rozhodnutie
function choose() {
  $('why').textContent = settings.why || t('why_default');
  $('why-by').hidden = !settings.why;
  altIndex = Math.floor(Math.random() * reason.alts.length);
  $('alt-next').hidden = reason.alts.length < 2;
  renderAlt();
  show('s-choose');
}

const ALT_ICONS = {
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  body: '<path d="M6 8v8M18 8v8M3 10v4M21 10v4M6 12h12"/>',
  book: ICONS.work,
  leave: '<path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10"/>',
  other: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
};
const altIcon = (alt) => {
  if (!alt) return ALT_ICONS.leave;
  if (alt.url) return ALT_ICONS.play;
  if (/drep|klik|squat|push|cvi|beh|run|walk|prech|kolo/i.test(alt.label)) return ALT_ICONS.body;
  if (/knih|book|čít|read|strán|page/i.test(alt.label)) return ALT_ICONS.book;
  return ALT_ICONS.other;
};

function renderAlt() {
  const alt = reason.alts[altIndex];
  $('alt-ico').innerHTML = altIcon(alt);
  $('alt-label').textContent = alt ? alt.label : t('not_going');
  $('alt').querySelector('small').hidden = !alt;
}

$('alt-next').onclick = () => {
  altIndex = (altIndex + 1) % reason.alts.length;
  renderAlt();
};

$('alt').onclick = async () => {
  const alt = reason.alts[altIndex];
  if (!alt) return win();
  rec.alt = { label: alt.label, done: !!alt.url };
  await putRecord(rec);
  if (alt.url) return location.replace(alt.url);
  $('do-label').textContent = alt.label + '.';
  show('s-do');
};

$('done').onclick = async () => {
  rec.alt.done = true;
  await putRecord(rec);
  win();
};

// Bez prístupu sa nemeria čas: musí to byť vidieť, inak limit ticho neplatí.
if (!hasAccess) {
  $('no-access').textContent = t('no_access', { d: site });
  $('no-access').hidden = false;
}
for (const m of settings.budgets) {
  const b = document.createElement('button');
  b.className = 'budget';
  b.innerHTML = `<b>${m}</b><span>min</span>`;
  b.onclick = () => {
    if (entering) return;
    entering = true;
    (hasAccess ? Promise.resolve() : perms.request({ origins: originsFor(site) })).finally(() => enter(m));
  };
  $('budgets').append(b);
}

async function enter(plannedMin) {
  const now = Date.now();
  Object.assign(rec, {
    t: now, // aby staršia otvorená karta s bránou neprehrala v lastEntered s medzitým skončenou reláciou
    outcome: 'entered',
    plannedMin,
    budgetMs: plannedMin * 60e3,
    usedMs: 0,
    lastBeat: now,
    ext: 0,
    focus: !!reason.focus,
  });
  await putRecord(rec);
  // content.js musí byť zaregistrovaný skôr, než sa stránka načíta
  if (!hasAccess) await chrome.runtime.sendMessage({ type: 'sync' });
  location.replace(to);
}

function win() {
  const s = summarize([...records, rec], Date.now());
  $('win-sub').innerHTML = t('win_sub', { w: s.today.wins, a: s.today.attempts, t: s.totalWins });
  show('s-win');
}

document.querySelectorAll('.close').forEach((b) => {
  b.onclick = () => chrome.tabs.getCurrent((tab) => chrome.tabs.remove(tab.id));
});

if (finishTab) {
  reason = { waitS: settings.finishWaitS ?? FINISH_WAIT_S };
  startBreath();
}

async function backToVideo() {
  // Najprv zapíšeme finishTab priamo v backgrounde, potom aktivujeme kartu s videom a spustíme prehrávanie.
  const res = await chrome.runtime.sendMessage({ type: 'finish', tabId: finishTab, url: to }).catch(() => null);
  await chrome.tabs.update(finishTab, { active: true }).catch(() => {});
  if (res?.state === 'finish') {
    await chrome.tabs.sendMessage(finishTab, { type: 'breathed' }).catch(() => {});
  }
  chrome.tabs.getCurrent((tab) => tab && chrome.tabs.remove(tab.id));
}
