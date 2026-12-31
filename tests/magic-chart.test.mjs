import test from 'node:test';
import assert from 'node:assert/strict';
import {goldScene, layoutScene, overlaps, zoneScene} from '../src/lib/magic-chart-layout.ts';

const format = value => value.toFixed(2);
const PRICE = 4200;
const levels = {signalTime: 1, entry: 4212, stop: 4197, target: 4242};
const gold = (state, extra = {}) => ({state, votes: 0, trendUp: state !== 'off', trigger: 4212, lastClosedAt: 1,
  ...(['wait', 'go', 'open', 'done'].includes(state) ? {levels, estimate: state === 'wait'} : {}), ...extra});
const goldAt = (state, extra, price = PRICE, pinned = false) => goldScene(gold(state, extra), price, 'ใกล้ 4,212.00 ถึง 16 Dec, 21:00', pinned, format);
const offPlan = {trendAbove: 4249, trigger: 4206};

const setup = (side, more = {}) => {
  const sign = side === 'long' ? 1 : -1;
  return {id: 's', side, kind: 'pullback', zoneId: 'z', entryLow: PRICE - sign * 3 - 1, entryHigh: PRICE - sign * 3 + 1,
    entry: PRICE - sign * 3, stop: PRICE - sign * 6, tp1: PRICE + sign * 8, tp2: PRICE + sign * 16, rr1: 3.6, rr2: 6.3, ...more};
};
const zone = (side, state, more, pinned = false, price = PRICE) => zoneScene(setup(side, more), state, price, format, pinned, true);
const zoneStates = ['waiting', 'broken', 'in-zone', 'active', 'tp1', 'tp2', 'stopped', 'cancelled', 'missed'];
const keys = scene => scene.levels.map(level => level.key);

test('gold off shows only the closes still ahead, never an entry, stop or target', () => {
  const scene = goldAt('off', offPlan);
  assert.deepEqual(scene.boxes, []);
  assert.deepEqual(keys(scene), ['d1', 'h4']);
  assert.equal(scene.ring, false);
  // The nearest close is the one to watch, and the route visits it first.
  assert.deepEqual(scene.levels.filter(level => level.watch).map(level => level.key), ['h4']);
  assert.deepEqual(scene.route, [4206, 4249]);
  for (const level of scene.levels) assert.ok(level.labels.every(label => label.includes(format(level.price))), level.key);
});

test('gold off drops a gate the price already passed and one the plan does not have', () => {
  assert.deepEqual(keys(goldAt('off', offPlan, 4210)), ['d1']);
  assert.deepEqual(keys(goldAt('off', {trigger: 4206})), ['h4']);
  const passed = goldAt('off', offPlan, 4260);
  assert.deepEqual(keys(passed), []);
  assert.deepEqual(passed.route, []);
  assert.equal(passed.ruler, undefined);
});

test('gold wait is an estimate, go and open are solid, an ended trade leads nowhere', () => {
  const wait = goldAt('wait');
  assert.equal(wait.strength, 'faint');
  assert.ok(wait.levels.every(level => level.labels.every(label => label.includes('≈'))));
  assert.deepEqual(wait.route, [levels.entry, levels.target]);
  assert.equal(wait.routeSolid, false);
  // Past the line but not closed: no path is drawn back down to it.
  assert.deepEqual(goldAt('wait', {}, 4215).route, []);
  for (const state of ['go', 'open']) {
    const scene = goldAt(state);
    assert.equal(scene.strength, 'strong');
    assert.equal(scene.routeSolid, true);
    assert.ok(scene.levels.every(level => level.labels.every(label => !label.includes('≈'))), state);
  }
  assert.deepEqual(goldAt('open').route, [levels.target]);
  const done = goldAt('done', {result: 'stop'});
  assert.equal(done.strength, 'faded');
  assert.deepEqual(done.route, []);
  assert.equal(done.status.tone, 'stop');
});

test('gold skip and data give the reason with no box and no route', () => {
  for (const scene of [goldAt('skip'), goldAt('data', {reason: 'ข้อมูลยังไม่พอ'})]) {
    assert.deepEqual([scene.levels, scene.boxes, scene.route], [[], [], []]);
    assert.ok(scene.status.detail[0]);
  }
});

test('pinned plans are not drawn twice', () => {
  const go = goldAt('go', {}, PRICE, true);
  assert.deepEqual([go.levels, go.boxes, go.route], [[], [], []]);
  const pinned = zone('long', 'active', {}, true);
  assert.deepEqual(keys(pinned), ['tp2']);
  assert.deepEqual(pinned.boxes, []);
});

test('Buy and Sell zone plans are mirror images', () => {
  for (const state of zoneStates) {
    const buy = zone('long', state), sell = zone('short', state);
    assert.deepEqual(keys(buy), keys(sell), state);
    assert.equal(buy.strength, sell.strength, state);
    assert.deepEqual(buy.route.map(value => 2 * PRICE - value), sell.route, state);
    assert.ok(buy.levels.filter(level => level.watch).length <= 1, state);
  }
});

