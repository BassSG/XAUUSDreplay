import assert from 'node:assert/strict';
import test from 'node:test';
import {bindPriceAxisTouch, DOUBLE_TAP_DIST, DOUBLE_TAP_MS, priceScaleCoefficient, scalePriceRange} from '../src/lib/price-axis-touch.ts';

const range = {from: 3649.9, to: 3684.2};
const center = (range.from + range.to) / 2;
const span = range.to - range.from;

function touch(identifier, clientX, clientY) {
  return {identifier, clientX, clientY};
}

function touchEvent(touches) {
  return {
    touches,
    prevented: 0,
    stopped: 0,
    preventDefault() { this.prevented += 1; },
    stopPropagation() { this.stopped += 1; },
  };
}

function pane(index, top, height, right = 390) {
  return {
    paneIndex: () => index,
    getHeight: () => height,
    getHTMLElement: () => ({getBoundingClientRect: () => ({top, bottom: top + height, left: 0, right, width: right, height})}),
  };
}

function harness({width = 66, panes = [pane(0, 100, 400)]} = {}) {
  const ranges = new Map();
  const auto = new Map();
  const calls = [];
  const scales = new Map();
  for (const item of panes) {
    const index = item.paneIndex();
    ranges.set(index, {...range});
    auto.set(index, true);
    scales.set(index, {
      width: () => width,
      getVisibleRange: () => ranges.get(index),
      setVisibleRange: next => { ranges.set(index, next); auto.set(index, false); calls.push(['range', index, next]); },
      setAutoScale: on => { auto.set(index, on); calls.push(['auto', index, on]); },
    });
  }
  const listeners = new Map();
  const host = {
    getBoundingClientRect: () => ({top: 100, bottom: 500, left: 0, right: 390, width: 390, height: 400}),
    clientHeight: 400,
    addEventListener: (type, handler) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
    },
    removeEventListener: (type, handler) => { listeners.get(type)?.delete(handler); },
    emit: (type, event) => { event.type ??= type; for (const handler of listeners.get(type) ?? []) handler(event); },
  };
  const chart = {
    panes: () => panes,
    priceScale: (id, index = 0) => {
      assert.equal(id, 'right');
      return scales.get(index);
    },
  };
  return {host, chart, ranges, auto, calls, scales};
}

test('price drag up compresses and drag down expands around the midpoint', () => {
  const up = scalePriceRange(range, 200, 100, 400);
  const down = scalePriceRange(range, 200, 300, 400);
  assert.ok(up.to - up.from < span);
  assert.ok(down.to - down.from > span);
  assert.ok(Math.abs((up.from + up.to) / 2 - center) < 1e-9);
  assert.ok(Math.abs((down.from + down.to) / 2 - center) < 1e-9);
  assert.ok(Math.abs((up.to - up.from) / span - priceScaleCoefficient(200, 100, 400)) < 1e-9);
  assert.ok(Math.abs((down.to - down.from) / span - priceScaleCoefficient(200, 300, 400)) < 1e-9);
});

test('price coefficient matches the desktop mouse formula and its limits', () => {
  // Lightweight Charts: (start + padding) / (current + padding), inverted Y.
  const padding = (400 - 1) * 0.2;
  assert.equal(priceScaleCoefficient(200, 100, 400), (200 + padding) / (300 + padding));
  assert.equal(priceScaleCoefficient(200, 200, 400), 1);
  assert.equal(priceScaleCoefficient(200, -10000, 400), 0.1);
  assert.equal(priceScaleCoefficient(200, 10000, 400), (200 + padding) / padding);
  assert.equal(priceScaleCoefficient(0, 100, 0), 1);
});

test('dragging beyond the pane keeps the desktop coefficient behavior', () => {
  const compressed = scalePriceRange(range, 200, -10000, 400);
  assert.ok(Math.abs((compressed.to - compressed.from) - span * 0.1) < 1e-9);
  const expanded = scalePriceRange(range, 200, 401, 400);
  assert.ok(expanded.to - expanded.from > span * 3);
  assert.equal(scalePriceRange(range, 0, 10, 0), range);
  assert.equal(scalePriceRange({from: 5, to: 5}, 0, 10, 400).from, 5);
});

