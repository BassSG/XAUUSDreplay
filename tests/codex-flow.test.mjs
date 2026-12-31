import test, {after, afterEach, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import 'fake-indexeddb/auto';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {brokerTimeToUtc} from '../src/lib/engine.ts';
import {paperTradingDay} from '../src/lib/paper-trade.ts';
import {magicBarsAfter, trackMagicSetup} from '../src/lib/magic-plan.ts';

// Drives the real magic hooks with real React and the real helper against a fake VPS whose answers the test releases by hand.
const ORIGIN = 'https://vps-box.tailnet.ts.net:8444';
const model = {configuredModelId: 'gpt-6.2-sol', configuredEffort: 'high'};
const runtime = {accountLocked: true, accountVerified: true, authType: 'chatgpt_oauth'};

const vps = {asks: [], devices: 0, unpair: undefined, unpairFails: false, revoked: false, oldVersion: false};
const json = (body, status = 200) => new Response(JSON.stringify(body), {status});
const dualTags = {
  'คำตอบแรก': {stance: 'wait', choice: null, reasons: ['d1_bull'], watch: ['follow_card_levels'], caution: 'no_chase_after_open'},
  'คำตอบใหม่': {stance: 'avoid', choice: null, reasons: ['d1_bull'], watch: ['follow_card_levels'], caution: 'high_drawdown_risk'},
  'คำตอบช้า': {stance: 'avoid', choice: null, reasons: ['d1_bull'], watch: ['check_min_risk_015atr'], caution: 'skip_if_too_close_sl'},
  'คำตอบ': {stance: 'wait', choice: null, reasons: ['d1_bull'], watch: ['check_min_risk_015atr'], caution: 'no_chase_after_open'},
  'คำตอบทอง': {stance: 'wait', choice: null, reasons: ['d1_bull'], watch: ['follow_card_levels'], caution: 'high_drawdown_risk'},
};
const dualTagOf = opinion => Object.entries(dualTags).find(([, v]) =>
  v.stance === opinion.stance && v.caution === opinion.caution
  && (JSON.stringify(v.watch) === JSON.stringify(opinion.watch) || opinion.watch?.[0] === 'wait_system_slot_close'))?.[0];
async function fakeFetch(url, options = {}) {
  const path = new URL(url).pathname;
  if (path === '/api/codex/pair') return json({ok: true, deviceId: 'dev_' + String(++vps.devices).padStart(8, '0'), label: 'Browser', ...model});
  if (path === '/api/codex/status') return vps.revoked ? json({error: 'device_revoked', message: 'อุปกรณ์นี้ถูกเพิกถอนแล้ว'}, 401)
    : json({
      service: 'xauusd-tv-codex-helper', version: vps.oldVersion === '0.6.4' ? '0.6.4' : vps.oldVersion ? '0.6.1' : '0.6.5', mode: 'codex', ready: true,
      ...(vps.oldVersion === '0.6.4' ? {goldStrategies: ['legacy', 'h4-dual']} : vps.oldVersion ? {} : {goldStrategies: ['legacy', 'h4-dual', 'h4-dual-codes']}),
      ...model, ...runtime,
    });
  if (path === '/api/codex/unpair') { await vps.unpair?.released; return vps.unpairFails ? json({error: 'busy'}, 503) : json({ok: true, revoked: true}); }
  assert.equal(path, '/api/codex/ask');
  return new Promise(resolve => {
    const reqNum = vps.asks.length + 1;
    const ask = {
      body: JSON.parse(options.body), open: true,
      answer(headline, ids = [], answeredAt) {
        ask.open = false;
        const base = dualTags[headline];
        const noOpts = Array.isArray(ask.body?.plan?.options) && ask.body.plan.options.length === 0;
        const opinion = base
          ? (noOpts ? {...base, watch: ['wait_system_slot_close']} : base)
          : {stance: 'wait', choice: null, headline, summary: 'สรุป', reasons: [headline], watch: ['follow_card_levels'], caution: 'no_chase_after_open'};
        resolve(json({ok: true, mock: false, modelVerified: true, verificationSource: 'codex_app_server', modelId: model.configuredModelId,
          effort: 'high', ...runtime, requestId: 'XAU-AABB' + String(1120 + reqNum).padStart(4, '0'),
          ...(answeredAt !== undefined ? {answeredAt} : {}),
          opinion,
          reading: {source: 'ai', main: ids[0], stance: 'wait', headline, story: 'เรื่อง', why: [], caution: ''}}));
      },
      fail() { ask.open = false; resolve(json({error: 'busy', message: 'ตัวช่วยกำลังยุ่ง'}, 429)); },
    };
    vps.asks.push(ask);
  });
}

function holdUnpair() {
  let release;
  vps.unpair = {released: new Promise(resolve => { release = resolve; })};
  return release;
}

const store = () => {
  const map = new Map();
  return {getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key)};
};
// React renders a component that returns null without a page: these few members are all it reads.
const noop = () => {};
const page = {nodeType: 9, addEventListener: noop, removeEventListener: noop, activeElement: null};
const container = () => ({nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: page,
  addEventListener: noop, removeEventListener: noop, textContent: ''});

const replaced = {window: globalThis, document: page, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true, fetch: fakeFetch,
  localStorage: store(), sessionStorage: store(), matchMedia: () => ({matches: false, addEventListener: noop, removeEventListener: noop})};
const originals = new Map();
const realIdb = globalThis.indexedDB;

let vite, helper, useMagicPlan, EdgeCard, ZoneCard, AnswerView, ProblemView, React, createRoot, render, root, plan;
before(async () => {
  for (const [name, value] of Object.entries(replaced)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
  }
  vite = await createServer({configFile: false, root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', appType: 'custom',
    optimizeDeps: {noDiscovery: true, include: []}, server: {middlewareMode: true, watch: null, ws: false, hmr: false}});
  helper = await vite.ssrLoadModule('/src/lib/codex-helper.ts');
  useMagicPlan = (await vite.ssrLoadModule('/src/lib/use-magic-plan.ts')).useMagicPlan;
  EdgeCard = (await vite.ssrLoadModule('/src/components/magic-edge-layer.tsx')).MagicEdgeCard;
  ZoneCard = (await vite.ssrLoadModule('/src/components/magic-layer.tsx')).MagicCard;
  ({CodexAnswerView: AnswerView, CodexProblem: ProblemView} = await vite.ssrLoadModule('/src/components/magic-codex.tsx'));
  React = (await import('react')).default;
  createRoot = (await import('react-dom/client')).createRoot;
  render = (await import('react-dom/server')).renderToStaticMarkup;
});
after(async () => {
  await vite?.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
});
afterEach(async () => {
  globalThis.indexedDB = realIdb;
  vps.unpair = undefined;
  vps.unpairFails = false;
  vps.revoked = false;
  vps.oldVersion = false;
  // Nothing may stay on its way into the next test.
  await React.act(async () => {
    for (const ask of vps.asks.filter(item => item.open)) ask.fail();
    await new Promise(resolve => setTimeout(resolve, 30));
  });
  await React.act(async () => root?.unmount());
  root = undefined;
  vps.asks.length = 0;
  await helper.clearPairedVps();
});

const tick = (ms = 20) => React.act(() => new Promise(resolve => setTimeout(resolve, ms)));
async function until(check, what) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await tick(5);
  }
  assert.fail('never happened: ' + what);
}
const act = fn => React.act(async () => { fn(); });

const pair = () => helper.pairVps(ORIGIN, 'ABCDE-12345');
const brokenIdb = {open() {
  const request = {};
  queueMicrotask(() => request.onerror?.());
  return request;
}};
/** Pairs while this device cannot save anything. */
async function pairUnsaved() {
  globalThis.indexedDB = brokenIdb;
  try { return await pair(); } finally { globalThis.indexedDB = realIdb; }
}

