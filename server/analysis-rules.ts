import type {ChartAnalysis} from '../src/lib/chart-analysis.ts';

export type AnalysisRule = {
  id: string;
  title: string;
  source: string;
  page: string;
  text: string;
};

export type RuleSelection = {
  rules: AnalysisRule[];
  evidence: string[];
  conflicts: string[];
  missing: string[];
};

const bangkokTime = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'medium',
});

const library: Record<string, AnalysisRule> = {
  'SND-POI': {
    id: 'SND-POI', title: 'รอทดสอบโซน Supply/Demand', source: 'SnD by FXTA', page: '4–6, 8, 10',
    text: 'โซน Supply/Demand คือพื้นที่คำสั่งซื้อ/ขายที่ค้างอยู่ ให้รอราคากลับมาทดสอบและมีปฏิกิริยา ( rejection หรือแท่งปิดยืน) ก่อนพิจารณาเข้า ไม่ไล่ราคา',
  },
  'SND-BREAK': {
    id: 'SND-BREAK', title: 'แท่งปิดทะลุโซน = โซนเดิมใช้ไม่ได้', source: 'SnD by FXTA', page: '24–27',
    text: 'เมื่อราคาปิดผ่านโซนเดิม ให้ถือว่าโซนนั้นถูกทำลายหรือสลับบทบาท และต้องรอโซนใหม่ ไม่นับว่าเป็นการยืนยันเดิม',
  },
  'STRUCT-MSS': {
    id: 'STRUCT-MSS', title: 'BOS/MSS ต้องปิดผ่านสวิง', source: 'FUND HUNTER', page: '19–22',
    text: 'การเปลี่ยนโครงสร้าง (MSS/CHoCH) หรือ BOS ใช้แท่งปิดที่ผ่านสวิงจริง หากยังไม่ปิดผ่านให้ถือว่าโครงสร้างเดิมยังอยู่',
  },
  'REV-NECK': {
    id: 'REV-NECK', title: 'รูปแบบกลับตัวต้องมี Neckline', source: 'REVERSAL PATTERNS FHT', page: '2–10',
    text: 'Double Top/Bottom และ Head & Shoulders ใช้ Neckline หรือ MSS เป็นตัวยืนยัน ถ้ายังไม่เกิดให้รอ ไม่เดาว่ากลับตัวแล้ว',
  },
  'PULLBACK-IMPULSE': {
    id: 'PULLBACK-IMPULSE', title: 'เข้าในช่วง Pullback ของ Impulse', source: 'Set-up Dow Theory', page: '3–5, 15',
    text: 'หาImpulse/Pullback ให้ครบก่อน แล้วรอราคากลับมารับ Pullback เพื่อเข้า ไม่เข้าตามหลังราคาวิ่งออกไปแล้ว',
  },
  'IDM-SWEEP': {
    id: 'IDM-SWEEP', title: 'Inducement/Liquidity ถูกกวาดก่อนเข้า', source: 'Set-up Dow Theory', page: '12–15',
    text: 'Inducement คือ Liquidity ที่อยู่ใกล้โซน ให้รอราคากวาด Liquidity นั้นแล้วกลับเข้าโซนก่อน จึงค่อยพิจารณา entry ใต้ Inducement',
  },
  'FIBO-CONFLUENCE': {
    id: 'FIBO-CONFLUENCE', title: 'Fibo ใช้เป็นส่วนเสริมของโซน', source: 'SnD by FXTA', page: '28–31',
    text: 'ระดับ Fibo ใช้เป็นหลักฐานเสริมเมื่อซ้อนกับโซนหรือโครงสร้างเท่านั้น ไม่ใช้ลำพังเป็นเหตุผลเข้า',
  },
  'WYCKOFF-TEST': {
    id: 'WYCKOFF-TEST', title: 'Spring/Upthrust ต้องมี Test', source: 'Wyckoff Method', page: '8–9, 17',
    text: 'Spring หรือ Upthrust ที่ไม่มีแท่งทดสอบ ( Test ) ยังไม่ยืนยันการสะสม/กระจาย และไม่สรุป Phase จากราคาอย่างเดียวโดยไม่มี Volume',
  },
  'RRR-MIN': {
    id: 'RRR-MIN', title: 'กำหนดจุดผิดแผนและ RRR ก่อนเข้า', source: 'SnD by FXTA', page: '31, 68, 74',
    text: 'ต้องระบุราคาที่ทำให้แผนผิดและเป้าหมายให้ชัดก่อนเข้า แหล่งอ้างอิงแนะนำ Risk:Reward ประมาณ 1:3 เป็นแนวทาง ไม่ใช่ข้อบังคับสากล และห้ามแต่งเป้าหมายให้ครบ หากกำหนดจุดผิดแผนหรือเป้าหมายไม่ได้ให้รอ',
  },
  'NO-WAVE-COUNT': {
    id: 'NO-WAVE-COUNT', title: 'ห้ามนับ Elliott Wave จากแท่งไม่พอ', source: 'Elliott Wave & Wyckoff', page: '5',
    text: 'การนับคลื่น Elliott ต้องมีจุดสวิงยืนยันครบตามรูปแบบ หากข้อมูลแท่งไม่พอ ให้พูดถึงโครงสร้าง Impulse/Correction เท่านั้น ไม่ระบุเลขคลื่น',
  },
};

