import assert from 'node:assert/strict';
import http from 'node:http';
import {test} from 'node:test';
import {analyzeChart, analysisPrompt} from '../server/chart-analysis.ts';
import {handleChartAnalysis} from '../server/chart-analysis-worker.ts';
import {replayAnalysisContext} from '../src/lib/chart-analysis-context.ts';
import {captureChartAnalysis, analysisSteps, analysisPathText, chartAnalysisSchema, analysisPlanSchema, withChartAnalysisContext, CHART_ANALYSIS_TIMEOUTS, resolveChartAnalysisMarks, resolveChartAnalysisPath, resolveAnalysisPath, resolveConditionalPath, reviewAnalysisPlan} from '../src/lib/chart-analysis.ts';
import {buildMiniDiagram, analysisPathPresentation, placeMiniDiagram, buildAnalysisGuidance, estimateTextWidth, fitGuidanceText, splitGuidanceText} from '../src/lib/chart-analysis-diagram.ts';

const chart = {
  mode: 'replay', timeframeSeconds: 900, asOf: 1743412500,
  bars: [{time: 1743411600, open: 3050, high: 3056, low: 3048, close: 3054}],
  indicators: [{name: 'All Indy', drawings: [{kind: 'box', low: 3048, high: 3050}]}],
};
const pathChart = {
  mode: 'replay', timeframeSeconds: 900, asOf: 1743412500,
  bars: [
    {time: 1743411600, open: 104, high: 108, low: 99, close: 105},
    {time: 1743411900, open: 103, high: 106, low: 100, close: 102},
    {time: 1743412200, open: 102, high: 103, low: 101, close: 102},
    {time: 1743412440, open: 102, high: 104, low: 101, close: 102.5},
  ],
  indicators: [{name: 'All Indy', drawings: [
    {kind: 'box', low: 104.5, high: 105, label: '15m · D · A'},
    {kind: 'box', low: 100.5, high: 100.8, label: '15m · S · B'},
    {kind: 'box', low: 103.5, high: 104.2, label: '15m · D · B'},
    {kind: 'label', price: 103.8, label: 'retest long'},
    {kind: 'box', low: 100.8, high: 101.4, label: '15m · S · A'},
    {kind: 'label', price: 101.3, label: 'retest short'},
  ]}],
};
// Real Eightcap H1 OHLC around 2026-12-02 09:49 Thailand. Only the last
// settled bar is evidence; the 09:00 bar is still forming and intentionally
// absent. The 3,597.09–3,610.54 box is reconstructed from the screenshot's
// range because the original All Indy drawing is not available.
const screenshotAsOf = Date.parse('2026-12-02T09:49:00+07:00') / 1000;
const screenshotBars = [
  {time: 1796090400, open: 3590.82, high: 3624.88, low: 3587.52, close: 3615.32},
  {time: 1796094000, open: 3615.25, high: 3640.94, low: 3611.92, close: 3640.54},
  {time: 1796097600, open: 3640.42, high: 3643.06, low: 3629.02, close: 3641.92},
  {time: 1796101200, open: 3641.93, high: 3642.75, low: 3626.84, close: 3633.03},
  {time: 1796104800, open: 3633.21, high: 3646.61, low: 3623.71, close: 3646.09},
  {time: 1796108400, open: 3646.11, high: 3650.67, low: 3636.72, close: 3650.27},
  {time: 1796112000, open: 3650.18, high: 3654.26, low: 3640.7, close: 3648.55},
  {time: 1796115600, open: 3648.23, high: 3658.62, low: 3645.91, close: 3646.37},
  {time: 1796119200, open: 3646.09, high: 3656.62, low: 3645.32, close: 3653.18},
  {time: 1796122800, open: 3653.19, high: 3670.09, low: 3651.85, close: 3659.28},
  {time: 1796126400, open: 3659.3, high: 3677.33, low: 3655.44, close: 3663.2},
  {time: 1796130000, open: 3663.28, high: 3669.43, low: 3642.83, close: 3643.92},
  {time: 1796133600, open: 3643.79, high: 3653.95, low: 3626.98, close: 3651.62},
  {time: 1796137200, open: 3651.89, high: 3652.19, low: 3604.79, close: 3605.15},
  {time: 1796140800, open: 3605.16, high: 3612.31, low: 3597.21, close: 3610.57},
  {time: 1796144400, open: 3610.49, high: 3613.57, low: 3597.09, close: 3597.15},
  {time: 1796148000, open: 3597.16, high: 3610.56, low: 3595.87, close: 3608.36},
  {time: 1796151600, open: 3608.52, high: 3617.77, low: 3608.13, close: 3616.94},
  {time: 1796155200, open: 3616.92, high: 3620.11, low: 3608.95, close: 3610.01},
  {time: 1796158800, open: 3609.98, high: 3612.66, low: 3603.99, close: 3606.42},
  {time: 1796166000, open: 3607.68, high: 3610.54, low: 3594.2, close: 3595.1},
  {time: 1796169600, open: 3595.3, high: 3603.47, low: 3583.24, close: 3587.16},
  {time: 1796173200, open: 3587.22, high: 3592.74, low: 3576.22, close: 3582.83},
];
const screenshotChart = {
  mode: 'live', timeframeSeconds: 3600, asOf: screenshotAsOf,
  bars: screenshotBars,
  indicators: [{name: 'All Indy', drawings: [
    {kind: 'box', low: 3597.09, high: 3610.54, label: 'swing zone'},
  ]}],
};
const usageURL = 'https://opencode.ai/inference/go/v1/usage';
const eligible = () => Response.json({usage: {
  rolling: {status: 'ok'}, weekly: {status: 'ok'}, monthly: {status: 'ok'},
}});
const result = () => Response.json({choices: [{message: {content: JSON.stringify({
  bias: 'wait', reason: 'All Indy แสดงโซน 3048–3050', watch: '3048–3050',
  confirmation: 'รอ M15 ปิด', invalidation: 'หลุดโซน 3048',
})}}]});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const delayedResult = ms => async (_url, init) => {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    init.signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(init.signal.reason);
    }, {once: true});
  });
  return result();
};
const listen = server => new Promise(resolve =>
  server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const closeServer = server => new Promise(resolve => {
  server.closeAllConnections?.();
  server.close(() => resolve());
});
const localSend = port => (_url, init) => fetch(`http://127.0.0.1:${port}/`, init);
const upstreamBody = JSON.stringify({choices: [{message: {content: JSON.stringify({
  bias: 'wait', reason: 'fixture', watch: '3048–3050', confirmation: 'รอ M15 ปิด',
  invalidation: 'หลุดโซน 3048', markerRefs: {},
})}}]});

test('Go gets a 45s budget, the browser waits longer, and slow success reports header/body timing', async () => {
  assert.equal(CHART_ANALYSIS_TIMEOUTS.goMs, 45000);
  assert.equal(CHART_ANALYSIS_TIMEOUTS.freeMs, 16000);
  assert.ok(CHART_ANALYSIS_TIMEOUTS.clientMs > CHART_ANALYSIS_TIMEOUTS.goMs + 10000);

  await assert.rejects(analyzeChart(chart, 'test-key', 'go', delayedResult(30), {timeoutMs: 15}),
    /ใช้เวลานานเกินไป/);

  const timings = [];
  const answer = await analyzeChart(chart, 'test-key', 'go', delayedResult(30),
    {timeoutMs: 80, onTiming: timing => timings.push(timing)});
  assert.equal(answer.provider, 'go');
  assert.equal(timings.length, 1);
  assert.equal(timings[0].provider, 'go');
  assert.equal(timings[0].status, 200);
  assert.equal(timings[0].phase, 'done');
  assert.equal(timings[0].failure, 'none');
  assert.ok(timings[0].headersMs >= 20, 'headers phase is measured');
  assert.ok(timings[0].bodyMs >= 0);
  assert.ok(timings[0].totalMs >= timings[0].headersMs);
  assert.ok(timings[0].requestBytes > 0);
  assert.ok(timings[0].responseBytes > 0);
});

test('a terminal Go headers timeout keeps the retry message and reports null timings', async () => {
  const timings = [];
  const started = Date.now();
  await assert.rejects(analyzeChart(chart, 'test-key', 'go', delayedResult(40),
    {timeoutMs: 15, onTiming: timing => timings.push(timing)}), /OpenCode Go ใช้เวลานานเกินไป/);
  assert.ok(Date.now() - started < 1000, 'the test timeout is not the production 45s wait');
  assert.equal(timings.length, 1);
  assert.equal(timings[0].status, null);
  assert.equal(timings[0].phase, 'headers');
  assert.equal(timings[0].failure, 'headers-timeout');
  assert.equal(timings[0].headersMs, null);
  assert.equal(timings[0].bodyMs, null);
  assert.equal(timings[0].responseBytes, null);
  assert.ok(timings[0].requestBytes > 0);
  assert.ok(timings[0].totalMs >= 10);
});

test('headers arrive but a stalled body aborts with body-phase timing at the same budget', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, {'Content-Type': 'application/json'});
    response.write('{"choices":[');
    // Deliberately never end: the client must abort while reading the body.
  });
  server.on('clientError', () => {});
  const port = await listen(server);
  const timings = [];
  try {
    await assert.rejects(analyzeChart(chart, 'test-key', 'go', localSend(port),
      {timeoutMs: 500, onTiming: timing => timings.push(timing)}),
    /OpenCode Go ใช้เวลานานเกินไป/);
  } finally {
    await closeServer(server);
  }
  assert.equal(timings.length, 1);
  assert.equal(timings[0].status, 200);
  assert.equal(timings[0].phase, 'body');
  assert.equal(timings[0].failure, 'body-timeout');
  assert.ok(timings[0].headersMs !== null);
  assert.ok(timings[0].bodyMs !== null && timings[0].bodyMs > 0);
  assert.ok(timings[0].totalMs >= 400);
  assert.equal(timings[0].responseBytes, null);
});

