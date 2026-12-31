import {utcToBrokerTime} from './engine.ts';
import type {MagicBar} from './magic-plan.ts';

export type PaperTicket={id:string;openedAt:number;entry:number;initialStop:number;stop:number;risk:number;best:number;halfClosed:boolean;realizedGrossR:number;
  closedAt?:number;closePrice?:number;grossR:number;costsR:number;netR?:number;hit2R:boolean;
  /** Optional fields populated by version 3 (H4 Dual) tickets; legacy v2 tickets default to long, weight 1, legacy exit. */
  side?:'long'|'short';weight?:number;exitKind?:'trail'|'tp';target?:number;trailAtr?:number;kind?:'breakout'|'pullback'|'reversal'};
export type PaperRound={id:string;startedAt:number;tickets:PaperTicket[];closedAt?:number;netR?:number};
export type PaperPreview={openedAt:number;entry:number;stop:number;risk:number;add:boolean;side?:'long'|'short';weight?:number;target?:number;trailAtr?:number};
export type PaperPreviewOutcome={kind:'stop'|'tp'|'skip';openedAt:number;side:'long'|'short';entry?:number;stop?:number;exitPrice?:number};
export type DualEntryBarCheck=
 |{status:'skip'}
 |{status:'stop';exitPrice:number;entry:number;stop:number;risk:number;target?:number}
 |{status:'tp';exitPrice:number;entry:number;stop:number;risk:number;target:number}
 |{status:'open';entry:number;stop:number;risk:number;target?:number};
export type PaperBook={rounds:PaperRound[];pending?:{signalTime:number;stop:number;atr:number;add:boolean;side?:'long'|'short';weight?:number;exitKind?:'trail'|'tp';kind?:'breakout'|'pullback'|'reversal'};preview?:PaperPreview;previewOutcome?:PaperPreviewOutcome;lastBarTime:number;stale:boolean;reason:string;
 equityR?:number;peakR?:number;drawdownR?:number;losingStreak?:number;maxLosingStreak?:number};
export type PaperState={version:2;mode:'live'|'replay';symbol:string;startedAt:number;cursor:number;lastBarTime:number;books:{single:PaperBook;add2R:PaperBook};h4:MagicBar[];d1:MagicBar[];updatedAt:number;costPerOz:number;swapRate:number};
export type DualPaperState={version:3;strategy:'h4-dual';mode:'live'|'replay';symbol:string;startedAt:number;cursor:number;lastBarTime:number;books:{breakout:PaperBook;pullback:PaperBook};h4:MagicBar[];d1:MagicBar[];updatedAt:number;costPerOz:number;swapRate:number;shortSwapRate:number};
export type AnyPaperState=PaperState|DualPaperState;
export const PAPER_COST_PER_OZ=.5;
export const PAPER_COST_PCT=.00015;
export const PAPER_SWAP_RATE=.06;
export const PAPER_SHORT_SWAP_RATE=.01;
const H4=14400,DAY=86400;

/** Broker wall clock (New York + 7h). The clock-change hour has no candle, so borrow its neighbour. */
export function brokerTime(utc:number){try{return utcToBrokerTime(utc);}catch{return utcToBrokerTime(utc+3600)-3600;}}
const brokerDay=(utc:number)=>Math.floor(brokerTime(utc)/DAY);
export const paperH4Aligned=(utc:number)=>brokerTime(utc)%H4===0;
function easter(y:number){const a=y%19,b=Math.floor(y/100),c=y%100,h=(19*a+b-Math.floor(b/4)-Math.floor((b-Math.floor((b+8)/25)+1)/3)+15)%30,
 l=(32+2*(b%4)+2*Math.floor(c/4)-h-c%4)%7,m=Math.floor((a+11*h+22*l)/451);
 return Date.UTC(y,Math.floor((h+l-7*m+114)/31)-1,(h+l-7*m+114)%31+1)/1000/DAY;}
/** Gold trades Monday to Friday except Good Friday, Christmas and New Year (with their observed days). */
export function paperTradingDay(day:number){const date=new Date(day*DAY*1000),w=date.getUTCDay(),y=date.getUTCFullYear(),m=date.getUTCMonth()+1,d=date.getUTCDate();
 if(w===0||w===6||day===easter(y)-2)return false;
 if(m===12&&(d===25||(d===24&&w===5)||(d===26&&w===1)))return false;
 return !(m===1&&(d===1||(d===2&&w===1)));}