// The gold chart: a flat market, then one H4 close above the 55-candle high while D1 rises.
const H4 = 14400, calendar = [];
for (let day = Date.parse('2023-01-03') / 86400000; calendar.length < 420; day++) if (paperTradingDay(day)) calendar.push(day);
const slots = calendar.slice(300).flatMap(day => [0, 4, 8, 12, 16, 20].map(hour => brokerTimeToUtc(day * 86400 + hour * 3600)));
const d1 = calendar.map((day, i) => ({time: brokerTimeToUtc(day * 86400), open: 100 + i * .1, high: 101 + i * .1, low: 99 + i * .1, close: 100 + i * .1}));
const h4 = slots.map((time, i) => ({time, open: 100, high: i === 300 ? 103.5 : 101, low: 99, close: i === 300 ? 103 : 100}));
const goldAt = slots[300] + H4 + 60;

// Any other symbol gets the zone plan.
const step = 900, first = 1_700_000_100;
const wave = count => Array.from({length: count}, (_, i) => {
  const at = n => 2000 + Math.sin(n / 6) * 12, open = at(i), close = at(i + 1);
  return {time: first + i * step, open, high: Math.max(open, close) + .8, low: Math.min(open, close) - .8, close};
});

const kinds = {
  gold: {
    // A Replay step inside the same H4 candle, and one where the next candle has closed.
    now: goldAt, later: goldAt + 600, changed: slots[301] + H4 + 60,
    press: (now, mode = 'replay', close = 103, livePrice) => ({chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode, timeframeSeconds: H4, pricePrecision: 2, asOf: now, bars: [], indicators: []},
      // As the chart does, only candles closed by the press.
      bars: [], drawings: [], ...(livePrice !== undefined ? {livePrice} : {}), loadContext: async period => period === '4h' ? h4.filter(bar => bar.time + H4 <= now).map((bar, i) => i === 300 ? {...bar, close} : bar) : d1.filter(bar => bar.time + 86400 <= now)}),
    view: () => plan.edge.view, state: () => plan.edge.codex.state?.phase,
    ask: () => plan.edge.codex.ask(), openPair: () => plan.edge.codex.openPair(), unpairButton: () => plan.edge.codex.openPair,
    collapse: () => plan.edge.toggleCollapsed(), stale: () => plan.edge.codex.stale,
    headline: () => {
      const value = plan.edge.codex.state?.answer?.value;
      if (!value) return undefined;
      return 'headline' in value ? value.headline : dualTagOf(value);
    },
    tree: narrow => EdgeCard({magic: {plan, onPin() {}, onRun() {}}, pinned: false, narrow, time: String, style: {}}),
    card: narrow => render(kinds.gold.tree(narrow)),
    reply: (ask, headline, answeredAt) => ask.answer(headline, [], answeredAt),
  },
  zone: {
    now: wave(200).at(-1).time + step + 60, later: wave(203).at(-1).time + step + 60, changed: wave(203).at(-1).time + step + 60,
    press: (now, mode = 'replay', _close, livePrice) => {
      const bars = wave(Math.floor((now - first - 60) / step));
      return {chart: {symbol: 'EURUSD', label: 'EUR/USD', mode, timeframeSeconds: step, pricePrecision: 2, asOf: now, bars, indicators: []}, bars, drawings: [], ...(livePrice !== undefined ? {livePrice} : {})};
    },
    view: () => plan.view, state: () => plan.view?.codex ?? (plan.view?.phase === 'ready' ? 'done' : plan.view?.phase),
    ask: () => plan.retry(), openPair: () => plan.openPair(), unpairButton: () => plan.openPair,
    collapse: () => plan.toggleCollapsed(),
    headline: () => plan.view?.codex ? undefined : plan.view?.reading?.headline,
    tree: narrow => {
      // The chart tells the card how far the price has come since the press.
      const setup = plan.active, basis = plan.view?.basis;
      const progress = setup && basis ? trackMagicSetup(setup, magicBarsAfter([], basis, plan.now)) : undefined;
      return ZoneCard({magic: {plan, onPin() {}, onRun() {}}, progress, pinned: false, narrow, time: '', label: '15m', style: {}});
    },
    card: narrow => render(kinds.zone.tree(narrow)),
    reply: (ask, headline, answeredAt) => ask.answer(headline, plan.view.basis.setups.map(setup => setup.id), answeredAt),
  },
};

/** Opens a chart at `now`; `move` steps Replay on. `show('chart|m15')` opens the m15 timeframe of the same chart. */
async function open(kind) {
  let setNow, setScope, setFeed;
  function Probe() {
    const [now, update] = React.useState(kind.now);
    const [scope, change] = React.useState('chart');
    const [feed, pass] = React.useState();
    setNow = update;
    setScope = change;
    setFeed = pass;
    plan = useMagicPlan(scope, now, [], scope, feed, scope.split('|')[0]);
    return null;
  }
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe)));
  const chart = {now: kind.now};
  chart.press = async (mode, close, livePrice) => {
    // start() stays pending until the answer arrives, so it is not awaited.
    await act(() => { void plan.start(kind.press(chart.now, mode, close, livePrice)); });
  };
  chart.move = async now => { chart.now = now; await act(() => setNow(now)); };
  chart.show = async scope => { await act(() => setScope(scope)); };
  chart.feed = async feed => { await act(() => setFeed(feed)); };
  return chart;
}
const asked = count => until(() => vps.asks.length >= count, count + ' asks, saw ' + vps.asks.length);
const shows = (kind, headline) => until(() => kind.headline() === headline, 'answer ' + headline);
const pairForm = /data-phase="pair"/;

async function answered(kind, headline = 'คำตอบแรก') {
  await pair();
  const chart = await open(kind);
  await chart.press();
  await asked(1);
  await act(() => kind.reply(vps.asks[0], headline));
  await shows(kind, headline);
  return chart;
}