test('a shorter 400ms cutoff aborts a slow body, while 1200ms lets the same valid body finish', async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, {'Content-Type': 'application/json'});
    response.flushHeaders();
    setTimeout(() => {
      try { response.end(upstreamBody); } catch { /* request already aborted */ }
    }, 600);
    response.on('error', () => {});
  });
  const port = await listen(server);
  const oldTimings = [];
  try {
    await assert.rejects(analyzeChart(chart, 'test-key', 'go', localSend(port),
      {timeoutMs: 400, onTiming: timing => oldTimings.push(timing)}),
    /OpenCode Go ใช้เวลานานเกินไป/);
    const newTimings = [];
    const answer = await analyzeChart(chart, 'test-key', 'go', localSend(port),
      {timeoutMs: 1200, onTiming: timing => newTimings.push(timing)});
    assert.equal(answer.provider, 'go');
    assert.equal(newTimings.length, 1);
    assert.equal(newTimings[0].phase, 'done');
    assert.equal(newTimings[0].failure, 'none');
    assert.ok(newTimings[0].headersMs !== null);
    assert.ok(newTimings[0].bodyMs !== null && newTimings[0].bodyMs >= 300);
    assert.ok(newTimings[0].totalMs >= 500);
    assert.ok(newTimings[0].responseBytes > 0);
  } finally {
    await closeServer(server);
  }
  assert.equal(oldTimings.length, 1);
  assert.equal(oldTimings[0].status, 200);
  assert.equal(oldTimings[0].phase, 'body');
  assert.equal(oldTimings[0].failure, 'body-timeout');
  assert.ok(oldTimings[0].bodyMs !== null && oldTimings[0].bodyMs > 0);
});

test('a headers timeout reports null header/body durations and no status', async () => {
  const server = http.createServer(() => { /* never send headers */ });
  server.on('clientError', () => {});
  const port = await listen(server);
  const timings = [];
  try {
    await assert.rejects(analyzeChart(chart, 'test-key', 'go', localSend(port),
      {timeoutMs: 50, onTiming: timing => timings.push(timing)}),
    /OpenCode Go ใช้เวลานานเกินไป/);
  } finally {
    await closeServer(server);
  }
  assert.equal(timings.length, 1);
  assert.equal(timings[0].status, null);
  assert.equal(timings[0].phase, 'headers');
  assert.equal(timings[0].failure, 'headers-timeout');
  assert.equal(timings[0].headersMs, null);
  assert.equal(timings[0].bodyMs, null);
  assert.equal(timings[0].responseBytes, null);
  assert.ok(timings[0].totalMs >= 40);
});

test('parse warnings keep schema path/code and do not echo model text or the key', async () => {
  const modelText = 'MODEL_TEXT_MARKER_42';
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.map(value => String(value)).join(' '));
  try {
    await assert.rejects(analyzeChart(chart, 'test-key', 'go', async () => Response.json({
      choices: [{message: {content: JSON.stringify({
        bias: modelText, reason: 'x', watch: 'x', confirmation: 'x', invalidation: 'x', markerRefs: {},
      })}}],
    })), /อ่านไม่ได้/);
  } finally {
    console.warn = original;
  }
  const parseLine = warnings.find(line => line.includes('Chart analysis parse'));
  assert.ok(parseLine, 'parse warning was emitted');
  assert.match(parseLine, /bias/);
  assert.doesNotMatch(parseLine, new RegExp(modelText, 'i'));
  assert.doesNotMatch(parseLine, /test-key/);
  assert.ok(warnings.every(line => !new RegExp(modelText, 'i').test(line)));
});

test('Go uses the Go endpoint and model ID with no Free fallback', async () => {
  const calls = [];
  const answer = await analyzeChart(chart, 'test-key', 'go', async (url, init) => {
    calls.push({url, body: JSON.parse(init.body), session: init.headers['x-opencode-session']});
    return result();
  });
  assert.deepEqual(calls.map(call => [call.url, call.body.model]), [[
    'https://opencode.ai/inference/go/openai/v1/chat/completions', 'deepseek-v4.1-flash',
  ]]);
  assert.equal(calls.length, 1, 'no usage or Free request on the happy path');
  assert.equal(answer.provider, 'go');
});

test('a Go 429 reports the limited window and reset without trying Free', async () => {
  const calls = [];
  const goChat = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
  await assert.rejects(analyzeChart(chart, 'test-key', 'go', async url => {
    calls.push(url);
    if (url === goChat) return new Response(null, {status: 429});
    if (url === usageURL) return Response.json({usage: {
      rolling: {status: 'rate-limited', percent: 100, resetsAt: '2026-12-01T17:21:46.000Z'},
      weekly: {status: 'ok'}, monthly: {status: 'ok'},
    }});
    throw Error('unexpected ' + url);
  }), /โควตา OpenCode Go ถูกจำกัดที่ 5 ชั่วโมง/);
  assert.deepEqual(calls, [goChat, usageURL]);
  assert.equal(calls.some(url => url.includes('/inference/openai/')), false, 'Free was not called');
});

test('a Go 429 with healthy usage is a short rate limit, not an exhausted quota', async () => {
  const goChat = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
  await assert.rejects(analyzeChart(chart, 'test-key', 'go', async url => {
    if (url === goChat) return new Response(null, {status: 429});
    if (url === usageURL) return eligible();
    throw Error('unexpected ' + url);
  }), /OpenCode Go จำกัดการเรียกใช้ชั่วคราว \(HTTP 429\)/);
});

test('Go key and entitlement failures are surfaced instead of hidden by Free', async () => {
  for (const [status, pattern] of [[401, /คีย์ OpenCode Go ไม่ถูกต้อง/], [403, /ไม่มีสิทธิ์/]]) {
    const calls = [];
    await assert.rejects(analyzeChart(chart, 'test-key', 'go', async url => {
      calls.push(url);
      return new Response(null, {status});
    }), pattern);
    assert.equal(calls.length, 1, 'no Free request after HTTP ' + status);
    assert.equal(calls[0].includes('/inference/go/'), true);
  }
});

test('a Go zone object and verbose reason are normalized instead of rejected', async () => {
  const calls = [];
  const answer = await analyzeChart(chart, 'test-key', 'go', async url => {
    calls.push(url);
    return Response.json({choices: [{message: {content: JSON.stringify({
      bias: 'WAIT', reason: 'x'.repeat(700), watch: {low: 3048, high: 3050},
      confirmation: 'รอปิด', invalidation: 'หลุด', markerRefs: {},
    })}}]});
  });
  assert.equal(calls.length, 1);
  assert.equal(answer.provider, 'go');
  assert.equal(answer.bias, 'wait');
  assert.equal(answer.watch, 'โซน 3048–3050');
  assert.equal(answer.reason.length, 650);
});

test('a genuinely incomplete Go plan is still a parse error, not Free', async () => {
  const calls = [];
  await assert.rejects(analyzeChart(chart, 'test-key', 'go', async url => {
    calls.push(url);
    return Response.json({choices: [{message: {content: JSON.stringify({
      bias: 'wait', reason: 'มีข้อมูล', confirmation: 'รอปิด', invalidation: 'หลุด',
    })}}]});
  }), /อ่านไม่ได้/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].includes('/inference/go/'), true);
});

test('a Go transport error is not turned into Free', async () => {
  const calls = [];
  await assert.rejects(analyzeChart(chart, 'test-key', 'go', async url => {
    calls.push(url);
    throw new TypeError('fetch failed');
  }), /เชื่อมต่อไม่ได้/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].includes('/inference/go/'), true);
});

test('free-only never calls Go, including when the free model is gone', async () => {
  const calls = [];
  await assert.rejects(analyzeChart(chart, 'test-key', 'free', async (url, init) => {
    calls.push(JSON.parse(init.body).model);
    return new Response(null, {status: 404});
  }), /รุ่นฟรี/);
  assert.deepEqual(calls, ['deepseek-v4.1-flash-free']);
});

test('the free-limit message is reserved for the free provider', async () => {
  const calls = [];
  await assert.rejects(analyzeChart(chart, 'test-key', 'free', async url => {
    calls.push(url);
    return new Response(null, {status: 429});
  }), /รุ่นฟรีจำกัดการเรียกใช้/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].includes('/inference/openai/'), true);
});

test('the Worker app limit is a separate 429 from the model provider', async () => {
  let calls = 0;
  const env = {
    XAU_CHART_ANALYSIS_KEY: 'test-key', ANALYSIS_PRIMARY: 'go',
    ANALYSIS_LIMIT: {limit: async () => ({success: false})},
  };
  const request = new Request('https://analysis.example/api/chart-analysis', {
    method: 'POST', headers: {Origin: 'https://basssg.github.io', 'Content-Type': 'application/json'},
    body: JSON.stringify(chart),
  });
  const response = await handleChartAnalysis(request, env, async () => { calls++; return result(); });
  assert.equal(response.status, 429);
  assert.match((await response.json()).error, /ถี่เกินไป/);
  assert.equal(calls, 0);
});

test('a working Go response returns its plan and provider', async () => {
  let calls = 0;
  const answer = await analyzeChart(chart, 'test-key', 'go', async () => {
    calls++;
    return result();
  });
  assert.equal(calls, 1);
  assert.equal(answer.provider, 'go');
  assert.equal(answer.modelId, 'deepseek-v4.1-flash');
  assert.match(answer.promptHash, /^[a-f0-9]{64}$/);
  assert.equal(answer.bias, 'wait');
  assert.equal(answer.watch, '3048–3050');
  assert.equal(answer.invalidation, 'หลุดโซน 3048');
});

test('capture carries the instrument and its currency instead of assuming gold', () => {
  const bar = chart.bars[0];
  const context = {mode: 'live', source: 'Binance TH', symbol: 'BTCUSDT', label: 'BTC/USDT',
    market: 'crypto', currency: 'USDT', pricePrecision: 2, timeframeSeconds: 300, asOf: 1743412500};
  const captured = captureChartAnalysis(context, [bar], [], {current: false, drawings: [], tables: [], studies: []});
  assert.deepEqual(
    [captured.symbol, captured.label, captured.market, captured.currency, captured.pricePrecision, captured.source],
    ['BTCUSDT', 'BTC/USDT', 'crypto', 'USDT', 2, 'Binance TH']);

  const prompt = analysisPrompt(captured);
  assert.match(prompt, /BTCUSDT/);
  assert.match(prompt, /BTC\/USDT/);
  assert.match(prompt, /USDT/);
  assert.match(prompt, /ตลาดคริปโต/);
  assert.match(prompt, /TF 5m/);
  assert.doesNotMatch(prompt, /XAU|ทองคำ คือ|M15 เป็น setup/);

  const gold = analysisPrompt({...chart, symbol: 'XAUUSD', label: 'XAU/USD', market: 'metal',
    currency: 'USD', timeframeSeconds: 900, source: 'Eightcap MT5'});
  assert.match(gold, /XAUUSD/);
  assert.match(gold, /ตลาดโลหะมีค่า/);
  assert.match(gold, /TF 15m/);
  assert.doesNotMatch(gold, /BTCUSDT/);
});

