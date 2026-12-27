import assert from 'node:assert/strict';
import {test, after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {groupHistoryPins} from '../src/lib/history-pin-groups.ts';

const vite = await createServer({configFile: false, root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', appType: 'custom',
  optimizeDeps: {noDiscovery: true, include: []}, server: {middlewareMode: true, watch: null, ws: false, hmr: false}});
const {ChartHistoryPins} = await vite.ssrLoadModule('/src/components/desk-history-layer.tsx');
after(() => vite.close());

const pin = (ordinal, anchorTime = 1000, status = 'WAIT') => ({id: 'p' + ordinal, ordinal, anchorTime, status});
const many = (count, timeOf = () => 1000) => Array.from({length: count}, (_, i) => pin(i + 1, timeOf(i)));
const screens = [{name: 'phone', compact: true, width: 322}, {name: 'desktop', compact: false, width: 1326}];
const group = (points, screen, extra = {}) => groupHistoryPins(points,
  {compact: screen.compact, left: 4, right: screen.width - 4, ...extra});
const assertApart = (groups, screen) => {
  groups.forEach((g, i) => {
    assert.ok(g.badgeX >= 4 && g.badgeX + g.badgeW <= screen.width - 4, screen.name + ' badge stays on the chart');
    if (i) assert.ok(groups[i - 1].badgeX + groups[i - 1].badgeW + 4 <= g.badgeX, screen.name + ' badges do not touch');
  });
};
// In these tests the bar time doubles as its x coordinate.
const at = pins => pins.map(item => ({pin: item, x: item.anchorTime}));
const props = (pins, extra = {}) => ({pins, width: 800, height: 500, rightInset: 0, xAt: time => time, ...extra});
const render = (pins, extra) => renderToStaticMarkup(createElement('svg', null, createElement(ChartHistoryPins, props(pins, extra))));
const values = (markup, name) => [...markup.matchAll(new RegExp(name + '="([^"]*)"', 'g'))].map(match => match[1]);

test('13 presses on one bar draw a single badge with the count', () => {
  const pins = many(13, () => 300);
  for (const screen of screens) {
    const [only, ...rest] = group(at(pins.map(item => ({...item, anchorTime: 200}))), screen);
    assert.equal(rest.length, 0);
    assert.equal(only.count, 13);
    assert.equal(only.latest.id, 'p13');
  }
  const markup = render(pins);
  assert.deepEqual(values(markup, 'data-history-count'), ['13']);
  assert.match(markup, />WAIT ×13<\/text>/);
  assert.match(markup, /aria-label="เปิดประวัติปุ่มวิเศษ #13 WAIT \d\d:\d\d · ล่าสุดจาก 13 รายการ · ดูครั้งก่อน ๆ ได้ในประวัติปุ่มวิเศษ"/);
  assert.match(markup, /<title>[^<]*รวม 13 รายการ[^<]*ประวัติปุ่มวิเศษ<\/title>/);
});

test('a lone press keeps its numbered badge', () => {
  const markup = render([pin(1, 300)]);
  assert.match(markup, />#1 WAIT<\/text>/);
  assert.deepEqual(values(markup, 'data-history-count'), ['1']);
  assert.match(markup, /aria-label="เปิดประวัติปุ่มวิเศษ #1 WAIT \d\d:\d\d"/);
});

test('presses on neighbouring bars stay in one row without covering each other', () => {
  for (const screen of screens) for (const spacing of [1, 6, 10, 23, 40, 71, 90]) {
    const pins = many(13, i => 10 + i * Math.min(spacing, (screen.width - 20) / 12));
    const groups = group(at(pins), screen);
    assertApart(groups, screen);
    assert.equal(groups.reduce((sum, g) => sum + g.count, 0), 13, 'every press is counted once');
    assert.equal(groups.at(-1).latest.id, 'p13');
  }
  // An evenly spaced run must not collapse into one badge at its newest end.
  assert.deepEqual(group(at(many(13, i => 20 + i * 40)), screens[1]).map(g => g.count), [1, 3, 3, 3, 3]);
  const markup = render(many(13, i => 100 + i * 10));
  assert.ok(values(markup, 'data-history-pin-id').length > 1);
  assert.deepEqual([...new Set(values(markup, 'data-pin-row'))], ['0']);
  assert.equal(new Set([...markup.matchAll(/<rect [^>]*? y="([^"]*)"/g)].map(match => match[1])).size, 1);
});

test('bars far apart keep separate badges', () => {
  const pins = [pin(1, 60), pin(2, 300), pin(3, 600)];
  assert.deepEqual(group(at(pins), screens[1]).map(g => [g.latest.id, g.count]), [['p1', 1], ['p2', 1], ['p3', 1]]);
});

test('a mixed group shows the status of the highest ordinal, wherever its bar is', () => {
  // Replay can step back, so the newest press is not always the rightmost bar.
  const pins = [pin(2, 320, 'PASS'), pin(3, 290, 'REJECT'), pin(1, 340, 'WAIT')];
  const [only] = group(at(pins), screens[1]);
  assert.equal(only.latest.status, 'REJECT');
  assert.equal(only.anchorX, 290);
  const markup = render(pins);
  assert.deepEqual(values(markup, 'data-history-status'), ['REJECT']);
  assert.deepEqual(values(markup, 'data-history-ordinal'), ['3']);
  assert.match(markup, />REJECT ×3<\/text>/);
});

test('a selected press inside a group marks it and moves the stem, not the badge', () => {
  const pins = [pin(1, 270, 'PASS'), pin(2, 300), pin(3, 310)];
  const plain = group(at(pins), screens[1])[0];
  const chosen = group(at(pins), screens[1], {selectedId: 'p1'})[0];
  assert.equal(plain.selected, false);
  assert.equal(chosen.selected, true);
  assert.equal(chosen.latest.id, 'p3', 'label and click still belong to the newest press');
  assert.equal(chosen.anchor.id, 'p1');
  assert.equal(chosen.anchorX, 270);
  assert.equal(chosen.badgeX, plain.badgeX);
  const markup = render(pins, {selectedId: 'p1'});
  assert.deepEqual(values(markup, 'data-history-selected'), ['true']);
  assert.deepEqual(values(markup, 'data-anchor-x'), ['270.0']);
  assert.deepEqual(values(markup, 'data-anchor-time'), ['270']);
});

test('badges at the left and right edges stay inside and merge when clamping makes them collide', () => {
  for (const screen of screens) {
    const pins = [pin(1, 0), pin(2, 30), pin(3, screen.width - 30), pin(4, screen.width)];
    const groups = group(at(pins), screen);
    assertApart(groups, screen);
    assert.deepEqual(groups.map(g => [g.latest.id, g.count]), [['p2', 2], ['p4', 2]]);
  }
  const markup = render([pin(100, 1, 'NO-TRADE'), pin(101, 799, 'NO-TRADE')]);
  const boxes = [...markup.matchAll(/<rect x="([^"]*)" y="[^"]*" width="([^"]*)"/g)].map(match => [Number(match[1]), Number(match[2])]);
  assert.equal(boxes.length, 2);
  for (const [x, width] of boxes) assert.ok(x >= 4 && x + width <= 796 && width > 80, 'long labels get a wider badge');
});

test('badges step right of the corner controls and keep the row above the candles', () => {
  const pins = [pin(1, 20), pin(2, 700)];
  const keepClear = {right: 278, bottom: 61};
  const boxes = markup => [...markup.matchAll(/<rect x="([^"]*)" y="([^"]*)"/g)].map(match => [Number(match[1]), Number(match[2])]);
  const markup = render(pins, {keepClear});
  assert.deepEqual(boxes(markup).map(box => box[1]), [32, 32]);
  assert.equal(boxes(markup)[0][0], 282, 'the old press does not hide behind the chip');
  assert.deepEqual(values(markup, 'data-anchor-x'), ['20.0', '700.0']);
  assert.match(markup, /<path d="M322 52V64H20"/);
  assert.match(markup, /<circle cx="20" cy="69"/);
  // A header across most of the chart leaves no room beside it, and a phone row already starts under it.
  assert.deepEqual(boxes(render(pins, {keepClear: {right: 600, bottom: 61}})).map(box => box[1]), [65, 65]);
  assert.deepEqual(boxes(render(pins, {width: 400, xAt: time => time / 2, keepClear: {right: 278, bottom: 41}})).map(box => box[1]), [50, 50]);
});

test('click, Enter and Space open the newest press of a group', () => {
  const opened = [];
  const tree = ChartHistoryPins(props(many(5, () => 300), {selectedId: 'p2', onSelect: id => opened.push(id)}));
  const [badge] = tree.props.children;
  const event = key => ({key, preventDefault() {}, stopPropagation() {}});
  badge.props.onClick(event());
  badge.props.onKeyDown(event('Enter'));
  badge.props.onKeyDown(event(' '));
  badge.props.onKeyDown(event('a'));
  assert.deepEqual(opened, ['p5', 'p5', 'p5']);
  assert.equal(badge.props.tabIndex, 0);
  assert.equal(badge.props.role, 'button');
});

test('the input pins are left untouched', () => {
  const pins = many(4, i => 400 - i * 10);
  const copy = structuredClone(pins);
  group(at(pins), screens[0], {selectedId: 'p2'});
  render(pins, {selectedId: 'p2'});
  assert.deepEqual(pins, copy);
});
