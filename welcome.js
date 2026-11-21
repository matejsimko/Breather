import { defaults, normalizeSite, originsFor } from './core.js';
import { getSettings, saveSettings } from './store.js';
import { translator, translatePage } from './i18n.js';

const $ = (id) => document.getElementById(id);
const show = (id) => document.querySelectorAll('.step').forEach((s) => { s.hidden = s.id !== id; });

const settings = await getSettings();
const t = translator(settings.lang);
translatePage(t, settings.lang);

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

// Krok 2: tvoja veta
$('why').value = settings.why;
$('why-form').onsubmit = async (e) => {
  e.preventDefault();
  settings.why = $('why').value.trim();
  await saveSettings(settings);
  show('s-visual');
};
$('why-skip').onclick = () => show('s-visual');

// Krok 3: týpek alebo kamera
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

// Krok 4: hotovo
function done() {
  const site = settings.sites[0];
  $('done-lead').textContent = t('w_done_lead', { d: site });
  $('open-site').textContent = t('w_open', { d: site });
  $('open-site').href = `https://${site}/`;
  $('no-perm').hidden = granted;
  show('s-done');
}