test('analysis steps spell out what to wait for, what confirms it and what happens next', () => {
  const marks = [
    {kind: 'watch', time: 1, low: 3662.16, high: 3665.69},
    {kind: 'confirmation', time: 1, low: 3665.69, high: 3665.69},
    {kind: 'invalidation', time: 1, low: 3623.63, high: 3623.63},
  ];
  const steps = analysisSteps({
    bias: 'wait', direction: 'long',
    action: 'รอแท่ง H1 ปิดก่อนเข้า',
    trigger: 'ปิดเหนือโซนเฝ้ารอ',
    triggerSide: 'above', triggerTimeframe: 'H1',
    onConfirm: 'ผ่านแล้วรอ retest โซนนี้ก่อนประเมิน Long',
    onFail: 'ปิดกลับใต้โซน ให้ยกเลิกแผนและรอใหม่',
    reason: 'ราคายังอยู่ใต้โซน', watch: '3662.16–3665.69',
    confirmation: 'รอ H1 ปิดเหนือ 3665.69', invalidation: 'หลุด 3623.63',
    markerRefs: {},
  }, marks, 2);
  assert.equal(steps.legacy, false);
  assert.equal(steps.direction, 'long');
  assert.equal(steps.now, 'รอแท่ง H1 ปิดก่อนเข้า');
  assert.equal(steps.wait, 'รอ H1 ปิดเหนือ 3,665.69');
  assert.equal(steps.pass, 'ผ่านแล้วรอ retest โซนนี้ก่อนประเมิน Long');
  assert.equal(steps.fail, 'ปิดกลับใต้โซน ให้ยกเลิกแผนและรอใหม่');
});

test('analysis steps keep an older response readable without inventing steps', () => {
  const steps = analysisSteps({
    bias: 'wait', reason: 'ข้อมูลเดิม', watch: '3662.16–3665.69',
    confirmation: 'รอปิดเหนือ 3665.69', invalidation: 'หลุด 3623.63', markerRefs: {},
  }, [{kind: 'confirmation', time: 1, low: 3665.69, high: 3665.69}], 2);
  assert.equal(steps.legacy, true);
  assert.equal(steps.wait, 'รอปิดเหนือ 3665.69');
  assert.equal(steps.pass, '');
  assert.equal(steps.fail, 'หลุด 3623.63');
});

test('analysis steps report missing evidence instead of a made-up plan', () => {
  const steps = analysisSteps({
    bias: 'wait', insufficient: 'ไม่มีแท่ง H1 ในข้อมูล และโซนยังไม่ทดสอบ',
    reason: 'ข้อมูลไม่พอ', watch: 'รอเก็บข้อมูล', confirmation: 'รอข้อมูลเพิ่ม',
    invalidation: 'ยังสรุปไม่ได้', markerRefs: {},
  }, [], 2);
  assert.equal(steps.insufficient, 'ไม่มีแท่ง H1 ในข้อมูล และโซนยังไม่ทดสอบ');
  assert.equal(steps.pass, '');
  assert.equal(steps.wait, 'ไม่มีแท่ง H1 ในข้อมูล และโซนยังไม่ทดสอบ');
  assert.equal(steps.direction, 'none');
});

test('analysis steps never fabricate a trigger price when the mark is missing', () => {
  const steps = analysisSteps({
    bias: 'short', direction: 'short', trigger: 'ปิดใต้แนวรับ', triggerSide: 'below',
    triggerTimeframe: 'H1', onConfirm: 'รอ retest', onFail: 'ยกเลิก', reason: 'ใต้แนวรับ',
    watch: 'แนวรับ', confirmation: 'ปิดใต้แนวรับ', invalidation: 'เหนือแนวรับ',
    markerRefs: {},
  }, [{kind: 'invalidation', time: 1, low: 3700, high: 3700}], 2);
  assert.equal(steps.wait, 'ปิดใต้แนวรับ');
  assert.equal(steps.fail, 'ยกเลิก');
});

test('analysis sends only evidence rules and keeps the cited ids', async () => {
  const zones = {
    mode: 'live', timeframeSeconds: 900, asOf: 1743412500,
    bars: [
      {time: 1743411600, open: 3050, high: 3056, low: 3048, close: 3054},
      {time: 1743412200, open: 3054, high: 3056.5, low: 3051, close: 3052},
    ],
    indicators: [{name: 'All Indy', drawings: [{kind: 'box', low: 3050, high: 3056, label: '15m · D'}]}],
  };
  let body;
  const answer = await analyzeChart(zones, 'test-key', 'free', async (url, init) => {
    body = JSON.parse(init.body);
    return Response.json({choices: [{message: {content: JSON.stringify({
      bias: 'wait', reason: 'โซน', watch: 'โซน', confirmation: 'รอปิด', invalidation: 'หลุด',
      markerRefs: {}, ruleRefs: ['SND-POI', 'FAKE-RULE'],
    })}}]});
  });
  const sent = JSON.parse(body.messages[1].content);
  assert.ok(body.messages[1].content.includes('SND-POI'));
  assert.ok(body.messages[1].content.includes('ruleBook'));
  assert.ok(Array.isArray(sent.observation) && sent.observation.length);
  assert.ok(sent.observation.some(text => text.includes('ทิศทางเบื้องต้น')));
  assert.ok(sent.observation.every(text => !/ยืนยัน HH\/HL(?!\))/.test(text)));
  assert.ok(!analysisPrompt(zones).includes('ถ้า conflicts หรือ missing ไม่ว่าง'));
  assert.ok(analysisPrompt(zones).includes('ไม่ใช่กฎสากล'));
  assert.deepEqual(answer.rules.map(rule => rule.id), ['SND-POI']);
});

test('path scenario resolves ordered long and short points from captured refs', () => {
  const long = resolveChartAnalysisPath(pathChart, {
    bias: 'wait', triggerSide: 'above',
    onConfirm: 'แตะแนวแรกแล้วค่อยย่อก่อนไปเป้าถัดไป',
    markerRefs: {watch: 'd1.1.zone'},
    scenario: {order: 'target-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'รอปิดยืนยัน'},
      {kind: 'target', ref: 'b2.high', label: 'เป้าแรก'},
      {kind: 'retest', ref: 'd1.1.low', label: 'ย่อทดสอบ'},
      {kind: 'target', ref: 'b1.high', label: 'เป้าถัดไป'},
    ]},
  });
  assert.deepEqual(long.map(point => point.price), [104, 106, 104.5, 108]);
  assert.match(analysisPathText(long), /รอปิดยืนยัน 104\.00 → เป้าแรก 106\.00 → ย่อทดสอบ 104\.50 → เป้าถัดไป 108\.00/);
  const short = resolveChartAnalysisPath(pathChart, {
    bias: 'wait', triggerSide: 'below', direction: 'short',
    onConfirm: 'แตะแนวแรกแล้วค่อยย่อก่อนไปเป้า',
    markerRefs: {watch: 'd1.5.zone'},
    scenario: {order: 'target-first', points: [
      {kind: 'confirm', ref: 'b4.low', label: 'รอปิดใต้'},
      {kind: 'target', ref: 'b2.low', label: 'เป้าแรก'},
      {kind: 'retest', ref: 'd1.2.high', label: 'ย่อทดสอบ'},
      {kind: 'target', ref: 'b1.low', label: 'เป้าถัดไป'},
    ]},
  });
  assert.deepEqual(short.map(point => point.price), [101, 100, 100.8, 99]);
});

test('path scenario supports retest-first and a pullback inside the validated watch zone', () => {
  const long = resolveChartAnalysisPath(pathChart, {
    bias: 'wait', triggerSide: 'above', onConfirm: 'รอ retest ก่อนเป้าแรก',
    markerRefs: {watch: 'd1.3.zone', confirmation: 'b4.high', invalidation: 'b2.low'},
    scenario: {order: 'retest-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
      {kind: 'retest', ref: 'd1.4.price', label: 'ย่อในโซน'},
      {kind: 'target', ref: 'b2.high', label: 'เป้า'},
    ]},
  });
  assert.deepEqual(long.map(point => point.price), [104, 103.8, 106]);
  const short = resolveChartAnalysisPath(pathChart, {
    bias: 'wait', triggerSide: 'below', onConfirm: 'รอ retest ก่อนเป้าแรก',
    markerRefs: {watch: 'd1.5.zone', confirmation: 'b4.low', invalidation: 'b1.high'},
    scenario: {order: 'retest-first', points: [
      {kind: 'confirm', ref: 'b4.low', label: 'ปิดใต้'},
      {kind: 'retest', ref: 'd1.6.price', label: 'ย่อในโซน'},
      {kind: 'target', ref: 'b2.low', label: 'เป้า'},
    ]},
  });
  assert.deepEqual(short.map(point => point.price), [101, 101.3, 100]);
});

