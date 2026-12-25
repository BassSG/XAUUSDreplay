import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computePineLabelLayout,
  fitPineLine,
  labelPriority,
  resolveRightLaneLabels,
  resolveZoneLabelCollisions,
} from '../src/lib/pine-label-canvas.ts';

test('resolveRightLaneLabels culls off-screen labels and never clamps them to edges', () => {
  const paneHeight = 400;
  const items = [
    {id: 'above', anchorY: -120, height: 18, priority: 100},
    {id: 'below', anchorY: 520, height: 18, priority: 100},
    {id: 'inside', anchorY: 200, height: 18, priority: 60},
  ];
  const res = resolveRightLaneLabels(items, paneHeight, {gap: 3, maxNudge: 36, edgePad: 4});
  assert.equal(res.get('above')?.visible, false);
  assert.equal(res.get('below')?.visible, false);
  assert.equal(res.get('inside')?.visible, true);
  assert.equal(res.get('inside')?.center, 200);
});

test('resolveRightLaneLabels separates close EBW Fibo, BSL/SSL, and TAPro tags without overlap', () => {
  const items = [
    {id: 'cluster', anchorY: 100, height: 18, priority: labelPriority({text: '★ 15m 200% + 1H 161.8% 3670.00'})},
    {id: 'fibo', anchorY: 104, height: 18, priority: labelPriority({text: '1H ↑ 200% 3674.72', builtinId: 'ebw-focus-fibo'})},
    {id: 'tapro', anchorY: 106, height: 18, priority: labelPriority({text: 'LIVE', indicatorId: 'webhook-tapro'})},
    {id: 'bsl', anchorY: 108, height: 18, priority: labelPriority({text: 'BSL'})},
  ];
  const res = resolveRightLaneLabels(items, 400, {gap: 3, maxNudge: 36, edgePad: 4});
  const visible = items
    .map(item => ({item, placement: res.get(item.id)}))
    .filter(x => x.placement?.visible);
  assert.ok(visible.length >= 3, 'most labels fit within maxNudge');
  for (let i = 0; i < visible.length; i++) {
    for (let j = i + 1; j < visible.length; j++) {
      const a = visible[i];
      const b = visible[j];
      const dist = Math.abs(a.placement.center - b.placement.center);
      assert.ok(
        dist >= (a.item.height + b.item.height) / 2 + 2.5,
        `${a.item.id} and ${b.item.id} overlap (${dist}px)`,
      );
    }
  }
  const cluster = res.get('cluster');
  assert.equal(cluster?.center, 100, 'highest-priority cluster stays at anchorY');
  const nudged = visible.filter(x => x.placement?.nudged);
  assert.ok(nudged.length > 0, 'lower-priority labels are nudged away');
  for (const x of nudged) {
    const layout = computePineLabelLayout(
      {text: x.item.id, style: 'style_label_left', size: 'tiny', color: '#0b121c', textcolor: '#e2e8f0'},
      300,
      x.placement.center,
      x.item.anchorY,
    );
    assert.ok(layout?.leaderSeg, `nudged label ${x.item.id} must have a leaderSeg back to anchorY`);
  }
});

test('resolveRightLaneLabels hides excess lower-priority labels when packed beyond maxNudge', () => {
  const items = Array.from({length: 12}, (_, i) => ({
    id: `lbl-${i}`,
    anchorY: 200,
    height: 18,
    priority: 100 - i,
  }));
  const res = resolveRightLaneLabels(items, 400, {gap: 3, maxNudge: 36, edgePad: 4});
  const visible = [...res.values()].filter(v => v.visible);
  const hidden = [...res.values()].filter(v => !v.visible);
  assert.ok(visible.length > 0);
  assert.ok(hidden.length > 0, 'excess labels beyond maxNudge must be hidden instead of overlapping');
  assert.equal(res.get('lbl-0')?.visible, true, 'highest-priority label stays visible');
});

test('resolveZoneLabelCollisions hides thin/narrow boxes and keeps highest-priority text', () => {
  const kept = resolveZoneLabelCollisions(
    [
      {id: 'thin', left: 0, right: 120, top: 10, bottom: 20, boxHeight: 10, visibleWidth: 120, priority: 200},
      {id: 'narrow', left: 0, right: 20, top: 50, bottom: 80, boxHeight: 30, visibleWidth: 20, priority: 200},
      {id: 'low', left: 50, right: 200, top: 100, bottom: 120, boxHeight: 20, visibleWidth: 150, priority: 40},
      {id: 'high', left: 60, right: 210, top: 102, bottom: 122, boxHeight: 20, visibleWidth: 150, priority: 180},
      {id: 'separate', left: 50, right: 200, top: 160, bottom: 180, boxHeight: 20, visibleWidth: 150, priority: 30},
    ],
    {minHeight: 13, minWidth: 28, margin: 2},
  );
  assert.equal(kept.has('thin'), false, 'boxHeight < 13px hides text');
  assert.equal(kept.has('narrow'), false, 'visibleWidth < 28px hides text');
  assert.equal(kept.has('high'), true, 'higher-priority colliding label is kept');
  assert.equal(kept.has('low'), false, 'lower-priority colliding label is hidden');
  assert.equal(kept.has('separate'), true, 'non-colliding valid label is kept');
});

test('fitPineLine never returns a bare ellipsis', () => {
  const out = fitPineLine('★ 15m+30m · D · Fresh', 8, 11);
  assert.notEqual(out, '…');
  assert.equal(out, '');
});

test('computePineBoxText clamps align_left caption to visibleLeft when box starts off-screen left on Desktop', () => {
  const src = fs.readFileSync(new URL('../src/components/pine-annotations.tsx', import.meta.url), 'utf8');
  assert.match(src, /const visibleLeft = Math\.max\(0, x\);/);
  assert.match(src, /const captionLeft = visibleLeft;/);
  assert.doesNotMatch(src, /const captionLeft = compact \? visibleLeft : x;/);
  assert.match(src, /const tx = align === 'right' \? captionRight - 3 : align === 'left' \? captionLeft \+ 3/);
});