test('zone strength, targets and route follow the state', () => {
  for (const state of ['waiting', 'broken', 'in-zone']) assert.equal(zone('long', state).strength, 'faint', state);
  for (const state of ['active', 'tp1']) assert.equal(zone('long', state).strength, 'strong', state);
  for (const state of ['tp2', 'stopped', 'cancelled', 'missed']) {
    const scene = zone('long', state);
    assert.equal(scene.strength, 'faded', state);
    assert.deepEqual(scene.route, [], state);
  }
  assert.deepEqual(keys(zone('long', 'waiting')), ['tp2', 'tp1', 'entry', 'stop']);
  assert.deepEqual(keys(zone('long', 'waiting', {tp2: undefined})), ['tp1', 'entry', 'stop']);
  assert.equal(zone('long', 'tp1', {tp2: undefined}).strength, 'faded');
  // A breakout goes through, comes back, then runs.
  const breakout = setup('long', {kind: 'breakout', entry: 4204, entryLow: 4203, entryHigh: 4205});
  const route = zoneScene(breakout, 'waiting', PRICE, format, false, true).route;
  assert.ok(route[0] > breakout.entry && route[1] === breakout.entry);
});

// --- Layout: a sweep over states, screens and price scales. ---
const screens = {
  desktop: {width: 1316, height: 750, leftInset: 0, rightInset: 60, narrow: false, lastX: 1036, barWidth: 6, bottomInset: 0,
    keepClear: [{x: 8, y: 6, w: 420, h: 20}, {x: 8, y: 32, w: 180, h: 30}]},
  openCard: {width: 1316, height: 750, leftInset: 308, rightInset: 60, narrow: false, lastX: 1036, barWidth: 6, bottomInset: 0,
    keepClear: [{x: 8, y: 6, w: 420, h: 20}, {x: 10, y: 60, w: 290, h: 420}]},
  phone: {width: 390, height: 700, leftInset: 0, rightInset: 66, narrow: true, lastX: 229, barWidth: 6, bottomInset: 92,
    keepClear: [{x: 5, y: 6, w: 190, h: 36}]},
  tight: {width: 390, height: 700, leftInset: 0, rightInset: 66, narrow: true, lastX: 262, barWidth: 8, bottomInset: 92,
    keepClear: [{x: 5, y: 6, w: 190, h: 36}]},
};
const scales = [.8, 3, 9, 30, 110];
const scenes = () => [
  ...['wait', 'go', 'open', 'done', 'skip', 'data'].map(state => ['gold ' + state, goldAt(state)]),
  ['gold off', goldAt('off', offPlan)],
  ['gold off close gates', goldAt('off', {trendAbove: 4206.4, trigger: 4206})],
  ...['long', 'short'].flatMap(side => [
    ...zoneStates.map(state => [side + ' ' + state, zone(side, state)]),
    [side + ' one target', zone(side, 'waiting', {tp2: undefined})],
    [side + ' breakout', zone(side, 'waiting', {kind: 'breakout'})],
  ]),
];
const frameFor = (screen, scale, lift = .55) => {
  const top = screen.height * lift;
  const yAt = value => top - (value - PRICE) * scale;
  return {...screen, price: PRICE, last: {high: PRICE + 6 / scale, low: PRICE - 18 / scale}, yAt};
};
const eachLayout = check => {
  for (const [screenName, screen] of Object.entries(screens)) for (const scale of scales) for (const lift of [.2, .55, .85])
    for (const [name, scene] of scenes()) {
      const frame = frameFor(screen, scale, lift);
      check(layoutScene(scene, frame), scene, frame, [screenName, name, 'scale ' + scale, 'price at ' + lift].join(', '));
    }
};

test('every level keeps a label, whether it is on the chart or past its edge', () => {
  eachLayout((layout, scene, frame, where) => {
    assert.deepEqual(layout.pills.map(pill => pill.key).sort(), keys(scene).sort(), where);
    for (const pill of layout.pills) {
      const level = scene.levels.find(item => item.key === pill.key);
      assert.ok(pill.text.includes(format(level.price)), where + ': ' + pill.text);
      const y = frame.yAt(level.price);
      assert.equal(pill.edge, y < 6 ? 'up' : y > frame.height - frame.bottomInset - 6 ? 'down' : undefined, where);
    }
  });
});

test('labels stay apart, inside the plot, off the status label and the latest candle', () => {
  eachLayout((layout, scene, frame, where) => {
    const floor = frame.height - frame.bottomInset;
    const candle = {x: frame.lastX - frame.barWidth / 2, y: frame.yAt(frame.last.high), w: frame.barWidth, h: frame.yAt(frame.last.low) - frame.yAt(frame.last.high)};
    layout.pills.forEach((pill, i) => {
      const at = where + ': ' + pill.key;
      assert.ok(pill.fontSize >= 11, at);
      assert.ok(pill.x >= 0 && pill.x + pill.w <= frame.width - frame.rightInset && pill.y >= 0 && pill.y + pill.h <= floor, at + ' outside');
      assert.ok(!overlaps(pill, layout.status), at + ' on status');
      assert.ok(!overlaps(pill, candle), at + ' on candle');
      for (const area of frame.keepClear) assert.ok(!overlaps(pill, area), at + ' on card or legend');
      for (const other of layout.pills.slice(i + 1)) assert.ok(!overlaps(pill, other), at + ' on ' + other.key);
    });
    assert.ok(layout.pills.filter(pill => pill.solid).length <= 1, where);
    const {status} = layout;
    assert.ok(status.x >= 0 && status.x + status.w <= frame.width - frame.rightInset && status.y >= 0 && status.y + status.h <= floor, where + ' status outside');
    assert.ok(!overlaps(status, candle), where + ' status on candle');
    for (const area of frame.keepClear) assert.ok(!overlaps(status, area), where + ' status on card or legend');
  });
});