type Zone = {kind: 'supply' | 'demand' | 'structBuy' | 'structSell'; low: number; high: number};

function zonesOf(chart: ChartAnalysis): Zone[] {
  const zones: Zone[] = [];
  for (const indicator of chart.indicators) for (const drawing of indicator.drawings) {
    if (drawing.kind !== 'box' || drawing.low === undefined || drawing.high === undefined) continue;
    const name = (drawing.label ?? '').toUpperCase();
    const kind = /(^|[^A-Z])SS([^A-Z]|$)/.test(name) ? 'structSell'
      : /(^|[^A-Z])SB([^A-Z]|$)/.test(name) ? 'structBuy'
        : /(^|[^A-Z])S([^A-Z]|$)/.test(name) ? 'supply'
          : /(^|[^A-Z])D([^A-Z]|$)/.test(name) ? 'demand' : null;
    if (kind) zones.push({kind, low: drawing.low, high: drawing.high});
  }
  return zones;
}

function swingOf(bars: ChartAnalysis['bars']): 'up' | 'down' | 'range' {
  if (bars.length < 4) return 'range';
  const middle = Math.floor(bars.length / 2);
  const high = (part: typeof bars) => Math.max(...part.map(bar => bar.high));
  const low = (part: typeof bars) => Math.min(...part.map(bar => bar.low));
  const firstHigh = high(bars.slice(0, middle)), lastHigh = high(bars.slice(middle));
  const firstLow = low(bars.slice(0, middle)), lastLow = low(bars.slice(middle));
  if (lastHigh > firstHigh && lastLow > firstLow) return 'up';
  if (lastHigh < firstHigh && lastLow < firstLow) return 'down';
  return 'range';
}

export function selectRuleRefs(sent: readonly string[], refs: readonly string[] | null | undefined) {
  const allowed = new Set(sent);
  return (refs ?? []).filter(id => allowed.has(id));
}