/** Next H4 slot on the broker wall clock, preserving the input grid offset across market closures. */
export function nextPaperH4BrokerTime(previous:number){
 const next=previous+H4;
 let day=Math.floor(next/DAY);
 if(paperTradingDay(day))return next;
 while(!paperTradingDay(day))day++;
 return day*DAY+((previous%H4)+H4)%H4;
}
/** Expected H4 candles that opened after `from` and had closed by `until`. The 20:00 broker slot is
 * skipped because early-close sessions omit it, so a missing last candle of a day is not detected. */
export function paperMissingH4(from:number,until:number){const end=brokerTime(until);let count=0;
 for(let s=Math.floor(brokerTime(from)/H4)*H4+H4;s+H4<=end;s+=H4)if(s%DAY!==DAY-H4&&paperTradingDay(Math.floor(s/DAY)))count++;
 return count;}
/** Broker day of the latest daily candle that must be closed when this H4 candle closes. */
export function expectedD1Day(h4Time:number){let day=Math.floor((brokerTime(h4Time)+H4-DAY)/DAY);while(!paperTradingDay(day))day--;return day;}
/** The daily candle still owed by the feed, if any. */
export function paperNeedsD1(state:AnyPaperState){const h=state.h4.at(-1),d=state.d1.at(-1);if(!h)return;const due=expectedD1Day(h.time);
 return !d||brokerDay(d.time)<due?due:undefined;}

export function startPaper(mode:'live'|'replay',symbol:string,startedAt:number,h4:readonly MagicBar[],d1:readonly MagicBar[]):PaperState{
 const history=h4.filter(b=>b.time+H4<=startedAt),lastBarTime=history.at(-1)?.time??0;
 const book=():PaperBook=>({rounds:[],lastBarTime,stale:false,reason:'รอสัญญาณ H4 และ D1',equityR:0,peakR:0,drawdownR:0,losingStreak:0,maxLosingStreak:0});
 return{version:2,mode,symbol,startedAt,cursor:startedAt,lastBarTime,books:{single:book(),add2R:book()},
  h4:history,d1:d1.filter(b=>b.time+DAY<=startedAt),updatedAt:startedAt,costPerOz:PAPER_COST_PER_OZ,swapRate:PAPER_SWAP_RATE};}
/** Wilder ATR: simple mean of the first 14 true ranges, then (previous*13 + range)/14. */
export function atrValues(bars:readonly MagicBar[]){const values=Array<number>(bars.length).fill(Number.NaN);let seed=0;
 for(let i=0;i<bars.length;i++){const previous=bars[i-1]?.close??bars[i].open,tr=Math.max(bars[i].high,previous)-Math.min(bars[i].low,previous);
  if(i<13)seed+=tr;else if(i===13)values[i]=(seed+tr)/14;else values[i]=(values[i-1]*13+tr)/14;}
 return values;}