test('the route, its ring and its numbers are never under a label', () => {
  eachLayout((layout, scene, frame, where) => {
    const inside = (point, rect, pad = 0) => point.x > rect.x + pad && point.x < rect.x + rect.w - pad && point.y > rect.y + pad && point.y < rect.y + rect.h - pad;
    for (const [a, b, c, d] of layout.route) for (let step = 0; step <= 20; step++) {
      const t = step / 20, u = 1 - t;
      const point = {x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
        y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y};
      // The route starts at the latest price, which the status label may not cover either.
      assert.ok(!inside(point, layout.status, 1), where + ' route under status');
      // A phone has no room to promise this at every price scale; a desktop does.
      if (!frame.narrow) for (const pill of layout.pills) assert.ok(!inside(point, pill, 2), where + ' route under ' + pill.key);
    }
    for (const pill of layout.pills) {
      if (layout.ring) assert.ok(!inside(layout.ring, pill), where + ' ring under ' + pill.key);
      for (const dot of layout.dots) assert.ok(!inside(dot, pill), where + ' number under ' + pill.key);
    }
  });
});

test('a level far off the chart tints only an edge, not half the screen', () => {
  const layout = layoutScene(goldAt('wait'), frameFor(screens.desktop, 110));
  for (const box of layout.boxes) if (box.band) assert.ok(box.h <= 44);
  assert.ok(layout.boxes.some(box => box.band));
});

test('narrow space cuts words before anything else', () => {
  const wide = layoutScene(goldAt('wait'), frameFor(screens.desktop, 9)).pills.find(pill => pill.key === 'target').text;
  const narrow = layoutScene(goldAt('off', offPlan), frameFor(screens.phone, 30)).pills.find(pill => pill.key === 'h4').text;
  assert.equal(wide, 'เป้า (TP) ≈ 4242.00');
  assert.ok(narrow.length < 'ด่าน 1 · H4 ปิดเหนือ 4206.00'.length && narrow.includes('4206.00'));
});

// --- Frames measured off the screenshots that came back from review. ---
// Prices as the chart writes them: the comma makes every label a few pixels wider.
const priced = value => value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const chips = [{x: 5, y: 5, w: 146, h: 36}, {x: 155, y: 5, w: 40, h: 36}];
const measured = (price, high, [anchor, at], scale) => ({width: 390, height: 700, leftInset: 0, rightInset: 66, narrow: true, lastX: 229,
  barWidth: 6, bottomInset: 92, keepClear: chips, price, last: {high, low: price - .6}, yAt: value => at - (value - anchor) * scale});
const grow = (rect, by) => ({x: rect.x - by, y: rect.y - by, w: rect.w + by * 2, h: rect.h + by * 2});
const assertClear = (layout, frame, where) => {
  for (const pill of layout.pills) {
    assert.ok(!overlaps(pill, grow(layout.status, 6)), where + ': ' + pill.key + ' within 6 px of the status label');
    for (const area of frame.keepClear) assert.ok(!overlaps(pill, grow(area, 6)), where + ': ' + pill.key + ' within 6 px of a chip');
  }
};
const sellInZone = {entry: 4190.23, entryLow: 4190.23, entryHigh: 4192.25, stop: 4193.23, tp1: 4184.70, tp2: 4180.16, rr1: 1.8, rr2: 3.4};
const buyInZone = {entry: 4202.80, entryLow: 4202.05, entryHigh: 4202.80, stop: 4200.83, tp1: 4212.27, tp2: undefined, rr1: 3};
const phoneShots = () => [
  ['gold wait', goldScene(gold('wait', {trigger: 4212.58, levels: {signalTime: 1, entry: 4212.58, stop: 4197.43, target: 4242.87}}), 4202.30, '', false, priced),
    measured(4202.30, 4202.6, [4212.58, 84], 23.4)],
  ['sell in zone', zoneScene(setup('short', sellInZone), 'in-zone', 4191, priced, false, true), measured(4191, 4191.1, [4193.23, 84], 34.6)],
  ['buy in zone', zoneScene(setup('long', buyInZone), 'in-zone', 4202.30, priced, false, true), measured(4202.30, 4202.5, [4212.27, 84], 22.4)],
  ['gold off', goldScene(gold('off', {trendAbove: 4249.71, trigger: 4205.69}), 4191, '', false, priced), measured(4191, 4191.1, [4191, 96], 135.8)],
];

for (const [name] of phoneShots()) test('at 390 px every price label stays 6 px off the status label and the chips: ' + name, () => {
  const [, scene, frame] = phoneShots().find(shot => shot[0] === name);
  const layout = layoutScene(scene, frame);
  assertClear(layout, frame, name);
  for (const pill of layout.pills) for (const [a, b, c, d] of layout.route) for (let step = 0; step <= 40; step++) {
    const t = step / 40, u = 1 - t;
    const x = u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x;
    const y = u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y;
    assert.ok(!(x > pill.x && x < pill.x + pill.w && y > pill.y && y < pill.y + pill.h), name + ': ' + pill.key + ' on the route');
  }
});

test('both gold closes past the top stay stacked there, the status label narrows for them', () => {
  const [, scene, frame] = phoneShots().find(shot => shot[0] === 'gold off');
  const {pills} = layoutScene(scene, frame);
  const at = key => pills.find(pill => pill.key === key);
  assert.ok(at('h4').y - (at('d1').y + at('d1').h) < 8, 'H4 label pushed down to ' + at('h4').y);
});

