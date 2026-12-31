import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test, after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {groupHistoryPins} from '../src/lib/history-pin-groups.ts';

const vite = await createServer({configFile: false, root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', appType: 'custom',
  optimizeDeps: {noDiscovery: true, include: []}, server: {middlewareMode: true, watch: null, ws: false, hmr: false}});
const {ChartHistoryPins} = await vite.ssrLoadModule('/src/components/desk-history-layer.tsx');
const {DeskHistoryDialog} = await vite.ssrLoadModule('/src/components/chart-analysis-history.tsx');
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
/** What each badge says, without the tags that colour its parts. */
const labels = markup => [...markup.matchAll(/<text [^>]*>(.*?)<\/text>/g)].map(match => match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' '));
const boxes = markup => [...markup.matchAll(/<rect x="([^"]*)" y="([^"]*)" width="([^"]*)"/g)].map(match => match.slice(1).map(Number));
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
  assert.deepEqual(labels(markup), ['WAIT ×13']);
  assert.match(markup, /aria-label="เปิดรายการประวัติปุ่มวิเศษ 13 ครั้ง · WAIT 13 · ล่าสุด #13 WAIT \d\d:\d\d"/);
  assert.match(markup, /<title>13 ครั้ง · WAIT 13 · [^<]*กดเพื่อเลือกดูทีละครั้ง<\/title>/);
});

