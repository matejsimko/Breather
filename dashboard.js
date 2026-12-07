import { summarize, normalizeSite, originsFor } from './core.js';
import { getSettings, saveSettings, getRecords } from './store.js';
import { translator, translatePage } from './i18n.js';

const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};
const fmt = (ms) => {
  const m = Math.round(ms / 60e3);
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
};

const settings = await getSettings();
const records = await getRecords();
const s = summarize(records, Date.now());
const lang = settings.lang;
const t = translator(lang);
translatePage(t, lang);
const reasonName = (id) => settings.reasons.find((r) => r.id === id)?.label ?? t('deleted_reason');

// ---------- Prehľad ----------

$('today').textContent = s.today.attempts
  ? t('today', { w: s.today.wins, a: s.today.attempts })
  : t('today_none');

const diff = s.week.usedMs - s.prevWeek.usedMs;
const trend = $('trend');
if (!s.prevWeek.attempts) {
  trend.textContent = t('week_total', { t: fmt(s.week.usedMs) });
  trend.className = 'muted';
} else if (diff <= 0) {
  trend.textContent = t('less', { t: fmt(-diff) });
  trend.className = 'calm';
} else {
  trend.textContent = t('more', { t: fmt(diff) });
  trend.className = 'hot';
}

$('insight').textContent = s.peakHour == null
  ? t('insight_empty')
  : t('insight_peak', { h: s.peakHour });

// Kruh: podiel odchodov za 7 dní. Zelené = odišiel, tlmená oranžová = išiel tam.
const RING = 2 * Math.PI * 52;
const share = s.week.attempts ? s.week.wins / s.week.attempts : 0;
$('ring-fg').style.strokeDasharray = `${RING * share} ${RING}`;
$('ring-bg').classList.toggle('empty', !s.week.attempts);
$('ring-num').textContent = s.week.attempts ? t('of', { a: s.week.wins, b: s.week.attempts }) : '–';
$('ring').ariaLabel = `${$('ring-num').textContent} ${t('ring_label')}`;

$('t-wins').textContent = `${s.totalWins}×`;
$('t-best').textContent = `${s.bestDayWins}×`;
$('t-kept').textContent = t('of', { a: s.kept, b: s.entered });
$('t-saved').textContent = fmt(s.savedMs);

// items: { value (ms), label, sub, tip, show }
function bars(el, items) {
  const max = Math.max(...items.map((i) => i.value));
  if (!max) return el.replaceChildren(h('p', { className: 'muted', textContent: t('no_data') }));
  el.replaceChildren(
    h('div', { className: 'bars' }, ...items.map((i) => {
      const bar = h('div', { className: 'bar' });
      bar.style.height = `calc((100% - 1.5rem) * ${i.value / max})`;
      const col = h('div', { className: 'col' }, ...(i.show ? [h('span', { className: 'val', textContent: fmt(i.value) })] : []), bar);
      col.dataset.tip = i.tip;
      return col;
    })),
    h('div', { className: 'xs' }, ...items.map((i) => h('span', { textContent: i.label }, ...(i.sub ? [h('small', { textContent: i.sub })] : [])))),
  );
}

const dayMax = Math.max(...s.days.map((d) => d.usedMs));
bars($('c-days'), s.days.map((d, i) => ({
  value: d.usedMs,
  label: new Date(d.t).toLocaleDateString(lang, { weekday: 'short' }),
  sub: d.attempts ? t('of', { a: d.wins, b: d.attempts }) : '',
  tip: `${new Date(d.t).toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'numeric' })} · ${fmt(d.usedMs)}`,
  show: d.usedMs > 0 && (i === 6 || d.usedMs === dayMax),
})));

bars($('c-hours'), s.byHour.map((ms, hour) => ({
  value: ms,
  label: hour % 6 === 0 ? `${hour}:00` : '',
  tip: t('hour_tip', { a: hour, b: hour + 1, t: fmt(ms) }),
  show: hour === s.peakHour,
})));

const reasonRows = Object.entries(s.byReason).sort((a, b) => b[1].usedMs - a[1].usedMs);
const reasonMax = Math.max(1, ...reasonRows.map(([, t]) => t.usedMs));
$('c-reasons').replaceChildren(...(reasonRows.length
  ? reasonRows.map(([id, n]) => {
    const fill = h('div', { className: 'fill' });
    fill.style.width = `${(n.usedMs / reasonMax) * 100}%`;
    return h('div', { className: 'hrow' },
      h('div', { textContent: reasonName(id) }, h('small', { textContent: t('left_of', { w: n.wins, a: n.attempts }) })),
      h('div', { className: 'track' }, fill),
      h('div', { className: 'num', textContent: fmt(n.usedMs) }));
  })
  : [h('p', { className: 'muted', textContent: t('no_data') })]));

function download(name, text, type) {
  h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }).click();
}

$('json').onclick = () => download('breather-backup.json', JSON.stringify({ settings, records }, null, 2), 'application/json');

$('csv').onclick = () => {
  const cell = (v) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const head = t('csv_head');
  const rows = [...records].sort((a, b) => a.t - b.t).map((r) => [
    new Date(r.t).toLocaleString(lang), r.site, reasonName(r.reasonId),
    t(r.outcome === 'left' ? 'out_left' : 'out_entered'),
    r.plannedMin, r.usedMs == null ? '' : Math.round(r.usedMs / 60e3), r.ext,
    r.alt?.label, r.alt ? t(r.alt.done ? 'yes' : 'no') : '', r.note,
  ]);
  download('breather-data.csv', [head, ...rows].map((row) => row.map(cell).join(',')).join('\n'), 'text/csv');
};