test('the 6 px gap holds at every price scale on a phone', () => {
  eachLayout((layout, scene, frame, where) => { if (frame.narrow) assertClear(layout, frame, where); });
});

test('a phone draws no status box, so a label stays by its own line', () => {
  const [, scene, frame] = phoneShots().find(shot => shot[0] === 'sell in zone');
  const shown = layoutScene(scene, frame), hidden = layoutScene(scene, {...frame, statusHidden: true});
  // A legend reaching down to the stop line used to add the unseen status box under it.
  const off = layout => { const pill = layout.pills.find(item => item.key === 'stop'); return Math.abs(pill.y + pill.h / 2 - frame.yAt(sellInZone.stop)); };
  assert.ok(off(hidden) <= off(shown), 'stop label ' + off(hidden) + ' px from its line, ' + off(shown) + ' with the box');
  assert.deepEqual(hidden.pills.map(pill => pill.key).sort(), keys(scene).sort());
});

test('gold off numbers the gates in the order the route passes them', () => {
  const numbers = scene => Object.fromEntries(scene.levels.map(level => [level.key, level.dot]));
  assert.deepEqual(numbers(goldAt('off', offPlan)), {h4: 1, d1: 2});
  assert.deepEqual(numbers(goldAt('off', {trendAbove: 4206, trigger: 4249})), {d1: 1, h4: 2});
  // One close left is simply the first.
  assert.deepEqual(numbers(goldAt('off', offPlan, 4210)), {d1: 1});
  const scene = goldAt('off', offPlan);
  for (const level of scene.levels) assert.ok(level.labels[0].startsWith('ด่าน ' + level.dot + ' · '), level.key);
  for (const screen of Object.values(screens)) {
    // Scale 5 keeps both closes on the chart, so both have a number.
    const passed = [...layoutScene(scene, frameFor(screen, 5)).dots].sort((a, b) => a.x - b.x);
    assert.deepEqual(passed.map(dot => dot.n), [1, 2]);
    assert.ok(passed[0].y > passed[1].y);
  }
});

test('a desktop target label stays inside its box when there is room beside the route', () => {
  const frame = {width: 1392, height: 752, leftInset: 308, rightInset: 76, narrow: false, lastX: 1036, barWidth: 6, bottomInset: 0,
    keepClear: [{x: 13, y: 10, w: 340, h: 18}, {x: 8, y: 32, w: 182, h: 30}, {x: 10, y: 60, w: 290, h: 408}],
    price: 4191, last: {high: 4191.1, low: 4189.5}, yAt: value => 214 - (value - 4191) * 42.6};
  const layout = layoutScene(zoneScene(setup('short', sellInZone), 'in-zone', 4191, priced, false, true), frame);
  const first = layout.pills.find(pill => pill.key === 'tp1');
  assert.ok(first.x >= layout.x0 && first.x + first.w <= layout.x1, 'left of the box at ' + first.x);
  assert.ok(first.text.includes('4,184.70'));
});

// --- The second review round: each case below failed before its fix. ---
const five = value => value.toLocaleString('en-US', {minimumFractionDigits: 5, maximumFractionDigits: 5});
const texts = layout => [...layout.pills.map(pill => pill.text), layout.status.title, layout.status.detail, ...(layout.ruler?.label ? [layout.ruler.label.text] : [])];
const assertWords = (layout, where) => { for (const text of texts(layout)) assert.doesNotMatch(text, /NaN|undefined|Infinity|null/, where); };
const assertInside = (layout, frame, where) => {
  const right = frame.width - frame.rightInset, floor = frame.height - frame.bottomInset;
  layout.pills.forEach((pill, i) => {
    assert.ok(pill.x >= 0 && pill.x + pill.w <= right && pill.y >= 0 && pill.y + pill.h <= floor, where + ': ' + pill.key + ' outside');
    assert.ok(!overlaps(pill, layout.status), where + ': ' + pill.key + ' on the status label');
    for (const area of frame.keepClear) assert.ok(!overlaps(pill, area), where + ': ' + pill.key + ' on a chip');
    for (const other of layout.pills.slice(i + 1)) assert.ok(!overlaps(pill, other), where + ': ' + pill.key + ' on ' + other.key);
  });
};

const eurFrame = (priceY, height) => ({...screens.desktop, height, price: 1.07234, last: {high: 1.07236, low: 1.07231},
  yAt: value => priceY - (value - 1.07234) * 100000});
const eurScene = () => zoneScene({...setup('long'), entry: 1.07150, entryLow: 1.07100, entryHigh: 1.07150, stop: 1.07050, tp1: 1.07330, tp2: undefined},
  'active', 1.07234, five, false, true);

test('the ruler writes the distance exactly as the status label does, with the plan decimals', () => {
  const frame = eurFrame(300, 575), layout = layoutScene(eurScene(), frame);
  assert.equal(layout.status.detail, 'อีก 0.00096');
  assert.equal(layout.ruler.label.text, 'อีก 0.00096');
});

test('no ruler while the latest price is off the screen', () => {
  assert.equal(layoutScene(eurScene(), eurFrame(600, 575)).ruler, undefined);
  assert.equal(layoutScene(eurScene(), eurFrame(-20, 575)).ruler, undefined);
});

