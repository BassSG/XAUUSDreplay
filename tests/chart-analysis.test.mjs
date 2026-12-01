import assert from 'node:assert/strict';
import {test} from 'node:test';
import {analyzeChart, analysisPrompt} from '../server/chart-analysis.ts';
import {handleChartAnalysis} from '../server/chart-analysis-worker.ts';
import {captureChartAnalysis, analysisSteps, analysisPathText, resolveChartAnalysisMarks, resolveChartAnalysisPath} from '../src/lib/chart-analysis.ts';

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
const usageURL = 'https://opencode.ai/inference/go/v1/usage';
const eligible = () => Response.json({usage: {
  rolling: {status: 'ok'}, weekly: {status: 'ok'}, monthly: {status: 'ok'},
}});
const result = () => Response.json({choices: [{message: {content: JSON.stringify({
  bias: 'wait', reason: 'All Indy แสดงโซน 3048–3050', watch: '3048–3050',
  confirmation: 'รอ M15 ปิด', invalidation: 'หลุดโซน 3048',
})}}]});

test('Go subscription failure uses only the free model for the same chart', async () => {
  const calls = [];
  const answer = await analyzeChart(chart, 'test-key', 'go', async (url, init) => {
    if (url === usageURL) return eligible();
    calls.push({url, body: JSON.parse(init.body), session: init.headers['x-opencode-session']});
    return calls.length === 1 ? new Response(null, {status: 402}) : result();
  });
  assert.deepEqual(calls.map(call => [call.url, call.body.model]), [
    ['https://opencode.ai/inference/go/openai/v1/chat/completions', 'deepseek-v4.1-flash'],
    ['https://opencode.ai/inference/openai/v1/chat/completions', 'deepseek-v4.1-flash-free'],
  ]);
  assert.equal(calls[0].session, calls[1].session);
  assert.deepEqual(calls[0].body.messages, calls[1].body.messages);
  assert.equal(answer.provider, 'free');
});

test('free-only never calls Go, including when the free model is gone', async () => {
  const calls = [];
  await assert.rejects(analyzeChart(chart, 'test-key', 'free', async (url, init) => {
    calls.push(JSON.parse(init.body).model);
    return new Response(null, {status: 404});
  }), /รุ่นฟรี/);
  assert.deepEqual(calls, ['deepseek-v4.1-flash-free']);
});

test('a working Go response does not consume a fallback call', async () => {
  let calls = 0;
  const answer = await analyzeChart(chart, 'test-key', 'go', async url => {
    if (url === usageURL) return eligible();
    calls++;
    return result();
  });
  assert.equal(calls, 1);
  assert.equal(answer.provider, 'go');
  assert.equal(answer.bias, 'wait');
  assert.equal(answer.watch, '3048–3050');
  assert.equal(answer.invalidation, 'หลุดโซน 3048');
});


test('an inactive or exhausted subscription skips billable inference', async () => {
  for (const noAllowance of [
    () => new Response(null, {status: 403}),
    () => Response.json({usage: {rolling: {status: 'ok'}, weekly: {status: 'ok'}, monthly: {status: 'rate-limited'}}}),
  ]) {
    const calls = [];
    const answer = await analyzeChart(chart, 'test-key', 'go', async (url, init) => {
      if (url === usageURL) return noAllowance();
      calls.push(JSON.parse(init.body).model);
      return result();
    });
    assert.equal(answer.provider, 'free');
    assert.deepEqual(calls, ['deepseek-v4.1-flash-free']);
  }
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
