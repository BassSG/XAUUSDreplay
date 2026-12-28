import {test} from 'node:test';
import assert from 'node:assert/strict';
import {captureChartAnalysis} from '../src/lib/chart-analysis.ts';
import {brokerTimeToUtc} from '../src/lib/engine.ts';
import {forexHistoryPage, forexSnapshot, mt5FeedClock, mt5RunningClose} from '../src/lib/forex-feed.ts';
import {readHistoryPages} from '../src/lib/live-market.ts';
import {isCryptoSymbol, isForexSymbol, isIndexSymbol, isMt5FeedSymbol, marketInfoFor} from '../src/lib/market-symbol.ts';

test('Forex pairs use their own market metadata and the adapter rejects cross-symbol responses', async () => {
  assert.equal(isForexSymbol('EURUSD'), true);
  assert.equal(isCryptoSymbol('EURUSD'), false);
  assert.equal(isCryptoSymbol('BTCUSDT'), true);
  assert.equal(isForexSymbol('XAUUSD'), false);
  assert.equal(isIndexSymbol('USDX'), true);
  assert.equal(isForexSymbol('USDX'), false);
  assert.equal(isCryptoSymbol('USDX'), false);
  assert.equal(isMt5FeedSymbol('USDX'), true);
  assert.equal(isMt5FeedSymbol('EURUSD'), true);
  assert.equal(marketInfoFor('USDX').label, 'USDX');
  assert.equal(marketInfoFor('USDX').pricePrecision, 2);
  assert.equal(marketInfoFor('USDX').tickSize, 0.01);
  assert.equal(marketInfoFor('EURUSD').pricePrecision, 5);
  assert.equal(marketInfoFor('GBPJPY').pricePrecision, 3);
  const original = globalThis.fetch;
  const signal = new AbortController().signal;
  try {
    globalThis.fetch = async () => ({ok: true, json: async () => ({symbol: 'AUDUSD', timeframes: {}})});
    await assert.rejects(forexSnapshot('EURUSD', '1m', signal), /ผิดคู่/);
    const frame = [
      {time: 120, open: 1.2, high: 1.3, low: 1.1, close: 1.25, tick_volume: 10},
      {time: 60, open: 1.1, high: 1.2, low: 1.0, close: 1.15, tick_volume: 8},
    ];
    globalThis.fetch = async () => ({ok: true, json: async () => ({symbol: 'EURUSD',
      timeframes: Object.fromEntries(['1m','5m','15m','1h','4h','1d'].map(tf => [tf, frame]))})});
    const bars = await forexSnapshot('EURUSD', '1m', signal);
    assert.deepEqual(bars.map(bar => bar.time), [60, 120]);
    assert.equal(bars[0].close, 1.15);
    const dxFrame = [{time: 120, open: 106.3, high: 106.5, low: 106.2, close: 106.36, tick_volume: 12}];
    globalThis.fetch = async () => ({ok: true, json: async () => ({symbol: 'USDX',
      timeframes: Object.fromEntries(['1m','5m','15m','1h','4h','1d'].map(tf => [tf, dxFrame]))})});
    const dxBars = await forexSnapshot('USDX', '1m', signal);
    assert.equal(dxBars[0].close, 106.36);
    await assert.rejects(forexSnapshot('XAUUSD', '1m', signal), /ไม่ถูกต้อง/);
  } finally { globalThis.fetch = original; }
});

test('Forex history follows exclusive raw cursors and stops at the stored-history boundary', async () => {
  const oldFetch = globalThis.fetch;
  const requested = [];
  const signal = new AbortController().signal;
  const bar = time => ({time, open: 209, high: 210, low: 208, close: 209.5, tick_volume: 10});
  try {
    globalThis.fetch = async url => {
      const query = new URL(url).searchParams;
      const before = Number(query.get('before'));
      requested.push({symbol: query.get('symbol'), tf: query.get('timeframe'), before});
      const bars = before === 300 ? [bar(180), bar(240)] : [bar(60), bar(120)];
      return {ok: true, json: async () => ({symbol:'GBPJPY', timeframe:'1h', bars, has_more: before === 300})};
    };
    const result = await readHistoryPages(300, Infinity, signal,
      before => forexHistoryPage('GBPJPY', '1h', before, signal, 1000));
    assert.deepEqual(result.bars.map(b => b.time), [60, 120, 180, 240]);
    assert.equal(result.ended, true);
    assert.deepEqual(requested, [{symbol:'GBPJPY',tf:'1h',before:300},{symbol:'GBPJPY',tf:'1h',before:180}]);
    globalThis.fetch = async () => ({ok:true,json:async()=>({symbol:'EURUSD',timeframe:'1h',bars:[bar(60)],has_more:false})});
    await assert.rejects(forexHistoryPage('GBPJPY', '1h', 300, signal), /ผิดคู่/);
    globalThis.fetch = async () => ({ok:true,json:async()=>({symbol:'GBPJPY',timeframe:'1h',bars:[bar(300)],has_more:false})});
    await assert.rejects(forexHistoryPage('GBPJPY', '1h', 300, signal), /ช่วงย้อนหลัง/);
  } finally { globalThis.fetch = oldFetch; }
});

