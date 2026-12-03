export type DeskStructureBar = {time: number; open: number; high: number; low: number; close: number};

export type DeskStructureLevel = {
  ref: string;
  kind: 'swing-high' | 'swing-low' | 'range-high' | 'range-low';
  price: number;
  zoneLow: number;
  zoneHigh: number;
  time: number;
  barIndex: number;
  sourceRef: string;
};

const pivotRadius = 2;
const maxSwingsPerSide = 5;

/** Build OHLC-verifiable swing and range levels from the chart's settled bars. */
export function deriveDeskStructure(bars: readonly DeskStructureBar[]): DeskStructureLevel[] {
  if (!bars.length) return [];
  const lastClose = bars.at(-1)!.close;
  const candidates: Omit<DeskStructureLevel, 'ref'>[] = [];
  const highIndex = bars.reduce((best, bar, index) => bar.high > bars[best].high ? index : best, 0);
  const lowIndex = bars.reduce((best, bar, index) => bar.low < bars[best].low ? index : best, 0);
  candidates.push({kind: 'range-high', price: bars[highIndex].high, zoneLow: bars[highIndex].high,
    zoneHigh: bars[highIndex].high, time: bars[highIndex].time, barIndex: highIndex,
    sourceRef: 'sb' + (highIndex + 1) + '.high'});
  candidates.push({kind: 'range-low', price: bars[lowIndex].low, zoneLow: bars[lowIndex].low,
    zoneHigh: bars[lowIndex].low, time: bars[lowIndex].time, barIndex: lowIndex,
    sourceRef: 'sb' + (lowIndex + 1) + '.low'});

  const swingHighs: Omit<DeskStructureLevel, 'ref'>[] = [];
  const swingLows: Omit<DeskStructureLevel, 'ref'>[] = [];
  for (let index = pivotRadius; index < bars.length - pivotRadius; index++) {
    const bar = bars[index];
    const left = bars.slice(index - pivotRadius, index);
    const right = bars.slice(index + 1, index + pivotRadius + 1);
    if (left.every(item => bar.high > item.high) && right.every(item => bar.high > item.high)) {
      swingHighs.push({kind: 'swing-high', price: bar.high, zoneLow: Math.max(bar.open, bar.close),
        zoneHigh: bar.high, time: bar.time, barIndex: index, sourceRef: 'sb' + (index + 1) + '.high'});
    }
    if (left.every(item => bar.low < item.low) && right.every(item => bar.low < item.low)) {
      swingLows.push({kind: 'swing-low', price: bar.low, zoneLow: bar.low,
        zoneHigh: Math.min(bar.open, bar.close), time: bar.time, barIndex: index,
        sourceRef: 'sb' + (index + 1) + '.low'});
    }
  }
  const nearest = (a: Omit<DeskStructureLevel, 'ref'>, b: Omit<DeskStructureLevel, 'ref'>) =>
    Math.abs(a.price - lastClose) - Math.abs(b.price - lastClose) || b.time - a.time;
  candidates.push(...swingHighs.sort(nearest).slice(0, maxSwingsPerSide));
  candidates.push(...swingLows.sort(nearest).slice(0, maxSwingsPerSide));

  return candidates.sort((a, b) => nearest(a, b) || a.time - b.time)
    .map((level, index) => ({...level, ref: 'sr' + (index + 1)}));
}
