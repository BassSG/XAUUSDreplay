import test from 'node:test';
import assert from 'node:assert/strict';
import {recordDisplayedFrame, selectPineFallback} from '../src/lib/pine-fallback.ts';

const script = (id = 'a', signature = 'sig') => ({id, name: id.toUpperCase(), signature});
const study = (id = 'a', error = '') => ({id, name: id.toUpperCase(), inputs: [], error, bridge: false, ms: 1});
const plot = (id, time, value) => ({name: 'p', style: 'style_line', overlay: false, color: '#fff', width: 1,
  indicatorId: id, data: [{time, value}]});
const strategy = (id, time, profit) => ({indicatorId: id, indicatorName: id, title: id, initialCapital: 1000,
  equity: 1000, netprofit: profit, grossprofit: profit, grossloss: 0, openprofit: 0, closedTrades: 1, openTrades: 0,
  winTrades: 1, lossTrades: 0, maxDrawdown: 0,
  trades: [{entryTime: time, exitTime: time + 1, size: 1, entryPrice: 1, exitPrice: 2, profit, status: 'closed'}]});
const alert = (id, time, message = 'UP') => ({indicatorId: id, indicatorName: id, type: 'alert', id: 'x', message, time, barIndex: 1});
const frame = (key, {plots = [], studies = [], strategies = [], alerts = [], errors = []} = {}) => ({
  key, plots, fills: [], shapes: [], drawings: [], tables: [], studies, strategies, alerts, errors, warnings: [],
});
const displayed = (value, asOf, scripts = [script()], scope = 'scope') => ({
  frame: value, visualScope: scope, asOf, scripts, displayed: true,
});

test('only a displayed frame enters the fallback history', () => {
  const prior = displayed(frame('prior', {studies: [study()]}), 90);
  const prefetch = {...displayed(frame('prefetch', {studies: [study()]}), 100), displayed: false};
  assert.deepEqual(recordDisplayedFrame([], prefetch), []);
  assert.deepEqual(recordDisplayedFrame([], prior).map(entry => entry.frame.key), ['prior']);
});

test('same-asOf revisions keep the latest displayed frame', () => {
  const current = frame('current', {studies: [study('a', 'boom')], errors: ['A: boom']});
  const first = displayed(frame('first', {studies: [study()], plots: [plot('a', 90, 1)]}), 100);
  const second = displayed(frame('second', {studies: [study()], plots: [plot('a', 90, 2)]}), 100);
  const result = selectPineFallback(current, [script()], 'scope', 100, [first, second]);
  assert.equal(result.frame.plots[0].data.at(-1).value, 2);
});

test('a prepared prefetch frame is never used as fallback', () => {
  const current = frame('current', {studies: [study('a', 'boom')], errors: ['A: boom']});
  const prefetch = displayed(frame('prefetch', {studies: [study()], plots: [plot('a', 200, 99)]}), 200);
  const result = selectPineFallback(current, [script()], 'scope', 100, [{...prefetch, displayed: false}]);
  assert.deepEqual(result.frame.plots, []);
  assert.deepEqual(result.stale, []);
  assert.deepEqual(result.used, {});
});

test('a displayed result at or before the cursor is reused and marked stale', () => {
  const current = frame('current', {studies: [study('a', 'boom')], errors: ['A: boom']});
  const prior = displayed(frame('prior', {studies: [study()], plots: [plot('a', 90, 10)]}), 100);
  const result = selectPineFallback(current, [script()], 'scope', 100, [prior]);
  assert.equal(result.frame.plots.length, 1);
  assert.equal(result.frame.plots[0].data.at(-1).value, 10);
  assert.deepEqual(result.stale, ['A']);
  assert.deepEqual(result.used, {a: 'prior'});
  assert.equal(result.frame.studies[0].stale, true);
});

test('future frames and older cursors are not eligible', () => {
  const current = frame('current', {studies: [study('a', 'boom')], errors: ['A: boom']});
  const future = displayed(frame('future', {studies: [study()], plots: [plot('a', 200, 99)]}), 200);
  assert.deepEqual(selectPineFallback(current, [script()], 'scope', 100, [future]).frame.plots, []);
  const earlier = displayed(frame('earlier', {studies: [study()], plots: [plot('a', 90, 10)]}), 100);
  assert.deepEqual(selectPineFallback(current, [script()], 'scope', 50, [earlier]).frame.plots, []);
});