for (const [name, kind] of Object.entries(kinds)) {
  test(name + ': a slow unpair and a question asked while waiting still end on the pairing form', async () => {
    const chart = await answered(kind);
    const release = holdUnpair(), opened = kind.unpairButton(); // The button keeps the handler it was drawn with.
    const unpairing = helper.unpairVps();
    await chart.move(kind.later);
    if (name === 'gold') await act(() => kind.ask());
    else await chart.press();
    await asked(2);
    await React.act(async () => { release(); opened((await unpairing).message); });
    await until(() => pairForm.test(kind.card(false)), 'pairing form after unpair');
    await act(() => kind.reply(vps.asks[1], 'คำตอบช้า'));
    await tick();
    assert.equal(kind.state(), 'pair', 'the late answer must not replace the form');
    assert.match(kind.card(false), pairForm);
    assert.doesNotMatch(kind.card(false), /คำตอบช้า|คำตอบแรก/);
    assert.equal(vps.asks.length, 2);
  });

  for (const [late, finish] of [['answer', ask => kind.reply(ask, 'คำตอบช้า')], ['failure', ask => ask.fail()]]) {
    test(name + ': the pairing form opens at once and a late ' + late + ' does not replace it', async () => {
      await pair();
      const chart = await open(kind);
      await chart.press();
      await asked(1);
      await act(() => kind.openPair());
      assert.match(kind.card(false), pairForm, 'opened while the request is still on its way');
      await act(() => finish(vps.asks[0]));
      await tick();
      assert.equal(kind.state(), 'pair');
      assert.match(kind.card(false), pairForm);
      assert.doesNotMatch(kind.card(false), /คำตอบช้า|ตัวช่วยกำลังยุ่ง/);
    });
  }

  test(name + ': pairing again asks at once while the old request is still on its way', async () => {
    await pair();
    const chart = await open(kind);
    await chart.press();
    await asked(1);
    await act(() => kind.openPair());
    await pair();
    await act(() => kind.ask()); // What the form does after pairing.
    await asked(2);
    await act(() => kind.reply(vps.asks[1], 'คำตอบใหม่'));
    await shows(kind, 'คำตอบใหม่');
    await act(() => kind.reply(vps.asks[0], 'คำตอบช้า'));
    await tick();
    assert.equal(kind.headline(), 'คำตอบใหม่');
    assert.equal(vps.asks.length, 2);
  });

  test(name + ': pressing the button again after opening the form does not send the same question twice', async () => {
    await pair();
    const chart = await open(kind);
    await chart.press();
    await asked(1);
    await act(() => kind.openPair());
    await chart.press();
    await tick(40);
    assert.equal(vps.asks.length, 1);
    await act(() => kind.reply(vps.asks[0], 'คำตอบ'));
    await shows(kind, 'คำตอบ');
  });

  test(name + ': quick repeated presses send one request and the last press gets the answer', async () => {
    await pair();
    const chart = await open(kind);
    await chart.press();
    await chart.press();
    await asked(1);
    await chart.press();
    await tick(40);
    await act(() => { kind.ask(); kind.ask(); });
    await tick(40);
    assert.equal(vps.asks.length, 1);
    await act(() => kind.reply(vps.asks[0], 'คำตอบ'));
    await shows(kind, 'คำตอบ');
  });

  test(name + ': a new candle marks the answer old and the next answer clears the mark', async () => {
    const chart = await answered(kind);
    assert.doesNotMatch(kind.card(false), /คำตอบเก่า/);
    await chart.move(kind.later);
    assert.match(kind.card(false), /คำตอบเก่า/);
    // "Ask again": the gold card asks at once, the zone card presses the button again.
    if (name === 'gold') await act(() => kind.ask());
    else await chart.press();
    await asked(2);
    assert.doesNotMatch(kind.card(false), /คำตอบแรก/, 'the old answer is not shown for the new question');
    await act(() => kind.reply(vps.asks[1], 'คำตอบใหม่'));
    await shows(kind, 'คำตอบใหม่');
    assert.doesNotMatch(kind.card(false), /คำตอบเก่า/);
    assert.equal(vps.asks.length, 2);
  });

  test(name + ': pressing again while the question changed asks the new one and never leaves the card without a status', async () => {
    await pair();
    const chart = await open(kind);
    await chart.press();
    await asked(1);
    await chart.move(kind.changed);
    await chart.press();
    await asked(2);
    await act(() => kind.reply(vps.asks[0], 'คำตอบช้า'));
    await tick();
    assert.notEqual(kind.headline(), 'คำตอบช้า');
    await act(() => kind.reply(vps.asks[1], 'คำตอบใหม่'));
    await shows(kind, 'คำตอบใหม่');
    assert.equal(vps.asks.length, 2);
  });
}

const find = (node, match) => Array.isArray(node) ? node.map(item => find(item, match)).find(Boolean)
  : node?.props ? match(node) ? node : find(node.props.children, match) : undefined;

/** Draws the card's answer with the card's own props and returns a press of its unpair button, so the real handler runs. */
async function unpairPress(kind) {
  const view = find(kind.tree(false), node => node.type === AnswerView);
  assert.ok(view, 'the card shows an answer');
  let drawn;
  function Probe() {
    drawn = AnswerView(view.props);
    return null;
  }
  const host = createRoot(container());
  await act(() => host.render(React.createElement(Probe)));
  const button = find(drawn, node => String(node.props.className).includes('magic-codex-unpair'));
  return async release => {
    let done;
    await act(() => { done = button.props.onClick(); });
    return async () => {
      await React.act(async () => { release?.(); await done; });
      await act(() => host.unmount());
    };
  };
}

for (const [name, kind] of Object.entries(kinds)) {
  test(name + ': a late unpair reply leaves the answer of the new pairing alone', async () => {
    const chart = await answered(kind);
    const release = holdUnpair(), finish = await (await unpairPress(kind))(release);
    await chart.move(kind.later);
    vps.revoked = true; // The VPS has already dropped the old device when the next question arrives.
    if (name === 'gold') await act(() => kind.ask());
    else await chart.press();
    await until(() => pairForm.test(kind.card(false)), 'pairing form after revocation');
    vps.revoked = false;
    const fresh = await pair();
    await act(() => kind.ask()); // What the form does after pairing.
    await asked(2);
    await act(() => kind.reply(vps.asks[1], 'คำตอบใหม่'));
    await shows(kind, 'คำตอบใหม่');

    await finish();
    await tick();
    assert.equal(helper.getPairedVps()?.deviceId, fresh.deviceId);
    assert.equal(kind.headline(), 'คำตอบใหม่');
    for (const narrow of [false, true]) assert.doesNotMatch(kind.card(narrow), pairForm);
    // Pressing the magic button again asks fresh under the new pairing instead of reusing or reopening the form.
    await chart.press();
    await asked(3);
    assert.equal(vps.asks.length, 3);
    for (const narrow of [false, true]) assert.doesNotMatch(kind.card(narrow), pairForm);
    await act(() => kind.reply(vps.asks[2], 'คำตอบ'));
    await shows(kind, 'คำตอบ');
  });

  for (const [when, storage, message] of [
    ['', undefined, /ยกเลิกการจับคู่ทั้งบนเครื่องนี้และฝั่ง VPS แล้ว/],
    [' even if the stored copy cannot be deleted', brokenIdb, /ยังลบข้อมูลที่เก็บไว้ไม่สำเร็จ/],
  ]) {
    test(name + ': the unpair button opens the pairing form with its message' + when, async () => {
      await answered(kind);
      const press = await unpairPress(kind);
      if (storage) globalThis.indexedDB = storage;
      await (await press())();
      await until(() => pairForm.test(kind.card(false)), 'pairing form after unpair');
      assert.match(kind.card(false), message);
      assert.equal(helper.getPairedVps(), null);
      assert.equal(vps.asks.length, 1);
    });
  }
}

const warning = /รีโหลดหรือปิดหน้านี้/;
const everySize = (kind, expected, when) => {
  for (const narrow of [false, true]) {
    const html = kind.card(narrow);
    (expected && !html.includes('magic-gold-compact') ? assert.match : assert.doesNotMatch)(html, warning, when + (narrow ? ' (phone)' : ' (wide)'));
  }
};

for (const [name, kind] of Object.entries(kinds)) {
  test(name + ': an unsaved pairing is warned about while waiting, answered and failed, open or collapsed', async () => {
    assert.equal((await pairUnsaved()).persistence, 'memory');
    const chart = await open(kind);
    await chart.press();
    await asked(1);
    const bothStates = async when => {
      everySize(kind, true, when + ', open');
      await act(() => kind.collapse());
      everySize(kind, true, when + ', collapsed');
      await act(() => kind.collapse());
    };
    await bothStates('waiting');
    await act(() => kind.reply(vps.asks[0], 'คำตอบ'));
    await shows(kind, 'คำตอบ');
    await bothStates('answered');
    await chart.move(kind.later);
    if (name === 'gold') await act(() => kind.ask());
    else await chart.press();
    await asked(2);
    await act(() => vps.asks[1].fail());
    await until(() => kind.state() === 'failed', 'failure');
    await bothStates('failed');
  });

  test(name + ': a saved pairing shows no warning, and the warning leaves with a saved re-pair or an unpair', async () => {
    await pair();
    const chart = await open(kind);
    await chart.press();
    await asked(1);
    everySize(kind, false, 'saved, waiting');
    await act(() => kind.reply(vps.asks[0], 'คำตอบ'));
    await shows(kind, 'คำตอบ');
    everySize(kind, false, 'saved, answered');

    await pairUnsaved();
    await act(() => kind.collapse());
    everySize(kind, true, 'unsaved');
    await pair();
    await act(() => kind.collapse());
    everySize(kind, false, 'saved again');

    await pairUnsaved();
    const opened = kind.unpairButton();
    await React.act(async () => { opened((await helper.unpairVps()).message); });
    everySize(kind, false, 'unpaired');
  });
}