export const trendVote=(d1:readonly MagicBar[],i:number)=>[20,60,120,250].reduce((s,n)=>s+Math.sign(d1[i].close-d1[i-n].close),0);
export function trendPass(d1:readonly MagicBar[],i:number){return i>=250&&!!d1[i]&&trendVote(d1,i)>=2;}
const isOpen=(t:PaperTicket)=>t.closedAt===undefined;
function makeTicket(id:string,entry:number,stop:number,time:number):PaperTicket{return{id,openedAt:time,entry,initialStop:stop,stop,risk:entry-stop,best:entry,halfClosed:false,realizedGrossR:0,grossR:0,costsR:0,hit2R:false};}
/** Round-trip cost per ounce (at least 0.015% of entry) plus swap for each broker midnight held. */
const costsR=(t:PaperTicket,now:number,cost:number,swap:number)=>(Math.max(cost,PAPER_COST_PCT*t.entry)+t.entry*swap*Math.max(0,brokerDay(now)-brokerDay(t.openedAt))/365)/t.risk;
function closeTicket(t:PaperTicket,px:number,bar:number,swap:number,cost:number){const rem=t.halfClosed?.5:1;t.grossR+=rem*(px-t.entry)/t.risk;t.costsR=costsR(t,bar,cost,swap);t.netR=t.grossR-t.costsR;t.closedAt=bar+H4;t.closePrice=px;}
export const enters=(open:number,stop:number,atr:number)=>open-stop>.15*atr;
function processBook(book:PaperBook,bars:readonly MagicBar[],d1:readonly MagicBar[],allowAdd:boolean,cost:number,swap:number){
 const out=structuredClone(book),atr=atrValues(bars),d1Days=d1.map(b=>brokerDay(b.time));
 delete out.preview;out.stale=false;
 for(let i=0;i<bars.length;i++){const b=bars[i];if(b.time<=out.lastBarTime||i<55)continue;
  if(out.lastBarTime&&paperMissingH4(out.lastBarTime,b.time)){out.stale=true;out.reason='ขาดแท่ง H4 ในช่วงที่ตลาดเปิด · หยุดจำลอง รอข้อมูลชดเชย';break;}
  const prevHigh=Math.max(...bars.slice(i-55,i).map(x=>x.high)),breakout=b.close>prevHigh;
  const due=expectedD1Day(b.time),latest=Math.floor((brokerTime(b.time)+H4-DAY)/DAY);
  let di=d1Days.length-1;while(di>=0&&d1Days[di]>latest)di--;
  // A breakout cannot be judged before its daily candle exists. Waiting (instead of skipping the signal)
  // keeps a late daily load identical to having had all the data at once.
  if(breakout&&(d1Days.at(-1)??-Infinity)<due){out.reason='รอแท่ง D1 ที่ปิดแล้วของวันทำการล่าสุด · ยังไม่ประเมินสัญญาณ';break;}
  // A signal on the previous closed H4 enters at this bar's open.
  if(out.pending){const p=out.pending,round=out.rounds.at(-1),id=`${b.time}`;
   if(enters(b.open,p.stop,p.atr)){const ticket=makeTicket(id,b.open,p.stop,b.time);
    if(round&&!round.closedAt)round.tickets.push(ticket);else out.rounds.push({id:`round-${id}`,startedAt:b.time,tickets:[ticket]});}
   out.pending=undefined;
  }
  let current=out.rounds.at(-1);
  for(const t of current?.tickets.filter(isOpen)??[]){
   // Unknown OHLC ordering: the stop set before this bar wins over its +1R.
   if(b.low<=t.stop){closeTicket(t,Math.min(b.open,t.stop),b.time,swap,cost);continue;}
   if(!t.halfClosed&&b.high-t.entry>=t.risk){t.grossR+=.5;t.realizedGrossR=.5;t.halfClosed=true;}
   // Breakeven and the 5×ATR trail use this completed bar and take effect from the next one.
   t.best=Math.max(t.best,b.high);
   if(t.best-t.entry>=t.risk)t.stop=Math.max(t.stop,t.entry);
   if(Number.isFinite(atr[i]))t.stop=Math.max(t.stop,t.best-5*atr[i]);
   if(t.best-t.entry>=2*t.risk)t.hit2R=true;
  }
  current=out.rounds.at(-1);
  if(current&&!current.closedAt&&current.tickets.every(t=>!isOpen(t))){current.closedAt=b.time+H4;current.netR=current.tickets.reduce((s,t)=>s+(t.netR??0),0);
   out.losingStreak=current.netR<0?(out.losingStreak??0)+1:0;out.maxLosingStreak=Math.max(out.maxLosingStreak??0,out.losingStreak);}
  const d1Ready=di>=0&&d1Days[di]>=due,score=di>=250?trendVote(d1,di):0;
  const valid=breakout&&d1Ready&&di>=250&&score>=2&&Number.isFinite(atr[i]);
  const open=current?.tickets.filter(isOpen)??[];
  const addReady=allowAdd&&open.length>0&&open.length<3&&open.every(t=>t.hit2R);
  if(valid&&(open.length===0||addReady))out.pending={signalTime:b.time,stop:b.close-2*atr[i],atr:atr[i],add:open.length>0};
  out.lastBarTime=b.time;
  out.reason=out.pending?'สัญญาณ Buy ยืนยัน · รอเปิด H4 ถัดไป'
   :open.length?`ถือ ${open.length} ไม้${allowAdd?' · เติมได้เมื่อทุกไม้เคยถึง +2R และมีสัญญาณใหม่':''}`
   :!d1Ready?'ข้อมูล D1 ปิดเก่า/ไม่ครบ · งดสัญญาณ':di<250?'ข้อมูล D1 ยังไม่ครบ 251 แท่งปิด · งดสัญญาณ'
   :score<2?`D1 แนวโน้มยังไม่ผ่าน (คะแนน ${score} ต้อง 2 ขึ้นไป)`
   :!breakout?`H4 ยังไม่เบรก · ปิด ${b.close.toFixed(2)} ≤ High ก่อนหน้า 55 แท่ง ${prevHigh.toFixed(2)}`:'ATR ยังไม่พร้อม';
  const equity=out.rounds.flatMap(r=>r.tickets).reduce((sum,t)=>sum+(isOpen(t)
    ?t.grossR+(b.close-t.entry)/t.risk*(t.halfClosed?.5:1)-costsR(t,b.time,cost,swap):(t.netR??0)),0);
  out.equityR=equity;out.peakR=Math.max(out.peakR??0,equity);out.drawdownR=Math.max(out.drawdownR??0,(out.peakR??0)-equity);
 }
 return out;
}
/** `settled` is the time up to which Live data is known to be final; a later candle also proves completion. */
export function paperClosedH4(bars:readonly MagicBar[],now:number,live:boolean,settled=0){const sorted=[...bars].sort((a,b)=>a.time-b.time),newest=sorted.at(-1)?.time??0;
 return sorted.filter(b=>b.time+H4<=now&&(!live||b.time<newest||b.time+H4<=settled));}