test('path scenario drops confirmation mismatch, wrong zone, invalidation and text conflicts', () => {
  const longBase = {
    bias: 'wait', triggerSide: 'above', onConfirm: 'รอ retest ก่อนเป้าแรก',
    markerRefs: {watch: 'd1.3.zone', confirmation: 'b4.high', invalidation: 'b2.low'},
  };
  const retestFirst = {order: 'retest-first', points: [
    {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
    {kind: 'retest', ref: 'd1.4.price', label: 'ย่อในโซน'},
    {kind: 'target', ref: 'b2.high', label: 'เป้า'},
  ]};
  assert.equal(resolveChartAnalysisPath(pathChart, {...longBase, scenario: {...retestFirst, order: 'target-first'}}).length, 0);
  assert.equal(resolveChartAnalysisPath(pathChart, {...longBase, markerRefs: {...longBase.markerRefs, confirmation: 'b2.high'}, scenario: retestFirst}).length, 0);
  assert.equal(resolveChartAnalysisPath(pathChart, {...longBase, markerRefs: {...longBase.markerRefs, watch: 'd1.1.zone'}, scenario: retestFirst}).length, 0, 'retest below confirm must be inside the watch zone');
  assert.equal(resolveChartAnalysisPath(pathChart, {...longBase, markerRefs: {...longBase.markerRefs, invalidation: 'd1.3.high'}, scenario: retestFirst}).length, 0, 'retest must not cross invalidation');
  assert.equal(resolveChartAnalysisPath(pathChart, {...longBase, triggerSide: 'below', scenario: retestFirst}).length, 0);
  const targetFirst = {order: 'target-first', points: [
    {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
    {kind: 'target', ref: 'b2.high', label: 'เป้าแรก'},
    {kind: 'retest', ref: 'd1.1.low', label: 'ย่อ'},
    {kind: 'target', ref: 'b1.high', label: 'เป้าสอง'},
  ]};
  assert.equal(resolveChartAnalysisPath(pathChart, {...longBase, onConfirm: 'รอ retest ก่อนเป้าแรก', scenario: targetFirst}).length, 0, 'text says retest before the first target');
  assert.equal(resolveChartAnalysisPath(pathChart, {...longBase, onConfirm: 'แตะแนวแรกแล้วค่อยย่อ', scenario: {...targetFirst, order: 'retest-first'}}).length, 0);
});

test('path scenario is dropped whole for missing refs, bad order or wrong side', () => {
  const base = {bias: 'wait', triggerSide: 'above', onConfirm: 'รอ retest'};
  const good = [
    {kind: 'confirm', ref: 'b4.high', label: 'ยืนยัน'},
    {kind: 'target', ref: 'b2.high', label: 'เป้า'},
    {kind: 'retest', ref: 'd1.1.low', label: 'ย่อ'},
    {kind: 'target', ref: 'b1.high', label: 'เป้าสอง'},
  ];
  assert.equal(resolveChartAnalysisPath(pathChart, {...base, scenario: {order: 'target-first', points: [good[0], {...good[1], ref: 'b9.high'}, good[2], good[3]]}}).length, 0);
  assert.equal(resolveChartAnalysisPath(pathChart, {...base, scenario: {order: 'target-first', points: [good[0], {...good[1], ref: 'd1.1.zone'}, good[2], good[3]]}}).length, 0);
  assert.equal(resolveChartAnalysisPath(pathChart, {...base, scenario: {order: 'target-first', points: [good[0], {...good[1], ref: 'b4.low'}, good[2], good[3]]}}).length, 0);
  assert.equal(resolveChartAnalysisPath(pathChart, {...base, triggerSide: 'below', scenario: {order: 'target-first', points: good}}).length, 0);
  assert.equal(resolveChartAnalysisPath(pathChart, {...base, scenario: {order: 'target-first', points: [good[0], good[1], {kind: 'retest', ref: 'd1.1.low', label: 'จบที่ย่อ'}]}}).length, 0);
  assert.equal(resolveChartAnalysisPath(pathChart, {...base, scenario: {order: 'target-first', points: [good[0], good[1], good[3]]}}).length, 0, 'the plan says retest must be present');
  assert.equal(resolveChartAnalysisPath(pathChart, {bias: 'wait', scenario: undefined}).length, 0);
});

test('analysis keeps the plan but strips a scenario that does not resolve', async () => {
  const content = (ref) => JSON.stringify({
    bias: 'wait', reason: 'โซน', watch: 'โซน', confirmation: 'รอปิด', invalidation: 'หลุด',
    markerRefs: {}, ruleRefs: [],
    scenario: {order: 'target-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'ยืนยัน'},
      {kind: 'target', ref, label: 'เป้า'},
    ]},
  });
  const good = await analyzeChart(pathChart, 'test-key', 'free', async () => Response.json({
    choices: [{message: {content: content('b2.high')}}],
  }));
  assert.equal(good.scenario?.points.length, 2);
  const bad = await analyzeChart(pathChart, 'test-key', 'free', async () => Response.json({
    choices: [{message: {content: content('b9.high')}}],
  }));
  assert.equal(bad.bias, 'wait');
  assert.equal(bad.scenario, undefined);
});

test('capture omits future candles, stale Pine output and unrelated scripts', () => {
  const bar = chart.bars[0];
  const context = {mode: 'replay', timeframeSeconds: 900, asOf: 1743412500};
  const jobs = [{id: 'focus', builtinId: 'ebw-focus-all-indy'}, {id: 'private'}];
  const drawings = [
    {kind: 'box', indicatorId: 'focus', bottom: 3048, top: 3050, text: 'STRUCT', note: 'private'},
    {kind: 'box', indicatorId: 'focus', bottom: 3054, top: 3055, text: 'SB∩D'},
    {kind: 'label', indicatorId: 'private', y: 3050, text: 'private'},
  ];
  const input = [bar, {...bar, time: context.asOf, close: 3055}];
  const ready = captureChartAnalysis(context, input, jobs, {
    current: true, drawings, tables: [], studies: [{id: 'focus', error: ''}],
  });
  assert.deepEqual(ready.bars, [bar]);
  assert.deepEqual(ready.indicators, [{
    name: 'All Indy', drawings: [{kind: 'box', low: 3048, high: 3050, label: 'STRUCT'}], rows: [],
  }]);
  const stale = captureChartAnalysis(context, input, jobs, {
    current: false, drawings, tables: [], studies: [{id: 'focus', error: ''}],
  });
  assert.deepEqual(stale.indicators, []);
});

test('the production API accepts site requests without a passcode and keeps the key server side', async () => {
  let calls = 0;
  const send = async () => { calls++; return result(); };
  const env = {
    XAU_CHART_ANALYSIS_KEY: 'test-key',
    ANALYSIS_PRIMARY: 'free', ANALYSIS_LIMIT: {limit: async () => ({success: true})},
  };
  const makeRequest = (origin) => new Request('https://analysis.example/api/chart-analysis', {
    method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json'},
    body: JSON.stringify(chart),
  });
  const site = 'https://basssg.github.io';
  const blocked = await handleChartAnalysis(makeRequest('https://example.org'), env, send);
  assert.equal(blocked.status, 403);
  assert.equal(calls, 0);

  const ok = await handleChartAnalysis(makeRequest(site), env, send);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), site);
  assert.equal((await ok.json()).bias, 'wait');
  assert.equal(calls, 1);

  const unconfigured = await handleChartAnalysis(makeRequest(site), {...env, XAU_CHART_ANALYSIS_KEY: undefined}, send);
  assert.equal(unconfigured.status, 503);
  assert.equal(calls, 1);
});

test('AI annotations resolve only to price evidence captured at analysis time', () => {
  const refs = {watch: 'd1.1.zone', confirmation: 'b1.high', invalidation: 'b900.low'};
  assert.deepEqual(resolveChartAnalysisMarks(chart, refs), [
    {kind: 'watch', time: 1743411600, low: 3048, high: 3050},
    {kind: 'confirmation', time: 1743411600, low: 3056, high: 3056},
  ]);
  assert.deepEqual(resolveChartAnalysisMarks(chart, {
    watch: '3101.50', confirmation: 'd1.1.zone', invalidation: 'd1.1.low',
  }), [{kind: 'invalidation', time: 1743411600, low: 3048, high: 3048}]);
});

test('request exposes chart references and drops hallucinated annotations without discarding the plan', async () => {
  const answer = await analyzeChart(chart, 'test-key', 'free', async (_, init) => {
    const input = JSON.parse(JSON.parse(init.body).messages[1].content);
    assert.equal(input.bars[0].ref, 'b1');
    assert.equal(input.indicators[0].drawings[0].ref, 'd1.1');
    const output = await result().json();
    const message = output.choices[0].message;
    message.content = JSON.stringify({...JSON.parse(message.content),
      markerRefs: {watch: 'd1.1.zone', confirmation: 'invented-level', invalidation: 'b1.low'}});
    return Response.json(output);
  });
  assert.equal(answer.bias, 'wait');
  assert.deepEqual(answer.markerRefs, {watch: 'd1.1.zone', invalidation: 'b1.low'});
});

// --- Real Eightcap H1 frame, 2026-12-01 19:32:42 Bangkok -------------------
// The closed 18:00 bar and the forming 19:00 bar are the real OHLC given for
// this frame; older bars only position the last 24 slots.
const at = (hhmmss) => Date.parse('2026-12-01T' + hhmmss + '+07:00') / 1000;
const goldOlder = Array.from({length: 23}, (_, i) => {
  const close = 3682 - i * 1.35;
  return {time: at('18:00') - (23 - i) * 3600, open: close + 0.6, high: close + 2.2, low: close - 2.4, close, volume: 900};
});
const goldClosed = {time: at('18:00'), open: 3653.19, high: 3670.09, low: 3651.85, close: 3659.28, volume: 1200};
const goldForming = {time: at('19:00'), open: 3659.30, high: 3671.13, low: 3655.44, close: 3671.13, volume: 420};
const goldBars = [...goldOlder, goldClosed, goldForming];
const goldFrame = {current: true, drawings: [], tables: [], studies: []};
const goldContext = {mode: 'live', source: 'Eightcap MT5', symbol: 'XAUUSD', label: 'XAUUSD', market: 'metal',
  currency: 'USD', pricePrecision: 2, timeframeSeconds: 3600, asOf: at('19:32:42'), calendar: 'eightcap'};

test('a still-forming H1 candle never becomes settled evidence', () => {
  const captured = captureChartAnalysis(goldContext, goldBars, [], goldFrame);
  assert.equal(captured.asOf, at('19:32:42'));
  assert.equal(captured.lastClosedTime, at('18:00'));
  assert.equal(captured.lastClosedAt, at('19:00'));
  assert.equal(captured.bars.at(-1).time, at('18:00'));
  assert.ok(captured.bars.every(bar => bar.time < captured.lastClosedAt));
  assert.ok(!captured.bars.some(bar => bar.low === 3655.44), 'the forming low is not sent');
  assert.equal(captureChartAnalysis(goldContext, [goldForming], [], goldFrame), null);

  // Even a hand-made request cannot smuggle the forming candle in: its window
  // closes at 20:00, after the 19:32:42 analysis clock.
  const bad = chartAnalysisSchema.safeParse({...captured,
    bars: [...captured.bars, goldForming], lastClosedTime: goldForming.time, lastClosedAt: at('20:00')});
  assert.equal(bad.success, false);
});