test('the ruler and its label stay inside the plot', () => {
  for (const priceY of [3, 20, 300, 560, 572]) {
    const frame = eurFrame(priceY, 575), {ruler} = layoutScene(eurScene(), frame);
    if (!ruler) continue;
    for (const y of [ruler.y1, ruler.y2]) assert.ok(y >= 3 && y <= 572, 'line end at ' + y + ' with the price at ' + priceY);
    const {label} = ruler;
    if (label) assert.ok(label.x >= 0 && label.x + label.w <= 1256 && label.y >= 3 && label.y + label.h <= 572, 'label with the price at ' + priceY);
  }
});

test('a price that is not a number never throws, never prints and never draws', () => {
  const frame = frameFor(screens.desktop, 9);
  const draw = (scene, where, on = frame) => { const layout = layoutScene(scene, on); assertWords(layout, where); return layout; };
  const nothing = (scene, where) => {
    assert.deepEqual([scene.levels, scene.boxes, scene.route, scene.ruler], [[], [], [], undefined], where);
    draw(scene, where);
  };
  for (const bad of [undefined, null, NaN, Infinity]) {
    for (const state of ['wait', 'go', 'open', 'done']) for (const field of ['entry', 'stop', 'target'])
      nothing(goldScene(gold(state, {levels: {...levels, [field]: bad}}), PRICE, 'x', false, priced), state + ' ' + field + ' ' + bad);
    nothing(goldScene(gold('wait', {trigger: bad}), PRICE, 'x', false, priced), 'wait trigger ' + bad);
    for (const field of ['trigger', 'trendAbove']) {
      const scene = goldScene(gold('off', {...offPlan, [field]: bad}), PRICE, '', false, priced);
      assert.deepEqual(keys(scene), [field === 'trigger' ? 'd1' : 'h4'], 'off ' + field + ' ' + bad);
      draw(scene, 'off ' + field + ' ' + bad);
    }
    for (const side of ['long', 'short']) for (const state of zoneStates) {
      const where = side + ' ' + state + ' ';
      for (const field of ['entry', 'stop', 'tp1']) nothing(zone(side, state, {[field]: bad}), where + field + ' ' + bad);
      for (const field of ['tp2', 'rr1', 'rr2', 'entryLow', 'entryHigh']) for (const kind of ['pullback', 'breakout'])
        draw(zone(side, state, {[field]: bad, kind}), where + field + ' ' + bad);
      assert.ok(!keys(zone(side, state, {tp2: bad})).includes('tp2'), where + 'tp2 ' + bad);
      const unpriced = zoneScene(setup(side), state, bad, format, false, true);
      assert.equal(unpriced.ruler, undefined, where + 'price ' + bad);
      draw(unpriced, where + 'price ' + bad, {...frame, price: bad});
    }
    for (const state of ['off', 'wait', 'go', 'open', 'done']) {
      const scene = goldScene(gold(state, state === 'off' ? offPlan : {}), bad, 'x', false, priced);
      assert.equal(scene.ruler, undefined, state + ' price ' + bad);
      draw(scene, state + ' price ' + bad, {...frame, price: bad});
    }
  }
  // A second target that cannot be read is still a second target: the trade is not over at the first.
  assert.equal(zone('long', 'tp1', {tp2: NaN}).strength, 'strong');
});

test('a chart that is not ready draws the words only: no level, no arrow, no route', () => {
  for (const yAt of [() => null, () => NaN]) for (const [name, scene] of scenes()) {
    const layout = layoutScene(scene, {...frameFor(screens.desktop, 9), yAt});
    assert.deepEqual([layout.pills, layout.lines, layout.boxes, layout.route, layout.dots, layout.ruler, layout.now, layout.ring],
      [[], [], [], [], [], undefined, undefined, undefined], name);
    assert.ok(layout.status.title, name);
  }
  // One price the chart cannot place is left out on its own; it is not taken for one past an edge.
  const frame = frameFor(screens.desktop, 9);
  const layout = layoutScene(goldAt('go'), {...frame, yAt: value => value === levels.target ? null : frame.yAt(value)});
  assert.deepEqual(layout.pills.map(pill => pill.key).sort(), ['entry', 'stop']);
  assert.equal(layout.ruler, undefined);
});

/** Which label goes first when there is no room for all of them. */
const need = level => level.key === 'stop' ? 5 : level.watch ? 4 : level.passed ? 0 : level.key === 'tp2' ? 1 : level.tone === 'target' ? 2 : 3;
const assertHiddenInOrder = (layout, scene, where) => {
  const shown = new Set(layout.pills.map(pill => pill.key));
  const kept = scene.levels.filter(level => shown.has(level.key)).map(need), hidden = scene.levels.filter(level => !shown.has(level.key)).map(need);
  assert.ok(Math.min(9, ...kept) >= Math.max(-1, ...hidden), where + ': hidden out of order, kept ' + [...shown].join());
};
const activeBuy = () => zoneScene(setup('long', {entry: 4200, entryLow: 4199, entryHigh: 4200, stop: 4196, tp1: 4203, tp2: 4205}),
  'active', 4200, priced, false, true);
const shortPlot = (width, height, more) => ({width, height, leftInset: 0, rightInset: 66, narrow: true, lastX: 50, barWidth: 8, bottomInset: 90,
  keepClear: [{x: 5, y: 5, w: 240, h: 36}], price: 4200, last: {high: 4200.2, low: 4199.8}, yAt: value => 185 - (value - 4200) * 13, ...more});