export function advancePaper(state:PaperState,h4:readonly MagicBar[],d1:readonly MagicBar[],now:number,settled?:number){
 const live=state.mode==='live';
 // The Replay cursor is the position already evaluated, even while a late D1 holds lastBarTime.
 // Moving behind it drops later bars and rebuilds the books from the start.
 const rewound=!live&&now<state.cursor;
 const seen={h4:rewound?state.h4.filter(b=>b.time+H4<=now):state.h4,d1:rewound?state.d1.filter(b=>b.time+DAY<=now):state.d1};
 const out=rewound?{...startPaper(state.mode,state.symbol,state.startedAt,seen.h4,seen.d1),costPerOz:state.costPerOz,swapRate:state.swapRate}:structuredClone(state);
 // Merge identical timestamps by latest delivered bar.
 const hm=new Map(seen.h4.map(b=>[b.time,b]));for(const b of paperClosedH4(h4,now,live,settled))hm.set(b.time,b);out.h4=[...hm.values()].sort((a,b)=>a.time-b.time);
 const dm=new Map(seen.d1.map(b=>[b.time,b]));for(const b of d1)if(b.time+DAY<=now)dm.set(b.time,b);out.d1=[...dm.values()].sort((a,b)=>a.time-b.time);
 const next=(book:PaperBook,allowAdd:boolean)=>{const result=processBook(book,out.h4,out.d1,allowAdd,out.costPerOz,out.swapRate),p=result.pending;
  // The entry candle may still be forming: only its open is read.
  const bar=p&&!result.stale?h4.filter(b=>b.time>p.signalTime&&b.time<=now).sort((a,b)=>a.time-b.time)[0]:undefined;
  if(p&&bar&&!paperMissingH4(p.signalTime,bar.time)&&enters(bar.open,p.stop,p.atr))result.preview={openedAt:bar.time,entry:bar.open,stop:p.stop,risk:bar.open-p.stop,add:p.add};
  return result;};
 out.books.single=next(out.books.single,false);out.books.add2R=next(out.books.add2R,true);
 const lastComplete=out.h4.at(-1);
 if(live&&lastComplete&&paperMissingH4(lastComplete.time,now)>2)for(const book of Object.values(out.books)){book.stale=true;book.reason='ข้อมูล Live ขาดช่วงล่าสุด · งดสัญญาณจนข้อมูลใหม่มา';delete book.preview;}
 out.lastBarTime=Math.max(out.books.single.lastBarTime,out.books.add2R.lastBarTime);
 // Live time follows completed data, never the wall clock alone.
 out.cursor=live?Math.max(out.startedAt,lastComplete?lastComplete.time+H4:0):now;out.updatedAt=out.cursor;return out;}
export function paperRoundR(round:PaperRound,mark:number|undefined,now:number|undefined,costPerOz=PAPER_COST_PER_OZ,swapRate=PAPER_SWAP_RATE,shortSwapRate=PAPER_SHORT_SWAP_RATE){
 return round.tickets.reduce((sum,t)=>sum+paperTicketTotals(t,mark,now,costPerOz,swapRate,shortSwapRate).totalR,0);}