test('scope, script identity and disabled scripts isolate fallback', () => {
  const current = frame('current', {studies: [study('a', 'boom')], errors: ['A: boom']});
  const prior = displayed(frame('prior', {studies: [study()], plots: [plot('a', 90, 10)]}), 100);
  assert.deepEqual(selectPineFallback(current, [script()], 'other-scope', 100, [prior]).frame.plots, []);
  assert.deepEqual(selectPineFallback(current, [script('b')], 'scope', 100, [prior]).frame.plots, []);
  assert.deepEqual(selectPineFallback(current, [], 'scope', 100, [prior]).frame.plots, []);
});

test('a source edit keeps the last displayed result of the same script', () => {
  const current = frame('current', {studies: [study('a', 'compile error')], errors: ['A: compile error']});
  const prior = displayed(frame('prior', {studies: [study()], plots: [plot('a', 90, 10)]}), 100, [script('a', 'old-source')]);
  const result = selectPineFallback(current, [script('a', 'new-broken-source')], 'scope', 100, [prior]);
  assert.deepEqual(result.frame.plots.map(p => p.data.at(-1).value), [10]);
  assert.deepEqual(result.stale, ['A']);
  assert.deepEqual(result.used, {a: 'prior'});
});

test('fallback keeps the old study inputs while exposing the new error', () => {
  const inputs = [{id: 'length', title: 'Length', type: 'int', defval: 14}];
  const current = frame('current', {studies: [study('a', 'compile error')], errors: ['A: compile error']});
  const prior = displayed(frame('prior', {studies: [{...study(), inputs}]}), 100);
  const result = selectPineFallback(current, [script()], 'scope', 100, [prior]);
  assert.equal(result.frame.studies[0].error, 'compile error');
  assert.deepEqual(result.frame.studies[0].inputs, inputs);
  assert.equal(result.frame.studies[0].stale, true);
});

test('one broken script falls back without hiding another script', () => {
  const current = frame('current', {
    studies: [study('a'), study('b', 'boom')],
    plots: [plot('a', 100, 2)],
    errors: ['B: boom'],
  });
  const prior = displayed(frame('prior', {
    studies: [study('a'), study('b')],
    plots: [plot('a', 90, 1), plot('b', 90, 7)],
  }), 90, [script('a'), script('b')]);
  const result = selectPineFallback(current, [script('a'), script('b')], 'scope', 100, [prior]);
  assert.deepEqual(result.frame.plots.map(p => [p.indicatorId, p.data.at(-1).value]), [['a', 2], ['b', 7]]);
  assert.deepEqual(result.stale, ['B']);
  assert.deepEqual(result.used, {b: 'prior'});
  assert.equal(result.frame.studies.find(s => s.id === 'a').stale, undefined);
  assert.equal(result.frame.studies.find(s => s.id === 'b').stale, true);
});

test('plots, alerts and strategy trades are clipped to the current cursor', () => {
  const current = frame('current', {studies: [study('a', 'boom')], errors: ['A: boom']});
  const prior = displayed(frame('prior', {
    studies: [study()],
    plots: [plot('a', 90, 10), plot('a', 110, 99)],
    alerts: [alert('a', 90), alert('a', 110)],
    strategies: [strategy('a', 90, 5), strategy('a', 110, 50)],
  }), 100);
  const result = selectPineFallback(current, [script()], 'scope', 100, [prior]);
  assert.deepEqual(result.frame.plots.flatMap(p => p.data.map(d => d.value)), [10]);
  assert.deepEqual(result.frame.alerts.map(a => a.time), [90]);
  assert.deepEqual(result.frame.strategies.flatMap(s => s.trades.map(t => t.entryTime)), [90]);
  assert.deepEqual(result.used, {a: 'prior'});
});

test('current good scripts keep their current values while a disabled script is removed', () => {
  const current = frame('current', {studies: [study('a')], plots: [plot('a', 100, 2), plot('b', 100, 9)]});
  const result = selectPineFallback(current, [script('a')], 'scope', 100, []);
  assert.deepEqual(result.frame.plots.map(p => [p.indicatorId, p.data.at(-1).value]), [['a', 2]]);
  assert.deepEqual(result.frame.studies.map(s => s.id), ['a']);
});
