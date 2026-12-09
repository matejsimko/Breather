import test from 'node:test';
import assert from 'node:assert/strict';
import { matchSite, lastEntered, sessionState, applyBeat, breath, summarize, normalizeSite, originsFor, defaults, GRACE_MS } from '../core.js';

const MIN = 60e3;
const at = (daysAgo, hour) => new Date(2026, 10, 16 - daysAgo, hour).getTime();
const NOW = at(0, 15);

test('matchSite: doména aj subdomény, nie podobné názvy', () => {
  const sites = ['youtube.com'];
  assert.equal(matchSite('https://www.youtube.com/watch?v=1', sites), 'youtube.com');
  assert.equal(matchSite('https://m.youtube.com/', sites), 'youtube.com');
  assert.equal(matchSite('https://notyoutube.com/', sites), null);
  assert.equal(matchSite('https://youtube.com.evil.com/', sites), null);
});

test('sessionState: ok, vypršaná, ukončená, po dlhej pauze', () => {
  const rec = { budgetMs: 10 * MIN, usedMs: 3 * MIN, lastBeat: NOW - MIN };
  assert.equal(sessionState(null, NOW), 'gate');
  assert.equal(sessionState(rec, NOW), 'ok');
  assert.equal(sessionState({ ...rec, usedMs: 10 * MIN }, NOW), 'expired');
  assert.equal(sessionState({ ...rec, ended: true }, NOW), 'gate');
  assert.equal(sessionState({ ...rec, lastBeat: NOW - GRACE_MS - 1 }, NOW), 'gate');
});

test('applyBeat: pripočíta čas od posledného tiknutia, najviac 20 s', () => {
  const rec = { usedMs: 0, lastBeat: NOW - 15e3 };
  applyBeat(rec, NOW);
  assert.equal(rec.usedMs, 15e3);
  applyBeat(rec, NOW + 5 * MIN);
  assert.equal(rec.usedMs, 35e3);
  assert.equal(rec.lastBeat, NOW + 5 * MIN);
});

test('lastEntered: najnovšia relácia danej stránky', () => {
  const records = [
    { id: 'a', site: 'youtube.com', outcome: 'entered', t: 1 },
    { id: 'b', site: 'youtube.com', outcome: 'entered', t: 3 },
    { id: 'c', site: 'youtube.com', outcome: 'left', t: 4 },
    { id: 'd', site: 'reddit.com', outcome: 'entered', t: 5 },
  ];
  assert.equal(lastEntered(records, 'youtube.com').id, 'b');
  assert.equal(lastEntered(records, 'x.com'), null);
});

test('breath: 4 s nádych, 6 s výdych, potom odznova', () => {
  assert.deepEqual(breath(0), { phase: 'in', b: 0 });
  assert.ok(Math.abs(breath(2000).b - 0.5) < 1e-9);
  assert.deepEqual(breath(4000), { phase: 'out', b: 1 });
  assert.ok(Math.abs(breath(7000).b - 0.5) < 1e-9);
  assert.deepEqual(breath(10000), { phase: 'in', b: 0 });
});

test('summarize: dnešok, týždne, sľub verzus realita, odhad vráteného času', () => {
  const left = (t, reasonId) => ({ t, reasonId, outcome: 'left' });
  const entered = (t, reasonId, plannedMin, usedMin) =>
    ({ t, reasonId, outcome: 'entered', plannedMin, usedMs: usedMin * MIN });
  const records = [
    left(at(0, 9), 'bored'),
    left(at(0, 11), 'bored'),
    entered(at(0, 13), 'bored', 10, 34), // prekročené
    entered(at(2, 22), 'bored', 10, 10), // dodržané
    entered(at(3, 22), 'food', 20, 20),
    left(at(8, 10), 'food'),
    entered(at(9, 22), 'bored', 10, 50),
  ];
  const s = summarize(records, NOW);

  assert.deepEqual(s.today, { attempts: 3, wins: 2, usedMs: 34 * MIN });
  assert.deepEqual(s.week, { attempts: 5, wins: 2, usedMs: 64 * MIN });
  assert.deepEqual(s.prevWeek, { attempts: 2, wins: 1, usedMs: 50 * MIN });
  assert.equal(s.totalWins, 3);
  assert.equal(s.bestDayWins, 2);
  assert.equal(s.kept, 2);
  assert.equal(s.entered, 3);
  // medián relácií "bored" je 34 min (10, 34, 50), dva odchody tento týždeň
  assert.equal(s.savedMs, 68 * MIN);
  assert.equal(s.days.length, 7);
  assert.deepEqual(s.days[6], { t: at(0, 0), attempts: 3, wins: 2, usedMs: 34 * MIN });
  assert.equal(s.byReason.bored.usedMs, 44 * MIN);
  assert.equal(s.peakHour, 22);
});