test('gold: a press after a step that leaves the question unchanged waits for the request already sent', async () => {
  await pair();
  const chart = await open(kinds.gold);
  await chart.press();
  await asked(1);
  await chart.move(kinds.gold.later);
  await chart.press();
  await tick(40);
  assert.equal(vps.asks.length, 1);
  assert.equal(kinds.gold.state(), 'asking', 'the new view shows it is waiting');
  await act(() => kinds.gold.reply(vps.asks[0], 'คำตอบ'));
  await shows(kinds.gold, 'คำตอบ');
});

test('gold: the collapsed wide card offers to ask again about an old answer', async () => {
  const chart = await answered(kinds.gold);
  await act(() => kinds.gold.collapse());
  assert.doesNotMatch(kinds.gold.card(false), /ถามใหม่/);
  await chart.move(kinds.gold.later);
  assert.match(kinds.gold.card(false), /คำตอบเก่า[\s\S]*<button type="button">ถามใหม่<\/button>/);
});

// The VPS can fail to confirm that a replaced pairing was revoked. The answer of the new pairing must stay, with a small notice.
const unconfirmed = /ยังไม่ยืนยันการเพิกถอนตัวเดิมฝั่ง VPS/;
const notice = /magic-codex-unrevoked/;

/** An unpair pressed under the first pairing answers only after a second pairing has its own answer. */
async function replacedWhileUnpairing(kind, fails) {
  const chart = await answered(kind);
  const release = holdUnpair(), finish = await (await unpairPress(kind))(release);
  await chart.move(kind.later);
  vps.revoked = true;
  if (kind === kinds.gold) await act(() => kind.ask());
  else await chart.press();
  await until(() => pairForm.test(kind.card(false)), 'pairing form after revocation');
  vps.revoked = false;
  await pair();
  await act(() => kind.ask());
  await asked(2);
  await act(() => kind.reply(vps.asks[1], 'คำตอบใหม่'));
  await shows(kind, 'คำตอบใหม่');
  vps.unpairFails = fails;
  await finish();
  await tick();
  return chart;
}

/** Every layout of the card: phone and wide, open and collapsed. */
async function everyLayout(kind, check) {
  for (const collapsed of [false, true]) {
    if (collapsed) await act(() => kind.collapse());
    for (const narrow of [false, true]) check(kind.card(narrow), (narrow ? 'phone' : 'wide') + (collapsed ? ', collapsed' : ', open'));
  }
  await act(() => kind.collapse());
}
const part = (kind, name) => find(kind.tree(false), node => typeof node.type === 'function' && node.type.name === name);

for (const [name, kind] of Object.entries(kinds)) {
  test(name + ': an unconfirmed revocation of the replaced pairing is shown beside the new answer until closed', async () => {
    await replacedWhileUnpairing(kind, true);
    await everyLayout(kind, (html, layout) => {
      if (name === 'gold' && layout === 'phone, collapsed') {
        assert.doesNotMatch(html, notice);
        assert.match(html, /ดูรายละเอียดแผน/);
        return;
      }
      assert.match(html, notice, layout);
      assert.match(html, unconfirmed, layout);
      // A collapsed wide zone card never shows the answer box, only where price is.
      assert.match(html, name === 'zone' && layout === 'wide, collapsed' ? /magic-where|data-state=/ : /คำตอบใหม่|ชะลอไว้ก่อน|magic-picks/, layout);
      assert.doesNotMatch(html, pairForm, layout);
    });
    assert.equal(vps.asks.length, 2);
    const note = part(kind, 'CodexUnrevoked');
    await act(() => find(note.type(note.props), node => node.type === 'button').props.onClick());
    await everyLayout(kind, (html, layout) => assert.doesNotMatch(html, notice, layout));
  });

  test(name + ': a confirmed revocation of the replaced pairing shows no notice', async () => {
    await replacedWhileUnpairing(kind, false);
    await everyLayout(kind, (html, layout) => assert.doesNotMatch(html, notice, layout));
  });

  test(name + ': an unpair the VPS does not confirm, with no newer pairing, opens the form without the notice', async () => {
    await answered(kind);
    const press = await unpairPress(kind);
    vps.unpairFails = true;
    await (await press())();
    await until(() => pairForm.test(kind.card(false)), 'pairing form after unpair');
    assert.match(kind.card(false), /ยังไม่ยืนยันการเพิกถอนฝั่ง VPS/);
    assert.doesNotMatch(kind.card(false), notice);
  });

  test(name + ': unpairing while another chart is open leaves no answer on this one', async () => {
    const chart = await answered(kind);
    await chart.show('other chart');
    await act(async () => { await helper.unpairVps(); });
    await tick();
    await chart.show('chart');
    await until(() => pairForm.test(kind.card(false)), 'pairing form on the first chart');
    await everyLayout(kind, (html, layout) => assert.doesNotMatch(html, /คำตอบแรก|magic-codex-unpair/, layout));
    assert.equal(vps.asks.length, 1);
  });

  test(name + ': the rule plan asked for after an unpair carries no old answer, and a new press keeps it away', async () => {
    const chart = await answered(kind);
    await (await (await unpairPress(kind))())();
    await until(() => pairForm.test(kind.card(false)), 'pairing form after unpair');
    // The gold card shows its rule plan without being asked; the zone card has a button for it.
    if (kind === kinds.gold) assert.match(kind.card(false), /magic-edge-levels/);
    else await act(() => part(kind, 'CodexProblem').props.onRules());
    assert.doesNotMatch(kind.card(false), /คำตอบแรก|magic-codex-unpair/);
    await chart.press();
    await tick(60);
    assert.doesNotMatch(kind.card(false), /คำตอบแรก|magic-codex-unpair/);
    assert.match(kind.card(false), pairForm);
    assert.equal(vps.asks.length, 1);
  });

  test(name + ': the collapse button is gone while the pairing form is shown', async () => {
    await answered(kind);
    const collapse = /aria-label="(ย่อแผน|ขยายแผน)"/;
    assert.match(kind.card(false), collapse);
    await act(() => kind.openPair());
    for (const narrow of [false, true]) assert.doesNotMatch(kind.card(narrow), collapse);
    await act(() => kind.collapse());
    for (const narrow of [false, true]) {
      assert.match(kind.card(narrow), pairForm);
      assert.doesNotMatch(kind.card(narrow), collapse);
    }
  });

  test(name + ': a press brings the card into view once, and later redraws leave the page where it is', async () => {
    await pair();
    const chart = await open(kind);
    const scrolls = [];
    const element = {scrollIntoView: options => scrolls.push(options)};
    const draw = narrow => {
      const {ref} = kind.tree(narrow).props;
      assert.equal(typeof ref, 'function', 'the card watches for being drawn');
      ref(element);
      ref(null);
      ref(element);
    };
    await chart.press();
    await asked(1);
    await act(() => kind.reply(vps.asks[0], 'คำตอบ'));
    await shows(kind, 'คำตอบ');
    for (const narrow of [false, true]) {
      draw(narrow);
      assert.deepEqual(scrolls.splice(0), [{block: 'nearest', inline: 'nearest'}], narrow ? 'phone' : 'wide');
      draw(narrow);
      assert.deepEqual(scrolls, [], 'no second scroll without a press');
      await chart.press();
      await tick(60);
    }
  });
}

