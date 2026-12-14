import assert from 'node:assert/strict';
import test from 'node:test';
import {strToU8, zipSync} from 'fflate';
import {
  collectDeskEvidence, collectDeskExternal, deskChecklist, evaluateDeskAudit, parseSpdrArchive,
  parseSpdrCurrent, readDeskAudit, selectCalendarEvents, spdrFlow, deskEvidenceForWorker,
  summarizeCalendar, writeDeskAudit, writeDeskSessions,
} from '../src/lib/desk-sources.ts';
import {deskEvidenceAt, deskEvidenceSchema, deskSectionMissing} from '../src/lib/chart-analysis-desk.ts';
import {deskTradePlan} from '../src/lib/chart-analysis.ts';

const day = (text) => Date.parse(text + 'T00:00:00Z') / 1000;

function archive(rows) {
  const sheetRows = [
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c><c r="I1" t="inlineStr"><is><t>Total Ounces of Gold in the Trust</t></is></c><c r="J1" t="inlineStr"><is><t>Tonnes of Gold</t></is></c></row>',
    ...rows.map((row, index) => {
      const n = index + 2;
      return `<row r="${n}"><c r="A${n}" t="inlineStr"><is><t>${row.date}</t></is></c>` +
        `<c r="I${n}"><v>${row.ounces}</v></c><c r="J${n}"><v>${row.tonnes}</v></c></row>`;
    }),
  ].join('');
  const files = {
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Disclaimer" sheetId="1" r:id="rId4"/>' +
      '<sheet name="US GLD Historical Archive" sheetId="2" r:id="rId5"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships>' +
      '<Relationship Id="rId4" Type="worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId5" Type="worksheet" Target="worksheets/sheet2.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8('<sst/>'),
    'xl/worksheets/sheet2.xml': strToU8('<worksheet><sheetData>' + sheetRows + '</sheetData></worksheet>'),
  };
  return zipSync(files);
}

const spdrRows = [
  {date: '27-Nov-2026', ounces: 33047358.12, tonnes: 1027.88},
  {date: '30-Nov-2026', ounces: 33193939.96, tonnes: 1032.44},
  {date: '01-Dec-2026', ounces: 33166456.22, tonnes: 1031.58},
];
const archiveBytes = archive(spdrRows);

const currentPayload = {data: {
  total_tonnes: {value: '1,031.584', date: 'December 1, 2026'},
  total_ounces: {value: '33,166,456.22', date: 'December 1, 2026'},
  shares_outstanding: {value: '361,900,000'},
  premium_discount: {value: '-0.597%'},
  close_usd: {value: 'US$ 330.62'},
}, metadata: {generatedDate: '2026-12-02T11:45:00Z'}};

const calendarPayload = {events: [
  {title: 'ISM Manufacturing PMI', country: 'US', date: '2026-12-01T15:00:00.000Z', scheduledAt: '2026-12-01T15:00:00.000Z',
    scheduleKnownAt: '2026-11-30T12:00:00Z', actual: 55.4, actualPublishedAt: '2026-12-01T15:00:00Z', actualVintage: 'original',
    previous: 55.5, previousKnownAt: '2026-11-30T15:00:00Z', previousRevisionAt: '2026-11-30T14:00:00Z',
    forecast: 55, forecastKnownAt: '2026-12-01T14:00:00Z', importance: 1,
    source: 'Institute for Supply Management', source_url: 'https://www.ismworld.org/supply-management-news-and-reports/reports/rob-report-calendar/'},
  {title: 'JOLTs Job Openings', country: 'US', date: '2026-12-01T15:00:00.000Z', scheduledAt: '2026-12-01T15:00:00.000Z',
    scheduleKnownAt: '2026-11-30T12:00:00Z', actual: 7.739, actualPublishedAt: '2026-12-01T15:00:00Z', actualVintage: 'original',
    previous: 7.525, previousKnownAt: '2026-11-30T15:00:00Z', forecast: 7.45, forecastKnownAt: '2026-12-01T14:00:00Z',
    importance: 1, source: 'Bureau of Labor Statistics', source_url: 'https://www.bls.gov/news.release/jolts.nr0.htm'},
  {title: 'ADP Employment Change', country: 'US', date: '2026-12-02T13:15:00.000Z', scheduledAt: '2026-12-02T13:15:00.000Z',
    scheduleKnownAt: '2026-12-01T12:00:00Z', previous: 86, forecast: 80, importance: 0, source: 'ADP'},
  {title: 'Non Farm Payrolls', country: 'US', date: '2026-12-04T13:30:00.000Z', scheduledAt: '2026-12-04T13:30:00.000Z',
    scheduleKnownAt: '2026-12-01T12:00:00Z', previous: 165, forecast: 90, importance: 1, source: 'Bureau of Labor Statistics'},
]};

