import assert from 'node:assert/strict';
import {test} from 'node:test';
import {selectAnalysisRules, selectRuleRefs} from '../server/analysis-rules.ts';

const bar = (time, open, high, low, close) => ({time, open, high, low, close});
const chartOf = (bars, drawings = []) => ({
  mode: 'live', timeframeSeconds: 300, asOf: bars.at(-1).time + 300,
  bars, indicators: drawings.length ? [{name: 'All Indy', drawings}] : [],
});
const zone = (label, low, high) => ({kind: 'box', low, high, label});

test('rules pick the zone test and pullback rules when price sits in a demand zone', () => {
  const bars = [100, 101, 102, 103, 104].map((value, index) =>
    bar(1000 + index * 300, value - 1, value + 0.5, value - 1.5, value));
  const selection = selectAnalysisRules(chartOf(bars, [zone('1m · D', 103.5, 104.5)]));
  const ids = selection.rules.map(rule => rule.id);
  assert.ok(ids.includes('SND-POI'));
  assert.ok(ids.includes('PULLBACK-IMPULSE'));
  assert.ok(ids.includes('RRR-MIN'));
  assert.deepEqual(selection.conflicts, []);
  assert.ok(selection.evidence.some(text => text.includes('ราคาปิดในโซน demand')));
});

test('rules flag a supply zone that conflicts with an uptrend', () => {
  const bars = [100, 101, 102, 103, 104, 105].map((value, index) =>
    bar(1000 + index * 300, value, value + 1, value - 1, value + 0.5));
  const selection = selectAnalysisRules(chartOf(bars, [zone('1m · S', 103.9, 104.6)]));
  assert.ok(selection.rules.some(rule => rule.id === 'SND-BREAK'));
  assert.equal(selection.conflicts.length, 1);
  assert.ok(selection.conflicts.some(text => text.includes('ขัดกับแนวโน้ม')));
});

test('rules do not claim a zone break when the previous close was already outside', () => {
  const closed = [100, 101, 110, 111].map((value, index) =>
    bar(1000 + index * 300, value, value + 0.5, value - 1, value));
  const selection = selectAnalysisRules(chartOf(closed, [zone('1m · S', 103.9, 104.6)]));
  assert.ok(!selection.rules.some(rule => rule.id === 'SND-BREAK'));
  assert.ok(!selection.evidence.some(text => text.includes('ปิดข้ามขอบโซน')));
});

test('rules do not claim a zone break from a single close', () => {
  const selection = selectAnalysisRules(chartOf([bar(1000, 110, 110.5, 109, 110)], [zone('1m · S', 103.9, 104.6)]));
  assert.ok(!selection.rules.some(rule => rule.id === 'SND-BREAK'));
});

test('rules do not call adjacent equal highs a double top', () => {
  const highs = [10, 12, 12, 9, 10, 11];
  const bars = highs.map((high, index) => bar(1000 + index * 300, high - 1, high, high - 2, high - 1));
  const selection = selectAnalysisRules(chartOf(bars));
  assert.ok(!selection.rules.some(rule => rule.id === 'REV-NECK'));
  assert.ok(!selection.evidence.some(text => text.includes('double-top')));
});

test('rules report missing evidence instead of inventing a setup', () => {
  const selection = selectAnalysisRules(chartOf([bar(1000, 1, 1.1, 0.9, 1)]));
  assert.deepEqual(selection.rules.map(rule => rule.id), ['RRR-MIN', 'NO-WAVE-COUNT']);
  assert.ok(selection.missing.some(text => text.includes('ไม่พบโซน')));
});

test('rules ignore bars at or after asOf so Replay cannot see the future', () => {
  const past = [100, 101, 102, 103].map((value, index) =>
    bar(1000 + index * 300, value, value + 1, value - 1, value));
  const chart = chartOf(past.concat([bar(11200, 100, 200, 99, 199)]), [zone('1m · S', 110, 120)]);
  chart.asOf = 11200;
  const selection = selectAnalysisRules(chart);
  assert.ok(!selection.rules.some(rule => rule.id === 'SND-BREAK'));
  assert.ok(!selection.evidence.some(text => text.includes('199')));
});

test('rule references are limited to the rules sent in the request', () => {
  const sent = ['SND-POI', 'RRR-MIN'];
  assert.deepEqual(selectRuleRefs(sent, ['SND-POI', 'MADE-UP', 'RRR-MIN']), ['SND-POI', 'RRR-MIN']);
  assert.deepEqual(selectRuleRefs(sent, undefined), []);
});
