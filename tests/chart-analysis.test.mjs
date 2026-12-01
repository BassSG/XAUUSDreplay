import assert from 'node:assert/strict';
import {test} from 'node:test';
import {analyzeChart} from '../server/chart-analysis.ts';
import {handleChartAnalysis} from '../server/chart-analysis-worker.ts';
import {captureChartAnalysis} from '../src/lib/chart-analysis.ts';

const chart = {
  mode: 'replay', timeframeSeconds: 900, asOf: 1743412500,
  bars: [{time: 1743411600, open: 3050, high: 3056, low: 3048, close: 3054}],
  indicators: [{name: 'All Indy', drawings: [{kind: 'box', low: 3048, high: 3050}]}],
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

test('capture omits future candles, stale Pine output and unrelated scripts', () => {
  const bar = chart.bars[0];
  const context = {mode: 'replay', timeframeSeconds: 900, asOf: 1743412500};
  const jobs = [{id: 'focus', builtinId: 'ebw-focus-all-indy'}, {id: 'private'}];
  const drawings = [
    {kind: 'box', indicatorId: 'focus', bottom: 3048, top: 3050, text: 'STRUCT', note: 'private'},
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

test('the production API authorizes before contacting OpenCode', async () => {
  let calls = 0;
  const send = async () => { calls++; return result(); };
  const env = {
    XAU_CHART_ANALYSIS_KEY: 'test-key', XAU_CHART_ANALYSIS_PASSCODE: 'test-passcode-1234',
    ANALYSIS_PRIMARY: 'free', ANALYSIS_LIMIT: {limit: async () => ({success: true})},
  };
  const makeRequest = (origin, token) => new Request('https://analysis.example/api/chart-analysis', {
    method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json',
      ...(token ? {Authorization: 'Bearer ' + token} : {})},
    body: JSON.stringify(chart),
  });
  const site = 'https://basssg.github.io';
  const responses = await Promise.all([
    handleChartAnalysis(makeRequest('https://example.org', env.XAU_CHART_ANALYSIS_PASSCODE), env, send),
    handleChartAnalysis(makeRequest(site), env, send),
    handleChartAnalysis(makeRequest(site, 'incorrect-passcode'), env, send),
  ]);
  assert.deepEqual(responses.map(response => response.status), [403, 401, 401]);
  assert.equal(calls, 0);

  const ok = await handleChartAnalysis(makeRequest(site, env.XAU_CHART_ANALYSIS_PASSCODE), env, send);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), site);
  assert.equal((await ok.json()).bias, 'wait');
  assert.equal(calls, 1);
});
