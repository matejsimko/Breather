import { defaults } from './core.js';
import { detectLang } from './i18n.js';

// Mimo rozšírenia (náhľad stránok cez localhost) nahrádza chrome.storage localStorage.
function devArea() {
  const all = () => JSON.parse(localStorage.breather || localStorage.nadych || '{}');
  return {
    get: async (key) => (key == null ? all() : { [key]: all()[key] }),
    set: async (items) => { localStorage.breather = JSON.stringify({ ...all(), ...items }); },
  };
}

const area = globalThis.chrome?.storage?.local ?? devArea();

export async function getSettings() {
  const stored = (await area.get('settings')).settings ?? {};
  return { ...defaults(stored.lang ?? detectLang()), ...stored };
}

export const saveSettings = (settings) => area.set({ settings });

// Režim stránky: 'auto' sa riadi prehliadačom. Kópiu v localStorage číta theme.js pri ďalšom načítaní.
export function applyTheme(theme = 'auto') {
  localStorage.theme = theme;
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

// Každý záznam má vlastný kľúč, takže tiknutie času prepisuje len jeden záznam.
export async function getRecords() {
  const all = await area.get(null);
  return Object.keys(all).filter((k) => k.startsWith('v:')).map((k) => all[k]);
}

export const putRecord = (rec) => area.set({ ['v:' + rec.id]: rec });
export const putRecords = (recs) => area.set(Object.fromEntries(recs.map((r) => ['v:' + r.id, r])));