test('gold: the footer does not float over the pairing form', async () => {
  await answered(kinds.gold);
  assert.doesNotMatch(kinds.gold.card(false), /data-pairing/);
  await act(() => kinds.gold.openPair());
  for (const narrow of [false, true]) assert.match(kinds.gold.card(narrow), /<footer class="magic-actions magic-edge-actions" data-pairing="true">/);
});

test('zone: the collapsed card says the answer is old and offers to ask again', async () => {
  const chart = await answered(kinds.zone);
  await act(() => kinds.zone.collapse());
  for (const narrow of [false, true]) assert.doesNotMatch(kinds.zone.card(narrow), /คำตอบเก่า|ถามใหม่/);
  await chart.move(kinds.zone.later);
  for (const narrow of [false, true]) {
    assert.match(kinds.zone.card(narrow), /คำตอบเก่า · คำตอบแรก[\s\S]*<button type="button">ถามใหม่<\/button>/, narrow ? 'phone' : 'wide');
  }
});

test('zone: pressing again on unchanged candles asks Codex fresh, shows thinking without old answer, and never shows same-answer notice', async () => {
  const chart = await answered(kinds.zone);
  const sameNotice = /แท่งปิดเดิม · ใช้คำตอบเดิม/;
  assert.doesNotMatch(kinds.zone.card(false), sameNotice);
  await chart.move(kinds.zone.now + 60);
  assert.match(kinds.zone.card(false), /คำตอบเก่า/);
  await chart.press();
  await asked(2);
  await everyLayout(kinds.zone, (html, layout) => {
    assert.match(html, /Codex บน VPS กำลังอ่าน/, layout);
    assert.doesNotMatch(html, /คำตอบแรก/, layout);
    assert.doesNotMatch(html, sameNotice, layout);
  });
  const at2157 = Date.UTC(2026, 11, 28, 14, 57);
  await act(() => kinds.zone.reply(vps.asks[1], 'คำตอบใหม่', at2157));
  await shows(kinds.zone, 'คำตอบใหม่');
  assert.equal(vps.asks.length, 2);
  await everyLayout(kinds.zone, (html, layout) => {
    assert.match(html, /วิเคราะห์เมื่อ 21:57 \(เวลาจริง\)/, layout);
    assert.doesNotMatch(html, sameNotice, layout);
    assert.doesNotMatch(html, /คำตอบเก่า/, layout);
  });
});

test('zone: pressing again after a plan ended asks Codex fresh and clears the old ended answer', async () => {
  const chart = await answered(kinds.zone);
  const ended = narrow => render(ZoneCard({magic: {plan, onPin() {}, onRun() {}}, progress: {...trackMagicSetup(plan.active, []), state: 'stopped'},
    pinned: false, narrow, time: '', label: '15m', style: {}}));
  for (const narrow of [false, true]) assert.match(ended(narrow), /คำตอบเก่า/, narrow ? 'phone' : 'wide');
  await chart.press();
  await asked(2);
  await everyLayout(kinds.zone, (html, layout) => {
    assert.doesNotMatch(html, /คำตอบแรก/, layout);
    assert.doesNotMatch(html, /แท่งปิดเดิม · ใช้คำตอบเดิม/, layout);
  });
  await act(() => kinds.zone.reply(vps.asks[1], 'คำตอบใหม่'));
  await shows(kinds.zone, 'คำตอบใหม่');
  assert.equal(vps.asks.length, 2);
});

/** XAUUSD with enough candles for both plans, so one chart can go from the gold card to the zones and back. */
const bothPlans = () => {
  const bars = wave(200).map((bar, i) => ({...bar, time: goldAt - 60 - (200 - i) * step}));
  return {chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'replay', timeframeSeconds: step, pricePrecision: 2, asOf: goldAt, bars, indicators: []},
    bars, drawings: [], loadContext: async period => period === '4h' ? h4.filter(bar => bar.time + H4 <= goldAt)
      : period === '1d' ? d1.filter(bar => bar.time + 86400 <= goldAt) : []};
};

test('zone: a Replay that has just started gets its older candles instead of "fewer than 30"', async () => {
  const full = bothPlans(), asked = [];
  const early = older => ({...full, bars: full.bars.slice(-5), chart: {...full.chart, bars: full.chart.bars.slice(-5)},
    loadContext: async (period, chart, signal, need) => { if (period === '15m') asked.push(need); return period === '15m' ? older : full.loadContext(period); }});
  let seen;
  const planned = () => until(() => plan.view && plan.view.id !== seen && (plan.view.basis || plan.view.phase === 'failed'), 'zone plan').then(() => { seen = plan.view.id; });
  await open(kinds.gold);
  for (const [older, bars] of [[full.bars, 200], [[], 5]]) {
    plan.edge.preferZones();
    await act(() => { void plan.start(early(older)); });
    await planned();
    assert.equal(plan.view.barCount, bars);
    if (bars === 5) assert.match(plan.view.error, /ยังไม่ถึง 30 แท่ง/);
    else {
      assert.equal(plan.view.error, undefined);
      const times = plan.view.input.bars.map(bar => bar[0]);
      assert.deepEqual(times, full.bars.map(bar => bar.time));
    }
  }
  assert.deepEqual(asked, [300, 300]);
  // A live chart with enough candles of its own asks for none.
  plan.edge.preferZones();
  await act(() => { void plan.start({...early([]), bars: full.bars, chart: {...full.chart, mode: 'live'}}); });
  await planned();
  assert.equal(asked.length, 2);
  assert.equal(plan.view.barCount, 200);
});

test('zone: candles that Replay left out, such as the last one before a weekend, are read from the history', async () => {
  const full = bothPlans(), times = full.bars.map(bar => bar.time), kept = full.bars.filter((_, i) => i !== 120 && i < 198);
  const start = async mode => {
    const seen = plan?.view?.id;
    plan.edge.preferZones();
    await act(() => { void plan.start({...full, bars: kept, chart: {...full.chart, mode, bars: kept.slice(-24), lastClosedTime: times[197]},
      loadContext: async period => period === '15m' ? full.bars : full.loadContext(period)}); });
    await until(() => plan.view && plan.view.id !== seen && plan.view.basis, 'zone plan');
    return plan.view;
  };
  await open(kinds.gold);
  const replay = await start('replay');
  assert.deepEqual(replay.input.bars.map(bar => bar[0]), times);
  assert.equal(replay.input.price, full.bars.at(-1).close);
  assert.equal(replay.lastBarTime, times.at(-1));
  assert.equal(replay.barCount, 200);
  // Live, only the chart knows which candle is closed.
  const live = await start('live');
  assert.equal(live.input.bars.at(-1)[0], times[197]);
  assert.equal(live.lastBarTime, times[197]);
});