export function paperTicketTotals(ticket:PaperTicket,mark?:number,now?:number,costPerOz=PAPER_COST_PER_OZ,swapRate=PAPER_SWAP_RATE,shortSwapRate=PAPER_SHORT_SWAP_RATE){
 const weight=ticket.weight??1,sign=ticket.side==='short'?-1:1,swap=ticket.side==='short'?shortSwapRate:swapRate;
 if(!isOpen(ticket))return{realizedR:(ticket.netR??0)*weight,floatingR:0,totalR:(ticket.netR??0)*weight};
 const cost=now===undefined?0:costsR(ticket,now,costPerOz,swap),closedFraction=ticket.halfClosed?.5:0,openFraction=ticket.halfClosed?.5:1;
 const realized=(ticket.realizedGrossR-closedFraction*cost)*weight;
 const floating=((mark===undefined?0:sign*(mark-ticket.entry)/ticket.risk*openFraction)-openFraction*cost)*weight;
 return{realizedR:realized,floatingR:floating,totalR:realized+floating};
}
export function paperTotals(book:PaperBook,mark?:number,now?:number,costPerOz=PAPER_COST_PER_OZ,swapRate=PAPER_SWAP_RATE,shortSwapRate=PAPER_SHORT_SWAP_RATE){const tickets=book.rounds.flatMap(r=>r.tickets),open=tickets.filter(isOpen);
 const totals=tickets.map(t=>paperTicketTotals(t,mark,now,costPerOz,swapRate,shortSwapRate)),realized=totals.reduce((s,t)=>s+t.realizedR,0),floating=totals.reduce((s,t)=>s+t.floatingR,0);
 const openRisk=open.reduce((s,t)=>s+(t.halfClosed?.5:1)*(t.weight??1),0);return{realizedR:realized,floatingR:floating,totalR:realized+floating,rounds:book.rounds.filter(r=>r.closedAt).length,tickets:tickets.length,openTickets:open.length,openRiskR:openRisk,drawdownR:book.drawdownR??0,losingStreak:book.losingStreak??0,maxLosingStreak:book.maxLosingStreak??0};}

// --- Version 3: H4 Dual-Plan Paper Trade (Breakout + Pullback, supports Buy Trail 5 ATR and Sell TP 2R) ---

function dualEma(values:readonly number[],period:number){
 const out=new Float64Array(values.length);if(!values.length)return out;
 const k=2/(period+1);let v=values[0];
 for(let i=0;i<values.length;i++){v+=k*(values[i]-v);out[i]=v;}
 return out;
}
function dualAtr(bars:readonly MagicBar[],period=14){
 const out=new Float64Array(bars.length);if(!bars.length)return out;
 let v=bars[0].high-bars[0].low;
 for(let i=0;i<bars.length;i++){
  const prev=i?bars[i-1].close:bars[0].open,tr=Math.max(bars[i].high,prev)-Math.min(bars[i].low,prev);
  v=i<period?(v*i+tr)/(i+1):v+(tr-v)/period;out[i]=v;
 }
 return out;
}
function dualRoll(values:readonly number[],period:number,max:boolean){
 const out=new Float64Array(values.length).fill(Number.NaN),q:number[]=[];let h=0;
 for(let i=0;i<values.length;i++){
  while(q.length>h&&(max?values[q[q.length-1]]<=values[i]:values[q[q.length-1]]>=values[i]))q.pop();
  q.push(i);if(q[h]<=i-period)h++;if(i>=period-1)out[i]=values[q[h]];
 }
 return out;
}

export function isDualPaperState(state:AnyPaperState|undefined):state is DualPaperState{return state?.version===3;}

export function goldDualBarExit(pos: {side: 1 | -1; stop: number; target?: number}, bar: Pick<MagicBar, 'open' | 'high' | 'low'>, isEntryBar: boolean): {reason: 'stop' | 'tp'; price: number} | null {
  // An existing target already reached at the open precedes all intrabar movement.
  if (!isEntryBar && pos.target !== undefined && pos.side * (bar.open - pos.target) >= 0) {
    return {reason: 'tp', price: pos.target};
  }
  if (pos.side > 0 ? bar.low <= pos.stop : bar.high >= pos.stop) {
    const gapThrough = pos.side * (bar.open - pos.stop) < 0 && !isEntryBar;
    return {reason: 'stop', price: gapThrough ? bar.open : pos.stop};
  }
  if (pos.target !== undefined) {
    const favorable = pos.side > 0 ? bar.high : bar.low;
    if (pos.side * (favorable - pos.target) >= 0) return {reason: 'tp', price: pos.target};
  }
  return null;
}

