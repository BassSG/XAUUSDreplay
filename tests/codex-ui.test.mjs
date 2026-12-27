import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {enterCodexPairState, visibleCodexAnswer} from '../src/lib/use-codex-opinion.ts';
import {ignoreClickEvent} from '../src/lib/codex-pairing-ui.ts';

const previous = {viewId: 4, key: 'plan-4', seq: 7, phase: 'done', answer: {value: {headline: 'คำตอบเก่า'}, requestId: 'XAU-OLD1234'},
  requestId: 'XAU-OLD1234', showRules: true};

test('opening pairing clears the old answer, request ID, and rules state', () => {
  const paired = enterCodexPairState(previous, 'ล้างสิทธิ์บนเครื่องนี้แล้ว แต่ยังติดต่อ VPS ไม่ได้ จึงยังยืนยันการเพิกถอนฝั่ง VPS');
  assert.equal(paired.phase, 'pair');
  assert.equal(paired.answer, undefined);
  assert.equal(paired.requestId, undefined);
  assert.equal(paired.showRules, false);
  assert.match(paired.error, /ยังยืนยันการเพิกถอนฝั่ง VPS/);
});

test('answers are visible only in the completed phase', () => {
  assert.equal(visibleCodexAnswer(previous), previous.answer);
  assert.equal(visibleCodexAnswer(enterCodexPairState(previous, 'revoked')), undefined);
  assert.equal(visibleCodexAnswer({...previous, phase: 'failed'}), undefined);
});

test('failed-state pairing button ignores click events for gold and zone cards', async () => {
  const component = await readFile(new URL('../src/components/magic-codex.tsx', import.meta.url), 'utf8');
  const goldLayer = await readFile(new URL('../src/components/magic-edge-layer.tsx', import.meta.url), 'utf8');
  const zoneLayer = await readFile(new URL('../src/components/magic-layer.tsx', import.meta.url), 'utf8');
  assert.match(component, /onClick=\{ignoreClickEvent\(onPairMode\)\}/);
  assert.match(goldLayer, /onPairMode=\{codex\.openPair\}/);
  assert.match(zoneLayer, /onPairMode=\{plan\.openPair\}/);

  const clickFromNetworkFailure = {type: 'click', target: {}};
  let gold = {viewId: 1, key: 'gold', seq: 1, phase: 'failed', error: 'เครือข่ายขาด', requestId: 'XAU-OLD1234', showRules: false};
  let goldNote = 'unset';
  const goldButton = ignoreClickEvent(note => { goldNote = note ?? ''; gold = enterCodexPairState(gold, note); });
  goldButton(clickFromNetworkFailure);
  assert.equal(gold.phase, 'pair');
  assert.equal(gold.error, undefined);
  assert.equal(gold.requestId, undefined);
  assert.equal(goldNote, '');

  let zone = {codex: 'failed', error: 'เครือข่ายขาด', requestId: 'XAU-OLD5678'};
  let zoneNote = 'unset';
  const zoneButton = ignoreClickEvent(note => {
    zoneNote = note ?? '';
    zone = {...zone, codex: 'pair', error: note, requestId: undefined};
  });
  zoneButton(clickFromNetworkFailure);
  assert.deepEqual(zone, {codex: 'pair', error: undefined, requestId: undefined});
  assert.equal(zoneNote, '');
});
