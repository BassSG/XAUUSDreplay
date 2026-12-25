import assert from 'node:assert/strict';
import test from 'node:test';
import {computePineLabelLayout, drawPineLabelsCanvas, isEbwFiboDrawing} from '../src/lib/pine-label-canvas.ts';

// Minimal DOM stub for canvas text measurement inside Node.
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        font: '',
        measureText: text => ({width: String(text).length * 6}),
      }),
    }),
  };
}

test('isEbwFiboDrawing detects builtinId and legacy cached EBW Fibo labels without touching All Indy or TAPro', () => {
  assert.equal(isEbwFiboDrawing({kind: 'label', builtinId: 'ebw-focus-fibo', text: '15m ↑ 261.8% 3665.70'}), true);
  assert.equal(isEbwFiboDrawing({kind: 'label', indicatorName: 'EBW Fibo · Focus', text: 'B'}), true);
  assert.equal(isEbwFiboDrawing({kind: 'label', color: '#131C27C7', text: '15m ↑ 350%  3685.59'}), true);
  assert.equal(isEbwFiboDrawing({kind: 'label', color: '#131C27', text: 'B'}), true);
  assert.equal(isEbwFiboDrawing({kind: 'label', color: '#131C27', text: 'D · รอ Break ↓'}), true);
  // Must NOT touch All Indy or TAPro.
  assert.equal(isEbwFiboDrawing({kind: 'label', builtinId: 'ebw-focus-all-indy', color: '#131C27', text: 'B'}), false);
  assert.equal(isEbwFiboDrawing({kind: 'label', indicatorId: 'webhook-tapro', color: '#131C27', text: 'B'}), false);
  assert.equal(isEbwFiboDrawing({kind: 'label', color: '#E76F7033', text: 'BSL'}), false);
});

test('computePineLabelLayout forces solid dark fill, opaque bold text, and lifted gray for EBW Fibo', () => {
  const layout = computePineLabelLayout({
    kind: 'label',
    builtinId: 'ebw-focus-fibo',
    text: '1H ↑ 200%  3674.72',
    color: '#131C27C7',
    textcolor: '#82B8DD87',
    style: 'style_label_left',
  }, 200, 120);
  assert.ok(layout);
  assert.equal(layout.isFibo, true);
  assert.equal(layout.bgColor, '#0b121c');
  assert.equal(layout.textColor, 'rgb(130,184,221)');
  assert.equal(layout.fontWeight, 600);
  assert.ok(layout.pointerPts);

  const gray = computePineLabelLayout({
    kind: 'label',
    color: '#131C27',
    textcolor: '#9EABC0',
    text: '5m ↓ 161.8%  3620.08',
    style: 'style_label_left',
  }, 200, 120);
  assert.ok(gray);
  assert.equal(gray.isFibo, true);
  assert.equal(gray.bgColor, '#0b121c');
  assert.equal(gray.textColor, '#e2e8f0');
});

test('drawPineLabelsCanvas rasterizes EBW Fibo rect, pointer, border stroke and text at DPR', () => {
  const ops = [];
  const ctx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 0, globalAlpha: 1, textAlign: '', textBaseline: '',
    setTransform: (...args) => ops.push(['transform', ...args]),
    clearRect: (...args) => ops.push(['clear', ...args]),
    save: () => {},
    restore: () => {},
    beginPath: () => ops.push(['beginPath']),
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    closePath: () => {},
    fill: () => ops.push(['fill', ctx.fillStyle]),
    stroke: () => ops.push(['stroke', ctx.strokeStyle, ctx.lineWidth]),
    fillText: text => ops.push(['text', text, ctx.fillStyle, ctx.font]),
  };
  const canvas = {width: 0, height: 0, getContext: () => ctx};
  const layout = computePineLabelLayout({
    kind: 'label',
    builtinId: 'ebw-focus-fibo',
    text: '15m ↑ 350%  3685.59',
    color: '#131C27C7',
    textcolor: '#DAB76B87',
    style: 'style_label_left',
  }, 150, 80);
  drawPineLabelsCanvas(canvas, [layout], 390, 400, 2);
  assert.equal(canvas.width, 780);
  assert.equal(canvas.height, 800);
  assert.ok(ops.some(op => op[0] === 'transform' && op[1] === 2 && op[4] === 2));
  assert.ok(ops.some(op => op[0] === 'fill' && op[1] === '#0b121c'));
  assert.ok(ops.some(op => op[0] === 'stroke' && op[1] === 'rgb(218,183,107)'));
  assert.ok(ops.some(op => op[0] === 'text' && op[1] === '15m ↑ 350%  3685.59' && op[2] === 'rgb(218,183,107)' && op[3].startsWith('600 ')));
});