test('Replay partial, delayed Live and gap frames keep the real analysis clock', () => {
  const replay = captureChartAnalysis({...goldContext, mode: 'replay', asOf: at('19:31')}, goldBars, [], goldFrame);
  assert.equal(replay.asOf, at('19:31'));
  assert.equal(replay.lastClosedAt, at('19:00'));
  assert.equal(replay.bars.at(-1).time, at('18:00'));

  const delayed = captureChartAnalysis({...goldContext, asOf: at('20:32:42'), settledThrough: at('19:32')},
    goldBars, [], goldFrame);
  assert.equal(delayed.bars.at(-1).time, at('18:00'), 'clock passed 20:00 but the minute feed did not');
  assert.equal(delayed.asOf, at('20:32:42'));

  const gap = captureChartAnalysis({...goldContext, asOf: at('20:32:42')}, [...goldOlder, goldClosed], [], goldFrame);
  assert.equal(gap.asOf, at('20:32:42'));
  assert.equal(gap.lastClosedAt, at('19:00'));

  const native = {time: Date.parse('2026-12-01T12:15:00Z') / 1000, open: 100, high: 101, low: 99, close: 100.5, volume: 1};
  const forming = {...native, time: Date.parse('2026-12-01T12:30:00Z') / 1000};
  const crypto = captureChartAnalysis({...goldContext, symbol: 'BTCUSDT', label: 'BTC/USDT', market: 'crypto',
    currency: 'USDT', timeframeSeconds: 900, calendar: 'utc', asOf: Date.parse('2026-12-01T12:32:42Z') / 1000},
  [native, forming], [], goldFrame);
  assert.equal(crypto.bars.at(-1).time, native.time);
  assert.equal(crypto.lastClosedAt, native.time + 900);
});

test('the screenshot plan becomes WAIT instead of a Long path with a Short branch', async () => {
  const captured = captureChartAnalysis(goldContext, goldBars, [], goldFrame);
  const plan = {
    bias: 'wait', reason: 'โครงสร้าง 1H ยังแกว่งและราคายังไม่ผ่านโซน Supply 1H',
    watch: 'โซนเฝ้ารอ 3,670.09', confirmation: 'รอ H1 ปิดเหนือ 3,670.09', invalidation: 'เลิกถ้า 3,655.44',
    direction: 'long', action: 'รอการปิดแท่ง 1H ที่ผ่านแนว 3,670.09 หรือ 3,655.44 ก่อน ยังไม่เข้าตอนนี้',
    trigger: 'H1 ปิดเหนือ 3,670.09', triggerSide: 'above', triggerTimeframe: 'H1',
    onConfirm: 'ถ้าปิดเหนือ 3670.09 ให้รอ retest โซน 3655.44-3665.89 แล้วประเมิน Long ตาม SnD; ถ้าปิดใต้ 3655.44 ให้รอ retest โซน 3665.89-3670.09 แล้วประเมิน Short',
    onFail: 'ถ้าแท่ง 1H ไม่ปิดผ่านแนวใด ให้ยกเลิกแผนชั่วคราวและรอการทดสอบซ้ำ 3611.92-3621.80 หรือ 3703.33-3717.48',
    markerRefs: {watch: 'b23.high', confirmation: 'b23.high', invalidation: 'b24.low'},
  };
  const answer = await analyzeChart(captured, 'test-key', 'free', async () => Response.json({
    choices: [{message: {content: JSON.stringify(plan)}}],
  }));
  assert.equal(answer.bias, 'wait');
  assert.equal(answer.trigger, undefined);
  assert.equal(answer.triggerSide, undefined);
  assert.equal(answer.onConfirm, undefined);
  assert.equal(answer.onFail, undefined);
  assert.equal(answer.action, undefined);
  assert.equal(answer.insufficient, undefined);
  assert.equal(answer.direction, undefined);
  assert.equal(answer.scenario, undefined);
  assert.match(answer.blocked, /สองฝั่ง/);
  assert.deepEqual(answer.markerRefs, {}, 'duplicate watch, stale confirmation and forming-bar invalidation are gone');
  assert.deepEqual(answer.ruleRefs, []);
  assert.deepEqual(answer.rules, []);
  assert.equal(answer.notes, undefined);
  assert.equal(answer.watch, 'รอประเมินใหม่เมื่อแท่งปิด');
  assert.equal(answer.confirmation, 'รอประเมินใหม่เมื่อแท่งปิด');
  assert.equal(answer.invalidation, 'รอประเมินใหม่เมื่อแท่งปิด');
  assert.match(answer.reason, /สองฝั่ง/);
  assert.match(answer.reason, /รอประเมินใหม่เมื่อแท่งปิด/);
  const serialized = JSON.stringify(answer);
  for (const stale of ['3611.92', '3621.80', '3703.33', '3717.48', 'Supply 1H', 'Long', 'Short',
    '3,670.09', '3655.44', '3651.85']) {
    assert.equal(serialized.includes(stale), false, 'stopped plan leaked ' + stale);
  }
  assert.equal(analysisPlanSchema.safeParse(answer).success, true, 'the older schema can still read the response');
  const steps = analysisSteps(answer, [], 2);
  assert.equal(steps.direction, 'none');
  assert.equal(steps.pass, '');
  assert.equal(steps.pathText, '');
  assert.match(steps.wait, /สองฝั่ง/);
});

test('a verified WAIT with no target draws confirm → retest → direction only', () => {
  const long = resolveConditionalPath(pathChart, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b4.high', watch: 'd1.2.high', invalidation: 'b2.low'},
  });
  assert.deepEqual(long.map(point => [point.kind, point.price, point.low, point.high, point.arrow]), [
    ['confirm', 104, undefined, undefined, 'up'],
    ['retest', 100.8, undefined, undefined, undefined],
    ['continue', 100.8, undefined, undefined, 'up'],
  ]);
  assert.equal(analysisPathText(long), 'ปิดยืนยัน ↑ 104.00 → ย่อทดสอบ 100.80 → ถ้ายืนได้ ↑');
  assert.equal(resolveAnalysisPath(pathChart, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b4.high', watch: 'd1.2.high', invalidation: 'b2.low'},
  }).length, 3);

  const short = resolveConditionalPath(pathChart, {
    bias: 'wait', direction: 'short', triggerSide: 'below',
    markerRefs: {confirmation: 'b4.low', watch: 'd1.1.high', invalidation: 'b1.high'},
  });
  assert.deepEqual(short.map(point => [point.kind, point.price, point.low, point.high, point.arrow]), [
    ['confirm', 101, undefined, undefined, 'down'],
    ['retest', 105, undefined, undefined, undefined],
    ['continue', 105, undefined, undefined, 'down'],
  ]);
  assert.equal(analysisPathText(short), 'ปิดยืนยัน ↓ 101.00 → เด้งทดสอบ 105.00 → ถ้าไม่ผ่าน ↓');
});

test('a verified watch zone is used as the retest band without inventing a target', () => {
  const path = resolveConditionalPath(pathChart, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b4.high', watch: 'd1.2.zone', invalidation: 'b2.low'},
  });
  assert.deepEqual(path.map(point => [point.kind, point.price, point.low, point.high]), [
    ['confirm', 104, undefined, undefined],
    ['retest', 100.65, 100.5, 100.8],
    ['continue', 100.65, undefined, undefined],
  ]);
});

test('the conditional path rejects wrong side, wrong zone, wrong invalidation and blocked plans', () => {
  const base = {bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b4.high', watch: 'd1.2.high', invalidation: 'b2.low'}};
  assert.equal(resolveConditionalPath(pathChart, {...base, direction: 'short', triggerSide: 'below',
    markerRefs: {confirmation: 'b4.high', watch: 'd1.2.high', invalidation: 'b2.low'}}).length, 0);
  assert.equal(resolveConditionalPath(pathChart, {...base, markerRefs: {...base.markerRefs, watch: 'd1.1.low'}}).length, 0,
    'watch above confirmation is not a pullback');
  assert.equal(resolveConditionalPath(pathChart, {...base, markerRefs: {...base.markerRefs, invalidation: 'b1.high'}}).length, 0,
    'invalidation must be below the long retest band');
  assert.equal(resolveConditionalPath(pathChart, {...base, markerRefs: {confirmation: 'b4.high', invalidation: 'b2.low'}}).length, 0,
    'a watch level is required');
  assert.equal(resolveConditionalPath(pathChart, {...base, blocked: 'เงื่อนไขสองฝั่ง'}).length, 0);
  assert.equal(resolveConditionalPath(pathChart, {bias: 'wait', markerRefs: base.markerRefs}).length, 0,
    'no direction or trigger side');
});

test('a resolved target path still takes precedence over the conditional route', () => {
  const plan = {
    bias: 'wait', triggerSide: 'above', onConfirm: 'รอ retest ก่อนเป้าแรก',
    markerRefs: {watch: 'd1.3.zone', confirmation: 'b4.high', invalidation: 'b2.low'},
    scenario: {order: 'retest-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
      {kind: 'retest', ref: 'd1.4.price', label: 'ย่อในโซน'},
      {kind: 'target', ref: 'b2.high', label: 'เป้า'},
    ]},
  };
  const target = resolveChartAnalysisPath(pathChart, plan);
  assert.equal(target.length, 3);
  assert.deepEqual(resolveAnalysisPath(pathChart, plan), target);
});

test('the mobile 15m example maps to the same three-step conditional route', () => {
  const asOf = Date.parse('2026-12-02T06:22:00+07:00') / 1000;
  const bars = Array.from({length: 24}, (_, i) => ({
    time: asOf - (24 - i) * 900, open: 3606.5, high: 3607, low: 3605, close: 3606.13,
  }));
  const chart = {
    mode: 'live', timeframeSeconds: 900, asOf, bars,
    indicators: [{name: 'All Indy', drawings: [
      {kind: 'label', price: 3620.11, label: 'BOS'},
      {kind: 'label', price: 3610.54, label: 'โซนเฝ้ารอ'},
      {kind: 'label', price: 3595.87, label: 'SSL'},
    ]}],
  };
  const path = resolveConditionalPath(chart, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'd1.1.price', watch: 'd1.2.price', invalidation: 'd1.3.price'},
  });
  assert.deepEqual(path.map(point => [point.kind, point.price, point.low, point.high]), [
    ['confirm', 3620.11, undefined, undefined],
    ['retest', 3610.54, undefined, undefined],
    ['continue', 3610.54, undefined, undefined],
  ]);
  assert.equal(analysisPathText(path), 'ปิดยืนยัน ↑ 3,620.11 → ย่อทดสอบ 3,610.54 → ถ้ายืนได้ ↑');
});