test('unpairing on the zone card leaves no old gold answer behind', async () => {
  await pair();
  const chart = await open(kinds.gold);
  await act(() => { void plan.start(bothPlans()); });
  await asked(1);
  await act(() => vps.asks[0].answer('คำตอบทอง'));
  await shows(kinds.gold, 'คำตอบทอง');
  plan.edge.preferZones(); // What "ดูโซนเดิม" does.
  await act(() => { void plan.start(bothPlans()); });
  await asked(2);
  await act(() => kinds.zone.reply(vps.asks[1], 'คำตอบโซน'));
  await shows(kinds.zone, 'คำตอบโซน');
  await (await (await unpairPress(kinds.zone))())();
  await until(() => pairForm.test(kinds.zone.card(false)), 'pairing form on the zone card');
  await act(() => { void plan.start(bothPlans()); });
  await until(() => plan.edge.view && pairForm.test(kinds.gold.card(false)), 'pairing form on the gold card');
  for (const narrow of [false, true]) assert.doesNotMatch(kinds.gold.card(narrow), /คำตอบทอง|magic-codex-unpair/);
  assert.equal(vps.asks.length, 2);
  // The rule levels are still one tap away on the pairing form.
  await act(() => plan.edge.codex.showRules());
  assert.match(kinds.gold.card(false), /magic-edge-checks/);
  assert.match(kinds.gold.card(false), pairForm);
});

test('the card keeps room for its footer when a button is scrolled into view, and lets go of it for pairing', () => {
  const css = readFileSync(new URL('../src/components/magic.css', import.meta.url), 'utf8');
  assert.match(css, /\.magic-card \{[^}]*scroll-padding-bottom: 56px;/);
  assert.match(css, /\.magic-card \.magic-actions\[data-pairing\] \{position: static;\}/);
  // The notice is read where it appears, so the footer does not float over it either.
  assert.match(css, /\.magic-card:has\(\.magic-codex-unrevoked\) \.magic-actions \{position: static;\}/);
  // A phone has a fixed bar at the bottom of the page: what is scrolled into view has to stop above it.
  assert.match(css, /@media \(max-width: 900px\) \{\s*html:has\(\.magic-card, \.magic-dock\) \{scroll-padding-bottom: calc\(88px \+ env\(safe-area-inset-bottom\)\);\}/);
});

/** The address the pairing form opens with, read from the drawn form itself. */
const formAddress = () => render(React.createElement(ProblemView, {pair: true, onAsk: noop}))
  .match(/<input type="url"[^>]* value="([^"]*)"/)?.[1];

test('the pairing form of a new device opens with the VPS address filled in', () => {
  const address = 'https://win-q8884bo9dqs.tail70c5e1.ts.net:8444';
  assert.equal(helper.getPairedVps(), null);
  assert.equal(formAddress(), address);
  assert.equal(helper.validateVpsUrl(formAddress()), address);
});

test('the pairing form keeps the address of the existing pairing', async () => {
  await pair();
  assert.equal(formAddress(), ORIGIN);
});

test('gold: another timeframe pressed while Codex is still reading waits for the same answer', async () => {
  await pair();
  const chart = await open(kinds.gold);
  await chart.press('live');
  await asked(1);
  await chart.show('another timeframe');
  assert.equal(kinds.gold.view(), undefined, 'no press on this chart yet');
  await chart.move(kinds.gold.later);
  await chart.press('live', 103.2); // The price moved on, so what is sent would differ.
  await until(() => kinds.gold.state() === 'asking', 'waiting on the second chart');
  await tick(40);
  assert.equal(vps.asks.length, 1, 'the VPS answers one question at a time, so a second one would be turned away as busy');
  await act(() => kinds.gold.reply(vps.asks[0], 'คำตอบ'));
  await shows(kinds.gold, 'คำตอบ');
  await chart.show('chart');
  assert.equal(kinds.gold.headline(), 'คำตอบ', 'the first chart has it too');
});

test('gold: a press before the first live quote shows the plan at once and asks when the quote is here', async () => {
  await pair();
  const chart = await open(kinds.gold), feed = {key: 'live', symbol: 'XAUUSD', timeframeSeconds: H4, calendar: 'eightcap'};
  await chart.feed({...feed, settling: true});
  await chart.press('live');
  await until(() => kinds.gold.view()?.phase === 'ready' && plan.edge.plan, 'the plan');
  await tick(40);
  assert.equal(vps.asks.length, 0, 'the feed can still close a candle and move the numbers Codex quotes');
  assert.match(kinds.gold.card(false), /รอราคาล่าสุดก่อนถาม Codex/);
  await act(() => kinds.gold.collapse());
  assert.doesNotMatch(kinds.gold.card(true), /รอราคาล่าสุดก่อนถาม Codex/);
  await act(() => kinds.gold.collapse());
  assert.match(kinds.gold.card(true), /รอราคาล่าสุดก่อนถาม Codex/);
  await chart.feed(feed);
  await asked(1);
  assert.doesNotMatch(kinds.gold.card(false), /รอราคาล่าสุดก่อนถาม Codex/);
  await act(() => kinds.gold.reply(vps.asks[0], 'คำตอบ'));
  await shows(kinds.gold, 'คำตอบ');
  assert.equal(vps.asks.length, 1);
});

test('gold: a live feed that never answers does not keep the question back for good', async t => {
  await pair();
  const chart = await open(kinds.gold), wait = globalThis.setTimeout;
  t.after(() => { globalThis.setTimeout = wait; });
  let given;
  globalThis.setTimeout = (run, ms, ...rest) => ms === 10_000 ? (given = run, wait(() => {}, 0)) : wait(run, ms, ...rest);
  await chart.feed({key: 'live', symbol: 'XAUUSD', timeframeSeconds: H4, calendar: 'eightcap', settling: true});
  await chart.press('live');
  await until(() => given, 'the limit');
  assert.equal(vps.asks.length, 0);
  await act(() => given());
  await asked(1);
});

test('gold: a device without a pairing sees the form at once, also before the first live quote', async () => {
  const chart = await open(kinds.gold);
  await chart.feed({key: 'live', symbol: 'XAUUSD', timeframeSeconds: H4, calendar: 'eightcap', settling: true});
  await chart.press('live');
  await until(() => kinds.gold.state() === 'pair', 'the pairing form');
  assert.doesNotMatch(kinds.gold.card(false), /รอราคาล่าสุดก่อนถาม Codex/);
  assert.equal(vps.asks.length, 0);
});

test('gold: a Replay press with no H4 opening data reports data and does not invent a Codex question', async () => {
  await pair();
  const chart = await open(kinds.gold);
  await chart.feed({key: 'live-replay', symbol: 'XAUUSD', timeframeSeconds: H4, calendar: 'eightcap', settling: true});
  await chart.press('replay');
  await until(() => plan.edge.plan?.state === 'data', 'missing H4 opening data');
  assert.match(kinds.gold.card(false), /ไม่มีข้อมูลแท่งย่อยของแท่ง H4 รอบนี้/);
  assert.equal(vps.asks.length, 0, 'Codex cannot be asked to explain a plan without a supported entry price');
});

test('gold: pressing again on the same plan asks Codex fresh each time, while switching timeframes without pressing keeps the latest answer and unpair clears it', async () => {
  await pair();
  const chart = await open(kinds.gold);
  await chart.show('chart|h4');
  await chart.press('live', 103, 103.1);
  await asked(1);
  assert.equal(vps.asks[0].body.plan.price, 103.1);
  await act(() => kinds.gold.reply(vps.asks[0], 'คำตอบแรก', Date.UTC(2026, 11, 28, 14, 56)));
  await shows(kinds.gold, 'คำตอบแรก');
  // Switching timeframes without pressing keeps the same answer and sends nothing.
  for (const scope of ['chart|m15', 'chart|1d', 'chart|h4']) {
    await chart.show(scope);
    assert.equal(kinds.gold.headline(), 'คำตอบแรก', scope);
    assert.doesNotMatch(kinds.gold.card(false), /คำตอบเก่า/, scope);
  }
  assert.equal(vps.asks.length, 1);
  // Pressing again after the previous answer finished asks fresh with the latest price even when the plan is identical.
  await chart.press('live', 103, 103.55);
  await asked(2);
  assert.equal(vps.asks[1].body.plan.price, 103.55);
  await act(() => kinds.gold.reply(vps.asks[1], 'คำตอบใหม่', Date.UTC(2026, 11, 28, 14, 57)));
  await shows(kinds.gold, 'คำตอบใหม่');
  assert.equal(vps.asks.length, 2);
  const opened = kinds.gold.unpairButton();
  await React.act(async () => { opened((await helper.unpairVps()).message); });
  for (const scope of ['chart|m15', 'chart|1d', 'chart|h4']) {
    await chart.show(scope);
    assert.match(kinds.gold.card(false), pairForm, scope);
  }
  assert.equal(vps.asks.length, 2);
});