test('Forex history retries a temporary rate limit without changing the requested cursor', async () => {
  const oldFetch = globalThis.fetch;
  const urls = [];
  try {
    globalThis.fetch = async url => {
      urls.push(String(url));
      if (urls.length === 1) return {ok:false, status:429, headers:new Headers({'Retry-After':'0'})};
      return {ok:true,json:async()=>({symbol:'GBPJPY',timeframe:'1h',has_more:false,
        bars:[{time:60,open:209,high:210,low:208,close:209.5,tick_volume:10}]})};
    };
    const result = await forexHistoryPage('GBPJPY', '1h', 300, new AbortController().signal);
    assert.equal(result.bars.length, 1);
    assert.equal(urls.length, 2);
    assert.equal(urls[0], urls[1]);
  } finally { globalThis.fetch = oldFetch; }
});

test('Now is read on the broker clock of the MT5 candles, in winter, in summer and in the hour a clock change skips', () => {
  const at = text => Date.parse(text) / 1000;
  assert.equal(mt5FeedClock(at('2026-12-28T00:42:10Z')), at('2026-12-28T02:42:10Z'));
  assert.equal(mt5FeedClock(at('2026-07-15T00:42:10Z')), at('2026-07-15T03:42:10Z'));
  for (const change of ['2026-03-08', '2026-11-01']) {
    for (let minute = 0; minute < 1440; minute++) {
      const utc = at(change + 'T00:00:00Z') + minute * 60, ahead = mt5FeedClock(utc) - utc;
      assert.ok(ahead === 7200 || ahead === 10800, change + ' ' + minute);
    }
  }
  for (const utc of [at('2026-12-28T00:42:10Z'), at('2026-07-15T00:42:10Z')]) assert.equal(brokerTimeToUtc(mt5FeedClock(utc)), utc);
});

test('The running MT5 candle has a closing time while the market is open and none at the weekend', () => {
  const at = text => Date.parse(text) / 1000;
  // The first hours of a week: the last closed candle is Friday's, but the running one still closes at 04:00.
  assert.equal(mt5RunningClose(at('2026-12-28T02:42:10Z'), 14400), at('2026-12-28T04:00:00Z'));
  assert.equal(mt5RunningClose(at('2026-12-28T04:00:00Z'), 14400), at('2026-12-28T08:00:00Z'));
  assert.equal(mt5RunningClose(at('2026-12-31T23:59:59Z'), 86400), at('2027-01-01T00:00:00Z'));
  for (const closed of ['2026-12-26T00:30:00Z', '2026-12-27T23:59:59Z']) assert.equal(mt5RunningClose(at(closed), 900), undefined);
});

test('The newest MT5 candles are closed evidence while the market is open', () => {
  const utc = Date.parse('2026-12-28T00:42:10Z') / 1000, asOf = mt5FeedClock(utc);
  const last = Math.floor(asOf / 60) * 60 - 60;
  const bars = Array.from({length: 60}, (_, i) => ({time: last - (59 - i) * 60, open: 1.17, high: 1.171, low: 1.169, close: 1.17, volume: 1}));
  // Compared with real UTC every one of these candles would lie in the future.
  assert.ok(bars.every(bar => bar.time > utc));
  const chart = captureChartAnalysis({mode: 'live', source: 'MT5', symbol: 'EURUSD', label: 'EURUSD', market: 'forex', currency: 'USD',
    pricePrecision: 5, timeframeSeconds: 60, asOf, calendar: 'utc'}, bars, [], {current: true, drawings: [], tables: [], studies: []});
  assert.equal(chart.bars.at(-1).time, last);
  assert.equal(chart.lastClosedAt, last + 60);
  assert.ok(chart.lastClosedAt <= chart.asOf);
});