test('a short phone plot shows every label without one on another', () => {
  for (const rightInset of [52, 66, 80]) {
    const frame = shortPlot(390, 230, {rightInset}), layout = layoutScene(activeBuy(), frame);
    assert.deepEqual(layout.pills.map(pill => pill.key).sort(), ['entry', 'stop', 'tp1', 'tp2'], 'right inset ' + rightInset);
    assertInside(layout, frame, 'right inset ' + rightInset);
  }
});

test('where there is truly no room, labels are hidden in order and never stacked', () => {
  const chip = [{x: 5, y: 5, w: 240, h: 36}], seen = {};
  // Every level is on the screen here; 228 x 160 leaves 162 x 70 to draw in.
  for (const [width, height, keepClear] of [[228, 160, []], [390, 190, chip], [390, 200, chip], [320, 180, []]]) {
    const floor = height - 90, frame = shortPlot(width, height, {keepClear, yAt: value => floor / 2 - (value - 4200) * floor / 14});
    const scene = activeBuy(), layout = layoutScene(scene, frame), where = width + 'x' + height;
    assertInside(layout, frame, where);
    assertHiddenInOrder(layout, scene, where);
    assert.equal(layout.lines.length, 4, where + ': a line went with its label');
    seen[where] = layout.pills.map(pill => pill.key).sort();
  }
  assert.deepEqual(seen['228x160'], [], 'nothing fits beside the status label');
  // The status label takes shorter words first, so the stop and the watched target still get their labels.
  assert.deepEqual(seen['390x190'], ['stop', 'tp1']);
  assert.deepEqual(seen['320x180'], ['stop', 'tp1']);
});

test('H4 and D1 at one price are one line, one label and one number', () => {
  const scene = goldScene(gold('off', {trigger: 4202, trendAbove: 4202}), 4200, '', false, priced);
  assert.equal(scene.levels.length, 1);
  assert.deepEqual(scene.levels[0].labels, ['H4 และ D1 ปิดเหนือ 4,202.00', 'H4+D1 4,202.00']);
  assert.equal(scene.status.dots.total, 2);
  for (const screen of Object.values(screens)) {
    const layout = layoutScene(scene, frameFor(screen, 9));
    assert.deepEqual([layout.lines.length, layout.pills.length, layout.dots.map(dot => dot.n)], [1, 1, [1]]);
    assert.equal(layout.dots[0].y, layout.lines[0].y);
  }
});

test('a gold number stays on its own line beside the arrow label, never above or below it', () => {
  const scene = goldScene(gold('off', {trigger: 4209, trendAbove: 4212}), 4200, '', false, priced);
  const plots = [...[0, 60, 66].map(rightInset => [390, true, 300, rightInset]), [700, false, 600, 0], [700, false, 600, 158]];
  for (const [width, narrow, lastX, rightInset] of plots) {
    const frame = {width, height: 400, leftInset: 0, rightInset, narrow, lastX: Math.min(lastX, width - rightInset - 10), barWidth: 6, bottomInset: 0,
      keepClear: [], price: 4200, last: {high: 4200.2, low: 4199.8}, yAt: value => 200 - (value - 4200) * 20};
    const layout = layoutScene(scene, frame), where = width + ' wide, right inset ' + rightInset;
    const first = layout.dots.find(dot => dot.n === 1);
    assert.ok(first, where + ': no number 1');
    assert.equal(first.y, 20, where);
    assert.equal(layout.lines.find(line => line.key === 'h4').y, 20, where);
    for (const pill of layout.pills) assert.ok(!overlaps({x: first.x - 10, y: first.y - 10, w: 20, h: 20}, pill), where + ': under ' + pill.key);
    if (layout.route.length) assert.ok(layout.route.some(part => part[3].x === first.x && part[3].y === 20), where + ': route misses the number');
  }
});

test('a cancelled or missed plan names its planned entry, not an entry that was taken', () => {
  for (const state of ['cancelled', 'missed']) for (const [side, word] of [['long', 'Buy'], ['short', 'Sell']]) {
    const entry = zone(side, state).levels.find(level => level.key === 'entry');
    assert.deepEqual(entry.labels, ['จุดเข้าในแผน ' + format(entry.price), word + ' ' + format(entry.price)], state);
  }
  assert.ok(zone('long', 'stopped').levels.find(level => level.key === 'entry').labels[0].startsWith('เข้า Buy '));
});

// --- 5,000 charts from one fixed seed: any size, any state, broken values and a chart that is not ready. ---
const seeded = seed => () => {
  seed = seed + 0x6d2b79f5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};