function memoryStorage() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
    clear: () => data.clear(),
    key: index => [...data.keys()][index] ?? null,
    get length() { return data.size; },
  };
}

function mocks({fail} = {}) {
  return async (url, init) => {
    const text = String(url);
    if (fail && text.includes(fail)) throw new Error('mock failure');
    if (text.includes('/api/v1/data')) return Response.json(currentPayload);
    if (text.includes('historical-archive')) return new Response(archiveBytes, {status: 200});
    if (text.includes('desk-calendar')) return Response.json(calendarPayload);
    return new Response('not found', {status: 404});
  };
}

const asOf = Date.parse('2026-12-02T12:00:00Z') / 1000;
const m15 = Array.from({length: 24}, (_, i) => ({time: asOf - (24 - i) * 900, open: 3630, high: 3632, low: 3628, close: 3631}));
const d1 = [
  {time: day('2026-11-25'), open: 3600, high: 3640, low: 3585, close: 3625},
  {time: day('2026-11-26'), open: 3625, high: 3645, low: 3590, close: 3615},
  {time: day('2026-11-27'), open: 3615, high: 3635, low: 3595, close: 3628},
  {time: day('2026-11-30'), open: 3628, high: 3648, low: 3602, close: 3640},
  {time: day('2026-12-01'), open: 3640, high: 3655, low: 3610, close: 3631},
];
const ranges = [
  {session: 'london', count: 12, firstTime: asOf - 8 * 3600, lastTime: asOf - 5 * 3600,
    open: 3620, close: 3630, high: 3640, low: 3610, highTime: asOf - 6 * 3600, lowTime: asOf - 7 * 3600},
  {session: 'newyork', count: 8, firstTime: asOf - 4 * 3600, lastTime: asOf - 1 * 3600,
    open: 3630, close: 3631, high: 3638, low: 3625, highTime: asOf - 2 * 3600, lowTime: asOf - 3 * 3600},
];
function chartFor(mode, time = asOf) {
  return {mode, source: 'Eightcap MT5', symbol: 'XAUUSD', label: 'XAU/USD', market: 'metal', currency: 'USD',
    pricePrecision: 2, timeframeSeconds: 900, asOf: time, calendar: 'eightcap', bars: m15,
    contextFrames: [{timeframeSeconds: 86400, bars: d1}, {timeframeSeconds: 300, bars: m15.slice(-16)}],
    deskSessionRanges: ranges,
    costs: {spread: 0.16, commissionPerLot: 0, slippage: 0, contractSize: 100, basis: 'simulation',
      source: 'กติการอบ Replay · spread/commission/slippage', observedAt: time}};
}

