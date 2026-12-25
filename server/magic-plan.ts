import type {Connect, Plugin} from 'vite';
import {MAX_CHART_ANALYSIS_BODY_BYTES} from './chart-analysis-limits.ts';
import {buildMagicBasis, magicInputSchema, magicPrice, magicSetupName, magicSetupNow, verifyMagicAnswer,
  type MagicBasis, type MagicInput, type MagicReading} from '../src/lib/magic-plan.ts';

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const OPENROUTER_MODEL = 'deepseek/deepseek-v4.1-flash-1214';

const system = `คุณคือหัวหน้าโต๊ะเทรดที่อ่านกราฟเก่งและพูดตรง ระบบคำนวณโซน เทรนด์ และแผนจากกราฟที่ผู้ใช้เปิดอยู่ให้แล้ว
งานของคุณ: เลือกแผนหลักและแผนสำรองจาก setups แล้วเล่าให้เทรดเดอร์เข้าใจในไม่กี่วินาที
ตอบ JSON อย่างเดียว:
{"main":"id แผนหลัก หรือ null","alt":"id แผนสำรอง ควรเป็นอีกฝั่ง หรือ null","stance":"ready|wait|avoid","headline":"ประโยคเดียวไม่เกิน 45 ตัวอักษร บอกสิ่งที่ควรทำตอนนี้","story":"2 ประโยค ตลาดกำลังทำอะไรและทำไมโซนนี้สำคัญ","why":["เหตุผลจากข้อมูลกราฟ 2-3 ข้อ ข้อละไม่เกิน 60 ตัวอักษร"],"caution":"สิ่งที่ทำให้แผนนี้พัง 1 ประโยค"}
กติกา:
- ภาษาไทยที่คนเทรดใช้จริง กระชับ ไม่ซ้ำกันระหว่างช่อง
- ห้ามเขียนตัวเลขราคา ห้ามเขียนเปอร์เซ็นต์หรือโอกาสชนะ และห้ามเขียน id ในข้อความ เพราะหน้าจอแสดงราคาให้แล้ว
- ห้ามอ้างข่าว วอลุ่ม หรืออินดิเคเตอร์ที่ไม่มีในข้อมูล
- ดูช่อง now ของแผนที่เลือก ถ้าราคายังมาไม่ถึงโซนหรือยังไม่ทะลุ ห้ามเขียนว่าราคาเข้าโซน แตะโซน หรือทะลุแล้ว
- ready ใช้เมื่อราคาอยู่ในโซนเข้าแล้วเท่านั้น ถ้ายังไกลใช้ wait ถ้าเงื่อนไขขัดกันมากใช้ avoid
- why ใช้ได้เฉพาะเรื่องใน passed ของแผนที่เลือก ส่วนเรื่องใน failed คือข้อเสีย ให้พูดใน caution ห้ามพูดกลับด้าน
- เรียกโซนของแผนตามช่อง role และเรียกทิศของแต่ละกรอบตาม trends เท่านั้น
- ถ้าคะแนนเท่ากัน เลือกแผนที่กรอบใหญ่หนุน
- เลือกแผนที่ passed มากกว่า เว้นแต่จังหวะแท่งล่าสุดขัดชัดเจน`;

export function magicMessages(input: MagicInput, basis: MagicBasis) {
  const p = (value: number) => magicPrice(value, basis.precision).replaceAll(',', '');
  const data = {
    symbol: input.label, timeframe: basis.timeframe, price: p(basis.price), averageRange: p(basis.atr),
    trends: basis.trends,
    lastBars_OHLC: input.bars.slice(-40).map(([, ...ohlc]) => ohlc.map(p).join(' ')),
    zones: basis.zones.filter(zone => Math.abs(zone.price - basis.price) <= basis.atr * 8)
      .map(zone => ({id: zone.id, low: p(zone.low), high: p(zone.high), sources: zone.sources, holds: zone.holds})),
    setups: basis.setups.map(setup => ({id: setup.id, name: magicSetupName(setup), now: magicSetupNow(setup), zone: setup.zoneId,
      role: setup.kind === 'pullback' ? (setup.side === 'long' ? 'โซนรับ' : 'โซนต้าน')
        : setup.side === 'long' ? 'แนวต้านที่ต้องทะลุ' : 'แนวรับที่ต้องหลุด',
      entry: p(setup.entryLow) + '-' + p(setup.entryHigh), stop: p(setup.stop), tp1: p(setup.tp1),
      rr: setup.rr1.toFixed(1), distanceInAverageRanges: setup.distanceAtr.toFixed(1),
      passed: setup.checks.filter(check => check.ok).map(check => check.label),
      failed: setup.checks.filter(check => !check.ok).map(check => check.label)})),
  };
  return [{role: 'system', content: system}, {role: 'user', content: JSON.stringify(data)}];
}