const writers = Object.fromEntries([2, 5].map(digits => {
  const writer = new Intl.NumberFormat('en-US', {minimumFractionDigits: digits, maximumFractionDigits: digits});
  return [digits, value => writer.format(value)];
}));
const randomChart = random => {
  const between = (low, high) => low + random() * (high - low), whole = (low, high) => Math.round(between(low, high));
  const pick = list => list[Math.floor(random() * list.length)], chance = odds => random() < odds;
  const squeezed = chance(.2), width = whole(320, squeezed ? 440 : 1440), narrow = width < 640 || chance(.1);
  const height = squeezed ? whole(160, 220) : whole(230, 900);
  const bottomInset = narrow && chance(.7) ? whole(60, 92) : 0, rightInset = pick([0, 0, 158, whole(52, 80)]);
  const card = !narrow && width > 900 && chance(.35) ? {x: 10, y: 60, w: 290, h: whole(200, 420)} : null;
  const keepClear = [
    ...(chance(.7) ? [{x: 5, y: 5, w: whole(100, 260), h: 36}] : []),
    ...(chance(.3) ? [{x: whole(0, width - 80), y: whole(0, height - 40), w: whole(20, 70), h: whole(18, 36)}] : []),
    ...(card ? [card] : []),
  ];
  const fx = chance(.25), base = fx ? 1.07234 : 4200, unit = fx ? .0001 : 1, digits = fx ? 5 : 2;
  const spread = squeezed ? .2 : 1, round = value => Number(value.toFixed(digits)), near = (low, high) => round(base + between(low, high) * spread * unit);
  const price = near(-25, 25);
  const scale = Math.exp(between(Math.log(squeezed ? 2 : .3), Math.log(squeezed ? 40 : 150))) / unit;
  const anchor = (squeezed ? between(.3, .7) : between(-.1, 1.15)) * (height - bottomInset);
  const bad = () => pick([undefined, null, NaN, Infinity]);
  const writer = writers[digits];

  let scene, about;
  if (chance(.5)) {
    const state = pick(['wait', 'go', 'open', 'done', 'off', 'off', 'off', 'skip', 'data']);
    const range = between(2, 40) * spread * unit, entry = near(-20, 20);
    const trigger = state === 'wait' ? entry : near(-10, 30);
    const trendAbove = pick([undefined, near(-10, 40), trigger, round(trigger + between(-1, 1) * unit)]);
    const plan = gold(state, {trigger, trendAbove, result: pick(['target', 'stop']),
      ...(['wait', 'go', 'open', 'done'].includes(state) ? {levels: {signalTime: 1, entry, stop: round(entry - range), target: round(entry + range * 2)}} : {})});
    if (chance(.06)) {
      const field = pick(['trigger', 'trendAbove', 'entry', 'stop', 'target']);
      if (field in plan) plan[field] = bad(); else if (plan.levels) plan.levels[field] = bad();
    }
    const pinned = chance(.08);
    scene = goldScene(plan, chance(.02) ? bad() : price, 'ใกล้ ' + writer(price), pinned, writer);
    about = 'gold ' + state;
  } else {
    const side = pick(['long', 'short']), sign = side === 'long' ? 1 : -1, state = pick(zoneStates), kind = pick(['pullback', 'breakout']);
    const entry = near(-20, 20), distance = between(.5, 30) * spread * unit, tp1 = round(entry + sign * distance * between(.5, 3));
    const plan = {...setup(side), kind, entry, entryLow: round(entry - between(0, 3) * unit), entryHigh: round(entry + between(0, 3) * unit),
      stop: round(entry - sign * distance), tp1, tp2: chance(.25) ? undefined : round(tp1 + sign * distance * between(.05, 2)),
      rr1: between(.5, 5), rr2: between(1, 9)};
    if (chance(.06)) plan[pick(['entry', 'stop', 'tp1', 'tp2', 'rr1', 'rr2', 'entryLow', 'entryHigh'])] = bad();
    scene = zoneScene(plan, state, chance(.02) ? bad() : price, writer, chance(.08), true);
    about = side + ' ' + kind + ' ' + state;
  }
  const hole = chance(.03) ? pick(scene.levels.map(level => level.price).concat(price)) : undefined, unready = chance(.02);
  const yAt = value => unready || value === hole ? null : anchor - (value - base) * scale;
  const frame = {width, height, leftInset: card ? 308 : 0, rightInset, narrow, barWidth: whole(1, 18), bottomInset, keepClear,
    lastX: chance(.05) ? null : whole(.1 * width, width - rightInset), price, yAt,
    last: {high: round(price + between(0, 20) / scale), low: round(price - between(0, 20) / scale)}};
  return {scene, frame, about};
};

test('H4 Dual goldScene: Trail Buy has no fixed target; Sell 2R mirrors stop/target; choice switches main and alt', () => {
  const dualPlan = {
    state: 'wait', regime: 'bear-confirmed', trendUp: false, bearConfirmed: true,
    d1Close: 3639, d1Ema20: 3687, d1Ema50: 3815, h4Close: 3617, h4Ema20: 3626, h4Atr14: 26,
    high30: 3710, low30: 3568, trigger: 3568, lastClosedAt: 1,
    main: {
      id: 'breakout-short', role: 'main', slot: 'breakout', kind: 'breakout', label: 'เบรกหลุด 30 แท่ง Sell',
      side: 'short', status: 'wait', estimate: true, riskR: 0.25,
      entry: 3568, stop: 3620, initialStop: 3620, exit: {kind: 'tp', rr: 2, target: 3464},
      trigger: 3568, triggerDir: 'below', condition: 'รอ Sell', invalidation: 'D1 เหนือ EMA50',
    },
    alt: {
      id: 'reversal-long', role: 'alt', slot: 'breakout', kind: 'reversal', label: 'กลับตัว Buy',
      side: 'long', status: 'wait', estimate: true, riskR: 0.25,
      entry: 3710, stop: 3658, initialStop: 3658, exit: {kind: 'trail', trailAtr: 5},
      trigger: 3710, triggerDir: 'above', condition: 'รอ Buy', invalidation: 'หลุด Low 30',
    },
    options: [],
  };
  dualPlan.options = [dualPlan.main, dualPlan.alt];
  const sellScene = goldScene(dualPlan, 3605, '', false, format, undefined, 'main');
  assert.deepEqual(keys(sellScene), ['target', 'entry', 'stop']);
  assert.deepEqual(sellScene.route, [3568, 3464]);
  assert.equal(sellScene.ring, true);

  const buyTrailScene = goldScene(dualPlan, 3605, '', false, format, undefined, 'alt');
  assert.deepEqual(keys(buyTrailScene), ['entry', 'stop']);
  assert.equal(buyTrailScene.boxes.some(box => box.tone === 'target'), false, 'Trail Buy must not draw a fake target box');
  assert.equal(buyTrailScene.ring, false);
  assert.deepEqual(buyTrailScene.route, [3710]);
});

