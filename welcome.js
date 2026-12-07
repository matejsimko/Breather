import { defaults, normalizeSite, originsFor, localDate } from './core.js';
import { getSettings, saveSettings, applyTheme } from './store.js';
import { translator, translatePage } from './i18n.js';
import { addFigure, MIRROR, breathe } from './visual.js';

const $ = (id) => document.getElementById(id);
const show = (id) => document.querySelectorAll('.step').forEach((s) => { s.hidden = s.id !== id; });

const settings = await getSettings();
const t = translator(settings.lang);
translatePage(t, settings.lang);
applyTheme(settings.theme);

// Jazyk: zatiaľ nič nie je prispôsobené, takže aj dôvody prepneme do nového jazyka.
for (const radio of document.querySelectorAll('[name=lang]')) {
  radio.checked = radio.value === settings.lang;
  radio.onchange = async () => {
    await saveSettings({ ...defaults(radio.value), sites: settings.sites, why: settings.why, visual: settings.visual });
    location.reload();
  };
}

// Krok 1: stránky
const PRESETS = ['youtube.com', 'instagram.com', 'tiktok.com', 'reddit.com', 'x.com', 'facebook.com', 'netflix.com', 'twitch.tv'];
const chosen = new Set(settings.sites);

function addPick(site) {
  const b = Object.assign(document.createElement('button'), { className: 'pick', textContent: site });
  b.setAttribute('aria-pressed', chosen.has(site));
  b.onclick = () => {
    chosen.has(site) ? chosen.delete(site) : chosen.add(site);
    b.setAttribute('aria-pressed', chosen.has(site));
  };
  $('picks').append(b);
}
new Set([...PRESETS, ...settings.sites]).forEach(addPick);

$('other-form').onsubmit = (e) => {
  e.preventDefault();
  const site = normalizeSite($('other').value);
  $('other').value = '';
  if (!site || chosen.has(site)) return;
  chosen.add(site);
  if (!PRESETS.includes(site)) addPick(site);
  else document.querySelectorAll('.pick').forEach((b) => b.textContent === site && b.setAttribute('aria-pressed', true));
};

let granted = true;
$('sites-next').onclick = () => {
  $('pick-one').hidden = chosen.size > 0;
  if (!chosen.size) return;
  settings.sites = [...chosen];
  // request() musí ísť priamo z kliknutia. Mimo rozšírenia (náhľad) povolenie neriešime.
  const asked = globalThis.chrome?.permissions?.request({ origins: settings.sites.flatMap(originsFor) }) ?? Promise.resolve(true);
  asked.then(async (ok) => {
    granted = ok;
    await saveSettings(settings);
    show('s-why');
    $('why').focus();
  });
};

// Nápady sú len štart: klik ich vloží do poľa a prepíšeš si ich.
const idea = (text, onPick) => Object.assign(document.createElement('button'), { type: 'button', className: 'pick', textContent: text, onclick: onPick });

// Krok 2: tvoja veta (povinná, bez nej by brána nemala čím osloviť)
$('why').value = settings.why;
for (const text of t('w_why_ideas')) {
  $('why-ideas').append(idea(text, () => { $('why').value = text; $('why').focus(); }));
}
$('why-form').onsubmit = async (e) => {
  e.preventDefault();
  settings.why = $('why').value.trim();
  await saveSettings(settings);
  show('s-alts');
  document.querySelector('.alt-in').focus();
};

// Krok 3: vlastné alternatívy, ponúkne ich brána aj check-in pri dôvode „nudím sa“
const altInputs = [...document.querySelectorAll('.alt-in')];
const bored = settings.reasons.find((r) => r.id === 'bored');
for (const text of t('w_alt_ideas')) {
  $('alt-ideas').append(idea(text, () => {
    const empty = altInputs.find((x) => !x.value.trim()) ?? altInputs.at(-1);
    empty.value = text;
    empty.focus();
  }));
}
$('alts-form').onsubmit = async (e) => {
  e.preventDefault();
  const alts = altInputs.map((x) => x.value.trim()).filter(Boolean);
  $('alts-one').hidden = alts.length > 0;
  if (!alts.length) return;
  bored.alts = alts.map((label) => ({ label }));
  await saveSettings(settings);
  show('s-cap');
};

// Krok 4: denný strop, klesá odo dneška
for (const m of [60, 120, 180]) {
  $('caps').append(idea(`${m / 60} h`, async () => {
    settings.cap = { ...settings.cap, startMin: m, since: localDate(Date.now()) };
    await saveSettings(settings);
    show('s-visual');
  }));
}

// Krok 5: týpek alebo kamera, obe ako živá ukážka
await addFigure($('prev-figure'));
$('prev-camera').innerHTML = MIRROR;
breathe([$('prev-figure'), $('prev-camera')]);
for (const option of document.querySelectorAll('.option')) {
  option.onclick = async () => {
    const visual = option.dataset.visual;
    if (visual === 'camera') {
      try {
        (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks().forEach((track) => track.stop());
      } catch {
        $('cam-denied').hidden = false;
        return;
      }
    }
    settings.visual = visual;
    await saveSettings(settings);
    done();
  };
}

// Krok 6: hotovo
function done() {
  const site = settings.sites[0];
  $('done-lead').textContent = t('w_done_lead', { d: site });
  $('open-site').textContent = t('w_open', { d: site });
  $('open-site').href = `https://${site}/`;
  $('no-perm').hidden = granted;
  show('s-done');
}