export function selectAnalysisRules(chart: ChartAnalysis): RuleSelection {
  const bars = chart.bars.filter(bar => bar.time < chart.asOf);
  const last = bars.at(-1);
  const zones = zonesOf(chart);
  const swing = swingOf(bars);
  const evidence: string[] = [];
  const conflicts: string[] = [];
  const missing: string[] = [];
  const rules = new Set<string>(['RRR-MIN', 'NO-WAVE-COUNT']);
  evidence.push('แท่งปิดแล้ว ' + bars.length + ' แท่ง ถึงเวลา ' +
    (chart.lastClosedAt ? bangkokTime.format(chart.lastClosedAt * 1000) : 'ไม่ทราบ') +
    ', TF ' + chart.timeframeSeconds + 's');
  if (chart.livePrice) evidence.push('ราคา ' + chart.livePrice.kind + ' ' + chart.livePrice.value + ' เวลา ' +
    bangkokTime.format(chart.livePrice.time * 1000) + ' เป็น tick ระหว่างแท่ง ยังไม่ใช่แท่งปิด');

  if (!last) {
    missing.push('ไม่มีแท่งปิดก่อน asOf');
    return {rules: [], evidence, conflicts, missing};
  }
  evidence.push('ทิศทางเบื้องต้นจาก extrema สองครึ่ง: ' + (swing === 'up' ? 'ขึ้น' : swing === 'down' ? 'ลง' : 'แกว่ง') +
    ' (ยังไม่ยืนยัน HH/HL)');

  // A zone is only broken when the close crosses its edge from the other side.
  // Two closes outside the same edge mean the zone was already gone before.
  const previous = bars.at(-2);
  const broken = previous ? zones.find(zone => (zone.kind === 'supply' || zone.kind === 'structSell')
    ? previous.close <= zone.high && last.close > zone.high
    : previous.close >= zone.low && last.close < zone.low) : undefined;

  if (zones.length) {
    rules.add('SND-POI');
    const inside = zones.find(zone => last.close >= zone.low && last.close <= zone.high);
    const near = zones.find(zone => last.close > zone.high && last.close - zone.high < (zone.high - zone.low) * 0.5)
      ?? zones.find(zone => last.close < zone.low && zone.low - last.close < (zone.high - zone.low) * 0.5);
    if (inside) evidence.push('ราคาปิดในโซน ' + inside.kind + ' ' + inside.low + '–' + inside.high);
    else if (near) evidence.push('ราคาใกล้โซน ' + near.kind + ' ' + near.low + '–' + near.high);
    else evidence.push('มีโซน ' + zones.length + ' โซนแต่ราคายังไม่ทดสอบ');

    const demand = zones.some(zone => zone.kind === 'demand' || zone.kind === 'structBuy');
    const supply = zones.some(zone => zone.kind === 'supply' || zone.kind === 'structSell');
    if (!demand && !supply) missing.push('โซนไม่ระบุฝั่ง Supply/Demand');
    const focus = inside ?? near ?? broken;
    if (focus && ((focus.kind === 'demand' || focus.kind === 'structBuy') ? swing === 'down' : swing === 'up'))
      conflicts.push('โซน ' + focus.kind + ' ขัดกับแนวโน้ม ' + swing + ' — ต้องรอการยืนยัน');
  } else {
    missing.push('ไม่พบโซน S/D หรือ STRUCT ในผลอินดิเคเตอร์');
  }

  if (broken) {
    rules.add('SND-BREAK');
    evidence.push('แท่งล่าสุดปิดข้ามขอบโซน ' + broken.kind + ' (แท่งก่อนหน้าอยู่อีกฝั่ง)');
  }

  const struct = zones.some(zone => zone.kind === 'structBuy' || zone.kind === 'structSell');
  if (struct || swing !== 'range') {
    rules.add('STRUCT-MSS');
    if (!struct) missing.push('ไม่มีกล่อง STRUCT ยืนยันสวิง');
  } else missing.push('ยังไม่พอสำหรับ BOS/MSS');

  if (zones.length && swing !== 'range') rules.add('PULLBACK-IMPULSE');

  const fibo = chart.indicators.flatMap(indicator => indicator.drawings)
    .some(drawing => /%|161|261|423/.test(drawing.label ?? ''));
  if (fibo) {
    rules.add('FIBO-CONFLUENCE');
    evidence.push('มีระดับ Fibo ในผลอินดิเคเตอร์');
  }

  const liquidity = chart.indicators.flatMap(indicator => indicator.drawings)
    .some(drawing => /BSL|SSL/i.test(drawing.label ?? ''));
  if (liquidity) {
    rules.add('IDM-SWEEP');
    evidence.push('มีเส้น Liquidity (BSL/SSL)');
  }

  const priorLow = Math.min(...bars.slice(-20, -1).map(bar => bar.low));
  const priorHigh = Math.max(...bars.slice(-20, -1).map(bar => bar.high));
  if (bars.length >= 20 && last.low < priorLow && last.close > priorLow) {
    rules.add('WYCKOFF-TEST');
    evidence.push('แท่งล่าสุดกวาด low ก่อนแล้วปิดกลับเหนือ low (spring-like)');
  }
  if (bars.length >= 20 && last.high > priorHigh && last.close < priorHigh) {
    rules.add('WYCKOFF-TEST');
    evidence.push('แท่งล่าสุดกวาด high ก่อนแล้วปิดกลับใต้ high (upthrust-like)');
  }

  // Two highs count as a double top only when they are separate swing points with
  // a lower high between them. Adjacent highs are just a flat top and prove nothing.
  const recent = bars.slice(-40);
  const peaks = recent.flatMap((bar, index) => index > 0 && index < recent.length - 1 &&
    bar.high > recent[index - 1].high && bar.high >= recent[index + 1].high
    ? [{index, value: bar.high}] : []);
  const doubleTop = peaks.some((first, i) => peaks.slice(i + 1).some(second => {
    if (second.index - first.index < 3) return false;
    const valley = Math.min(...recent.slice(first.index + 1, second.index).map(bar => bar.high));
    return valley < Math.min(first.value, second.value) &&
      Math.abs(second.value - first.value) <= Math.max(first.value, second.value) * 0.0015;
  }));
  if (doubleTop) {
    rules.add('REV-NECK');
    evidence.push('ยอดสูงสองจุดแยกกันใกล้ระดับเดียวกัน (double-top-like)');
    if (!struct) missing.push('ยังไม่มี MSS/Neckline ยืนยันการกลับตัว');
  }

  return {rules: [...rules].map(id => library[id]), evidence, conflicts, missing};
}