test('a single watch level is a retest price, never a fabricated zone', () => {
  const path = resolveConditionalPath(screenshotChart, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b21.high', watch: 'b16.low', invalidation: 'b23.low'},
  });
  assert.deepEqual(path.map(point => [point.kind, point.price, point.low, point.high]), [
    ['confirm', 3610.54, undefined, undefined],
    ['retest', 3597.09, undefined, undefined],
    ['continue', 3597.09, undefined, undefined],
  ]);
  assert.match(analysisPathText(path), /3,597\.09/);
  assert.doesNotMatch(analysisPathText(path), /3,597\.09[–-]3,610\.54/);
  assert.equal(buildMiniDiagram(path).labels.find(label => label.kind === 'retest').text.includes('–'), false);
});

test('a verified watch box still becomes the retest band', () => {
  const path = resolveConditionalPath(screenshotChart, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b21.high', watch: 'd1.1.zone', invalidation: 'b23.low'},
  });
  assert.deepEqual(path.map(point => [point.kind, point.price, point.low, point.high]), [
    ['confirm', 3610.54, undefined, undefined],
    ['retest', 3603.815, 3597.09, 3610.54],
    ['continue', 3603.815, undefined, undefined],
  ]);
});

test('a route already beyond its invalidation is not drawn', () => {
  const broken = {
    ...screenshotChart,
    asOf: 1796180400,
    bars: [
      {time: 1796173200, open: 3587.22, high: 3610.54, low: 3576.22, close: 3582.83},
      {time: 1796176800, open: 3582.62, high: 3588.35, low: 3570, close: 3575},
    ],
  };
  assert.equal(resolveConditionalPath(broken, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b1.high', watch: 'd1.1.zone', invalidation: 'b1.low'},
  }).length, 0);
});

test('guidance explains the verified confirmation and refuses a fake retest', () => {
  const marks = [
    {kind: 'confirmation', time: 1796176800, low: 3588.29, high: 3588.29},
    {kind: 'watch', time: 1796176800, low: 3570.77, high: 3570.77},
    {kind: 'invalidation', time: 1796176800, low: 3570.77, high: 3570.77},
  ];
  const guidance = buildAnalysisGuidance({marks, path: [], side: 'long',
    triggerSide: 'above', timeframe: 'H1', pricePrecision: 2});
  assert.deepEqual(guidance, {
    side: 'long',
    confirmation: {price: 3588.29, text: 'รอ H1 ปิดเหนือ 3,588.29'},
    retest: {text: 'จุดย่อยังไม่ชัด'},
    invalidation: {price: 3570.77, text: 'เลิกแผน 3,570.77'},
  });
  assert.doesNotMatch(guidance.retest.text, /3,570\.77|3,588\.29/);

  const short = buildAnalysisGuidance({marks: [
    {kind: 'confirmation', time: 1796176800, low: 3570.77, high: 3570.77},
    {kind: 'invalidation', time: 1796176800, low: 3588.29, high: 3588.29},
  ], path: [], side: 'short', triggerSide: 'below', timeframe: 'H1', pricePrecision: 2});
  assert.equal(short.confirmation.text, 'รอ H1 ปิดใต้ 3,570.77');
  assert.equal(short.retest.text, 'จุดย่อยังไม่ชัด');
});

test('guidance quotes a verified retest only when the path carries one', () => {
  const marks = [{kind: 'confirmation', time: 1, low: 3588.29, high: 3588.29}];
  const zone = buildAnalysisGuidance({marks, path: [
    {kind: 'confirm', price: 3588.29, label: 'ปิดยืนยัน'},
    {kind: 'retest', price: 3580, low: 3575, high: 3585, label: 'ย่อทดสอบ'},
    {kind: 'continue', price: 3580, label: 'ถ้ายืนได้'},
  ], side: 'long', triggerSide: 'above', timeframe: 'H1', pricePrecision: 2});
  assert.equal(zone.retest.text, 'ถ้าผ่าน รอย่อทดสอบ 3,575.00–3,585.00');
  assert.equal(zone.retest.price, 3580);
  assert.equal(zone.retest.low, 3575);
  assert.equal(zone.retest.high, 3585);
  const single = buildAnalysisGuidance({marks, path: [
    {kind: 'confirm', price: 3588.29, label: 'ปิดยืนยัน'},
    {kind: 'retest', price: 3580, label: 'ย่อทดสอบ'},
    {kind: 'continue', price: 3580, label: 'ถ้ายืนได้'},
  ], side: 'long', triggerSide: 'above', pricePrecision: 2});
  assert.equal(single.confirmation.text, 'รอปิดเหนือ 3,588.29');
  assert.equal(single.retest.text, 'ถ้าผ่าน รอย่อทดสอบ 3,580.00');
  assert.equal(single.retest.price, 3580);
  assert.equal(buildAnalysisGuidance({marks: [], path: [], side: 'long', pricePrecision: 2}), undefined);
});

test('a watch that repeats the invalidation level is not drawn twice', () => {
  const marks = resolveChartAnalysisMarks(pathChart, {
    confirmation: 'b4.high', watch: 'b4.low', invalidation: 'b4.low',
  });
  assert.deepEqual(marks.map(mark => mark.kind), ['confirmation', 'invalidation']);
  const distinct = resolveChartAnalysisMarks(pathChart, {
    confirmation: 'b4.high', watch: 'd1.1.zone', invalidation: 'b2.low',
  });
  assert.equal(distinct.filter(mark => mark.kind === 'watch').length, 1);
});

test('guidance text splits before the level and stays inside a narrow card', () => {
  assert.deepEqual(splitGuidanceText('รอ H1 ปิดเหนือ 3,588.29'), ['รอ H1 ปิดเหนือ', '3,588.29']);
  assert.deepEqual(splitGuidanceText('จุดย่อยังไม่ชัด'), ['จุดย่อยังไม่ชัด']);
  const fit = fitGuidanceText('ถ้าผ่าน รอย่อทดสอบ 3,571.54–3,588.35', 120, 11.5);
  assert.equal(fit.rows.length, 2);
  assert.ok(fit.rows.every(row => estimateTextWidth(row, fit.fontSize) <= 120));
});

test('analysis steps expose only the plan timeframe', () => {
  const steps = analysisSteps({bias: 'wait', direction: 'long', triggerTimeframe: 'H1',
    triggerSide: 'above', trigger: 'รอ H1 ปิดเหนือ', confirmation: 'รอ H1 ปิดเหนือ',
    invalidation: 'เลิก', reason: 'รอ', watch: 'รอ', markerRefs: {}}, [
    {kind: 'confirmation', time: 1, low: 3588.29, high: 3588.29},
  ], 2);
  assert.equal(steps.timeframe, 'H1');
  const blocked = analysisSteps({bias: 'wait', blocked: 'หยุด', reason: 'หยุด', watch: 'หยุด',
    confirmation: 'หยุด', invalidation: 'หยุด', markerRefs: {}, triggerTimeframe: 'H1'}, [], 2);
  assert.equal(blocked.timeframe, undefined);
});

test('a targetless route is placed as a compact diagram beside the last bar', () => {
  const path = resolveConditionalPath(screenshotChart, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b21.high', watch: 'd1.1.zone', invalidation: 'b23.low'},
  });
  assert.equal(analysisPathPresentation(path), 'diagram');
  assert.deepEqual(placeMiniDiagram({width: 1862, height: 700, rightInset: 66,
    lastBarX: 760, lastBarY: 600, boxW: 236, boxH: 130, narrow: false}), {x: 778, y: 535});
  assert.deepEqual(placeMiniDiagram({width: 390, height: 700, rightInset: 66,
    lastBarX: 360, lastBarY: 600, boxW: 236, boxH: 130, narrow: true}), {x: 10, y: 92});
});

test('a verified target route stays on the price axis', () => {
  assert.equal(analysisPathPresentation([
    {kind: 'confirm', price: 104, label: 'confirm'},
    {kind: 'retest', price: 102, label: 'retest'},
    {kind: 'target', price: 108, label: 'target'},
  ]), 'axis');
  assert.equal(analysisPathPresentation([]), null);
});

test('the compact diagram is a connected zigzag for Long and Short', () => {
  const long = buildMiniDiagram(resolveConditionalPath(pathChart, {
    bias: 'wait', direction: 'long', triggerSide: 'above',
    markerRefs: {confirmation: 'b4.high', watch: 'd1.2.high', invalidation: 'b2.low'},
  }));
  assert.equal(long.side, 'long');
  assert.deepEqual(long.directions, ['up', 'down', 'up']);
  assert.equal(long.points.length, 4);
  assert.equal(long.polyline.split(' ').length, 4);
  assert.equal(long.arrowPolygon.split(' ').length, 3);
  assert.match(long.labels.find(label => label.kind === 'confirm').text, /ปิดยืนยัน ↑ 104\.00/);
  assert.match(long.labels.find(label => label.kind === 'retest').text, /ย่อทดสอบ 100\.80/);
  assert.doesNotMatch(long.labels.find(label => label.kind === 'retest').text, /100\.80[–-]104\.00/);
  assert.equal(long.labels.find(label => label.kind === 'end').text, 'ถ้ายืนได้ ↑');
  assert.doesNotMatch(long.labels.find(label => label.kind === 'end').text, /\d/);

  const short = buildMiniDiagram(resolveConditionalPath(pathChart, {
    bias: 'wait', direction: 'short', triggerSide: 'below',
    markerRefs: {confirmation: 'b4.low', watch: 'd1.1.high', invalidation: 'b1.high'},
  }));
  assert.equal(short.side, 'short');
  assert.deepEqual(short.directions, ['down', 'up', 'down']);
  assert.match(short.labels.find(label => label.kind === 'confirm').text, /ปิดยืนยัน ↓ 101\.00/);
  assert.match(short.labels.find(label => label.kind === 'retest').text, /เด้งทดสอบ 105\.00/);
  assert.equal(short.labels.find(label => label.kind === 'end').text, 'ถ้าไม่ผ่าน ↓');
});

test('the compact diagram keeps a real target and falls back for longer paths', () => {
  const target = buildMiniDiagram(resolveChartAnalysisPath(pathChart, {
    bias: 'wait', triggerSide: 'above', onConfirm: 'รอ retest ก่อนเป้าแรก',
    markerRefs: {watch: 'd1.3.zone', confirmation: 'b4.high', invalidation: 'b2.low'},
    scenario: {order: 'retest-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
      {kind: 'retest', ref: 'd1.4.price', label: 'ย่อในโซน'},
      {kind: 'target', ref: 'b2.high', label: 'เป้า'},
    ]},
  }));
  assert.equal(target.side, 'long');
  assert.deepEqual(target.directions, ['up', 'down', 'up']);
  assert.match(target.labels.find(label => label.kind === 'end').text, /เป้า 106\.00/);
  assert.equal(buildMiniDiagram([
    {kind: 'confirm', price: 104, label: 'ปิด'},
    {kind: 'target', price: 106, label: 'เป้าแรก'},
    {kind: 'retest', price: 104.5, label: 'ย่อ'},
    {kind: 'target', price: 108, label: 'เป้าสอง'},
  ]), undefined);
});

