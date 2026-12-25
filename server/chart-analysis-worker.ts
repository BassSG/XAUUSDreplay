import {analyzeChart} from './chart-analysis.ts';
import {handleDeskCalendarRequest} from './desk-calendar.ts';
import {answerMagic} from './magic-plan.ts';
import {MAX_CHART_ANALYSIS_BODY_BYTES} from './chart-analysis-limits.ts';
import {chartAnalysisSchema} from '../src/lib/chart-analysis.ts';

type Env = {
  XAU_CHART_ANALYSIS_KEY?: string;
  ANALYSIS_PRIMARY?: string;
  OPENROUTER_API_KEY?: string;
  ANALYSIS_LIMIT: {limit: (options: {key: string}) => Promise<{success: boolean}>};
};

const webOrigin = 'https://basssg.github.io';

async function readBounded(body: ReadableStream<Uint8Array> | null) {
  if (!body) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0, raw = '';
  for (;;) {
    const {value, done} = await reader.read();
    if (done) return raw + decoder.decode();
    size += value.byteLength;
    if (size > MAX_CHART_ANALYSIS_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    raw += decoder.decode(value, {stream: true});
  }
}

export async function handleChartAnalysis(request: Request, env: Env, send: typeof fetch = (input, init) => globalThis.fetch(input, init)) {
  if (new URL(request.url).pathname === '/api/desk-calendar') {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    return handleDeskCalendarRequest(request, {origin: webOrigin, rateKey: ip + ':desk-calendar',
      rateLimit: async key => (await env.ANALYSIS_LIMIT.limit({key})).success, send});
  }
  const headers = {
    'Access-Control-Allow-Origin': webOrigin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Cache-Control': 'no-store', Vary: 'Origin',
  };
  const reply = (status: number, body: object) => Response.json(body, {status, headers});
  const magic = new URL(request.url).pathname === '/api/magic';
  if (!magic && new URL(request.url).pathname !== '/api/chart-analysis') return new Response(null, {status: 404});
  if (request.headers.get('Origin') !== webOrigin) return new Response(null, {status: 403});
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
  if (request.method !== 'POST' || request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json')
    return reply(405, {error: 'คำขอวิเคราะห์ไม่ถูกต้อง'});
  const limit = await env.ANALYSIS_LIMIT.limit({key: request.headers.get('CF-Connecting-IP') || 'unknown'});
  if (!limit.success) return reply(429, {error: 'ส่งคำขอถี่เกินไป กรุณารอสักครู่'});
  if (magic) {
    const raw = await readBounded(request.body).catch(() => '');
    if (raw === null) return reply(413, {error: 'ข้อมูลกราฟใหญ่เกินไป'});
    return reply(...await answerMagic(raw, env.OPENROUTER_API_KEY, send));
  }
  if (!env.OPENROUTER_API_KEY && !env.XAU_CHART_ANALYSIS_KEY)
    return reply(503, {error: 'บริการวิเคราะห์ยังไม่พร้อมใช้งาน'});
  let chart;
  try {
    const raw = await readBounded(request.body);
    if (raw === null) return reply(413, {error: 'ข้อมูลกราฟใหญ่เกินไป'});
    chart = chartAnalysisSchema.safeParse(JSON.parse(raw));
  } catch {
    return reply(400, {error: 'ข้อมูลกราฟไม่ถูกต้อง'});
  }
  if (!chart.success) return reply(400, {error: 'ข้อมูลกราฟไม่ถูกต้อง'});
  try {
    const upstream: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      try {
        const response = await send(input, init);
        if (!response.ok) console.warn('Chart analysis upstream', path, response.status);
        return response;
      } catch (error) {
        console.warn('Chart analysis transport', path, error instanceof Error ? error.name : 'Error');
        throw error;
      }
    };
    const result = env.OPENROUTER_API_KEY
      ? await analyzeChart(chart.data, env.OPENROUTER_API_KEY, 'openrouter', upstream)
      : await analyzeChart(chart.data, env.XAU_CHART_ANALYSIS_KEY!,
        env.ANALYSIS_PRIMARY === 'go' ? 'go' : 'free', upstream);
    return reply(200, result);
  } catch (error) {
    return reply(503, {error: (error as Error).message});
  }
}

export default {fetch(request: Request, env: Env) { return handleChartAnalysis(request, env); }};