test('the SPDR archive parser reads official XLSX rows without a spreadsheet package', () => {
  const rows = parseSpdrArchive(archiveBytes);
  assert.deepEqual(rows.map(row => [row.date, row.tonnes]), [
    [day('2026-11-27'), 1027.88], [day('2026-11-30'), 1032.44], [day('2026-12-01'), 1031.58],
  ]);
  const current = parseSpdrCurrent(currentPayload);
  assert.equal(current.tonnes, 1031.584);
  assert.equal(current.date, Date.UTC(2026, 11, 1) / 1000);
  assert.equal(current.generatedAt, Date.parse('2026-12-02T11:45:00Z') / 1000);
});

test('SPDR archive dates are not publication timestamps; only timestamped rows enter a point-in-time flow', () => {
  const archived = parseSpdrArchive(archiveBytes);
  assert.ok(archived.every(row => row.publishedAt === undefined));
  assert.equal(spdrFlow(archived, Date.parse('2026-12-02T12:00:00Z') / 1000), undefined);
  const withPublication = archived.map((row, index) => ({...row,
    publishedAt: Date.parse(['2026-11-28T14:00:00Z', '2026-12-01T14:00:00Z', '2026-12-02T14:00:00Z'][index]) / 1000}));
  const before = spdrFlow(withPublication, Date.parse('2026-12-02T00:00:00Z') / 1000);
  assert.equal(before.latest.date, day('2026-11-30'));
  assert.ok(Math.abs(before.changeTonnes - 4.56) < 1e-9);
  const after = spdrFlow(withPublication, Date.parse('2026-12-02T15:00:00Z') / 1000);
  assert.equal(after.latest.date, day('2026-12-01'));
  assert.ok(Math.abs(after.changeTonnes + 0.86) < 1e-9);
});

test('Live displays official SPDR holdings without a publication time as reference only', async () => {
  const fetch = async url => String(url).includes('/api/v1/data')
    ? Response.json({...currentPayload, metadata: {generatedDate: '2026-12-02 12:00:01'}})
    : mocks()(url);
  const options = {fetch, calendarUrl: 'https://example.test/desk-calendar'};
  const live = await collectDeskExternal(chartFor('live'), options);
  assert.equal(live.statuses.spdr.state, 'partial');
  assert.match(live.statuses.spdr.detail, /1,031\.58/);
  assert.match(live.statuses.spdr.detail, /เวลาเผยแพร่ยังยืนยันไม่ได้/);
  assert.equal(live.statuses.spdr.observedAt, undefined);
  assert.equal(live.evidence.spdr, undefined);
  const replay = await collectDeskExternal(chartFor('replay'), options);
  assert.equal(replay.statuses.spdr.state, 'missing');
  assert.equal(replay.evidence.spdr, undefined);
});

test('calendar values require explicit publication and revision timestamps', () => {
  const events = selectCalendarEvents(calendarPayload, asOf - 48 * 3600, asOf);
  assert.deepEqual(events.map(event => event.title), ['ISM Manufacturing PMI', 'JOLTs Job Openings']);
  const summary = summarizeCalendar(events, asOf);
  assert.equal(summary.released.length, 2);
  assert.equal(summary.lines.some(line => line.includes('55.40') || line.includes('55.4')), true);
  assert.match(summary.lines[0], /กำหนด/);
  assert.match(summary.lines[0], /รู้กำหนด/);
  assert.match(summary.lines[0], /เผยแพร่/);
  assert.match(summary.lines[0], /รู้ค่า/);
  const revisedAfterCut = selectCalendarEvents({events: [{title: 'CPI', country: 'US', date: '2026-12-01T13:30:00Z',
    actual: 2.7, actualVintage: 'original', actualPublishedAt: '2026-12-01T13:30:00Z',
    revisedActual: 2.6, actualRevisionAt: '2026-12-03T13:30:00Z', previous: 2.8, previousKnownAt: '2026-12-01T13:30:00Z',
    previousRevisionAt: '2026-12-03T13:30:00Z'}]}, asOf - 48 * 3600, asOf);
  assert.equal(revisedAfterCut[0].actual, 2.7);
  assert.equal(revisedAfterCut[0].revisedActual, 2.6);
  assert.equal(summarizeCalendar(revisedAfterCut, asOf).lines[0].includes('2.6'), false);
  const revisedAtCut = summarizeCalendar(revisedAfterCut, Date.parse('2026-12-04T00:00:00Z') / 1000);
  assert.match(revisedAtCut.lines[0], /2\.6/);
  assert.match(revisedAtCut.lines[0], /actual แก้ไข/);
  assert.equal(revisedAfterCut[0].previous, undefined);
  const unversioned = selectCalendarEvents({events: [{title: 'CPI', date: '2026-12-01T13:30:00Z', actual: 2.7,
    previous: 2.8, forecast: 2.6}]}, asOf - 48 * 3600, asOf)[0];
  assert.equal(unversioned.actual, undefined);
  assert.equal(unversioned.previous, undefined);
  assert.equal(unversioned.forecast, undefined);
});