/** Shared entry-bar decision for H4 Dual: min risk > 0.15 ATR, stop checked before TP (stop wins on same bar). */
export function evaluateDualEntryBar(
 signal:{side:'long'|'short';stop:number;atr:number;exitKind:'trail'|'tp';rr?:number},
 bar:Pick<MagicBar,'open'|'high'|'low'>,
):DualEntryBarCheck{
 const sign=signal.side==='short'?-1:1,entry=bar.open,risk=sign*(entry-signal.stop);
 if(!(risk>.15*signal.atr))return{status:'skip'};
 const target=signal.exitKind==='tp'?entry+sign*(signal.rr??2)*risk:undefined;
 if(sign>0?bar.low<=signal.stop:bar.high>=signal.stop){
  return{status:'stop',exitPrice:signal.stop,entry,stop:signal.stop,risk,...(target!==undefined?{target}:{})};
 }
 if(target!==undefined){
  const fav=sign>0?bar.high:bar.low;
  if(sign*(fav-target)>=0)return{status:'tp',exitPrice:target,entry,stop:signal.stop,risk,target};
 }
 return{status:'open',entry,stop:signal.stop,risk,...(target!==undefined?{target}:{})};
}

export function startDualPaper(mode:'live'|'replay',symbol:string,startedAt:number,h4:readonly MagicBar[],d1:readonly MagicBar[]):DualPaperState{
 const history=h4.filter(b=>b.time+H4<=startedAt),lastBarTime=history.at(-1)?.time??0;
 const book=():PaperBook=>({rounds:[],lastBarTime,stale:false,reason:'รอสัญญาณ H4 สองแผนคู่และ D1 EMA50',equityR:0,peakR:0,drawdownR:0,losingStreak:0,maxLosingStreak:0});
 return{version:3,strategy:'h4-dual',mode,symbol,startedAt,cursor:startedAt,lastBarTime,books:{breakout:book(),pullback:book()},
  h4:history,d1:d1.filter(b=>b.time+DAY<=startedAt),updatedAt:startedAt,costPerOz:PAPER_COST_PER_OZ,swapRate:PAPER_SWAP_RATE,shortSwapRate:PAPER_SHORT_SWAP_RATE};
}

