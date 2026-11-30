import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultDraftLevels, draftLevelsValid, repairDraftLevels} from '../src/lib/replay-draft.ts';

test('valid long and short drafts are left alone', () => {
  assert.equal(draftLevelsValid('long', 4152.69, 4147.69, 4167.69), true);
  assert.equal(draftLevelsValid('short', 4152.69, 4157.69, 4137.69), true);
  assert.equal(repairDraftLevels('long', 4152.69, 4147.69, 4167.69, 4152.69), null);
  assert.equal(repairDraftLevels('short', 4152.69, 4157.69, 4137.69, 4152.69), null);
});

test('a long draft left above the price after a Replay jump is repaired', () => {
  assert.equal(draftLevelsValid('long', 4152.69, 4169.29, 4189.29), false);
  assert.deepEqual(repairDraftLevels('long', 4152.69, 4169.29, 4189.29, 4152.69), {sl: 4147.69, tp: 4167.69});
});

test('a short draft left below the price after a Replay jump is repaired', () => {
  assert.equal(draftLevelsValid('short', 4152.69, 4140, 4120), false);
  assert.deepEqual(repairDraftLevels('short', 4152.69, 4140, 4120, 4152.69), {sl: 4157.69, tp: 4137.69});
});

test('empty or non-finite drafts fall back to valid defaults without NaN', () => {
  assert.deepEqual(repairDraftLevels('long', 4152.69, 0, 0, 4152.69), {sl: 4147.69, tp: 4167.69});
  assert.deepEqual(repairDraftLevels('long', 4152.69, NaN, NaN, 4152.69), {sl: 4147.69, tp: 4167.69});
  for (const side of ['long', 'short']) {
    const levels = defaultDraftLevels(side, 4152.69);
    assert.equal(draftLevelsValid(side, 4152.69, levels.sl, levels.tp), true);
    assert.equal(JSON.stringify(levels).includes('NaN'), false);
  }
});