test('a lone press keeps its numbered badge', () => {
  const markup = render([pin(1, 300)]);
  assert.deepEqual(labels(markup), ['#1 WAIT']);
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

test('a mixed group names every status it stands for and sits on its newest press', () => {
  // Replay can step back, so the newest press is not always the rightmost bar.
  const pins = [pin(2, 320, 'PASS'), pin(3, 290, 'REJECT'), pin(1, 340, 'WAIT')];
  const [only] = group(at(pins), screens[1]);
  assert.equal(only.latest.status, 'REJECT');
  assert.equal(only.anchorX, 290);
  const markup = render(pins);
  assert.deepEqual(values(markup, 'data-history-status'), ['REJECT']);
  assert.deepEqual(values(markup, 'data-history-ordinal'), ['3']);
  assert.deepEqual(values(markup, 'data-history-tally'), ['PASS 1 · WAIT 1 · REJECT 1']);
  assert.deepEqual(labels(markup), ['3 ครั้ง ●1 ●1 ●1']);
  assert.equal((markup.match(/<tspan fill="#94a3b8">●1<\/tspan>/g) ?? []).length, 3);
  assert.doesNotMatch(markup, /#86efac|#ffa8af|#f3d082/);
  assert.match(markup, /aria-label="[^"]*3 ครั้ง · PASS 1 · WAIT 1 · REJECT 1 · ล่าสุด #3 REJECT/);
  assert.match(markup, /<rect [^>]*stroke="#94a3b8"/, 'no single status colours a mixed badge');
});

test('one PASS and fourteen WAIT behind a REJECT are all visible on the badge', () => {
  const pins = [pin(1, 300, 'PASS'), ...Array.from({length: 14}, (_, i) => pin(i + 2, 300)), pin(16, 300, 'REJECT')];
  assert.deepEqual(labels(render(pins)), ['16 ครั้ง ●1 ●14 ●1']);
  assert.deepEqual(labels(render(pins.slice(0, 15))), ['PASS 1 · WAIT 14']);
  assert.deepEqual(labels(render(pins.slice(1, 15))), ['WAIT ×14']);
});

test('a badge that grew to name its statuses takes in the neighbour it now reaches', () => {
  // Alone, #1 clears the badge of #3 by a few pixels; naming two statuses makes that badge wider.
  const pins = [pin(1, 215), pin(2, 300, 'PASS'), pin(3, 300)];
  assert.equal(group(at([pins[0], pins[2]]), screens[1]).length, 2);
  const [only, ...rest] = group(at(pins), screens[1]);
  assert.equal(rest.length, 0);
  assert.deepEqual(only.ids, ['p3', 'p2', 'p1']);
  assert.deepEqual(only.tally, [{status: 'PASS', count: 1}, {status: 'WAIT', count: 2}]);
  const kinds = ['PASS', 'WAIT', 'REJECT', 'NO-TRADE'];
  for (const screen of screens) for (let seed = 1; seed <= 60; seed++) {
    let value = seed;
    const next = () => (value = value * 16807 % 2147483647) / 2147483647;
    const random = Array.from({length: 24}, (_, i) => pin(i + 1, Math.round(next() * screen.width), kinds[Math.floor(next() * 4)]));
    const groups = group(at(random), screen);
    assertApart(groups, screen);
    assert.deepEqual(groups.flatMap(g => g.ids).sort(), random.map(item => item.id).sort(), 'every press is behind one badge');
    for (const g of groups) {
      assert.equal(g.latest.id, g.ids[0]);
      assert.equal(g.latest.ordinal, Math.max(...g.ids.map(id => Number(id.slice(1)))));
    }
  }
});

test('presses on one bar share a badge even when other presses came between them', () => {
  // #1 and #4 are on one bar. #2 and #3 were pressed between them, on bars whose badges reach that one too.
  const pins = [pin(1, 176), pin(2, 192, 'REJECT'), pin(3, 264), pin(4, 176, 'NO-TRADE'), pin(5, 104, 'NO-TRADE')];
  const groups = groupHistoryPins(at(pins), {compact: true, left: 4, right: 376});
  assert.deepEqual(groups.map(g => g.ids), [['p5', 'p4', 'p2', 'p1'], ['p3']]);
  const kinds = ['PASS', 'WAIT', 'REJECT', 'NO-TRADE'];
  for (const screen of screens) for (let seed = 1; seed <= 300; seed++) {
    let value = seed;
    const next = () => (value = value * 16807 % 2147483647) / 2147483647;
    const slots = 3 + Math.floor(next() * 12);
    const random = Array.from({length: 20}, (_, i) =>
      pin(i + 1, Math.round(Math.floor(next() * slots) * screen.width / slots), kinds[Math.floor(next() * 4)]));
    const badgeOf = new Map(group(at(random), screen).flatMap((g, index) => g.ids.map(id => [id, index])));
    for (const time of new Set(random.map(item => item.anchorTime)))
      assert.equal(new Set(random.filter(item => item.anchorTime === time).map(item => badgeOf.get(item.id))).size, 1,
        screen.name + ' seed ' + seed + ': one bar, one badge');
  }
});

test('a badge without room for its words shortens them, and disappears before it covers the controls', () => {
  const pins = [pin(1, 50, 'PASS'), pin(2, 50), pin(3, 50, 'REJECT')];
  const text = room => groupHistoryPins(at(pins), {compact: true, left: 4, right: 4 + room})
    .map(g => g.label.map(part => part.text).join('').replace(/\s+/g, ' '));
  assert.deepEqual(text(200), ['3 ครั้ง ●1 ●1 ●1']);
  assert.deepEqual(text(80), ['●1 ●1 ●1']);
  assert.deepEqual(text(40), ['×3']);
  assert.deepEqual(text(20), []);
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
  const markup = render(pins, {keepClear});
  assert.deepEqual(boxes(markup).map(box => box[1]), [32, 32]);
  assert.equal(boxes(markup)[0][0], 282, 'the old press does not hide behind the chip');
  assert.deepEqual(values(markup, 'data-anchor-x'), ['20.0', '700.0']);
  assert.match(markup, /<path d="M322 52V64H20"/);
  assert.match(markup, /<circle cx="20" cy="69"/);
  // A phone row already starts under the chip.
  assert.deepEqual(boxes(render(pins, {width: 400, xAt: time => time / 2, keepClear: {right: 278, bottom: 41}})).map(box => box[1]), [50, 50]);
});

test('a wide header never pushes the badges down onto the candles', () => {
  // One of six charts on screen: the header takes 276 of 386 pixels and the candles start about 40 pixels down.
  const pins = [pin(1, 30, 'PASS'), pin(2, 180), pin(3, 370, 'REJECT')];
  const [box, ...rest] = boxes(render(pins, {width: 386, keepClear: {right: 276, bottom: 61}}));
  assert.equal(rest.length, 0);
  assert.ok(box[0] >= 280 && box[0] + box[2] <= 382, 'beside the header');
  assert.ok(box[1] + 20 <= 32, 'above the candles');
  assert.deepEqual(boxes(render([pin(1, 20), pin(2, 700)], {keepClear: {right: 600, bottom: 61}})).map(item => item[1]), [32]);
  assert.deepEqual(boxes(render(pins, {width: 386, keepClear: {right: 370, bottom: 61}})), [], 'no room beside it: the history button still has them');
});

test('click, Enter and Space hand over every press behind a badge, newest first', () => {
  const opened = [];
  const tree = ChartHistoryPins(props(many(5, () => 300), {selectedId: 'p2', onSelect: ids => opened.push(ids.join(' '))}));
  const [badge] = tree.props.children;
  const event = key => ({key, preventDefault() {}, stopPropagation() {}});
  badge.props.onClick(event());
  badge.props.onKeyDown(event('Enter'));
  badge.props.onKeyDown(event(' '));
  badge.props.onKeyDown(event('a'));
  assert.deepEqual(opened, Array(3).fill('p5 p4 p3 p2 p1'));
  assert.equal(badge.props.tabIndex, 0);
  assert.equal(badge.props.role, 'button');
});

test('a shared badge opens a list of its own presses, and a press leads back to it', () => {
  const entry = (ordinal, status) => ({anchorLoaded: true, expiredSinceClick: false,
    followUp: {state: 'none', summary: 'ยังไม่พบเหตุการณ์', cutoff: 0},
    record: {id: 'p' + ordinal, ordinal, clickedAt: 1e12, savedAt: 1e12, asOf: 1e9, anchorBarTime: 1e9,
      basis: {pricePrecision: 2}, context: {symbol: 'XAUUSD', timeframeSeconds: 60, mode: 'live', datasetKey: 'live'},
      snapshot: {status, phase: 'waiting', headline: 'หัวข้อ ' + ordinal, shortReason: 'เหตุผล', reason: 'เหตุผล', nextStep: 'รอ',
        focus: {kind: 'none', title: 'รอ', levels: []}, chart: {lines: []}, parkedPlans: [], reference: {asOf: 1e9, expiryLabel: '-'}}}});
  const presses = [entry(3, 'REJECT'), entry(2, 'WAIT'), entry(1, 'PASS')];
  const dialog = state => renderToStaticMarkup(createElement(DeskHistoryDialog,
    {history: {selected: undefined, group: [], select() {}, backToGroup() {}, ...state}}));
  const list = dialog({group: presses});
  assert.match(list, /<h2>ประวัติที่ป้ายนี้ · 3 ครั้ง<\/h2>/);
  assert.deepEqual(values(list, 'data-history-id'), ['p3', 'p2', 'p1']);
  assert.doesNotMatch(list, /data-history-detail|data-history-back/);
  const press = dialog({group: presses, selected: presses[1]});
  assert.match(press, /data-history-detail="true" data-history-id="p2"/);
  assert.match(press, /data-history-back[^>]*>.*กลับไปรายการ 3 ครั้ง/);
  assert.doesNotMatch(press, /data-history-group-list/);
  assert.doesNotMatch(dialog({selected: presses[0]}), /data-history-back/, 'a lone press has no list to go back to');
});

test('an open history is not rebuilt on every Replay bar, and opening one pauses Replay', async () => {
  const source = name => readFile(new URL('../src/components/' + name + '.tsx', import.meta.url), 'utf8');
  // The magic button starts over when the bar changes, so the dialog has to live outside it and without a key.
  assert.doesNotMatch(await source('chart-analysis-button'), /DeskHistoryDialog/);
  for (const name of ['live-workspace', 'replay-app']) {
    const page = await source(name);
    assert.match(page, /<ChartAnalysisButton key=\{analysisScope\}/);
    assert.deepEqual(page.match(/<DeskHistoryDialog[^>]*>/g), ['<DeskHistoryDialog history={history}/>'], name);
    assert.match(page, /onHistorySelect=\{ids\s*=>\s*\{\s*setPlaying\(false\);\s*history\.openPins\(ids\);?\s*\}\}/, name);
  }
});

test('the input pins are left untouched', () => {
  const pins = many(4, i => 400 - i * 10);
  const copy = structuredClone(pins);
  group(at(pins), screens[0], {selectedId: 'p2'});
  render(pins, {selectedId: 'p2'});
  assert.deepEqual(pins, copy);
});

test('a saved PASS pin keeps its historical status but has a gray outline', () => {
  const markup = render([pin(1, 300, 'PASS')]);
  assert.deepEqual(values(markup, 'data-history-status'), ['PASS']);
  assert.match(markup, /<rect [^>]*stroke="#94a3b8"/);
  assert.doesNotMatch(markup, /#86efac/);
});