function processDualBook(book:PaperBook,bars:readonly MagicBar[],d1:readonly MagicBar[],slot:'breakout'|'pullback',cost:number,longSwap:number,shortSwap:number){
 const out=structuredClone(book);
 const atr=dualAtr(bars,14),h4E20=dualEma(bars.map(b=>b.close),20);
 const h30=dualRoll(bars.map(b=>b.high),30,true),l30=dualRoll(bars.map(b=>b.low),30,false);
 const l5=dualRoll(bars.map(b=>b.low),5,false),h5=dualRoll(bars.map(b=>b.high),5,true);
 const d1E20=dualEma(d1.map(b=>b.close),20),d1E50=dualEma(d1.map(b=>b.close),50);
 const d1Days=d1.map(b=>brokerDay(b.time));
 delete out.preview;delete out.previewOutcome;out.stale=false;

 for(let i=0;i<bars.length;i++){
  const b=bars[i];if(b.time<=out.lastBarTime||i<30)continue;
  if(out.lastBarTime&&paperMissingH4(out.lastBarTime,b.time)){out.stale=true;out.reason='ขาดแท่ง H4 ในช่วงที่ตลาดเปิด · หยุดจำลอง รอข้อมูลชดเชย';break;}
  const due=expectedD1Day(b.time),latest=Math.floor((brokerTime(b.time)+H4-DAY)/DAY);
  let di=d1Days.length-1;while(di>=0&&d1Days[di]>latest)di--;
  const d1Ready=di>=0&&d1Days[di]>=due;
  if(!d1Ready){out.reason='รอแท่ง D1 ที่ปิดแล้วของวันทำการล่าสุด · ยังไม่ประเมินสัญญาณ';break;}

  if(out.pending){
   const p=out.pending,sign=p.side==='short'?-1:1,risk=sign*(b.open-p.stop);
   if(brokerTime(b.time)===nextPaperH4BrokerTime(brokerTime(p.signalTime))&&risk>.15*p.atr){
    const id=`${slot}-${b.time}`,side=p.side??'long',weight=p.weight??.5,exitKind=p.exitKind??'trail';
    const ticket:PaperTicket={
     id,openedAt:b.time,entry:b.open,initialStop:p.stop,stop:p.stop,risk,best:b.open,
     halfClosed:false,realizedGrossR:0,grossR:0,costsR:0,hit2R:false,
     side,weight,exitKind,kind:p.kind,
     ...(exitKind==='tp'?{target:b.open+sign*2*risk}:{trailAtr:5}),
    };
    out.rounds.push({id:`round-${id}`,startedAt:b.time,tickets:[ticket]});
   }
   out.pending=undefined;
  }

  const current=out.rounds.at(-1);
  for(const t of current?.tickets.filter(isOpen)??[]){
   const sign=t.side==='short'?-1:1,swap=t.side==='short'?shortSwap:longSwap,isEntry=t.openedAt===b.time;
   const hit=goldDualBarExit({side:sign,stop:t.stop,target:t.target},b,isEntry);
   if(hit){
    t.grossR=sign*(hit.price-t.entry)/t.risk;t.costsR=costsR(t,b.time,cost,swap);t.netR=t.grossR-t.costsR;
    t.closedAt=b.time+H4;t.closePrice=hit.price;if(hit.reason==='tp')t.hit2R=true;
    continue;
   }
   t.best=sign>0?Math.max(t.best,b.high):Math.min(t.best,b.low);
   if(t.exitKind==='trail'&&Number.isFinite(atr[i])){
    const q=t.best-sign*(t.trailAtr??5)*atr[i];
    t.stop=sign>0?Math.max(t.stop,q):Math.min(t.stop,q);
   }
   if(sign*(t.best-t.entry)>=2*t.risk)t.hit2R=true;
  }
  if(current&&!current.closedAt&&current.tickets.every(t=>!isOpen(t))){
   current.closedAt=b.time+H4;
   current.netR=current.tickets.reduce((s,t)=>s+(t.netR??0)*(t.weight??1),0);
   out.losingStreak=current.netR<0?(out.losingStreak??0)+1:0;
   out.maxLosingStreak=Math.max(out.maxLosingStreak??0,out.losingStreak);
  }

  const open=current?.tickets.filter(isOpen)??[];
  const reg=di<55?0:(d1[di].close>d1E50[di]?1:-1);
  const bearConf=di>=55&&d1[di].close<d1E50[di]&&d1E20[di]<d1E50[di];
  if(!open.length&&reg!==0&&Number.isFinite(atr[i])&&atr[i]>0){
   if(slot==='breakout'){
    if(reg===1&&b.close>h30[i-1]) out.pending={signalTime:b.time,stop:b.close-2*atr[i],atr:atr[i],add:false,side:'long',weight:.5,exitKind:'trail',kind:'breakout'};
    else if(reg===-1&&bearConf&&b.close<l30[i-1]) out.pending={signalTime:b.time,stop:b.close+2*atr[i],atr:atr[i],add:false,side:'short',weight:.25,exitKind:'tp',kind:'breakout'};
    else if(reg===-1&&b.close>h30[i-1]) out.pending={signalTime:b.time,stop:b.close-2*atr[i],atr:atr[i],add:false,side:'long',weight:.25,exitKind:'trail',kind:'reversal'};
   } else {
    if(reg===1&&l5[i]<h4E20[i]&&b.close>h4E20[i]&&b.close>bars[i-1].high) out.pending={signalTime:b.time,stop:b.close-2*atr[i],atr:atr[i],add:false,side:'long',weight:.5,exitKind:'trail',kind:'pullback'};
    else if(reg===-1&&bearConf&&h5[i]>h4E20[i]&&b.close<h4E20[i]&&b.close<bars[i-1].low) out.pending={signalTime:b.time,stop:b.close+2*atr[i],atr:atr[i],add:false,side:'short',weight:.25,exitKind:'tp',kind:'pullback'};
   }
  }
  out.lastBarTime=b.time;
  out.reason=out.pending?`สัญญาณ ${out.pending.side==='short'?'Sell':'Buy'} (${out.pending.weight}R) ยืนยัน · รอเปิด H4 ถัดไป`
   :open.length?`ถือ ${open[0].side==='short'?'Sell':'Buy'} (${open[0].weight??.5}R) · ${open[0].exitKind==='trail'?'Trail 5 ATR':'TP 2R'}`
   :di<55?'ข้อมูล D1 ยังไม่ครบ 56 แท่งปิด · งดสัญญาณ'
   :reg===1?'โหมดขาขึ้น (D1 > EMA50) · รอแท่งปิด H4'
   :bearConf?'โหมดขาลงยืนยัน (D1 < EMA50 และ EMA20 < EMA50) · รอแท่งปิด H4'
   :'โหมดพักฐาน (D1 ≤ EMA50) · ช่องเบรกรอ Buy กลับตัว';

  const equity=out.rounds.flatMap(r=>r.tickets).reduce((sum,t)=>sum+paperTicketTotals(t,b.close,b.time,cost,longSwap,shortSwap).totalR,0);
  out.equityR=equity;out.peakR=Math.max(out.peakR??0,equity);out.drawdownR=Math.max(out.drawdownR??0,(out.peakR??0)-equity);
 }
 return out;
}