// ---------- Nastavenia ----------

function save() {
  saveSettings(settings);
  $('saved').animate([{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], 1400);
}

const xButton = (title, onclick) => h('button', { className: 'x', textContent: '×', title, onclick });
const textInput = (obj, key, props) => h('input', {
  value: obj[key] ?? '',
  ...props,
  onchange: (e) => { obj[key] = e.target.value.trim(); save(); },
});

// Mimo rozšírenia (náhľad cez localhost) chrome.permissions nie je, tam sa tvárime, že je povolené.
const perms = globalThis.chrome?.permissions;
const hasAccess = (d) => (perms ? perms.contains({ origins: originsFor(d) }) : Promise.resolve(true));
// request() musí ísť priamo z kliknutia, preto ho voláme synchrónne v obsluhe udalosti.
const askAccess = (d) => (perms ? perms.request({ origins: originsFor(d) }) : Promise.resolve(true));

async function renderSites() {
  const access = await Promise.all(settings.sites.map(hasAccess));
  $('grant-hint').hidden = access.every(Boolean);
  $('sites').replaceChildren(...settings.sites.map((d, i) => h('span', { className: access[i] ? 'chip' : 'chip warn' },
    d,
    ...(access[i] ? [] : [h('button', {
      className: 'grant', textContent: t('grant'),
      onclick: () => askAccess(d).then(renderSites),
    })]),
    xButton(t('remove', { d }), () => {
      settings.sites.splice(i, 1);
      perms?.remove({ origins: originsFor(d) });
      save();
      renderSites();
    }))));
}

$('site-form').onsubmit = (e) => {
  e.preventDefault();
  const d = normalizeSite($('site-new').value);
  if (!d || settings.sites.includes(d)) return;
  const asked = askAccess(d);
  settings.sites.push(d);
  $('site-new').value = '';
  save();
  asked.finally(renderSites);
};

for (const radio of document.querySelectorAll('[name=lang]')) {
  radio.checked = radio.value === lang;
  radio.onchange = async () => {
    settings.lang = radio.value;
    await saveSettings(settings);
    location.reload();
  };
}

$('why').value = settings.why;
$('why').onchange = (e) => { settings.why = e.target.value.trim(); save(); };

const visualNote = $('visual-note');
for (const radio of document.querySelectorAll('[name=visual]')) {
  radio.checked = radio.value === settings.visual;
  radio.onchange = async () => {
    visualNote.hidden = true;
    if (radio.value === 'camera') {
      // povolenie si vypýtame hneď tu, nie až uprostred dychu
      try {
        (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks().forEach((t) => t.stop());
      } catch {
        document.querySelector('[name=visual][value=figure]').checked = true;
        visualNote.hidden = false;
        return;
      }
    }
    settings.visual = radio.value;
    save();
  };
}

$('budgets').value = settings.budgets.join(', ');
$('budgets').onchange = (e) => {
  const mins = e.target.value.split(/[,\s]+/).map(Number).filter((n) => n > 0);
  if (mins.length) settings.budgets = mins;
  e.target.value = settings.budgets.join(', ');
  save();
};

function check(r, key, text) {
  const box = h('input', { type: 'checkbox', checked: !!r[key] });
  box.onchange = () => {
    r[key] = box.checked;
    save();
  };
  return h('label', {}, box, text);
}

function renderReasons() {
  $('reasons').replaceChildren(...settings.reasons.map((r, i) => h('div', { className: 'reason-edit' },
    h('div', { className: 'line' },
      textInput(r, 'label', { placeholder: t('reason_ph'), ariaLabel: t('reason_ph') }),
      h('input', {
        className: 'num', type: 'number', min: 0, max: 600, value: r.waitS, ariaLabel: t('wait_aria'),
        onchange: (e) => { r.waitS = Math.max(0, Math.round(+e.target.value) || 0); save(); },
      }),
      h('span', { className: 'muted', textContent: t('wait_suffix') }),
      xButton(t('delete_reason'), () => { settings.reasons.splice(i, 1); save(); renderReasons(); })),
    h('div', { className: 'checks' },
      check(r, 'needsNote', t('needs_note')),
      check(r, 'focus', t('focus'))),
    h('div', { className: 'alts' },
      h('span', { className: 'muted', textContent: t('instead_label') }),
      ...r.alts.map((a, j) => h('div', { className: 'line' },
        textInput(a, 'label', { placeholder: t('alt_ph') }),
        textInput(a, 'url', { placeholder: t('alt_url_ph') }),
        xButton(t('delete'), () => { r.alts.splice(j, 1); save(); renderReasons(); }))),
      h('button', { className: 'btn small', textContent: t('add_alt'), onclick: () => { r.alts.push({ label: '' }); renderReasons(); } })),
  )));
}

$('reason-add').onclick = () => {
  settings.reasons.push({
    id: crypto.randomUUID().slice(0, 8), label: '', waitS: 30,
    needsNote: false, focus: false, alts: [],
  });
  renderReasons();
};

renderSites();
renderReasons();