test('summarize: bez dát nespadne', () => {
  const s = summarize([], NOW);
  assert.equal(s.today.attempts, 0);
  assert.equal(s.bestDayWins, 0);
  assert.equal(s.peakHour, null);
});

test('normalizeSite: z adresy spraví doménu', () => {
  assert.equal(normalizeSite('https://www.YouTube.com/watch?v=1'), 'youtube.com');
  assert.equal(normalizeSite(' instagram.com/reels '), 'instagram.com');
  assert.equal(normalizeSite('m.reddit.com:443'), 'm.reddit.com');
});

test('originsFor: doména aj subdomény', () => {
  assert.deepEqual(originsFor('youtube.com'), ['*://youtube.com/*', '*://*.youtube.com/*']);
});

test('defaults: dôvody v jazyku, neznámy jazyk je angličtina', () => {
  assert.equal(defaults('sk').reasons[3].label, 'Nudím sa, chcem dopamín');
  assert.equal(defaults('cs').reasons[3].label, 'Nudím se, chci dopamin');
  assert.equal(defaults('de').reasons[1].label, 'Ich brauche es für Schule oder Arbeit');
  assert.equal(defaults('fr').reasons[0].label, 'Looking for one specific thing');
  assert.equal(defaults('sk').reasons.length, 4);
});

test('extendWait: čakanie podľa dôvodu, každé predĺženie dlhšie', async () => {
  const { extendWait } = await import('../core.js');
  assert.equal(extendWait({ waitS: 10 }, 0), 10);
  assert.equal(extendWait({ waitS: 10 }, 1), 20);
  assert.equal(extendWait({ waitS: 60 }, 2), 180);
  assert.equal(extendWait({}, 0), 30);
});

test('capMin: 2 h, každý deň o 15 min menej, nie pod 30 min', async () => {
  const { capMin } = await import('../core.js');
  const cap = { startMin: 120, stepMin: 15, floorMin: 30, since: '2026-11-24' };
  const day = (d, h = 12) => new Date(2026, 10, d, h).getTime();
  assert.equal(capMin(cap, day(24)), 120);
  assert.equal(capMin(cap, day(24, 23)), 120);
  assert.equal(capMin(cap, day(25, 0)), 105);
  assert.equal(capMin(cap, day(28)), 60);
  assert.equal(capMin(cap, day(30)), 30);
  assert.equal(capMin(cap, new Date(2027, 0, 5).getTime()), 30);
  assert.equal(capMin({ ...cap, since: null }, day(28)), 120);
});

test('passesLeft: 2 denne, včerajšie sa nerátajú', async () => {
  const { passesLeft } = await import('../core.js');
  assert.equal(passesLeft([], NOW), 2);
  assert.equal(passesLeft([{ t: at(1, 20), pass: true }, { t: at(0, 9), pass: true }], NOW), 1);
  assert.equal(passesLeft([{ t: at(0, 9), pass: true }, { t: at(0, 12), pass: true }, { t: at(0, 13) }], NOW), 0);
});

test('todayMs: len relácie od polnoci', async () => {
  const { todayMs } = await import('../core.js');
  const now = new Date(2026, 10, 24, 15).getTime();
  const recs = [{ t: new Date(2026, 10, 24, 9).getTime(), usedMs: 60e3 }, { t: new Date(2026, 10, 23, 23).getTime(), usedMs: 99e3 }, { t: now, usedMs: 30e3 }, { t: now }];
  assert.equal(todayMs(recs, now), 90e3);
});
