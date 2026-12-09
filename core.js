// Čistá logika bez chrome API, aby sa dala testovať v Node.

export const GRACE_MS = 10 * 60e3; // po takejto pauze je návrat nová návšteva
export const BEAT_MS = 15e3;

const REASONS = {
  sk: {
    find: 'Idem po jednu konkrétnu vec',
    work: 'Treba mi to do školy alebo práce',
    food: 'Jem a chcem si k tomu niečo pustiť',
    bored: 'Nudím sa, chcem dopamín',
    foodAlts: [{ label: 'Prednáška alebo podcast' }],
    boredAlts: ['5 drepov', '5 klikov', '10 strán knihy'],
  },
  en: {
    find: 'Looking for one specific thing',
    work: 'I need it for school or work',
    food: 'Eating and want something on',
    bored: 'Bored, I want a dopamine hit',
    foodAlts: [{ label: 'A lecture or a podcast' }],
    boredAlts: ['5 squats', '5 push-ups', '10 pages of a book'],
  },
  cs: {
    find: 'Jdu pro jednu konkrétní věc',
    work: 'Potřebuju to do školy nebo práce',
    food: 'Jím a chci si k tomu něco pustit',
    bored: 'Nudím se, chci dopamin',
    foodAlts: [{ label: 'Přednáška nebo podcast' }],
    boredAlts: ['5 dřepů', '5 kliků', '10 stran knížky'],
  },
  de: {
    find: 'Ich suche eine bestimmte Sache',
    work: 'Ich brauche es für Schule oder Arbeit',
    food: 'Ich esse und will nebenbei was schauen',
    bored: 'Mir ist langweilig, ich will Dopamin',
    foodAlts: [{ label: 'Eine Vorlesung oder ein Podcast' }],
    boredAlts: ['5 Kniebeugen', '5 Liegestütze', '10 Seiten lesen'],
  },
};

export function defaults(lang) {
  const r = REASONS[lang] ?? REASONS.en;
  return {
    lang,
    sites: ['youtube.com'],
    why: '',
    visual: 'figure', // 'figure' = meditujúca postavička, 'camera' = vidíš seba
    theme: 'auto', // 'auto' (podľa prehliadača), 'light', 'dark'
    budgets: [5, 10, 20],
    // Denný strop: od dňa 'since' každý deň o stepMin menej, nikdy nie pod floorMin.
    cap: { startMin: 120, stepMin: 15, floorMin: 30, since: null },
    reasons: [
      { id: 'find', label: r.find, waitS: 10, needsNote: true, focus: true, alts: [] },
      { id: 'work', label: r.work, waitS: 15, needsNote: false, focus: true, alts: [] },
      { id: 'food', label: r.food, waitS: 30, needsNote: false, focus: false, alts: r.foodAlts },
      { id: 'bored', label: r.bored, waitS: 60, needsNote: false, focus: false, alts: r.boredAlts.map((label) => ({ label })) },
    ],
  };
}

// "https://www.YouTube.com/watch?v=1" → "youtube.com"
export function normalizeSite(input) {
  return input.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0];
}

// Vzory pre chrome.permissions: doména aj všetky subdomény, http aj https.
export const originsFor = (site) => [`*://${site}/*`, `*://*.${site}/*`];

export function matchSite(url, sites) {
  const host = new URL(url).hostname;
  return sites.find((d) => host === d || host.endsWith('.' + d)) ?? null;
}

// Záznam = jeden pokus o vstup. Ak outcome === 'entered', je zároveň reláciou.
export function lastEntered(records, site) {
  return records
    .filter((r) => r.site === site && r.outcome === 'entered')
    .sort((a, b) => b.t - a.t)[0] ?? null;
}

export function sessionState(rec, now) {
  if (!rec || rec.ended || now - rec.lastBeat > GRACE_MS) return 'gate';
  return rec.usedMs >= rec.budgetMs ? 'expired' : 'ok';
}

export const localDate = (now) => new Date(now).toLocaleDateString('sv'); // "2026-11-24"

export function capMin(cap, now) {
  const days = cap.since ? Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(cap.since + 'T00:00').getTime()) / 864e5) : 0;
  return Math.max(cap.floorMin, cap.startMin - cap.stepMin * Math.max(0, days));
}

