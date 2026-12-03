import assert from 'node:assert/strict';
import test from 'node:test';
import {handleDeskCalendarRequest, parseCalendarIcs} from '../server/desk-calendar.ts';
import worker, {handleChartAnalysis} from '../server/chart-analysis-worker.ts';

const origin = 'https://basssg.github.io';
const range = 'from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-06T00%3A00%3A00.000Z';
const source = {name: 'Bureau of Economic Analysis', url: 'https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics', page: 'https://www.bea.gov/news/schedule'};
const ics = [
  'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'DTSTAMP:20261201T120000Z',
  'DTSTART:20261202T133000Z', 'SUMMARY:Gross Domestic Product', 'END:VEVENT',
  'BEGIN:VEVENT', 'DTSTART:20261208T120000Z', 'SUMMARY:Outside selected window', 'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');

test('official ICS parser distinguishes scheduled time and schedule-known timestamp', () => {
  const rows = parseCalendarIcs(ics, source, Date.parse('2026-12-01T00:00:00Z') / 1000,
    Date.parse('2026-12-06T00:00:00Z') / 1000);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].date, '2026-12-02T13:30:00.000Z');
  assert.equal(rows[0].scheduledAt, rows[0].date);
  assert.equal(rows[0].scheduleKnownAt, '2026-12-01T12:00:00.000Z');
  assert.equal(rows[0].source_url, source.page);
  assert.equal(rows[0].actual, undefined);
  assert.equal(rows[0].forecast, undefined);
});

test('official ICS parser converts Eastern wall time into UTC during standard time', () => {
  const row = parseCalendarIcs('BEGIN:VEVENT\nDTSTART;TZID=US-Eastern:20261202T083000\nSUMMARY:Jobs\nEND:VEVENT',
    source, 0, Date.parse('2026-12-03T00:00:00Z') / 1000)[0];
  assert.equal(row.date, '2026-12-02T13:30:00.000Z');
});

test('calendar handler validates origin, method, range, and rate before upstream access', async () => {
  let fetches = 0;
  let limited = false;
  const options = {origin, rateKey: 'test', rateLimit: async () => !limited,
    send: async () => { fetches++; return new Response(ics, {status: 200}); }, now: () => Date.parse('2026-12-02T12:00:00Z')};
  const request = (url = `https://worker.example/api/desk-calendar?${range}`, method = 'GET', from = origin) =>
    new Request(url, {method, headers: from ? {Origin: from} : {}});
  assert.equal((await handleDeskCalendarRequest(request(undefined, 'GET', 'https://evil.example'), options)).status, 403);
  assert.equal((await handleDeskCalendarRequest(request(undefined, 'POST'), options)).status, 405);
  const preflight = await handleDeskCalendarRequest(request(undefined, 'OPTIONS'), options);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(await preflight.text(), '');
  assert.equal((await handleDeskCalendarRequest(request('https://worker.example/api/desk-calendar?from=2026-01-01&to=2026-02-01'), options)).status, 400);
  limited = true;
  assert.equal((await handleDeskCalendarRequest(request(), options)).status, 429);
  assert.equal(fetches, 0);
  limited = false;
  const response = await handleDeskCalendarRequest(request(), options);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).events[0].actual, undefined);
  assert.equal(fetches, 2);
});

test('Worker routes GET /api/desk-calendar through the shared handler', async () => {
  const calls = [];
  const fetches = [];
  const workerRange = 'from=2026-12-01T00%3A01%3A00.000Z&to=2026-12-06T00%3A00%3A00.000Z';
  const response = await handleChartAnalysis(new Request(`https://worker.example/api/desk-calendar?${workerRange}`, {
    headers: {Origin: origin, 'CF-Connecting-IP': '203.0.113.4'},
  }), {ANALYSIS_LIMIT: {limit: async ({key}) => { calls.push(key); return {success: true}; }}},
  async (url, init) => {
    fetches.push({url, redirect: init.redirect});
    if (init.redirect === 'error') throw new TypeError('Unsupported Workers redirect mode');
    if (url.includes('bls.gov')) return new Response(null, {status: 302, headers: {Location: 'https://example.org'}});
    return new Response(ics, {status: 200, headers: {'Content-Type': 'text/calendar'}});
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.events[0].title, 'Gross Domestic Product');
  assert.equal(body.events[0].source_url, source.page);
  assert.deepEqual(body.feeds.map(feed => feed.status), [302, 200]);
  assert.equal(fetches.length, 2);
  assert.ok(fetches.every(fetch => fetch.redirect === 'manual'));
  assert.deepEqual(calls, ['203.0.113.4:desk-calendar']);
});

test('Worker rejects invalid calendar origin, method, and oversized window', async () => {
  const env = {ANALYSIS_LIMIT: {limit: async () => ({success: true})}};
  const make = (url, method = 'GET', headers = {Origin: origin}) => new Request(url, {method, headers});
  assert.equal((await worker.fetch(make('https://worker.example/api/desk-calendar?' + range, 'GET', {Origin: 'https://evil.example'}), env)).status, 403);
  assert.equal((await worker.fetch(make('https://worker.example/api/desk-calendar?' + range, 'POST'), env)).status, 405);
  assert.equal((await worker.fetch(make('https://worker.example/api/desk-calendar?from=2026-01-01&to=2026-02-01'), env)).status, 400);
});