export function advanceDualPaper(state:DualPaperState,h4:readonly MagicBar[],d1:readonly MagicBar[],now:number,settled?:number):DualPaperState{
 const live=state.mode==='live';
 const rewound=!live&&now<state.cursor;
 const seen={h4:rewound?state.h4.filter(b=>b.time+H4<=now):state.h4,d1:rewound?state.d1.filter(b=>b.time+DAY<=now):state.d1};
 const out:DualPaperState=rewound
  ?{...startDualPaper(state.mode,state.symbol,state.startedAt,seen.h4,seen.d1),costPerOz:state.costPerOz,swapRate:state.swapRate,shortSwapRate:state.shortSwapRate}
  :structuredClone(state);
 const hm=new Map(seen.h4.map(b=>[b.time,b]));for(const b of paperClosedH4(h4,now,live,settled))hm.set(b.time,b);out.h4=[...hm.values()].sort((a,b)=>a.time-b.time);
 const dm=new Map(seen.d1.map(b=>[b.time,b]));for(const b of d1)if(b.time+DAY<=now)dm.set(b.time,b);out.d1=[...dm.values()].sort((a,b)=>a.time-b.time);
 const next=(book:PaperBook,slot:'breakout'|'pullback')=>{
  const result=processDualBook(book,out.h4,out.d1,slot,out.costPerOz,out.swapRate,out.shortSwapRate),p=result.pending;
  const bar=p&&!result.stale?h4.filter(b=>b.time>p.signalTime&&b.time<=now).sort((a,b)=>a.time-b.time)[0]:undefined;
  if(p&&bar&&brokerTime(bar.time)===nextPaperH4BrokerTime(brokerTime(p.signalTime))){
   const side=p.side??'long',exitKind=p.exitKind??'trail';
   const checked=evaluateDualEntryBar({side,stop:p.stop,atr:p.atr,exitKind},bar);
   if(checked.status==='open'){
    result.preview={openedAt:bar.time,entry:checked.entry,stop:checked.stop,risk:checked.risk,add:false,side,weight:p.weight,
     ...(checked.target!==undefined?{target:checked.target}:{trailAtr:5})};
   }else{
    result.previewOutcome={kind:checked.status,openedAt:bar.time,side,
     ...(checked.status!=='skip'?{entry:checked.entry,stop:checked.stop,exitPrice:checked.exitPrice}:{})};
    result.reason=checked.status==='stop'
     ?`แท่งเข้าชน SL (${p.stop.toFixed(2)}) แล้ว · รอแท่ง H4 ปิดเพื่อบันทึกผล`
     :checked.status==='tp'
      ?`แท่งเข้าถึงเป้า TP 2R (${checked.exitPrice.toFixed(2)}) แล้ว · รอแท่ง H4 ปิดเพื่อบันทึกผล`
      :'แท่งเข้าเปิดชิด SL เกิน 0.15 ATR · ข้ามไม้นี้';
   }
  }
  return result;
 };
 out.books.breakout=next(out.books.breakout,'breakout');
 out.books.pullback=next(out.books.pullback,'pullback');
 const lastComplete=out.h4.at(-1);
 if(live&&lastComplete&&paperMissingH4(lastComplete.time,now)>2)for(const book of Object.values(out.books)){book.stale=true;book.reason='ข้อมูล Live ขาดช่วงล่าสุด · งดสัญญาณจนข้อมูลใหม่มา';delete book.preview;delete book.previewOutcome;}
 out.lastBarTime=Math.max(out.books.breakout.lastBarTime,out.books.pullback.lastBarTime);
 out.cursor=live?Math.max(out.startedAt,lastComplete?lastComplete.time+H4:0):now;out.updatedAt=out.cursor;return out;
}

export function advanceAnyPaper(state:AnyPaperState,h4:readonly MagicBar[],d1:readonly MagicBar[],now:number,settled?:number):AnyPaperState{
 return isDualPaperState(state)?advanceDualPaper(state,h4,d1,now,settled):advancePaper(state,h4,d1,now,settled);
}