test('gold: a failed question on one timeframe is asked again by the next press on another', async () => {
  await pair();
  const chart = await open(kinds.gold);
  await chart.press('live');
  await asked(1);
  await act(() => vps.asks[0].fail());
  await until(() => kinds.gold.state() === 'failed', 'failure');
  await chart.show('another timeframe');
  await chart.press('live');
  await asked(2);
  await act(() => kinds.gold.reply(vps.asks[1], 'คำตอบ'));
  await shows(kinds.gold, 'คำตอบ');
  assert.equal(vps.asks.length, 2);
});

test('gold: the plan stays open on the other timeframes of its chart without another press', async () => {
  await pair();
  const chart = await open(kinds.gold);
  await chart.press('live');
  await asked(1);
  await act(() => kinds.gold.reply(vps.asks[0], 'คำตอบ'));
  await shows(kinds.gold, 'คำตอบ');
  const id = plan.edge.view.id, state = plan.edge.plan.state;
  for (const scope of ['chart|m15', 'chart|1d', 'chart']) {
    await chart.show(scope);
    assert.equal(plan.edge.view?.id, id, scope);
    assert.equal(plan.edge.plan.state, state, scope);
    assert.match(kinds.gold.card(false), /รอจังหวะตามกฎ/, scope);
    assert.equal(plan.view, undefined, scope);
  }
  await tick();
  assert.equal(vps.asks.length, 1, 'a timeframe change must not cost a question');
  await chart.show('another chart');
  assert.equal(plan.edge.view, undefined);
});

test('gold: a timeframe that still shows backup candles keeps the numbers of the live 1m candles', async () => {
  await pair();
  const chart = await open(kinds.gold);
  // The H4 candle at slot 301 closes well above the trigger, but only the 1m candles know it so far.
  const from = slots[301], now = from + H4 + 90;
  const minutes = Array.from({length: H4 / 60 + 11}, (_, i) => ({time: from - 600 + i * 60, open: 104, high: 106, low: 103, close: 105}));
  const feed = {key: 'live', symbol: 'XAUUSD', timeframeSeconds: H4, calendar: 'eightcap', active: true, minutes};
  await chart.feed(feed);
  await chart.press('live');
  await until(() => plan.edge.plan && kinds.gold.view()?.phase === 'ready', 'the plan');
  await chart.move(now);
  const before = plan.edge.plan;
  await chart.feed({...feed, timeframeSeconds: 900, active: false});
  assert.deepEqual(plan.edge.plan, before);
  await chart.feed({...feed, active: false, minutes: undefined});
  assert.notDeepEqual(plan.edge.plan, before, 'the candles of this check must matter, or it proves nothing');
});

async function zoneOverGold() {
  await pair();
  const chart = await open(kinds.gold);
  await chart.show('chart|m15');
  await act(() => { void plan.start(bothPlans()); });
  await asked(1);
  await act(() => vps.asks[0].answer('คำตอบทอง'));
  await shows(kinds.gold, 'คำตอบทอง');
  plan.edge.preferZones();
  await act(() => { void plan.start(bothPlans()); });
  await asked(2);
  await act(() => kinds.zone.reply(vps.asks[1], 'คำตอบโซน'));
  await shows(kinds.zone, 'คำตอบโซน');
  assert.equal(plan.edge.view, undefined, 'one card at a time');
  assert.equal(plan.edge.drawings(), undefined, 'nothing of the covered plan can be pinned');
  return chart;
}

test('the zone plan covers the gold plan only on the timeframe it was opened on', async () => {
  const chart = await zoneOverGold();
  await chart.show('chart|h1');
  assert.equal(plan.view, undefined);
  await shows(kinds.gold, 'คำตอบทอง');
  await chart.show('chart|m15');
  assert.equal(plan.edge.view, undefined);
  await shows(kinds.zone, 'คำตอบโซน');
  await tick();
  assert.equal(vps.asks.length, 2);
  // A gold plan made later is the newer answer, also where the zone plan was.
  await chart.show('chart|h1');
  await act(() => { void plan.start(bothPlans()); });
  await until(() => plan.edge.view?.phase === 'ready', 'the new gold plan');
  await chart.show('chart|m15');
  assert.equal(plan.view, undefined);
  assert.ok(plan.edge.view);
});

for (const from of ['chart|m15', 'chart|h1']) test('closing the card on ' + from + ' leaves no older plan underneath', async () => {
  const chart = await zoneOverGold();
  await chart.show(from);
  await act(() => (plan.view ? plan : plan.edge).close());
  for (const scope of ['chart|m15', 'chart|h1', 'chart']) {
    await chart.show(scope);
    assert.equal(plan.view, undefined, scope);
    assert.equal(plan.edge.view, undefined, scope);
  }
});

test('pairing on the zone card frees the form of the gold plan underneath', async () => {
  const chart = await open(kinds.gold);
  await chart.show('chart|m15');
  await act(() => { void plan.start(bothPlans()); });
  await until(() => pairForm.test(kinds.gold.card(false)), 'form on the gold card');
  plan.edge.preferZones();
  await act(() => { void plan.start(bothPlans()); });
  await until(() => plan.view && pairForm.test(kinds.zone.card(false)), 'form on the zone card');
  await pair();
  await act(() => plan.retry());
  await asked(1);
  await act(() => kinds.zone.reply(vps.asks[0], 'คำตอบโซน'));
  await shows(kinds.zone, 'คำตอบโซน');
  assert.equal(vps.asks.length, 1, 'the covered plan asks nothing');
  await chart.show('chart|h1');
  await asked(2);
  assert.doesNotMatch(kinds.gold.card(false), pairForm);
  await act(() => vps.asks[1].answer('คำตอบทอง'));
  await shows(kinds.gold, 'คำตอบทอง');
});

test('gold: old VPS (0.6.1 or 0.6.4 without h4-dual-codes) falls back straight to rule plan with update notice and never asks /ask', async () => {
  for (const oldVer of [true, '0.6.4']) {
    await pair();
    vps.oldVersion = oldVer;
    const chart = await open(kinds.gold);
    await chart.press();
    await until(() => kinds.gold.state() === 'failed', 'vps_outdated failure');
    assert.equal(vps.asks.length, 0, `old VPS (${oldVer}) must not be asked for h4-dual`);
    const html = kinds.gold.card(false);
    assert.match(html, /VPS ยังเป็นรุ่นเก่า/);
    assert.match(html, /อัปเดตตัวช่วย/);
    assert.match(html, /magic-edge-levels/, 'rule plan levels must stay immediately visible');
    assert.match(html, /magic-edge-checks/, 'rule checks must stay immediately visible');
    assert.doesNotMatch(html, /ดูแผนจากกฎ/, 'no extra click needed to view rules');
    assert.doesNotMatch(html, /High 55 แท่ง/, 'old rule prose must never overlay new plan');
    await React.act(async () => root?.unmount());
    root = undefined;
    await helper.clearPairedVps();
  }
});

