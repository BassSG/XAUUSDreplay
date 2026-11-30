import type {Bar} from './engine';
import type {Period} from './live-market.ts';
import type {MarketSymbol} from './market-symbol.ts';
export type LivePineFrame = {asOf: number; minutes: Bar[]; nativeHistory?: boolean; replay?: boolean; symbol?: MarketSymbol};
export const maxPineSourceBars = 6000;
export type PineHistoryQuery = {period: Period; before: number; limit: number};
export type PineHistoryLoader = (query: PineHistoryQuery) => Promise<Bar[]>;

export type PineStrategyTrade = {
  entryTime: number;
  exitTime?: number;
  size: number;
  entryPrice: number;
  exitPrice?: number;
  profit?: number;
  entryId?: string;
  exitId?: string;
  status: 'open' | 'closed';
};

export type PineStrategySummary = {
  indicatorId: string;
  indicatorName: string;
  title: string;
  initialCapital: number;
  equity: number;
  netprofit: number;
  grossprofit: number;
  grossloss: number;
  openprofit: number;
  closedTrades: number;
  openTrades: number;
  winTrades: number;
  lossTrades: number;
  maxDrawdown: number;
  trades: PineStrategyTrade[];
};

export type PineAlert = {
  indicatorId: string;
  indicatorName: string;
  type: string;
  id: string;
  message: string;
  title?: string;
  time: number;
  barIndex: number;
};

/** Import paths (`user/library/version`) a source declares, ignoring strings and comments. */
export function scanPineImports(source: string): string[] {
  const tokens = source.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, match => ' '.repeat(match.length));
  const paths: string[] = [];
  for (const match of tokens.matchAll(/^\s*import\s+([^\s]+)/gm)) {
    const path = match[1];
    if (/^[^\s/]+\/[^\s/]+\/\d+$/.test(path) && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

/**
 * Every import must be backed by a library source the user added. Omitting
 * `libraries` (older callers) keeps imports unavailable, so a script that
 * imports without its sources still fails loudly instead of plotting nothing.
 */
/**
 * PineTS 0.13.1 has no v4/v3 runtime and no converter of its own, so those
 * scripts cannot be run here. Converting them silently (rewriting `//@version`
 * or a blanket regex pass) produces values that are wrong without saying so, so
 * this only reports the version and points at the official migration guide.
 */
export function pineVersionError(source: string): string | null {
  const version = source.match(/^\s*\/\/@version\s*=\s*(\d+)\s*$/m)?.[1];
  if (version !== '4' && version !== '3') return null;
  return [
    `สคริปต์ Pine v${version} รันในแอปนี้ไม่ได้: PineTS 0.13.1 รองรับเฉพาะ v5/v6 และไม่มีตัวแปลง v4 ในตัว`,
    'วางได้เฉพาะซอร์สที่ขึ้นต้นด้วย //@version=5 หรือ//@version=6',
    'แปลงเป็น v5/v6 ก่อนวาง ตามคู่มือทางการ https://www.tradingview.com/pine-script-docs/v5/migration-guides/to-pine-version-5/',
    'งานที่ต้องแก้เอง ได้แก่ study() → indicator(), เพิ่ม namespace (ta. math. request. str. ticker.), input() แบบเก่า → input.*(), transp= → color.new(), ลบ iff()/offset(), security() → request.security(), rsi() overload ที่สอง, reserved keywords และค่าเริ่มต้นของวันใน session',
    'แอปนี้ไม่แปลงอัตโนมัติ: การแก้แค่หัว //@version หรือแทนที่ทั้งสคริปต์ด้วย regex จะทำให้ค่าผิดโดยไม่เตือน และตัวแปลงอัตโนมัติของ TradingView เองก็ยังมีเคสที่แปลงไม่ได้ เช่น rsi() overload, iff() ที่ต้องการให้ทุกสาขาถูกคำนวณ, input() ที่ต้องแยกเป็น input.*() และค่าคงที่ของ plot.style_*/hline.style_* ที่ถูกแทนด้วยตัวเลข',
  ].join('\n');
}

export function checkPineIndicator(source: string, libraries?: Record<string, string>) {
  if (source.length > 250000) throw Error('สคริปต์ยาวเกิน 250,000 ตัวอักษร');
  const versionIssue = pineVersionError(source);
  if (versionIssue) throw Error(versionIssue);
  const version = source.match(/^\s*\/\/@version\s*=\s*(\d+)\s*$/m)?.[1];
  if (version !== '5' && version !== '6') throw Error('ใช้ซอร์ส Pine Script ที่มีบรรทัด //@version=5 หรือ //@version=6');
  const missing = scanPineImports(source).filter(path => !libraries?.[path]);
  if (missing.length) throw Error('ไม่พบซอร์สไลบรารีสำหรับ import ' + missing.map(path => `"${path}"`).join(', ') + ' — เพิ่มซอร์สไลบรารีใน Pine Editor');
  const tokens = source.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*/g, match => ' '.repeat(match.length));
  const declaration = /^\s*(indicator|strategy)\s*\(/m.exec(tokens);
  if (!declaration) throw Error('ไม่พบคำประกาศ indicator() หรือ strategy() ในซอร์ส');
  const args = source.slice(declaration.index + declaration[0].length);
  return args.match(/^\s*(?:title\s*=\s*)?["']([^"'\n]+)["']/)?.[1]?.trim().slice(0, 120) || 'Custom Pine';
}
