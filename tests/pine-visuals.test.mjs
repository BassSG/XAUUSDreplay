import assert from 'node:assert/strict';
import test from 'node:test';
import {checkPineIndicator, pineVersionError} from '../src/lib/live-pine.ts';

// Repro for the styles the worker used to drop: a real v6 source that draws
// bgcolor/barcolor/plotbar/plotcandle, plus plot() offset and show_last.
let callback, sequence = 0;
globalThis.self = {postMessage: value => {
  if (value.historyRequest) return;
  if (value.progress || value.partial) return;
  callback?.(value);
}};
await import('../src/lib/pine.worker.ts');

// Bars spaced one minute apart, with a three day gap after index 40 so a shift
// done by fixed milliseconds cannot land on the neighbouring bar's timestamp.
// close alternates around open so conditional colors actually vary.
const GAP = 40;
const base = Array.from({length: 120}, (_, i) => {
  const open = 2000 + (i % 7);
  return {
    time: 1700000100 + i * 60 + (i > GAP ? 3 * 86400 : 0),
    open, high: open + 4, low: open - 4,
    close: i % 2 === 0 ? open + 1 : open - 1,
    volume: 10,
  };
});

function run({source, scripts, bars = base, seconds = 60, live}) {
  return new Promise(resolve => {
    callback = resolve;
    self.onmessage({data: {id: ++sequence, source, bars, baseBars: bars, seconds, baseSeconds: seconds,
      calendar: 'utc', scripts, live}});
  });
}
const byName = (result, name) => result.plots.find(p => p.name === name);
const hasWarning = (result, text) => result.warnings.some(w => w.includes(text));