test('gold: client-side check rejects AI answer with price numbers, never renders it on card, and keeps rule plan visible', async () => {
  await pair();
  const chart = await open(kinds.gold);
  await chart.press();
  await asked(1);
  await act(() => vps.asks[0].answer('เข้า Buy ที่ 2986.43'));
  await until(() => kinds.gold.state() === 'failed', 'unverified_answer failure');
  for (const narrow of [false, true]) {
    const html = kinds.gold.card(narrow);
    assert.doesNotMatch(html, /2986\.43/, 'rejected AI prose must never appear on card');
    assert.match(html, /ไม่ผ่านตัวตรวจ/, 'clear failure message must show');
    assert.match(html, /magic-edge-levels/, 'rule plan levels must stay visible');
  }
});

// ============================================================================
// Fresh analysis on every magic press (Requirements 1-6: Gold & Zone, Live & Replay)
// ============================================================================
for (const [name, kind] of Object.entries(kinds)) {
  for (const mode of ['live', 'replay']) {
    test(`${name} (${mode}): pressing again after done always asks fresh, shows thinking without old answer, and stamps Thai time on all layouts`, async () => {
      await pair();
      const chart = await open(kind);
      const t1 = Date.UTC(2026, 11, 28, 14, 56); // 21:56 Asia/Bangkok
      const t2 = Date.UTC(2026, 11, 28, 14, 57); // 21:57 Asia/Bangkok
      const timeRe = hhmm => mode === 'replay' ? new RegExp(`วิเคราะห์เมื่อ ${hhmm} \\(เวลาจริง\\)`) : new RegExp(`วิเคราะห์เมื่อ ${hhmm}(?! \\(เวลาจริง\\))`);

      const price1 = name === 'gold' ? 103.15 : 2001.15;
      const price2 = name === 'gold' ? 103.85 : 2001.85;
      await chart.press(mode, 103, mode === 'live' ? price1 : undefined);
      await asked(1);
      await act(() => kind.reply(vps.asks[0], 'คำตอบแรก', t1));
      await shows(kind, 'คำตอบแรก');
      await everyLayout(kind, (html, layout) => {
        if (name === 'gold' && layout === 'phone, collapsed') {
          assert.doesNotMatch(html, timeRe('21:56'));
          assert.match(html, /data-codex-phase="done"/);
          return;
        }
        assert.match(html, timeRe('21:56'), `${name}/${mode} ${layout} must show Thai analysis time`);
        if (name === 'gold') assert.doesNotMatch(html, /วิเคราะห์ใหม่/, `gold card must not add refresh button (${layout})`);
      });

      // Press again with identical plan/candles (and updated live price in live mode).
      await chart.press(mode, 103, mode === 'live' ? price2 : undefined);
      await asked(2);
      assert.equal(vps.asks.length, 2, `${name}/${mode} second press must send a fresh ask`);
      if (mode === 'live') {
        const sentPrice = name === 'gold' ? vps.asks[1].body.plan.price : vps.asks[1].body.input.price;
        assert.equal(sentPrice, price2, `${name} live fresh press must carry latest price`);
      }

      // While waiting: every layout shows thinking status and never shows the previous answer; gold rule levels stay visible.
      await everyLayout(kind, (html, layout) => {
        assert.match(html, name === 'gold' && layout === 'phone, collapsed' ? /data-codex-phase="asking"/ : /Codex บน VPS กำลังอ่าน/, `${name}/${mode} waiting must show thinking (${layout})`);
        assert.doesNotMatch(html, /วิเคราะห์เมื่อ 21:56/, `${name}/${mode} waiting must not show old answer timestamp (${layout})`);
        assert.doesNotMatch(html, /คำตอบแรก/, `${name}/${mode} waiting must not show old answer (${layout})`);
        // The one-row phone bar leaves the levels to the lines on the chart.
        if (name === 'gold' && !layout.endsWith(', collapsed')) {
          assert.match(html, /magic-edge-levels/, `gold rule levels stay visible while waiting (${layout})`);
        }
      });

      await act(() => kind.reply(vps.asks[1], 'คำตอบใหม่', t2));
      await shows(kinds[name], 'คำตอบใหม่');
      await everyLayout(kind, (html, layout) => {
        if (name === 'gold' && layout === 'phone, collapsed') {
          assert.doesNotMatch(html, timeRe('21:57'));
          assert.match(html, /data-codex-phase="done"/);
          return;
        }
        assert.match(html, timeRe('21:57'), `${name}/${mode} ${layout} must show updated Thai analysis time`);
        assert.doesNotMatch(html, /วิเคราะห์เมื่อ 21:56/, `${name}/${mode} ${layout} must not keep old time`);
      });
    });
  }

  test(`${name}: non-press events (price ticks, re-renders, TF switch, collapse/expand, viewport resize) never trigger AI asks`, async () => {
    await pair();
    const chart = await open(kind);
    await chart.show('chart|h4');
    await chart.press('live', 103, name === 'gold' ? 103.1 : 2001.1);
    await asked(1);
    await act(() => kind.reply(vps.asks[0], 'คำตอบแรก', Date.UTC(2026, 11, 28, 14, 56)));
    await shows(kind, 'คำตอบแรก');

    // Simulate price moves, feed updates, collapse/expand, narrow/wide resize, and TF switching.
    await chart.move(kind.now + 30);
    await chart.feed({key: 'live', symbol: name === 'gold' ? 'XAUUSD' : 'EURUSD', timeframeSeconds: H4, calendar: 'eightcap', livePrice: name === 'gold' ? 104.25 : 2002.25});
    await act(() => kind.collapse());
    kind.card(true);
    kind.card(false);
    await act(() => kind.collapse());
    kind.card(true);
    kind.card(false);
    if (name === 'gold') {
      for (const scope of ['chart|m15', 'chart|1h', 'chart|1d', 'chart|h4']) {
        await chart.show(scope);
        assert.equal(kind.headline(), 'คำตอบแรก', `gold keeps latest answer on ${scope}`);
      }
    }
    await tick(50);
    assert.equal(vps.asks.length, 1, `${name}: non-press interactions must never call Codex`);
  });

  test(`${name}: failed fresh press after a previous answer reports failure and never falls back silently to the old answer`, async () => {
    const chart = await answered(kind, 'คำตอบแรก');
    await chart.press();
    await asked(2);
    await act(() => vps.asks[1].fail());
    await until(() => kind.state() === 'failed', `${name} second press failure`);
    assert.equal(vps.asks.length, 2);
    await everyLayout(kind, (html, layout) => {
      assert.match(html, name === 'gold' && layout === 'phone, collapsed' ? /data-codex-phase="failed"/ : /ตัวช่วยกำลังตอบคำถามก่อนหน้า|ยังไม่ได้คำตอบจาก Codex/, `${name} must report failure (${layout})`);
      assert.doesNotMatch(html, /คำตอบแรก/, `${name} must never silently reuse old answer on failure (${layout})`);
    });
  });

  test(`${name}: when a newer question finishes first, a late reply from the older request never overwrites it`, async () => {
    await pair();
    const chart = await open(kind);
    await chart.press();
    await asked(1);
    await chart.move(kind.changed);
    await chart.press();
    await asked(2);
    await act(() => kind.reply(vps.asks[1], 'คำตอบใหม่', Date.UTC(2026, 11, 28, 14, 57)));
    await shows(kind, 'คำตอบใหม่');
    await act(() => kind.reply(vps.asks[0], 'คำตอบช้า', Date.UTC(2026, 11, 28, 14, 56)));
    await tick(30);
    assert.equal(kind.headline(), 'คำตอบใหม่', `${name}: late older reply must never overwrite newer answer`);
    assert.doesNotMatch(kind.card(false), /วิเคราะห์เมื่อ 21:56/);
  });
}
