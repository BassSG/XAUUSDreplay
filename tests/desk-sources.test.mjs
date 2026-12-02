import assert from 'node:assert/strict';
import test from 'node:test';
import {strToU8, zipSync} from 'fflate';
import {
  collectDeskEvidence, collectDeskExternal, deskChecklist, evaluateDeskAudit, parseSpdrArchive,
  parseSpdrCurrent, parseTradingViewDxy, readDeskAudit, selectCalendarEvents, spdrFlow,
  summarizeCalendar, writeDeskAudit, writeDeskSessions,
} from '../src/lib/desk-sources.ts';
import {deskEvidenceAt, deskSectionMissing} from '../src/lib/chart-analysis-desk.ts';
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
}, metadata: {generatedDate: '2026-12-02 11:45:00'}};

const calendarPayload = {result: [
  {title: 'ISM Manufacturing PMI', country: 'US', date: '2026-12-01T15:00:00.000Z',
    actual: 55.4, previous: 55.5, forecast: 55, importance: 1, source: 'Institute for Supply Management'},
  {title: 'JOLTs Job Openings', country: 'US', date: '2026-12-01T15:00:00.000Z',
    actual: 7.739, previous: 7.525, forecast: 7.45, importance: 1, source: 'Bureau of Labour Statistics'},
  {title: 'ADP Employment Change', country: 'US', date: '2026-12-02T13:15:00.000Z',
    previous: 86, forecast: 80, importance: 0, source: 'ADP'},
  {title: 'Non Farm Payrolls', country: 'US', date: '2026-12-04T13:30:00.000Z',
    previous: 165, forecast: 90, importance: 1, source: 'Bureau of Labour Statistics'},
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
    if (text.includes('scanner.tradingview.com')) {
      assert.equal(init?.method, 'POST');
      return Response.json({data: [{s: 'TVC:DXY', d: [104.7, -0.03, -0.03, 104.81, 104.6, 104.74, 'streaming', 'U.S. Dollar Currency Index']}]});
    }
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
    costs: {spread: 0.16, commissionPerLot: 0, slippage: 0, contractSize: 100,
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

test('SPDR flow never publishes a row before the next morning', () => {
  const before = spdrFlow(parseSpdrArchive(archiveBytes), Date.parse('2026-12-02T00:00:00Z') / 1000);
  assert.equal(before.latest.date, day('2026-11-30'));
  assert.ok(Math.abs(before.changeTonnes - 4.56) < 1e-9);
  const after = spdrFlow(parseSpdrArchive(archiveBytes), Date.parse('2026-12-02T12:00:00Z') / 1000);
  assert.equal(after.latest.date, day('2026-12-01'));
  assert.ok(Math.abs(after.changeTonnes + 0.86) < 1e-9);
});

test('TradingView scanner DXY and calendar parsing keep only verifiable values', () => {
  const quote = parseTradingViewDxy({data: [{s: 'TVC:DXY',
    d: [104.7, -0.03, -0.03, 104.81, 104.6, 104.74, 'streaming', 'DXY', 0.68, 0.31, 104.81, 103.93]}]});
  assert.equal(quote.value, 104.7);
  assert.equal(quote.changePct, -0.03);
  assert.equal(quote.weekPct, 0.68);
  assert.equal(quote.monthLow, 103.93);
  assert.equal(quote.mode, 'streaming');
  const events = selectCalendarEvents(calendarPayload, asOf - 48 * 3600, asOf);
  assert.deepEqual(events.map(event => event.title), ['ISM Manufacturing PMI', 'JOLTs Job Openings']);
  const summary = summarizeCalendar(events, asOf);
  assert.equal(summary.released.length, 2);
  assert.equal(summary.lines.some(line => line.includes('55.40') || line.includes('55.4')), true);
});

test('live collection returns source, observation time and per-layer status', async () => {
  const chart = chartFor('live');
  const external = await collectDeskExternal(chart, {fetch: mocks(), calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.dxy.state, 'verified');
  assert.equal(external.statuses.spdr.state, 'verified');
  assert.equal(external.statuses.macro.state, 'verified');
  assert.match(external.evidence.dxy.summary, /104\.700/);
  assert.match(external.evidence.spdr.summary, /1,031\.58/);
  assert.match(external.evidence.spdr.summary, /-0\.86/);
  assert.match(external.evidence.macro.summary, /ISM Manufacturing PMI/);
  assert.ok(external.evidence.dxy.observedAt <= chart.asOf);

  const collection = collectDeskEvidence(chart, external, {storage: memoryStorage()});
  assert.equal(collection.statuses.length, 9);
  assert.deepEqual(collection.statuses.map(status => status.key),
    ['sessions', 'dxy', 'spdr', 'macro', 'dailySr', 'amm', 'carryOver', 'risk', 'audit']);
  assert.equal(collection.statuses.find(status => status.key === 'amm').state, 'missing');
  assert.equal(collection.statuses.find(status => status.key === 'audit').state, 'missing');
  assert.match(collection.evidence.dailySr.summary, /Pivot/);
  assert.match(collection.evidence.carryOver.summary, /London/);
  assert.match(collection.evidence.risk.summary, /Bid 3,630\.92 \/ Ask 3,631\.08/);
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
  assert.match(external.statuses.dxy.detail, /Replay/);
  assert.equal(external.evidence.spdr.observedAt, day('2026-11-30') + 36 * 3600);
  assert.match(external.evidence.spdr.summary, /1,032\.44/);
  assert.doesNotMatch(external.evidence.macro.summary, /ADP|Non Farm/);
  assert.match(external.evidence.macro.summary, /ISM Manufacturing PMI/);
  assert.ok(external.evidence.macro.observedAt <= cut);

  const collection = collectDeskEvidence(chart, external, {storage: memoryStorage()});
  assert.equal(collection.statuses.find(status => status.key === 'risk').state, 'verified');
  assert.ok(collection.evidence.risk.observedAt <= cut);
});

test('a delayed DXY and stale costs are marked stale/partial, not verified', async () => {
  const chart = chartFor('live');
  chart.costs = {...chart.costs, observedAt: asOf - 3 * 3600};
  const delayed = async (url, init) => {
    if (String(url).includes('scanner.tradingview.com'))
      return Response.json({data: [{s: 'TVC:DXY', d: [104.7, -0.03, -0.03, 104.81, 104.6, 104.74, 'delayed', 'DXY']}]});
    return mocks()(url, init);
  };
  const external = await collectDeskExternal(chart, {fetch: delayed,
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.dxy.state, 'stale');
  assert.equal(external.evidence.dxy.quality, 'partial');
  const collection = collectDeskEvidence(chart, external, {storage: memoryStorage()});
  assert.equal(collection.statuses.find(status => status.key === 'risk').state, 'stale');
  assert.equal(collection.evidence.risk.quality, 'partial');
});

test('a past event without actual keeps the calendar partial', async () => {
  const chart = chartFor('live');
  const missingActual = async (url, init) => {
    if (String(url).includes('desk-calendar')) return Response.json({events: [
      {title: 'ISM Manufacturing PMI', country: 'US', date: new Date((asOf - 3600) * 1000).toISOString(),
        previous: 55.5, forecast: 55, importance: 1, source: 'ISM'}]});
    return mocks()(url, init);
  };
  const external = await collectDeskExternal(chart, {fetch: missingActual,
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.macro.state, 'partial');
  assert.equal(external.evidence.macro.quality, 'partial');
});

test('a failed source stays missing with a reason and does not borrow live data', async () => {
  const chart = chartFor('live');
  const external = await collectDeskExternal(chart, {fetch: mocks({fail: 'scanner.tradingview.com'}),
    calendarUrl: 'https://example.test/desk-calendar', cache: new Map()});
  assert.equal(external.statuses.dxy.state, 'missing');
  assert.match(external.statuses.dxy.detail, /ไม่ได้/);
  assert.equal(external.evidence.dxy, undefined);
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

test('section 08 and 18 expose partial evidence instead of pretending it is complete', () => {
  const evidence = {macro: {source: 'TradingView', observedAt: asOf, summary: 'ข่าว', quality: 'partial'}};
  assert.deepEqual(deskSectionMissing('08', evidence, new Set([900, 300]), new Set(), false),
    ['ข่าวและปฏิทินเศรษฐกิจ']);
  assert.ok(deskSectionMissing('18', evidence, new Set([900, 300]), new Set(), false)
    .includes('ข่าวและปฏิทินเศรษฐกิจ'));
});

test('audit compares the previous button snapshot with later closed bars only', () => {
  const previous = {asOf: 1000, mode: 'replay', symbol: 'XAUUSD', timeframeSeconds: 300,
    bias: 'long', direction: 'long', entry: 100, stop: 99, target: 102, confirmation: 100.5};
  const pending = evaluateDeskAudit(previous, [{time: 900, high: 100.6, low: 100.2, close: 100.5}], 2000);
  assert.equal(pending.outcome, 'pending');
  const target = evaluateDeskAudit(previous, [{time: 1100, high: 102.2, low: 100.4, close: 102}], 2000);
  assert.equal(target.outcome, 'target');
  const stop = evaluateDeskAudit(previous, [{time: 1100, high: 100.8, low: 98.8, close: 100.6}], 2000);
  assert.equal(stop.outcome, 'stop');
  const ambiguous = evaluateDeskAudit(previous, [{time: 1100, high: 102.2, low: 98.8, close: 100}], 2000);
  assert.equal(ambiguous.outcome, 'ambiguous');
  const future = evaluateDeskAudit(previous, [{time: 2100, high: 103, low: 98, close: 99}], 2000);
  assert.equal(future.outcome, 'pending');
  assert.match(future.summary, /ยังไม่มีแท่ง/);
});

test('audit snapshot persists per mode and symbol', () => {
  const storage = memoryStorage();
  const snapshot = {asOf: asOf, mode: 'live', symbol: 'XAUUSD', timeframeSeconds: 900, bias: 'long',
    direction: 'long', entry: 3630, stop: 3620, target: 3650, confirmation: 3632};
  assert.equal(writeDeskAudit(snapshot, storage), true);
  assert.deepEqual(readDeskAudit('live:XAUUSD', storage), snapshot);
  assert.equal(readDeskAudit('replay:XAUUSD', storage), undefined);
});

test('net RR uses verified entry, structural SL, one TP1 and the captured costs', () => {
  const chart = {mode: 'replay', symbol: 'XAUUSD', timeframeSeconds: 900, asOf: 1743412500, calendar: 'utc',
    costs: {spread: 0.2, commissionPerLot: 0, slippage: 0, contractSize: 100, source: 'test', observedAt: 1743412500},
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
  assert.equal(metrics.pass, true);
  chart.costs.spread = 2;
  assert.equal(deskTradePlan(chart, plan).pass, false);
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