test('a normal WAIT with complete evidence keeps its reason, step 4 and markers', async () => {
  const captured = captureChartAnalysis(goldContext, goldBars, [], goldFrame);
  const plan = {
    bias: 'wait', reason: 'แท่ง H1 ปิดล่าสุด 18:00–19:00 ยังไม่ผ่าน 3,670.09',
    watch: 'โซน 3,651.85–3,670.09 ของแท่งที่ปิดแล้ว', confirmation: 'รอ H1 ปิดเหนือ 3,670.09',
    invalidation: 'หลุด 3,651.85', onFail: 'หลุด 3,651.85 ให้ยกเลิกแผนและรอใหม่',
    markerRefs: {watch: 'b24.range', confirmation: 'b24.high', invalidation: 'b24.low'},
  };
  const answer = await analyzeChart(captured, 'test-key', 'free', async () => Response.json({
    choices: [{message: {content: JSON.stringify(plan)}}],
  }));
  assert.equal(answer.blocked, undefined);
  assert.equal(answer.reason, plan.reason);
  assert.equal(answer.onFail, plan.onFail);
  assert.equal(answer.watch, plan.watch);
  assert.deepEqual(answer.markerRefs, plan.markerRefs);
  const steps = analysisSteps(answer, resolveChartAnalysisMarks(captured, answer.markerRefs), 2);
  assert.equal(steps.wait, 'รอ H1 ปิดเหนือ 3,670.09');
  assert.equal(steps.fail, plan.onFail);
});

test('verified long, short and WAIT plans keep one source for text and line', () => {
  const marks = {watch: 'd1.3.zone', confirmation: 'b4.high', invalidation: 'b2.low'};
  const long = reviewAnalysisPlan(pathChart, {
    bias: 'wait', reason: 'รอปิดก่อน', watch: 'โซน 103.50–104.20',
    confirmation: 'รอปิดเหนือ 104.00', invalidation: 'หลุด 100.00',
    direction: 'long', trigger: 'H1 ปิดเหนือ 104.00', triggerSide: 'above', onConfirm: 'รอ retest โซนก่อนเป้าแรก',
    markerRefs: marks,
    scenario: {order: 'retest-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
      {kind: 'retest', ref: 'd1.4.price', label: 'ย่อในโซน'},
      {kind: 'target', ref: 'b2.high', label: 'เป้า'},
    ]},
  });
  assert.equal(long.blocked, undefined);
  assert.deepEqual(long.notes, []);
  assert.equal(long.plan.scenario?.order, 'retest-first');

  const short = reviewAnalysisPlan(pathChart, {
    bias: 'short', reason: 'ใต้แนวรับ', watch: 'โซน 100.80–101.40',
    confirmation: 'รอปิดใต้ 101.00', invalidation: 'หลุด 108.00',
    direction: 'short', trigger: 'H1 ปิดใต้ 101.00', triggerSide: 'below', onConfirm: 'รอ retest โซนก่อนเป้าแรก',
    markerRefs: {watch: 'd1.5.zone', confirmation: 'b4.low', invalidation: 'b1.high'},
    scenario: {order: 'retest-first', points: [
      {kind: 'confirm', ref: 'b4.low', label: 'ปิดใต้'},
      {kind: 'retest', ref: 'd1.6.price', label: 'ย่อในโซน'},
      {kind: 'target', ref: 'b2.low', label: 'เป้า'},
    ]},
  });
  assert.equal(short.blocked, undefined);
  assert.ok(short.plan.scenario);

  const wait = reviewAnalysisPlan(pathChart, {
    bias: 'wait', reason: 'ยังไม่ปิด', watch: 'โซน 103.50–104.20',
    confirmation: 'รอปิดเหนือ 104.00', invalidation: 'หลุด 100.00',
    markerRefs: marks,
  });
  assert.equal(wait.blocked, undefined);
  assert.deepEqual(wait.notes, []);
});

test('review removes the duplicate watch, wrong-side invalidation and unproven retest', () => {
  const duplicate = reviewAnalysisPlan(pathChart, {
    bias: 'wait', reason: 'รอ', watch: 'โซน 104.00', confirmation: 'รอปิดเหนือ 104.00', invalidation: 'หลุด 100.00',
    markerRefs: {watch: 'b4.high', confirmation: 'b4.high', invalidation: 'b2.low'},
  });
  assert.equal(duplicate.plan.markerRefs.watch, undefined);
  assert.ok(duplicate.notes.some(note => note.includes('โซนเฝ้ารอ')));
  assert.equal(resolveChartAnalysisPath(pathChart, {...duplicate.plan,
    scenario: {order: 'retest-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
      {kind: 'retest', ref: 'b4.open', label: 'ย่อ'},
      {kind: 'target', ref: 'd1.1.high', label: 'เป้า'},
    ]}}).length, 0, 'a single watch level is not a retest zone');

  const wrongSide = reviewAnalysisPlan(pathChart, {
    bias: 'long', direction: 'long', reason: 'รอ', watch: 'โซน 103.50–104.20',
    confirmation: 'รอปิดเหนือ 104.00', invalidation: 'หลุด 108.00',
    markerRefs: {watch: 'd1.3.zone', confirmation: 'b4.high', invalidation: 'b1.high'},
  });
  assert.equal(wrongSide.plan.markerRefs.invalidation, undefined);
  assert.ok(wrongSide.notes.some(note => note.includes('ผิดฝั่ง')));

  const outside = reviewAnalysisPlan(pathChart, {
    bias: 'wait', reason: 'รอ', watch: 'โซน 104.50–105.00',
    confirmation: 'รอปิดเหนือ 104.00', invalidation: 'หลุด 100.00',
    markerRefs: {watch: 'd1.1.zone', confirmation: 'b4.high', invalidation: 'b2.low'},
    scenario: {order: 'retest-first', points: [
      {kind: 'confirm', ref: 'b4.high', label: 'ปิดเหนือ'},
      {kind: 'retest', ref: 'd1.4.price', label: 'ย่อ'},
      {kind: 'target', ref: 'b2.high', label: 'เป้า'},
    ]},
  });
  assert.equal(outside.plan.scenario, undefined);
  assert.ok(outside.notes.some(note => note.includes('เส้นทาง')));
});

test('verified path text is the pass step and a blocked plan has no pass', () => {
  const points = [
    {kind: 'confirm', price: 104, label: 'ปิดเหนือ'},
    {kind: 'retest', price: 103.8, label: 'ย่อในโซน'},
    {kind: 'target', price: 106, label: 'เป้า'},
  ];
  const plan = {bias: 'wait', reason: 'รอ', watch: 'โซน', confirmation: 'รอปิดเหนือ 104.00',
    invalidation: 'หลุด 100.00', markerRefs: {}, onConfirm: 'ข้อความยาวที่อาจไม่ตรงลำดับ'};
  const steps = analysisSteps(plan, [], 2, points);
  assert.match(steps.pathText, /ปิดเหนือ 104\.00 → ย่อในโซน 103\.80 → เป้า 106\.00/);
  const blocked = analysisSteps({...plan, blocked: 'ขั้นยืนยันมีเงื่อนไขสองฝั่ง'}, [], 2, points);
  assert.equal(blocked.pathText, '');
  assert.equal(blocked.pass, '');
  assert.equal(blocked.wait, 'ขั้นยืนยันมีเงื่อนไขสองฝั่ง');
});

test('the new Worker still accepts an old client request and old results draw nothing', async () => {
  const legacy = {mode: 'live', timeframeSeconds: 3600, asOf: at('20:00'),
    bars: [goldClosed, goldForming], indicators: []};
  assert.equal(chartAnalysisSchema.safeParse(legacy).success, true);
  const answer = await analyzeChart(legacy, 'test-key', 'free', async () => Response.json({
    choices: [{message: {content: JSON.stringify({
      bias: 'wait', reason: 'รอแท่งปิด', watch: 'รอโซน', confirmation: 'รอปิดเหนือ 3,670.09',
      invalidation: 'หลุด 3,651.85', markerRefs: {},
    })}}],
  }));
  assert.equal(answer.bias, 'wait');
  assert.equal(answer.blocked, undefined);
  assert.deepEqual(resolveChartAnalysisMarks(legacy, answer.markerRefs), []);
  assert.deepEqual(resolveChartAnalysisPath(legacy, answer), []);
});

test('the Magic Button sends closed higher-timeframe evidence through the Worker to the model', async () => {
  const asOf = Date.parse('2026-12-02T13:15:00Z') / 1000;
  const bar = (iso, high) => ({time: Date.parse(iso) / 1000, open: 3500, high, low: 3490, close: 3510, volume: 42});
  const h4 = [
    bar('2026-12-01T20:00:00Z', 3540), bar('2026-12-02T00:00:00Z', 3550),
    bar('2026-12-02T04:00:00Z', 3570), bar('2026-12-02T08:00:00Z', 3590),
    bar('2026-12-02T12:00:00Z', 3999),
  ];
  const focus = [bar('2026-12-02T13:00:00Z', 3520)];
  const snapshot = captureChartAnalysis({mode: 'replay', calendar: 'utc', timeframeSeconds: 900, asOf},
    focus, [], {drawings: [], tables: [], studies: [], current: true},
    [{timeframeSeconds: 14400, bars: h4}]);
  assert.deepEqual(snapshot.contextFrames?.map(frame => frame.timeframeSeconds), [14400]);

  const request = new Request('https://worker.example/api/chart-analysis', {
    method: 'POST', headers: {Origin: 'https://basssg.github.io', 'Content-Type': 'application/json'},
    body: JSON.stringify(snapshot),
  });
  const env = {XAU_CHART_ANALYSIS_KEY: 'fixture-key', ANALYSIS_PRIMARY: 'go',
    ANALYSIS_LIMIT: {limit: async () => ({success: true})}};
  let calls = 0;
  const response = await handleChartAnalysis(request, env, async (_url, init) => {
    calls++;
    const {messages} = JSON.parse(init.body);
    const evidence = JSON.parse(messages[1].content);
    assert.deepEqual(evidence.contextFrames.map(frame => frame.bars.map(item => item.high)), [[3540, 3550, 3570, 3590]]);
    assert.equal(evidence.bars[0].ref, 'b1');
    assert.equal(evidence.contextFrames[0].bars[0].ref, undefined);
    assert.deepEqual(evidence.missingContextTimeframes, ['1D', '1H']);
    assert.match(messages[0].content, /ภาพกว้าง/);
    return result();
  });
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
});


