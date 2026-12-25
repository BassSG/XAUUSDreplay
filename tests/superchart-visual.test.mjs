import test from 'node:test';
import assert from 'node:assert/strict';
import {resolvePineVisualStyle} from '../src/lib/pine-visual-style.ts';
import {
  computePineLabelLayout,
  fitPineLine,
  pineTextWidth,
  resolvePineLabelCollisions,
} from '../src/lib/pine-label-canvas.ts';

const bounds = {width: 390, height: 600};

test('resolvePineVisualStyle defaults to neon and preserves classic', () => {
  assert.equal(resolvePineVisualStyle(undefined), 'neon');
  assert.equal(resolvePineVisualStyle(null), 'neon');
  assert.equal(resolvePineVisualStyle('unknown'), 'neon');
  assert.equal(resolvePineVisualStyle('neon'), 'neon');
  assert.equal(resolvePineVisualStyle('classic'), 'classic');
});

test('computePineLabelLayout renders neon pill badges and circular B/C markers without moving anchors', () => {
  const fibo = computePineLabelLayout(
    {
      builtinId: 'ebw-focus-fibo',
      text: '1H ↑ 161.8% 3680.50',
      style: 'style_label_left',
      color: '#131c27c7',
      textcolor: '#82B8DD',
      size: 'small',
    },
    220,
    180,
    undefined,
    undefined,
    bounds,
    'neon',
  );
  assert.ok(fibo);
  assert.equal(fibo.visualStyle, 'neon');
  assert.equal(fibo.isCircle, false);
  assert.equal(fibo.bgColor, 'rgba(10, 15, 26, 0.92)');
  assert.equal(fibo.anchorX, 220);
  assert.equal(fibo.anchorY, 180);

  const swingB = computePineLabelLayout(
    {
      builtinId: 'ebw-focus-fibo',
      text: 'B',
      style: 'style_label_down',
      color: '#0f161f',
      textcolor: '#DAB76B',
      size: 'small',
    },
    120,
    240,
    undefined,
    undefined,
    bounds,
    'neon',
  );
  assert.ok(swingB);
  assert.equal(swingB.isCircle, true);
  assert.ok(swingB.width >= swingB.height);
  assert.equal(swingB.anchorX, 120);
  assert.equal(swingB.anchorY, 240);
});

test('computePineLabelLayout preserves classic mode without neon dot padding', () => {
  const neon = computePineLabelLayout(
    {builtinId: 'ebw-focus-fibo', text: 'BSL', style: 'style_label_left', color: '#e76f70', textcolor: '#ffffff', size: 'small'},
    220, 180, undefined, undefined, bounds, 'neon',
  );
  const classic = computePineLabelLayout(
    {builtinId: 'ebw-focus-fibo', text: 'BSL', style: 'style_label_left', color: '#e76f70', textcolor: '#ffffff', size: 'small'},
    220, 180, undefined, undefined, bounds, 'classic',
  );
  assert.ok(neon && classic);
  assert.equal(classic.visualStyle, 'classic');
  assert.equal(classic.bgColor, '#0b121c');
  assert.ok(neon.width > classic.width);
});

test('resolvePineLabelCollisions separates overlapping pills vertically and keeps leader lines', () => {
  const a = computePineLabelLayout(
    {builtinId: 'ebw-focus-fibo', text: '1H ↑ 161.8% 3680.50', style: 'style_label_left', color: '#0f161f', textcolor: '#82B8DD', size: 'small'},
    220, 200, undefined, undefined, bounds, 'neon',
  );
  const b = computePineLabelLayout(
    {builtinId: 'ebw-focus-fibo', text: '15m ↑ 261.8% 3680.10', style: 'style_label_left', color: '#0f161f', textcolor: '#DAB76B', size: 'small'},
    220, 202, undefined, undefined, bounds, 'neon',
  );
  const swing = computePineLabelLayout(
    {builtinId: 'ebw-focus-fibo', text: 'C', style: 'style_label_up', color: '#0f161f', textcolor: '#79BDD5', size: 'small'},
    220, 200, undefined, undefined, bounds, 'neon',
  );
  assert.ok(a && b && swing);
  const placed = resolvePineLabelCollisions([a, b, swing], bounds, 2);
  assert.ok(placed[1].top >= placed[0].top + placed[0].height + 2);
  assert.ok(placed[1].leaderSeg);
  assert.equal(placed[1].leaderSeg[0], b.anchorX);
  assert.equal(placed[1].leaderSeg[1], b.anchorY);
  // B/C circle stays pinned to exact anchor.
  assert.equal(placed[2].top, swing.top);
});

test('PineBox pill width uses pineTextWidth and clamps within visibleStart..visibleEnd', () => {
  const paneWidth = 390;
  const start = -120;
  const end = 440;
  const visibleStart = Math.max(0, start);
  const visibleEnd = Math.min(paneWidth, end);
  const visibleW = Math.max(0, visibleEnd - visibleStart);
  const size = 10;
  const pillPad = 20;
  const maxPillW = Math.max(0, visibleW - 6);
  const label = 'Supply โซนสำคัญ 1H';
  const fitted = fitPineLine(label, Math.max(0, maxPillW - pillPad), size);
  const textW = pineTextWidth([fitted], size);
  const pillW = Math.min(maxPillW, Math.max(28, textW + pillPad));
  const rawLeft = visibleStart + 3;
  const clampedLeft = Math.max(visibleStart + 3, Math.min(visibleEnd - pillW - 3, rawLeft));
  const rawRight = visibleEnd - pillW - 3;
  const clampedRight = Math.max(visibleStart + 3, Math.min(visibleEnd - pillW - 3, rawRight));

  assert.equal(visibleStart, 0);
  assert.equal(visibleEnd, paneWidth);
  assert.ok(pillW >= textW + pillPad);
  assert.ok(clampedLeft >= 0 && clampedLeft + pillW <= paneWidth);
  assert.ok(clampedRight >= 0 && clampedRight + pillW <= paneWidth);
});
