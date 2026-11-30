import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  bangkokDayKey, bangkokWeekKey, buildCurve, buildJournalSnapshot, closedTrades,
  filterClosedTrades, groupBySession, groupBySetup, isClosedTrade, journalSignature,
  reviewBuckets, summarize, tradingSession, tradeR,
} from '../src/lib/journal-stats.ts';
import {
  DATABASE_NAME, loadJournalStats, resetStorageConnection, saveJournalStats,
} from '../src/lib/storage.ts';

const DAY = 86400;
const base = Date.parse('2026-11-23T02:00:00Z') / 1000;

function trade(id, { pnl, risk = 100, time = base, remaining = 0, exits = [{ time: time + 60, price: 100, lots: 1, pnl, reason: 'Manual', ambiguous: false }] } = {}) {
  return {
    id, side: 'long', entry: 2000, time, lots: 1, remaining,
    initialSL: 1990, sl: 1990, tp: 2020, risk, pnl, exits,
  };
}

const fiveClosed = [
  trade('win-200', { pnl: 200, risk: 100 }),
  trade('win-100', { pnl: 100, risk: 100 }),
  trade('loss-100', { pnl: -100, risk: 100 }),
  trade('loss-50', { pnl: -50, risk: 50 }),
  trade('be-0', { pnl: 0, risk: 100 }),
];
const stillOpen = trade('open-999', { pnl: 999, risk: 100, remaining: 0.5, exits: [] });

test('five closed trades: win rate, averages, profit factor, expectancy and total R', () => {
  const summary = summarize([...fiveClosed, stillOpen]);
  assert.equal(summary.trades, 5);
  assert.equal(summary.wins, 2);
  assert.equal(summary.losses, 2);
  assert.equal(summary.breakeven, 1);
  assert.equal(summary.winRate, 40);
  assert.equal(summary.grossProfit, 300);
  assert.equal(summary.grossLoss, 150);
  assert.equal(summary.profitFactor, 2);
  assert.equal(summary.averageWin, 150);
  assert.equal(summary.averageLoss, 75);
  assert.equal(summary.totalPnl, 150);
  assert.equal(summary.expectancy, 30);
  assert.equal(summary.totalR, 1);
  assert.equal(summary.expectancyR, 0.2);
  assert.equal(summary.bestTrade, 200);
  assert.equal(summary.worstTrade, -100);
  assert.equal(summary.firstTime, base + 60);
});

test('open orders are excluded even when they already have floating P&L', () => {
  assert.equal(isClosedTrade(stillOpen), false);
  assert.equal(isClosedTrade(fiveClosed[0]), true);
  assert.equal(closedTrades([stillOpen]).length, 0);
  assert.equal(summarize([stillOpen]).trades, 0);
  assert.equal(summarize([stillOpen]).totalPnl, 0);
  assert.equal(tradeR(stillOpen), 9.99);
  assert.equal(buildCurve([stillOpen]).length, 0);
});

test('empty journal never divides by zero and stays JSON-safe', () => {
  const summary = summarize([]);
  assert.equal(summary.trades, 0);
  assert.equal(summary.winRate, 0);
  assert.equal(summary.profitFactor, null);
  assert.equal(summary.expectancy, 0);
  assert.equal(summary.expectancyR, 0);
  assert.equal(summary.totalR, 0);
  assert.equal(summary.firstTime, null);
  assert.equal(summary.lastTime, null);
  assert.doesNotThrow(() => JSON.stringify(summary));
  assert.equal(JSON.stringify(summary).includes('NaN'), false);
  assert.equal(JSON.stringify(summary).includes('Infinity'), false);
});

test('profit factor is undefined without losses, and zero-risk trades contribute 0 R', () => {
  const allWins = summarize([trade('a', { pnl: 50 }), trade('b', { pnl: 25 })]);
  assert.equal(allWins.grossLoss, 0);
  assert.equal(allWins.profitFactor, null);
  assert.equal(allWins.winRate, 100);
  const allBreakEven = summarize([trade('c', { pnl: 0 })]);
  assert.equal(allBreakEven.profitFactor, null);
  assert.equal(allBreakEven.winRate, 0);
  const zeroRisk = summarize([trade('d', { pnl: 40, risk: 0 })]);
  assert.equal(zeroRisk.totalR, 0);
  assert.equal(zeroRisk.expectancyR, 0);
  assert.equal(zeroRisk.profitFactor, null);
});

