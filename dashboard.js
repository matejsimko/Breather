import { summarize, normalizeSite, originsFor } from './core.js';
import { getSettings, saveSettings, getRecords, putRecords, applyTheme } from './store.js';
import { translator, translatePage } from './i18n.js';
import { addFigure, MIRROR, breathe } from './visual.js';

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
applyTheme(settings.theme);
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

$('import').onclick = () => $('import-file').click();
$('import-file').onchange = async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data !== 'object' || (!data.settings && !Array.isArray(data.records))) throw new Error();
    if (data.settings && typeof data.settings === 'object') await saveSettings(data.settings);
    if (Array.isArray(data.records)) {
      const valid = data.records.filter((r) => r && typeof r === 'object' && r.id);
      if (valid.length) await putRecords(valid);
    }
    location.reload();
  } catch {
    alert(t('import_err'));
  }
};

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

// ---------- Záznamy ----------

// Najnovšie hore. Stĺpec so stránkou len vtedy, keď ich sleduješ viac.
const manySites = new Set(records.map((r) => r.site)).size > 1;
const logRow = (r) => [ // [trieda bunky, text]
  ['when', new Date(r.t).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' })],
  ...(manySites ? [['', r.site]] : []),
  ['reason', reasonName(r.reasonId)],
  ['note', r.note],
  ['out', t(r.outcome === 'left' ? 'out_left' : 'out_entered') + (r.pass ? ' (pass)' : '')],
  ['num', r.outcome === 'left' ? '' : `${r.usedMs == null ? '?' : Math.round(r.usedMs / 60e3)} / ${r.plannedMin ?? '?'}`],
  ['', r.ext],
  ['', r.alt && `${r.alt.label}${r.alt.done ? ' ✓' : ''}`],
];
const [when, site, ...rest] = t('log_head');
$('log').replaceChildren(records.length
  ? h('div', { className: 'log-scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, ...[when, ...(manySites ? [site] : []), ...rest].map((c) => h('th', { textContent: c })))),
    h('tbody', {}, ...[...records].sort((a, b) => b.t - a.t).map((r) => h('tr', { className: r.outcome === 'left' ? 'won' : '' },
      ...logRow(r).map(([className, c]) => h('td', { className, textContent: c == null || c === '' ? '–' : c })))))))
  : h('p', { className: 'muted', textContent: t('no_data') }));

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

// Tvoja veta: pod poľom je vidieť, ako ju ukáže brána.
const paintWhy = () => {
  $('why-preview').textContent = settings.why || t('why_default');
  $('why-by').hidden = !settings.why;
};
$('why').value = settings.why;
$('why').oninput = (e) => { settings.why = e.target.value.trim(); paintWhy(); };
$('why').onchange = () => save();
paintWhy();

// Na čo sa pozeráš počas dychu: obe možnosti ako živá ukážka.
await addFigure($('prev-figure'));
$('prev-camera').innerHTML = MIRROR;
breathe([$('prev-figure'), $('prev-camera')]);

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

// Časy na výber: čipy, aspoň jeden musí ostať.
function renderBudgets() {
  $('budgets').querySelectorAll('.chip').forEach((c) => c.remove());
  $('budget-form').before(...settings.budgets.map((m, i) => h('span', { className: 'chip' },
    `${m} min`,
    ...(settings.budgets.length > 1 ? [xButton(t('delete'), () => { settings.budgets.splice(i, 1); save(); renderBudgets(); })] : []))));
}
$('budget-form').onsubmit = (e) => {
  e.preventDefault();
  const m = Math.round(+$('budget-new').value);
  $('budget-new').value = '';
  if (!(m > 0) || settings.budgets.includes(m)) return;
  settings.budgets = [...settings.budgets, m].sort((a, b) => a - b);
  save();
  renderBudgets();
};

// Dôvody: zbalené karty so súhrnom, po kliknutí sa rozbalia na úpravu.
const openReasons = new Set();

const toggle = (r, key, text, onchange) => h('label', { className: 'toggle' },
  h('input', { type: 'checkbox', className: 'switch', checked: !!r[key], onchange: (e) => { r[key] = e.target.checked; save(); onchange(); } }),
  text);

function reasonCard(r, i) {
  const name = h('span', { className: 'r-name' });
  const tags = h('span', { className: 'tags' });
  const paint = () => {
    name.textContent = r.label || t('reason_ph');
    name.classList.toggle('muted', !r.label);
    tags.replaceChildren(
      h('span', { className: 'tag wait', textContent: `${r.waitS} ${t('wait_suffix')}` }),
      ...(r.focus ? [h('span', { className: 'tag', textContent: t('focus_tag') })] : []),
      ...(r.needsNote ? [h('span', { className: 'tag', textContent: t('tag_note') })] : []),
      ...(r.alts.length ? [h('span', { className: 'tag', textContent: `${t('instead_eyebrow')}: ${r.alts.length}` })] : []));
  };
  paint();

  const out = h('output', { className: 'wait-val', textContent: `${r.waitS} s` });
  const slider = h('input', {
    type: 'range', min: 0, max: Math.max(180, r.waitS), step: 5, value: r.waitS, ariaLabel: t('wait_aria'),
    oninput: (e) => { r.waitS = +e.target.value; out.textContent = `${r.waitS} s`; paint(); },
    onchange: () => save(),
  });

  const card = h('details', { className: 'reason', open: openReasons.has(r.id) },
    h('summary', {}, name, tags, h('span', { className: 'chev', ariaHidden: 'true' })),
    h('div', { className: 'r-body' },
      h('label', { className: 'field' }, h('span', { textContent: t('reason_ph') }),
        textInput(r, 'label', { placeholder: t('reason_ph'), oninput: (e) => { r.label = e.target.value; paint(); } })),
      h('div', { className: 'field' }, h('span', { textContent: t('wait_title') }), h('div', { className: 'slider' }, slider, out)),
      h('div', { className: 'toggles' }, toggle(r, 'needsNote', t('needs_note'), paint), toggle(r, 'focus', t('focus'), paint)),
      h('div', { className: 'field' }, h('span', { textContent: t('instead_label') }),
        h('div', { className: 'alts' },
          ...r.alts.map((a, j) => h('div', { className: 'line' },
            textInput(a, 'label', { placeholder: t('alt_ph') }),
            textInput(a, 'url', { placeholder: t('alt_url_ph') }),
            xButton(t('delete'), () => { r.alts.splice(j, 1); save(); renderReasons(); }))),
          h('button', { className: 'btn small', textContent: t('add_alt'), onclick: () => { r.alts.push({ label: '' }); renderReasons(); } }))),
      h('button', { className: 'btn small danger', textContent: t('delete_reason'), onclick: () => { settings.reasons.splice(i, 1); save(); renderReasons(); } })));
  card.ontoggle = () => (card.open ? openReasons.add(r.id) : openReasons.delete(r.id));
  return card;
}

function renderReasons() {
  $('reasons').replaceChildren(...settings.reasons.map(reasonCard));
}

$('reason-add').onclick = () => {
  const id = crypto.randomUUID().slice(0, 8);
  settings.reasons.push({ id, label: '', waitS: 30, needsNote: false, focus: false, alts: [] });
  openReasons.add(id);
  renderReasons();
  $('reasons').lastElementChild.querySelector('input').focus();
};

// Režim: hneď sa prejaví, aj na bráne a v check-ine.
for (const radio of document.querySelectorAll('[name=theme]')) {
  radio.checked = radio.value === (settings.theme ?? 'auto');
  radio.onchange = () => {
    settings.theme = radio.value;
    applyTheme(radio.value);
    save();
  };
}

renderSites();
renderBudgets();
renderReasons();