// Čas na sledovaných stránkach od dnešnej polnoci, zo všetkých relácií.
export function todayMs(records, now) {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  return records.filter((r) => r.t >= midnight).reduce((sum, r) => sum + (r.usedMs || 0), 0);
}

// Pass pri jedle: 2× denne hneď dnu na 20 min, bez čakania. O polnoci sa obnovia.
export const PASS = { reasonId: 'food', perDay: 2, min: 20 };
export function passesLeft(records, now) {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  return Math.max(0, PASS.perDay - records.filter((r) => r.pass && r.t >= midnight).length);
}

// Predĺženie stojí čakanie podľa dôvodu (s úmyslom krátko, z nudy dlho) a každé ďalšie je dlhšie.
export const extendWait = (rec, ext) => (rec.waitS ?? 30) * (ext + 1);

// Delta je zhora ohraničená, takže viac kariet naraz ani výpadok čas nenafúknu.
export function applyBeat(rec, now) {
  rec.usedMs += Math.min(now - rec.lastBeat, BEAT_MS + 5000);
  rec.lastBeat = now;
}

const ease = (x) => (1 - Math.cos(Math.PI * x)) / 2;

// 4 s nádych, 6 s výdych. b je 0 (vydýchnuté) až 1 (nadýchnuté).
export function breath(ms) {
  const t = ms % 10000;
  return t < 4000
    ? { phase: 'in', b: ease(t / 4000) }
    : { phase: 'out', b: 1 - ease((t - 4000) / 6000) };
}

const median = (xs) => (xs.length ? xs.sort((a, b) => a - b)[xs.length >> 1] : 0);

export function summarize(records, now) {
  const daysAgo = (n) => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - n);
    return +d;
  };
  const tally = (rs) => ({
    attempts: rs.length,
    wins: rs.filter((r) => r.outcome === 'left').length,
    usedMs: rs.reduce((s, r) => s + (r.usedMs || 0), 0),
  });
  const between = (a, b) => records.filter((r) => r.t >= a && r.t < b);

  const week = between(daysAgo(6), Infinity);
  const weekEntered = week.filter((r) => r.outcome === 'entered');
  const entered = records.filter((r) => r.outcome === 'entered');
  const typical = (reasonId) => median(entered.filter((r) => r.reasonId === reasonId).map((r) => r.usedMs));

  const winsPerDay = {};
  for (const r of records) {
    if (r.outcome !== 'left') continue;
    const k = new Date(r.t).toDateString();
    winsPerDay[k] = (winsPerDay[k] || 0) + 1;
  }

  const groups = {};
  for (const r of week) (groups[r.reasonId] ??= []).push(r);
  const byReason = Object.fromEntries(Object.entries(groups).map(([id, rs]) => [id, tally(rs)]));

  const byHour = Array(24).fill(0);
  for (const r of between(daysAgo(13), Infinity)) byHour[new Date(r.t).getHours()] += r.usedMs || 0;
  const peak = Math.max(...byHour);

  return {
    today: tally(between(daysAgo(0), Infinity)),
    week: tally(week),
    prevWeek: tally(between(daysAgo(13), daysAgo(6))),
    days: [6, 5, 4, 3, 2, 1, 0].map((n) => ({ t: daysAgo(n), ...tally(between(daysAgo(n), daysAgo(n - 1))) })),
    totalWins: tally(records).wins,
    bestDayWins: Math.max(0, ...Object.values(winsPerDay)),
    // sľub verzus realita: koľko relácií sa zmestilo do pôvodne zvoleného času
    kept: weekEntered.filter((r) => r.usedMs <= (r.plannedMin + 1) * 60e3).length,
    entered: weekEntered.length,
    // odhad: každý odchod ušetril typickú (mediánovú) reláciu s rovnakým dôvodom
    savedMs: week.filter((r) => r.outcome === 'left').reduce((s, r) => s + typical(r.reasonId), 0),
    byReason,
    byHour,
    peakHour: peak > 0 ? byHour.indexOf(peak) : null,
  };
}