test('day and week filters use the latest closed order in Bangkok time', () => {
  const monday = trade('mon', { pnl: 10, time: Date.parse('2026-11-23T02:00:00Z') / 1000 });
  const tuesday = trade('tue', { pnl: 20, time: Date.parse('2026-11-24T02:00:00Z') / 1000 });
  const sundayNight = trade('sun', { pnl: 30, time: Date.parse('2026-11-29T10:00:00Z') / 1000 });
  const nextMonday = trade('next-mon', { pnl: 40, time: Date.parse('2026-11-30T02:00:00Z') / 1000 });
  const nextMondayLate = trade('next-mon-late', { pnl: 50, time: Date.parse('2026-11-30T05:00:00Z') / 1000 });
  const list = [monday, tuesday, sundayNight, nextMonday, nextMondayLate];
  assert.equal(bangkokDayKey(nextMonday.time), '2026-11-30');
  assert.equal(bangkokWeekKey(nextMonday.time), '2026-11-30');
  assert.equal(bangkokWeekKey(sundayNight.time), '2026-11-23');
  assert.deepEqual(filterClosedTrades(list, 'latest-day').map(item => item.id), ['next-mon', 'next-mon-late']);
  assert.deepEqual(filterClosedTrades(list, 'latest-week').map(item => item.id), ['next-mon', 'next-mon-late']);
  assert.equal(filterClosedTrades(list, '30d').length, 5);
  assert.equal(filterClosedTrades(list, 'all').length, 5);
});

test('setup groups, session groups and daily/weekly reviews', () => {
  const asia = trade('asia', { pnl: 100, time: Date.parse('2026-11-30T02:00:00Z') / 1000 });
  const london = trade('london', { pnl: -50, time: Date.parse('2026-11-30T09:00:00Z') / 1000 });
  const newYork = trade('ny', { pnl: 25, time: Date.parse('2026-11-30T15:00:00Z') / 1000 });
  const late = trade('late', { pnl: -25, time: Date.parse('2026-11-30T22:00:00Z') / 1000 });
  const setups = { asia: 'Breakout', london: 'Pullback', ny: 'Breakout', late: '' };
  const setupGroups = groupBySetup([asia, london, newYork, late], setups);
  assert.deepEqual(Object.fromEntries(setupGroups.map(group => [group.label, group.summary.trades])), { Breakout: 2, Pullback: 1, 'ไม่ระบุ': 1 });
  assert.equal(tradingSession(asia.time).key, 'asia');
  assert.equal(tradingSession(london.time).key, 'london');
  assert.equal(tradingSession(newYork.time).key, 'newyork');
  assert.equal(tradingSession(late.time).key, 'late');
  assert.deepEqual(groupBySession([asia, london, newYork, late]).map(group => group.key), ['asia', 'london', 'newyork', 'late']);
  const daily = reviewBuckets([asia, london, newYork, late], 'daily');
  assert.equal(daily.length, 2);
  assert.equal(daily.reduce((count, bucket) => count + bucket.summary.trades, 0), 4);
  const weekly = reviewBuckets([asia, london, newYork, late], 'weekly');
  assert.equal(weekly.length, 1);
  assert.match(weekly[0].label, /^สัปดาห์/);
});

test('curve is cumulative R in close-time order', () => {
  const first = trade('first', { pnl: 100, time: base });
  const second = trade('second', { pnl: -50, time: base + DAY });
  const curve = buildCurve([second, first]);
  assert.deepEqual(curve.map(point => [point.time, point.r]), [[base + 60, 1], [base + DAY + 60, 0.5]]);
});

test('snapshot signature changes with a new closed trade or setup tag', () => {
  const before = buildJournalSnapshot('session', fiveClosed, {});
  const afterTag = buildJournalSnapshot('session', fiveClosed, { 'win-200': 'Breakout' });
  const afterTrade = buildJournalSnapshot('session', [...fiveClosed, trade('new', { pnl: 10 })], {});
  assert.notEqual(before.signature, afterTag.signature);
  assert.notEqual(before.signature, afterTrade.signature);
  assert.equal(journalSignature(fiveClosed, {}), before.signature);
});

async function erase() {
  await resetStorageConnection();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('DB blocked'));
  });
}

beforeEach(erase);
after(erase);

test('computed statistics persist in IndexedDB and reload unchanged', async () => {
  const sessionId = randomUUID();
  const snapshot = buildJournalSnapshot(sessionId, [...fiveClosed, stillOpen], { 'win-200': 'Breakout' }, 1760000000000);
  await saveJournalStats(snapshot);
  await resetStorageConnection();
  const loaded = await loadJournalStats(sessionId);
  assert.deepEqual(loaded, snapshot);
  assert.equal(loaded.summary.trades, 5);
  assert.equal(loaded.bySetup.find(group => group.label === 'Breakout').summary.trades, 1);
  assert.equal(loaded.curve.length, 5);
});

test('empty statistics also persist without NaN or division by zero', async () => {
  const sessionId = randomUUID();
  const snapshot = buildJournalSnapshot(sessionId, [stillOpen], {}, 1760000000000);
  await saveJournalStats(snapshot);
  const loaded = await loadJournalStats(sessionId);
  assert.equal(loaded.summary.trades, 0);
  assert.equal(loaded.summary.profitFactor, null);
  assert.equal(loaded.curve.length, 0);
  assert.equal(JSON.stringify(loaded).includes('NaN'), false);
});