test('Replay context excludes incomplete buckets, gaps, and rows after the Replay clock', () => {
  const start = Date.parse('2026-12-02T08:00:00Z') / 1000;
  const row = (i) => ({time: start + i * 900, open: 3500, high: i >= 24 ? 9999 : 3510 + i,
    low: 3490, close: 3505, volume: 1});
  const base = Array.from({length: 28}, (_, i) => row(i)).filter(bar => ![start, start + 9 * 900].includes(bar.time));
  const asOf = start + 25 * 900;
  const sources = replayAnalysisContext(base, 900, 900, asOf, 'utc');
  const hourly = sources.find(frame => frame.timeframeSeconds === 3600).bars;
  assert.deepEqual(hourly.map(bar => [bar.time, bar.high]),
    [[start + 3600, 3517], [start + 10800, 3525], [start + 14400, 3529], [start + 18000, 3533]]);
  assert.equal(sources.find(frame => frame.timeframeSeconds === 14400).bars.length, 0);
  assert.equal(sources.find(frame => frame.timeframeSeconds === 86400).bars.length, 0);
});

test('Worker input rejects a forming, misplaced or duplicated context candle or a frame from the active TF', () => {
  const asOf = Date.parse('2026-12-02T13:15:00Z') / 1000;
  const bar = time => ({time, open: 3500, high: 3510, low: 3490, close: 3505});
  const noon = Date.parse('2026-12-02T12:00:00Z') / 1000;
  const active = {timeframeSeconds: 900, calendar: 'utc', asOf, mode: 'replay', bars: [bar(asOf - 900)], indicators: []};
  const closed = [4, 3, 2, 1].map(hour => bar(noon - hour * 3600));
  const frame = {timeframeSeconds: 3600, bars: closed};
  assert.equal(chartAnalysisSchema.safeParse({...active, contextFrames: [frame]}).success, true);
  for (const contextFrames of [
    [{...frame, bars: [...closed, bar(noon + 3600)]}],
    [{...frame, bars: [...closed, bar(noon + 60)]}],
    [{...frame, bars: [...closed, closed.at(-1)]}],
    [frame, frame],
    [{...frame, timeframeSeconds: 900}],
  ]) {
    assert.equal(chartAnalysisSchema.safeParse({...active, contextFrames}).success, false);
  }
});

test('whole-set XAUUSD capture includes an older extreme and separates the lower execution frame', () => {
  const start = Date.parse('2026-12-01T00:00:00Z') / 1000;
  const row = (time, high) => ({time, open: 3500, high, low: 3490, close: 3505, volume: 5});
  const active = Array.from({length: 220}, (_, i) => row(start + i * 900, i === 5 ? 3890 : 3520));
  const asOf = start + 219 * 900;
  const m5 = Array.from({length: 40}, (_, i) => row(asOf - (40 - i) * 300, 3540));
  const chart = captureChartAnalysis({mode: 'replay', symbol: 'XAUUSD', source: 'fixture', calendar: 'utc',
    timeframeSeconds: 900, asOf}, active, [], {drawings: [], tables: [], studies: [], current: true},
    [{timeframeSeconds: 300, bars: m5}]);
  assert.equal(chart.history.barCount, 219);
  assert.equal(chart.history.blocks[0].high, 3890);
  assert.equal(chart.history.blocks[0].highTime, start + 5 * 900);
  assert.equal(chart.history.blocks.at(-1).lastTime, asOf - 900);
  assert.equal(chart.contextFrames.find(frame => frame.timeframeSeconds === 300).history.barCount, 40);
  assert.ok(!chart.bars.some(bar => bar.high === 3890), 'distant context is not a drawing anchor');
  assert.equal(chart.structureBars.length, 219);
  assert.equal(chart.structureBars.at(-1).time, asOf - 900);
  assert.ok(chart.structureBars.every(bar => bar.time < asOf));
  assert.match(analysisPrompt(chart), /structureBars/);
  assert.match(analysisPrompt(chart), /structureLevels/);
  assert.match(analysisPrompt(chart), /bars 24 แท่งอย่างเดียว/);
});

test('Worker sends 300 closed active-timeframe bars and verifiable swing refs under the existing byte cap', async () => {
  const start = Date.parse('2026-11-01T00:00:00Z') / 1000;
  const asOf = start + 300 * 900;
  const active = Array.from({length: 301}, (_, index) => ({time: start + index * 900,
    open: 3505, high: index === 42 ? 3880 : 3520, low: index === 76 ? 3470 : 3500, close: 3508, volume: 12}));
  const chart = captureChartAnalysis({mode: 'replay', symbol: 'XAUUSD', source: 'Eightcap MT5',
    calendar: 'utc', timeframeSeconds: 900, asOf}, active, [], {drawings: [], tables: [], studies: [], current: true});
  assert.equal(chart.structureBars.length, 300);
  let providerBytes = 0;
  const response = await handleChartAnalysis(new Request('https://worker.example/api/chart-analysis', {
    method: 'POST', headers: {Origin: 'https://basssg.github.io', 'Content-Type': 'application/json'},
    body: JSON.stringify(chart),
  }), {XAU_CHART_ANALYSIS_KEY: 'fixture-key', ANALYSIS_PRIMARY: 'go',
    ANALYSIS_LIMIT: {limit: async () => ({success: true})}}, async (_, options) => {
    providerBytes = new TextEncoder().encode(options.body).byteLength;
    const providerBody = JSON.parse(options.body);
    const input = JSON.parse(providerBody.messages[1].content);
    assert.equal(input.structureBars.length, 300);
    assert.equal(input.structureBars[0].ref, 'sb1');
    assert.equal(input.structureBars.at(-1).time, asOf - 900);
    assert.ok(input.structureBars.every(bar => bar.time < asOf));
    const swing = input.structureLevels.find(level => level.kind === 'swing-high' && level.price === 3880);
    assert.ok(swing);
    assert.equal(swing.time, start + 42 * 900);
    assert.equal(swing.timeframe, '15m');
    assert.equal(swing.sourceRef, 'sb43.high');
    assert.ok(providerBody.messages[0].content.includes('structureLevels'));
    return Response.json({choices: [{message: {content: JSON.stringify({bias: 'wait', reason: 'รอแท่งปิด',
      watch: 'รอ', confirmation: 'รอ', invalidation: 'รอ'})}}]});
  });
  assert.equal(response.status, 200);
  assert.ok(providerBytes > 0 && providerBytes < 64000, `UTF-8 provider request bytes: ${providerBytes}`);
});

test('whole-set Worker keeps the wider report but removes execution when evidence is missing', async () => {
  const asOf = Date.parse('2026-12-02T13:15:00Z') / 1000;
  const bar = (time) => ({time, open: 3500, high: 3520, low: 3490, close: 3505, volume: 5});
  const chart = captureChartAnalysis({mode: 'replay', symbol: 'XAUUSD', calendar: 'utc',
    timeframeSeconds: 900, asOf}, [bar(asOf - 900)], [],
    {drawings: [], tables: [], studies: [], current: true});
  const response = await handleChartAnalysis(new Request('https://worker.example/api/chart-analysis', {
    method: 'POST', headers: {Origin: 'https://basssg.github.io', 'Content-Type': 'application/json'},
    body: JSON.stringify(chart),
  }), {XAU_CHART_ANALYSIS_KEY: 'fixture-key', ANALYSIS_PRIMARY: 'go',
    ANALYSIS_LIMIT: {limit: async () => ({success: true})}}, async (_, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content);
    assert.equal(input.history.barCount, 1);
    assert.ok(input.missingContextTimeframes.includes('5m'));
    assert.equal(input.deskEvidence, undefined);
    assert.equal(input.deskStatus, undefined);
    assert.equal(input.deskSectionNames['03'], 'มุมมองหลายกรอบเวลา');
    assert.equal(input.deskSectionNames['06'], undefined);
    assert.equal(input.deskSectionNames['07'], undefined);
    assert.equal(input.deskSectionNames['10'], 'Daily SR จากแท่ง D1');
    return Response.json({choices: [{message: {content: JSON.stringify({
      bias: 'long', direction: 'long', strategicBias: 'short', tacticalBias: 'long',
      reason: 'ฟื้นตัว', overview: 'กรอบใหญ่ยังอ่อน', watch: 'รอ', confirmation: 'ปิดเหนือ 3520',
      invalidation: 'หลุด 3490', triggerSide: 'above', onConfirm: 'Long',
      markerRefs: {confirmation: 'b1.high', invalidation: 'b1.low'},
      deskSections: {'03': 'ภาพใหญ่ยังอ่อน', '12': 'เข้าเดี๋ยวนี้', '14': 'ผ่าน', '20': 'พร้อมเข้า'},
    })}}]});
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.bias, 'wait');
  assert.match(result.blocked, /Entry/);
  assert.equal(result.strategicBias, 'short');
  assert.equal(result.tacticalBias, 'long');
  assert.deepEqual(result.markerRefs, {});
  assert.equal(result.direction, undefined);
  assert.equal(result.onConfirm, undefined);
  assert.deepEqual(result.deskSections, {'03': 'ภาพใหญ่ยังอ่อน'});
});

test('a short native Replay result cannot replace a longer captured timeframe', () => {
  const asOf = Date.parse('2026-12-02T13:15:00Z') / 1000;
  const bar = (time) => ({time, open: 3500, high: 3520, low: 3490, close: 3505, volume: 5});
  const m5 = Array.from({length: 60}, (_, i) => bar(asOf - (60 - i) * 300));
  const chart = captureChartAnalysis({mode: 'replay', symbol: 'XAUUSD', calendar: 'utc',
    timeframeSeconds: 900, asOf}, [bar(asOf - 900)], [],
    {drawings: [], tables: [], studies: [], current: true}, [{timeframeSeconds: 300, bars: m5}]);
  const updated = withChartAnalysisContext(chart, [{timeframeSeconds: 300, bars: m5.slice(-5)}]);
  assert.equal(updated.contextFrames[0].history.barCount, 60);
});