test('touch on the right price axis scales only that pane and stops autoScale', () => {
  const {host, chart, ranges, auto, calls} = harness();
  const unbind = bindPriceAxisTouch(host, chart);
  const start = touchEvent([touch(1, 360, 300)]);
  host.emit('touchstart', start);
  assert.equal(start.prevented, 1);
  assert.equal(start.stopped, 1);
  assert.equal(auto.get(0), true);
  assert.equal(calls.filter(call => call[0] === 'auto').length, 0);

  const move = touchEvent([touch(1, 360, 250)]);
  host.emit('touchmove', move);
  assert.equal(move.prevented, 1);
  assert.equal(move.stopped, 1);
  assert.equal(auto.get(0), false);
  const next = ranges.get(0);
  assert.ok(Math.abs((next.from + next.to) / 2 - center) < 1e-9);
  assert.ok(Math.abs((next.to - next.from) / span - priceScaleCoefficient(200, 150, 400)) < 1e-9);

  host.emit('touchend', touchEvent([]));
  assert.equal(calls.filter(call => call[0] === 'range').length, 1);
  unbind();
});

test('axis jitter under five pixels does not change range or autoScale', () => {
  const {host, chart, ranges, auto, calls} = harness();
  bindPriceAxisTouch(host, chart);
  host.emit('touchstart', touchEvent([touch(1, 360, 300)]));
  const jitter = touchEvent([touch(1, 360, 297)]);
  host.emit('touchmove', jitter);
  assert.equal(jitter.prevented, 1);
  assert.equal(calls.length, 0);
  assert.equal(auto.get(0), true);
  assert.deepEqual(ranges.get(0), range);

  host.emit('touchmove', touchEvent([touch(1, 360, 292)]));
  assert.equal(calls.filter(call => call[0] === 'range').length, 1);
  assert.equal(auto.get(0), false);
  host.emit('touchend', touchEvent([]));
});

test('touch in the plot, on the time axis, or off-axis is left to the chart', () => {
  const {host, chart, calls} = harness();
  bindPriceAxisTouch(host, chart);
  for (const [x, y] of [[200, 300], [360, 520], [15, 300]]) {
    const event = touchEvent([touch(1, x, y)]);
    host.emit('touchstart', event);
    assert.equal(event.prevented, 0);
    assert.equal(event.stopped, 0);
  }
  assert.equal(calls.length, 0);
});

test('a tap on a price handle over the axis is not stolen by the scale gesture', () => {
  const {host, chart, calls} = harness();
  bindPriceAxisTouch(host, chart);
  const event = touchEvent([touch(1, 360, 300)]);
  event.target = {closest: () => ({})};
  host.emit('touchstart', event);
  assert.equal(event.prevented, 0);
  assert.equal(calls.length, 0);
});

test('a second finger cancels the axis gesture without touching the chart', () => {
  const {host, chart, ranges, calls} = harness();
  bindPriceAxisTouch(host, chart);
  host.emit('touchstart', touchEvent([touch(1, 360, 300)]));
  const pinch = touchEvent([touch(1, 360, 300), touch(2, 340, 280)]);
  host.emit('touchmove', pinch);
  assert.equal(calls.filter(call => call[0] === 'range').length, 0);
  const later = touchEvent([touch(1, 360, 200)]);
  host.emit('touchmove', later);
  assert.equal(later.prevented, 0);
  assert.deepEqual(ranges.get(0), range);
});

test('the pane under the finger owns the gesture in a split layout', () => {
  const {host, chart, ranges, auto} = harness({panes: [pane(0, 100, 300), pane(1, 301, 199)]});
  bindPriceAxisTouch(host, chart);
  host.emit('touchstart', touchEvent([touch(1, 360, 420)]));
  host.emit('touchmove', touchEvent([touch(1, 360, 470)]));
  host.emit('touchend', touchEvent([]));
  assert.deepEqual(ranges.get(0), range);
  assert.equal(auto.get(0), true);
  assert.equal(auto.get(1), false);
  assert.ok(ranges.get(1).to - ranges.get(1).from > span);
  assert.ok(Math.abs((ranges.get(1).from + ranges.get(1).to) / 2 - center) < 1e-9);
});

test('unbinding removes every axis listener', () => {
  const {host, chart, calls} = harness();
  const unbind = bindPriceAxisTouch(host, chart);
  unbind();
  host.emit('touchstart', touchEvent([touch(1, 360, 300)]));
  host.emit('touchmove', touchEvent([touch(1, 360, 200)]));
  assert.equal(calls.length, 0);
});