test('5,000 random charts: nothing overlaps, nothing leaves the plot, numbers stay on their lines', () => {
  const started = performance.now(), random = seeded(20261227);
  const counts = {labelOnLabel: 0, labelOnStatus: 0, labelOnChip: 0, labelOnCandle: 0, labelOutside: 0, rulerOutside: 0,
    numberOutside: 0, numbersTooClose: 0, numberUnderLabel: 0, numberOffLine: 0, routeMissesNumber: 0, badWords: 0, hiddenOutOfOrder: 0};
  const first = {};
  let crowded = 0, numbered = 0, rulers = 0;
  for (let n = 0; n < 5000; n++) {
    const {scene, frame, about} = randomChart(random), layout = layoutScene(scene, frame);
    const fail = kind => { counts[kind]++; first[kind] ??= 'case ' + n + ', ' + about + ', ' + frame.width + 'x' + frame.height; };
    const right = frame.width - frame.rightInset, floor = frame.height - frame.bottomInset;
    const yOf = value => typeof value === 'number' && Number.isFinite(value) ? frame.yAt(value) : null;
    const highY = yOf(frame.last.high), lowY = yOf(frame.last.low);
    const candle = frame.lastX !== null && frame.lastX < right && highY !== null && lowY !== null
      ? {x: frame.lastX - frame.barWidth / 2, y: highY, w: frame.barWidth, h: lowY - highY} : null;
    const disc = dot => ({x: dot.x - 10, y: dot.y - 10, w: 20, h: 20});
    layout.pills.forEach((pill, i) => {
      if (!(pill.x >= 0 && pill.x + pill.w <= right && pill.y >= 0 && pill.y + pill.h <= floor)) fail('labelOutside');
      if (overlaps(pill, layout.status)) fail('labelOnStatus');
      if (frame.keepClear.some(area => overlaps(pill, area))) fail('labelOnChip');
      if (candle && overlaps(pill, candle)) fail('labelOnCandle');
      if (layout.pills.slice(i + 1).some(other => overlaps(pill, other))) fail('labelOnLabel');
    });
    const {ruler} = layout;
    if (ruler) {
      rulers++;
      const box = ruler.label;
      if (ruler.x - 4 < 0 || ruler.x + 4 > right || Math.min(ruler.y1, ruler.y2) < 3 || Math.max(ruler.y1, ruler.y2) > floor - 3
        || box && !(box.x >= 0 && box.x + box.w <= right && box.y >= 3 && box.y + box.h <= floor - 3)) fail('rulerOutside');
    }
    layout.dots.forEach((dot, i) => {
      numbered++;
      if (!(dot.x >= 10 && dot.x <= right - 10 && dot.y >= 10 && dot.y <= floor - 10)) fail('numberOutside');
      if (layout.dots.slice(i + 1).some(other => Math.hypot(dot.x - other.x, dot.y - other.y) < 22)) fail('numbersTooClose');
      if (layout.pills.some(pill => overlaps(disc(dot), pill))) fail('numberUnderLabel');
      const gate = scene.levels.find(level => level.onLine && level.dot === dot.n);
      if (!gate) return;
      if (layout.lines.find(line => line.key === gate.key)?.y !== dot.y) fail('numberOffLine');
      if (layout.route.length && !layout.route.some(part => part[3].x === dot.x && part[3].y === dot.y)) fail('routeMissesNumber');
    });
    if (texts(layout).some(text => /NaN|undefined|Infinity|null/.test(text))) fail('badWords');
    const shown = new Set(layout.pills.map(pill => pill.key)), drawable = scene.levels.filter(level => yOf(level.price) !== null);
    const kept = drawable.filter(level => shown.has(level.key)).map(need), hidden = drawable.filter(level => !shown.has(level.key)).map(need);
    if (hidden.length) crowded++;
    if (Math.min(9, ...kept) < Math.max(-1, ...hidden)) fail('hiddenOutOfOrder');
  }
  const seconds = (performance.now() - started) / 1000;
  console.log('5,000 charts: ' + JSON.stringify(counts) + ', ' + crowded + ' with a hidden label, ' + numbered + ' numbers, ' + rulers + ' rulers, ' + seconds.toFixed(1) + ' s');
  assert.ok(crowded > 100 && numbered > 100 && rulers > 100, 'the charts must reach the crowded, numbered and ruler cases');
  assert.deepEqual(first, {});
  assert.deepEqual(Object.values(counts).filter(Boolean), []);
  // Only a runaway loop may fail here: a busy or slower machine, such as CI, needs longer than an idle one.
  assert.ok(seconds < 60, seconds + ' s');
});