test('live collection returns source, observation time and per-layer status', async () => {
  const chart = chartFor('live');
  const external = await collectDeskExternal(chart, {fetch: mocks(), calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.dxy.state, 'missing');
  assert.match(external.statuses.dxy.detail, /TradingView ห้าม scrape/);
  assert.equal(external.statuses.spdr.state, 'partial');
  assert.equal(external.statuses.macro.state, 'partial');
  assert.match(external.evidence.spdr.summary, /1,031\.58/);
  assert.match(external.evidence.macro.summary, /ISM Manufacturing PMI/);
  assert.ok(external.evidence.spdr.observedAt <= chart.asOf);
  assert.equal(external.evidence.macro.links.length, 2);

  const collection = collectDeskEvidence(chart, external, {storage: memoryStorage()});
  assert.equal(collection.statuses.length, 9);
  assert.deepEqual(collection.statuses.map(status => status.key),
    ['sessions', 'dxy', 'spdr', 'macro', 'dailySr', 'amm', 'carryOver', 'risk', 'audit']);
  assert.equal(collection.statuses.find(status => status.key === 'amm').state, 'missing');
  assert.equal(collection.statuses.find(status => status.key === 'audit').state, 'missing');
  assert.match(collection.evidence.dailySr.summary, /Pivot/);
  assert.match(collection.evidence.carryOver.summary, /London/);
  assert.match(collection.evidence.risk.summary, /ต้นทุน จำลอง/);
  assert.doesNotMatch(collection.evidence.risk.summary, /Bid 3,630/);
});

test('calendar evidence preserves the Worker HTTP result and each official feed status', async () => {
  const chart = chartFor('live');
  const fetch = async (url, init) => {
    if (String(url).includes('desk-calendar')) return Response.json({
      events: calendarPayload.events,
      fetchedAt: asOf,
      feeds: [
        {source: 'Bureau of Labor Statistics', status: 403, eventCount: 0, error: 'upstream HTTP 403'},
        {source: 'Bureau of Economic Analysis', status: 200, eventCount: 1},
      ],
    });
    return mocks()(url, init);
  };
  const external = await collectDeskExternal(chart, {fetch,
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.macro.state, 'partial');
  assert.match(external.statuses.macro.detail, /Bureau of Labor Statistics.*403/);
  assert.match(external.statuses.macro.detail, /Bureau of Economic Analysis.*200/);
});

test('calendar upstream failure keeps HTTP and source failures visible to the report', async () => {
  const chart = chartFor('live');
  const fetch = async (url, init) => {
    if (String(url).includes('desk-calendar')) return Response.json({
      error: 'calendar unavailable',
      sources: [
        {source: 'Bureau of Labor Statistics', status: 403, eventCount: 0, error: 'upstream HTTP 403'},
        {source: 'Bureau of Economic Analysis', status: 429, eventCount: 0, error: 'upstream HTTP 429'},
      ],
    }, {status: 502});
    return mocks()(url, init);
  };
  const external = await collectDeskExternal(chart, {fetch,
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.macro.state, 'missing');
  assert.match(external.statuses.macro.detail, /HTTP 502/);
  assert.match(external.statuses.macro.detail, /Bureau of Labor Statistics.*403/);
  assert.match(external.statuses.macro.detail, /Bureau of Economic Analysis.*429/);
});

test('long official event names keep evidence links valid in the chart request schema', async () => {
  const chart = chartFor('live');
  const longTitle = 'Employment Situation and Labor Market Conditions — Monthly Release '.repeat(2);
  const fetch = async (url, init) => {
    if (String(url).includes('desk-calendar')) return Response.json({events: [{
      title: longTitle, country: 'US', date: new Date((asOf - 3600) * 1000).toISOString(),
      scheduledAt: new Date((asOf - 3600) * 1000).toISOString(),
      scheduleKnownAt: new Date((asOf - 7200) * 1000).toISOString(),
      importance: 1, source: 'Bureau of Labor Statistics', source_url: 'https://www.bls.gov/schedule/',
    }]});
    return mocks()(url, init);
  };
  const external = await collectDeskExternal(chart, {fetch, calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  const collection = collectDeskEvidence(chart, external, {storage: memoryStorage()});
  assert.ok(collection.evidence.macro.links.every(link => link.label.length <= 60));
  const parsed = deskEvidenceSchema.safeParse(collection.evidence);
  assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error.issues.map(issue => ({path: issue.path, code: issue.code}))));
});

test('carry-over reads the previous button session snapshot when it is older', async () => {
  const chart = chartFor('live');
  const storage = memoryStorage();
  const asia = {session: 'asia', count: 8, firstTime: asOf - 10 * 3600, lastTime: asOf - 4 * 3600,
    open: 3610, close: 3620, high: 3630, low: 3600, highTime: asOf - 6 * 3600, lowTime: asOf - 8 * 3600};
  writeDeskSessions('live:XAUUSD', {asOf: asOf - 60, symbol: 'XAUUSD', ranges: [asia]}, storage);
  const external = await collectDeskExternal(chart, {fetch: mocks(),
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  const collection = collectDeskEvidence(chart, external, {storage});
  assert.match(collection.evidence.carryOver.summary, /^Asia/);
  assert.equal(collection.evidence.carryOver.source, 'snapshot เซสชันก่อนที่ปุ่มเก็บไว้');
  assert.match(collection.statuses.find(status => status.key === 'carryOver').detail, /snapshot/);
});

test('Replay collection uses only evidence known at the cut', async () => {
  const cut = Date.parse('2026-12-02T00:00:00Z') / 1000;
  const chart = chartFor('replay', cut);
  const external = await collectDeskExternal(chart, {fetch: mocks(), calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.dxy.state, 'missing');
  assert.match(external.statuses.dxy.detail, /timestamp/);
  assert.equal(external.statuses.spdr.state, 'missing');
  assert.match(external.statuses.spdr.detail, /date\+36h/);
  assert.equal(external.evidence.spdr, undefined);
  assert.doesNotMatch(external.evidence.macro.summary, /ADP|Non Farm/);
  assert.match(external.evidence.macro.summary, /ISM Manufacturing PMI/);
  assert.ok(external.evidence.macro.observedAt <= cut);

  const collection = collectDeskEvidence(chart, external, {storage: memoryStorage()});
  assert.equal(collection.statuses.find(status => status.key === 'risk').state, 'partial');
  assert.ok(collection.evidence.risk.observedAt <= cut);
});

test('Replay keeps post-cut calendar retrieval time out of evidence and status timestamps', async () => {
  const cut = Date.parse('2026-12-02T00:00:00Z') / 1000;
  const chart = chartFor('replay', cut);
  const fetch = async (url, init) => {
    if (String(url).includes('desk-calendar')) return Response.json({
      events: calendarPayload.events,
      fetchedAt: cut + 3600,
      feeds: [
        {source: 'Bureau of Labor Statistics', status: 200, eventCount: 1},
        {source: 'Bureau of Economic Analysis', status: 200, eventCount: 1},
      ],
    });
    return mocks()(url, init);
  };
  const external = await collectDeskExternal(chart, {fetch,
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.macro.observedAt, undefined);
  assert.match(external.statuses.macro.detail, /Replay fetch health only/);
  assert.doesNotMatch(external.statuses.macro.detail, /2026-12-02T01:00:00/);
  assert.ok(external.evidence.macro.observedAt <= cut);
  assert.ok(external.evidence.macro.summary.includes('ISM Manufacturing PMI'));
});

test('DXY stays missing without an authorized timestamped feed and stale costs are not verified', async () => {
  const chart = chartFor('live');
  chart.costs = {...chart.costs, observedAt: asOf - 3 * 3600};
  const external = await collectDeskExternal(chart, {fetch: mocks(),
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.dxy.state, 'missing');
  const collection = collectDeskEvidence(chart, external, {storage: memoryStorage()});
  assert.equal(collection.statuses.find(status => status.key === 'risk').state, 'stale');
  assert.equal(collection.evidence.risk.quality, 'partial');
});

test('a past event without actual keeps the calendar partial', async () => {
  const chart = chartFor('live');
  const missingActual = async (url, init) => {
    if (String(url).includes('desk-calendar')) return Response.json({events: [
      {title: 'ISM Manufacturing PMI', country: 'US', date: new Date((asOf - 3600) * 1000).toISOString(),
        scheduledAt: new Date((asOf - 3600) * 1000).toISOString(), scheduleKnownAt: new Date((asOf - 7200) * 1000).toISOString(),
        previous: 55.5, forecast: 55, importance: 1, source: 'ISM'}]});
    return mocks()(url, init);
  };
  const external = await collectDeskExternal(chart, {fetch: missingActual,
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.macro.state, 'partial');
  assert.equal(external.evidence.macro.quality, 'partial');
});

test('a failed official calendar source stays missing and does not borrow live data', async () => {
  const chart = chartFor('live');
  const external = await collectDeskExternal(chart, {fetch: mocks({fail: 'desk-calendar'}),
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.dxy.state, 'missing');
  assert.match(external.statuses.dxy.detail, /timestamp/);
  assert.equal(external.evidence.dxy, undefined);
  assert.equal(external.statuses.macro.state, 'missing');
});

test('evidence after the Replay cut is filtered by deskEvidenceAt', () => {
  const cut = asOf;
  const filtered = deskEvidenceAt({
    dxy: {source: 'x', observedAt: cut + 1, summary: 'future'},
    macro: {source: 'x', observedAt: cut, summary: 'known'},
  }, cut);
  assert.equal(filtered.dxy, undefined);
  assert.equal(filtered.macro.summary, 'known');
});

test('Worker payload drops newer evidence metadata unsupported by the deployed strict schema', () => {
  const link = {label: 'BLS schedule', url: 'https://www.bls.gov/schedule/'};
  const evidence = {macro: {source: 'BLS / BEA official schedule', observedAt: asOf,
    summary: 'Official schedule, no actual or forecast values.', quality: 'partial', links: [link]}};
  const requestEvidence = deskEvidenceForWorker(evidence);
  assert.deepEqual(requestEvidence, {macro: {source: evidence.macro.source, observedAt: asOf,
    summary: evidence.macro.summary}});
  assert.equal(deskEvidenceSchema.safeParse(requestEvidence).success, true);
  assert.deepEqual(evidence.macro.links, [link], 'UI evidence retains its source links');
});

test('section 08 and 18 expose partial evidence instead of pretending it is complete', () => {
  const evidence = {macro: {source: 'TradingView', observedAt: asOf, summary: 'ข่าว', quality: 'partial'}};
  assert.deepEqual(deskSectionMissing('08', evidence, new Set([900, 300]), new Set(), false),
    ['ข่าวและปฏิทินเศรษฐกิจ']);
  assert.ok(deskSectionMissing('18', evidence, new Set([900, 300]), new Set(), false)
    .includes('ข่าวและปฏิทินเศรษฐกิจ'));
});

test('audit compares the previous button snapshot with later closed bars only', () => {
  const previous = {asOf: 1000, mode: 'replay', symbol: 'XAUUSD', timeframeSeconds: 900, triggerTimeframeSeconds: 300,
    bias: 'long', direction: 'long', entry: 100, stop: 99, target: 102, confirmation: 100.5};
  const m5 = (time, high, low, close, closeTime = time + 300, timeframeSeconds = 300) =>
    ({time, closeTime, timeframeSeconds, high, low, close});
  const pending = evaluateDeskAudit(previous, [m5(1000, 100.6, 100.1, 100.5)], 2000);
  assert.equal(pending.outcome, 'pending');
  const targetBeforeTrigger = evaluateDeskAudit(previous, [m5(1000, 102.2, 100.4, 100.4)], 2000);
  assert.equal(targetBeforeTrigger.outcome, 'no-trigger');
  assert.match(targetBeforeTrigger.summary, /ก่อน trigger/);
  const target = evaluateDeskAudit(previous, [m5(1000, 100.6, 100.1, 100.5), m5(1300, 102.2, 100.4, 102)], 2000);
  assert.equal(target.outcome, 'target');
  assert.equal(target.triggeredAt, 1300);
  assert.equal(target.fillEvidence, 'none');
  assert.equal(target.quality, 'partial');
  const stop = evaluateDeskAudit(previous, [m5(1000, 100.6, 100.1, 100.5), m5(1300, 100.8, 98.8, 100.6)], 2000);
  assert.equal(stop.outcome, 'stop');
  const triggerBarTouch = evaluateDeskAudit(previous, [m5(1000, 102.2, 98.8, 100.6)], 2000);
  assert.equal(triggerBarTouch.outcome, 'ambiguous');
  assert.match(triggerBarTouch.summary, /แท่งยืนยัน/);
  const ambiguous = evaluateDeskAudit(previous, [m5(1000, 100.6, 100.1, 100.5), m5(1300, 102.2, 98.8, 100)], 2000);
  assert.equal(ambiguous.outcome, 'ambiguous');
  const priorOpen = evaluateDeskAudit(previous, [m5(900, 102.2, 98.8, 100.6, 1200)], 2000);
  assert.equal(priorOpen.outcome, 'pending');
  const closesAfterCursor = evaluateDeskAudit(previous, [m5(1800, 103, 98, 100.6, 2100)], 2000);
  assert.equal(closesAfterCursor.outcome, 'pending');
  const mixedTimeframe = evaluateDeskAudit(previous, [m5(1000, 103, 98, 100.6, 1900, 900)], 2000);
  assert.equal(mixedTimeframe.outcome, 'pending');
  const future = evaluateDeskAudit(previous, [m5(2100, 103, 98, 99)], 2000);
  assert.equal(future.outcome, 'pending');
  assert.match(future.summary, /ยังไม่มีแท่ง/);
});

test('audit snapshot persists per mode and symbol', () => {
  const storage = memoryStorage();
  const snapshot = {asOf: asOf, mode: 'live', symbol: 'XAUUSD', timeframeSeconds: 900, triggerTimeframeSeconds: 300, bias: 'long',
    direction: 'long', entry: 3630, stop: 3620, target: 3650, confirmation: 3632};
  assert.equal(writeDeskAudit(snapshot, storage), true);
  assert.deepEqual(readDeskAudit('live:XAUUSD', storage), snapshot);
  assert.equal(readDeskAudit('replay:XAUUSD', storage), undefined);
});

test('gross RR stays visible while Replay net RR and costs remain simulated', () => {
  const chart = {mode: 'replay', symbol: 'XAUUSD', timeframeSeconds: 900, asOf: 1743412500, calendar: 'utc',
    costs: {spread: 0.2, commissionPerLot: 0, slippage: 0, contractSize: 100, basis: 'simulation', source: 'test', observedAt: 1743412500},
    indicators: [],
    bars: [
      {time: 1743411600, open: 104, high: 108, low: 99, close: 105},
      {time: 1743411900, open: 103, high: 106, low: 100, close: 102},
      {time: 1743412200, open: 102, high: 103, low: 101, close: 102},
      {time: 1743412440, open: 102, high: 104, low: 101, close: 102.5},
    ]};
  const plan = {bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b4.high', invalidation: 'b3.low'},
    scenario: {order: 'target-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
      {kind: 'target', ref: 'b1.high', label: 'เป้าแรก'},
    ]}};
  const metrics = deskTradePlan(chart, plan);
  assert.equal(metrics.direction, 'long');
  assert.equal(metrics.entry, 104);
  assert.equal(metrics.stop, 101);
  assert.equal(metrics.target, 108);
  assert.ok(Math.abs(metrics.grossR - 4 / 3) < 1e-9);
  assert.ok(Math.abs(metrics.netR - 3.8 / 3.2) < 1e-9);
  assert.equal(metrics.netQuality, 'simulated');
  assert.equal(metrics.pass, false);
  chart.costs.spread = 2;
  assert.equal(deskTradePlan(chart, plan).pass, false);
  delete chart.costs;
  const grossOnly = deskTradePlan(chart, plan);
  assert.ok(grossOnly.grossR > 1);
  assert.equal(grossOnly.netR, undefined);
  assert.equal(grossOnly.netQuality, 'missing');

  const brokerChart = {...chart, mode: 'live', asOf: 1743412500,
    costs: {spread: 9, commissionPerLot: 0, slippage: 0, contractSize: 100, basis: 'broker', source: 'broker schedule', observedAt: 1743412500},
    bidAsk: {bid: 99.9, ask: 100.1, time: 1743412490, status: 'live', source: 'timestamped quote'}};
  const brokerPlan = deskTradePlan(brokerChart, plan);
  assert.equal(brokerPlan.netQuality, 'verified');
  assert.ok(Math.abs(brokerPlan.cost - 0.2) < 1e-9, 'verified cost uses the observed Bid/Ask spread');
  assert.equal(brokerPlan.pass, true);
  const staleCosts = deskTradePlan({...brokerChart, costs: {...brokerChart.costs, observedAt: 1743412500 - 7201}}, plan);
  assert.equal(staleCosts.netQuality, 'simulated');
  assert.equal(staleCosts.pass, false);
  const closedQuote = deskTradePlan({...brokerChart, bidAsk: {...brokerChart.bidAsk, status: 'closed'}}, plan);
  assert.equal(closedQuote.netQuality, 'simulated');
  assert.equal(closedQuote.pass, false);
});

test('the pre-order checklist reports a blocked layer instead of a silent pass', () => {
  const chart = chartFor('live');
  const statuses = [
    {key: 'dxy', state: 'missing', detail: 'no dxy'},
    {key: 'macro', state: 'verified', detail: 'ok'},
    {key: 'risk', state: 'verified', detail: 'ok'},
    {key: 'dailySr', state: 'verified', detail: 'ok'},
    {key: 'amm', state: 'missing', detail: 'VERIFY'},
    {key: 'audit', state: 'missing', detail: 'no snapshot'},
  ];
  const checks = deskChecklist(chart, {statuses}, undefined);
  assert.equal(checks.find(check => check.label === 'DXY').pass, false);
  assert.equal(checks.find(check => check.label === 'AMM').pass, false);
  assert.equal(checks.find(check => check.label === 'TP1 + Net RR ≥ 1.10').pass, false);
});