test('bgcolor produces a background plot with per-bar colors and no dropped-style warning', async () => {
  const result = await run({scripts: [{id: 'bg', name: 'BG', source: `//@version=6
indicator("BG", overlay=false)
bgcolor(close > open ? color.new(color.green, 60) : color.new(color.red, 60), title="band")`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  assert.ok(!hasWarning(result, 'ยังไม่แสดงในกราฟ'), result.warnings.join(' | '));
  const plot = byName(result, 'band');
  assert.equal(plot.style, 'background');
  assert.equal(plot.overlay, false, 'a non-overlay script paints its own pane');
  assert.equal(plot.data.length, base.length);
  const colors = new Set(plot.data.map(d => d.color));
  assert.equal(colors.size, 2, 'up and down bars get different colors: ' + [...colors]);
});

test('bgcolor drops the color where the call evaluates to na', async () => {
  const result = await run({scripts: [{id: 'bg', name: 'BG', source: `//@version=6
indicator("BG", overlay=false)
bgcolor(close > open ? color.new(color.green, 60) : na, title="band")`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  const plot = byName(result, 'band');
  const withoutColor = plot.data.filter(d => d.color === undefined);
  assert.ok(withoutColor.length > 0, 'the na branch must produce no color');
  assert.ok(withoutColor.length < plot.data.length, 'the colored branch must still paint');
});

test('barcolor recolours the main chart bars and never opens its own pane', async () => {
  const result = await run({scripts: [{id: 'bc', name: 'BC', source: `//@version=6
indicator("BC")
barcolor(close > open ? color.lime : color.fuchsia, title="bars")`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  assert.ok(!hasWarning(result, 'ยังไม่แสดงในกราฟ'), result.warnings.join(' | '));
  const plot = byName(result, 'bars');
  assert.equal(plot.style, 'barcolor');
  assert.equal(plot.overlay, true, 'barcolor() only colours the main chart bars');
  const colors = new Set(plot.data.map(d => d.color));
  assert.equal(colors.size, 2, 'both branches colour: ' + [...colors]);
});

test('plotbar carries OHLC and skips bars whose OHLC holds na', async () => {
  const result = await run({scripts: [{id: 'pb', name: 'PB', source: `//@version=6
indicator("PB", overlay=false)
plotbar(open, high, low, close, title="bars", color=color.blue)
plotbar(bar_index % 2 == 0 ? open : na, high, low, close, title="half", color=color.red)`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  assert.ok(!hasWarning(result, 'ยังไม่แสดงในกราฟ'), result.warnings.join(' | '));
  const bars = byName(result, 'bars');
  assert.equal(bars.style, 'bar');
  assert.deepEqual(bars.data[0].ohlc, [base[0].open, base[0].high, base[0].low, base[0].close]);
  // The second plotbar has na on odd bars, so only the even ones are drawn.
  const half = byName(result, 'half');
  const drawn = half.data.filter(d => d.ohlc);
  assert.equal(drawn.length, base.length / 2, 'na open must drop that bar');
  assert.ok(drawn.every((d, i) => d.ohlc[0] === base[i * 2].open));
  assert.equal(half.data.length, base.length, 'the na points stay so bars keep their own width');
});

test('plotcandle keeps wick and border colors and its own pane', async () => {
  const result = await run({scripts: [{id: 'pc', name: 'PC', source: `//@version=6
indicator("PC", overlay=false)
plotcandle(open, high, low, close, title="c", color=#00FF00, wickcolor=#FFEB3B, bordercolor=#000000)`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  const plot = byName(result, 'c');
  assert.equal(plot.style, 'candle');
  assert.equal(plot.overlay, false);
  assert.equal(plot.wickColor, '#FFEB3B');
  assert.equal(plot.borderColor, '#000000');
  assert.deepEqual(plot.data[0].ohlc, [base[0].open, base[0].high, base[0].low, base[0].close]);
});

test('force_overlay puts a separate-pane plot on the price pane', async () => {
  const result = await run({scripts: [{id: 'fo', name: 'FO', source: `//@version=6
indicator("FO", overlay=false)
plot(ta.sma(close, 3), title="s", force_overlay=true)`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  assert.equal(byName(result, 's').overlay, true);
});

test('display.status_line stays off the chart while display.pane is drawn', async () => {
  const result = await run({scripts: [{id: 'd', name: 'D', source: `//@version=6
indicator("D", overlay=false)
plot(close, title="pane", display=display.pane)
plot(close, title="status", display=display.status_line)`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  assert.ok(byName(result, 'pane'), 'display.pane is drawn');
  assert.equal(byName(result, 'status'), undefined, 'display.status_line is not drawn on the chart');
});

test('show_last keeps only the last N bars of a plot', async () => {
  const result = await run({scripts: [{id: 'sl', name: 'SL', source: `//@version=6
indicator("SL", overlay=false)
plot(close, title="last", show_last=10)`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  const plot = byName(result, 'last');
  assert.equal(plot.data.length, 10);
  assert.equal(plot.data.at(-1).time, base.at(-1).time);
  assert.equal(plot.data[0].time, base[base.length - 10].time);
});

test('plot offset moves a point onto the neighbouring bar, not a fixed time step', async () => {
  const result = await run({scripts: [{id: 'off', name: 'OFF', source: `//@version=6
indicator("OFF", overlay=false)
plot(close, title="back", offset=-1)
plot(close, title="fwd", offset=3)`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));

  const back = byName(result, 'back');
  // With offset=-1 the value of bar k is drawn on bar k-1, so data[j] carries
  // bar j+1's value on bar j's timestamp.
  assert.equal(back.data.length, base.length - 1, 'the first bar has no bar to shift onto');
  assert.equal(back.data[40].time, base[40].time, 'shift must land on a real bar, not time minus one minute');
  // A fixed millisecond step would land at base[41].time - 60s, short of bar 40.
  assert.notEqual(back.data[40].time, base[41].time - 60, 'a fixed time step cannot cross the gap');
  assert.equal(back.data[41].time - back.data[40].time, base[41].time - base[40].time, 'the gap survives the shift');
  assert.ok(back.data[41].time - back.data[40].time > 2 * 86400, 'the three day gap is still three days');
  // The value stays the source bar's value even though the drawing moved.
  assert.equal(back.data[40].value, base[41].close, 'the value comes from the source bar');

  const fwd = byName(result, 'fwd');
  assert.equal(fwd.data[0].time, base[3].time, 'a forward offset lands on a real bar');
  assert.equal(fwd.data[0].value, base[0].close, 'the value still comes from the source bar');
  assert.equal(fwd.data.length, base.length - 3, 'points past the last bar are dropped, never invented');
  assert.equal(fwd.data.at(-1).time, base.at(-1).time);
});

test('Replay keeps showing no future bar when a forward offset would need one', async () => {
  const bars = base.slice(0, 60);
  const result = await run({bars, scripts: [{id: 'rp', name: 'RP', source: `//@version=6
indicator("RP", overlay=false)
plot(close, title="fwd", offset=5)`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  const plot = byName(result, 'fwd');
  assert.equal(plot.data.length, bars.length - 5);
  assert.ok(plot.data.every(d => d.time <= bars.at(-1).time), 'no drawn point may sit past the last revealed bar');
});

test('a forward offset still draws inside Live', async () => {
  const bars = base.slice(0, 60);
  const result = await run({bars, live: {asOf: bars.at(-1).time + 60, minutes: bars},
    scripts: [{id: 'lv', name: 'LV', source: `//@version=6
indicator("LV", overlay=false)
plot(close, title="fwd", offset=5)`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  const plot = byName(result, 'fwd');
  assert.equal(plot.data.length, bars.length - 5);
});

test('ordinary line, histogram and hline plots keep their previous shape', async () => {
  const result = await run({scripts: [{id: 'ln', name: 'LN', source: `//@version=6
indicator("LN", overlay=false)
plot(close, title="line")
plot(volume, title="hist", style=plot.style_histogram, display=display.pane)
hline(0, "zero")`}]});
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  assert.equal(byName(result, 'line').style, 'style_line');
  assert.equal(byName(result, 'hist').style, 'style_histogram');
  assert.equal(byName(result, 'zero').style, 'hline');
  assert.ok(byName(result, 'line').data.length > 0);
});

test('Pine v4 is refused with the official migration path instead of a silent conversion', () => {
  const source = '//@version=4\nstudy("Old")\nplot(close)';
  const issue = pineVersionError(source);
  assert.ok(issue, 'a v4 script must be reported');
  assert.match(issue, /migration-guides\/to-pine-version-5/);
  assert.match(issue, /v4/);
  assert.match(issue, /indicator\(\)/, 'the guide names study() -> indicator()');
  assert.match(issue, /ไม่แปลงอัตโนมัติ/);
  assert.throws(() => checkPineIndicator(source), /migration-guides\/to-pine-version-5/);
  // v3 is equally unsupported, v5/v6 are not refused.
  assert.ok(pineVersionError('//@version=3\nstudy("Old")'));
  assert.equal(pineVersionError('//@version=5\nindicator("New")\nplot(close)'), null);
  assert.equal(pineVersionError('//@version=6\nindicator("New")\nplot(close)'), null);
});

test('the worker refuses a v4 script in Replay with the same message', async () => {
  const result = await run({scripts: [{id: 'v4', name: 'V4', source: '//@version=4\nstudy("Old")\nplot(close)'}]});
  assert.equal(result.errors.length, 1, result.errors.join(' | '));
  assert.match(result.errors[0], /migration-guides\/to-pine-version-5/);
  assert.equal(result.plots.length, 0, 'nothing may be drawn from a script we cannot run');
});