function failure(status: number) {
  if (status === 401 || status === 403) return 'คีย์ OpenRouter ใช้ไม่ได้ กรุณาตรวจคีย์';
  if (status === 402) return 'เครดิต OpenRouter หมด กรุณาเติมเครดิต';
  if (status === 429) return 'OpenRouter ถูกเรียกถี่เกินไป กรุณารอสักครู่';
  return 'AI ผ่าน OpenRouter ไม่พร้อมใช้งานชั่วคราว';
}

export async function readMagic(input: MagicInput, key: string, send: typeof fetch = fetch, timeoutMs = 22000): Promise<MagicReading> {
  const basis = buildMagicBasis(input);
  if (!basis || !basis.setups.length) throw Error('กราฟช่วงนี้ยังไม่มีโซนพอให้วางแผน');
  const signal = AbortSignal.timeout(timeoutMs);
  let message = failure(0);
  // One retry covers a broken JSON answer or a short provider error.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await send(OPENROUTER_URL, {method: 'POST', redirect: 'manual', signal,
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key},
        body: JSON.stringify({model: OPENROUTER_MODEL, messages: magicMessages(input, basis), max_tokens: 900,
          temperature: .3, reasoning: {enabled: false}, response_format: {type: 'json_object'}, stream: false})});
      if (!response.ok) {
        await response.body?.cancel();
        message = failure(response.status);
        if (response.status < 500) break;
        continue;
      }
      const data = await response.json() as {choices?: {message?: {content?: string}}[]};
      const content = data.choices?.[0]?.message?.content ?? '';
      const reading = verifyMagicAnswer(JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)),
        basis, OPENROUTER_MODEL);
      if (reading) return reading;
      message = 'คำตอบ AI ไม่ผ่านการตรวจกับกราฟ';
    } catch {
      if (signal.aborted) { message = 'AI ใช้เวลานานเกินไป'; break; }
    }
  }
  throw Error(message);
}

/** Same reply for the Worker and the local bridge. */
export async function answerMagic(raw: string, key: string | undefined, send?: typeof fetch): Promise<[number, object]> {
  if (!key) return [503, {error: 'ยังไม่ได้ตั้งค่าคีย์ OpenRouter'}];
  let input;
  try { input = magicInputSchema.safeParse(JSON.parse(raw)); }
  catch { return [400, {error: 'ข้อมูลกราฟไม่ถูกต้อง'}]; }
  if (!input.success) return [400, {error: 'ข้อมูลกราฟไม่ถูกต้อง'}];
  try { return [200, await readMagic(input.data, key, send)]; }
  catch (error) { return [503, {error: (error as Error).message}]; }
}

export function magicBridge(key: string): Plugin {
  const middleware = (base: string): Connect.NextHandleFunction => async (req, res, next) => {
    if (req.url !== base + 'api/magic') return next();
    const reply = (status: number, body: object) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(body));
    };
    const host = req.headers.host ?? '';
    const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    if (!loopback || !/^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host) || req.headers.origin !== 'http://' + host)
      return reply(403, {error: 'เปิดฟีเจอร์นี้ผ่านเว็บในเครื่อง'});
    if (req.method !== 'POST') return reply(405, {error: 'คำขอไม่ถูกต้อง'});
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of req.iterator({destroyOnReturn: false})) {
        const bytes = Buffer.from(chunk);
        size += bytes.byteLength;
        if (size > MAX_CHART_ANALYSIS_BODY_BYTES) { req.resume(); return reply(413, {error: 'ข้อมูลกราฟใหญ่เกินไป'}); }
        chunks.push(bytes);
      }
    } catch { return reply(400, {error: 'อ่านข้อมูลกราฟไม่ได้'}); }
    reply(...await answerMagic(Buffer.concat(chunks).toString('utf8'), key));
  };
  return {name: 'xau-magic',
    configureServer(server) { server.middlewares.use(middleware(server.config.base)); },
    configurePreviewServer(server) { server.middlewares.use(middleware(server.config.base)); }};
}