test('double-tap on the right price axis restores autoScale and reports change', () => {
  const {host, chart, auto, calls} = harness();
  const events = [];
  let clock = 1000;
  bindPriceAxisTouch(host, chart, {now: () => clock, onScaleChange: (pane, on) => events.push([pane, on])});

  // First drag switches autoScale off.
  host.emit('touchstart', touchEvent([touch(1, 360, 300)]));
  host.emit('touchmove', touchEvent([touch(1, 360, 240)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);
  assert.deepEqual(events, [[0, false]]);

  // Quick double-tap restores autoScale.
  clock += 200;
  host.emit('touchstart', touchEvent([touch(2, 360, 300)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);
  clock += 180;
  host.emit('touchstart', touchEvent([touch(3, 365, 305)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), true);
  assert.deepEqual(calls.filter(c => c[0] === 'auto'), [['auto', 0, true]]);
  assert.deepEqual(events, [[0, false], [0, true]]);
});

test('slow or distant second tap does not trigger double-tap autoScale reset', () => {
  const {host, chart, auto} = harness();
  let clock = 1000;
  bindPriceAxisTouch(host, chart, {now: () => clock});

  host.emit('touchstart', touchEvent([touch(1, 360, 300)]));
  host.emit('touchmove', touchEvent([touch(1, 360, 240)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);

  // Too slow.
  clock += 100;
  host.emit('touchstart', touchEvent([touch(2, 360, 300)]));
  host.emit('touchend', touchEvent([]));
  clock += DOUBLE_TAP_MS + 50;
  host.emit('touchstart', touchEvent([touch(3, 360, 300)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);

  // Too far vertically.
  clock += 100;
  host.emit('touchstart', touchEvent([touch(4, 360, 300 + DOUBLE_TAP_DIST + 10)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);
});

test('dragging on the axis never turns into a double-tap when followed by a tap', () => {
  const {host, chart, auto} = harness();
  let clock = 1000;
  bindPriceAxisTouch(host, chart, {now: () => clock});

  host.emit('touchstart', touchEvent([touch(1, 360, 300)]));
  host.emit('touchend', touchEvent([]));
  clock += 100;
  // Drag clears lastTap.
  host.emit('touchstart', touchEvent([touch(2, 360, 300)]));
  host.emit('touchmove', touchEvent([touch(2, 360, 250)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);
  // Immediate single tap after drag must NOT restore autoScale.
  clock += 100;
  host.emit('touchstart', touchEvent([touch(3, 360, 300)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);
});

test('double-tap in a split layout restores only the tapped pane', () => {
  const {host, chart, auto} = harness({panes: [pane(0, 100, 300), pane(1, 301, 199)]});
  let clock = 1000;
  bindPriceAxisTouch(host, chart, {now: () => clock});

  // Scale both panes off autoScale.
  host.emit('touchstart', touchEvent([touch(1, 360, 200)]));
  host.emit('touchmove', touchEvent([touch(1, 360, 250)]));
  host.emit('touchend', touchEvent([]));
  host.emit('touchstart', touchEvent([touch(2, 360, 420)]));
  host.emit('touchmove', touchEvent([touch(2, 360, 470)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);
  assert.equal(auto.get(1), false);

  // Double-tap pane 1 only.
  clock += 200;
  host.emit('touchstart', touchEvent([touch(3, 360, 420)]));
  host.emit('touchend', touchEvent([]));
  clock += 150;
  host.emit('touchstart', touchEvent([touch(4, 360, 420)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);
  assert.equal(auto.get(1), true);
});

test('touchcancel clears pending tap so a later tap cannot trigger double-tap', () => {
  const {host, chart, auto} = harness();
  let clock = 1000;
  bindPriceAxisTouch(host, chart, {now: () => clock});

  host.emit('touchstart', touchEvent([touch(1, 360, 300)]));
  host.emit('touchmove', touchEvent([touch(1, 360, 240)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);

  clock += 100;
  host.emit('touchstart', touchEvent([touch(2, 360, 300)]));
  host.emit('touchend', touchEvent([]));
  clock += 50;
  host.emit('touchstart', touchEvent([touch(3, 360, 300)]));
  host.emit('touchcancel', touchEvent([]));
  clock += 80;
  host.emit('touchstart', touchEvent([touch(4, 360, 300)]));
  host.emit('touchend', touchEvent([]));
  assert.equal(auto.get(0), false);
});
