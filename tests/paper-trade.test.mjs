import test from 'node:test';
import assert from 'node:assert/strict';
import {brokerTimeToUtc} from '../src/lib/engine.ts';
import {advanceAnyPaper, advanceDualPaper, advancePaper, isDualPaperState, paperClosedH4, paperMissingH4, paperTotals, paperTradingDay, startDualPaper, startPaper, trendPass} from '../src/lib/paper-trade.ts';

const days=(from,count)=>{const out=[];for(let day=Date.parse(from)/86400000;out.length<count;day++)if(paperTradingDay(day))out.push(day);return out;};
const calendar=days('2023-01-03',900);
const daily=()=>calendar.map((day,i)=>({time:brokerTimeToUtc(day*86400),open:100+i/10,high:101+i/10,low:99+i/10,close:100+i/10}));
const h4Bars=()=>calendar.slice(300,700).flatMap(day=>[0,4,8,12,16,20].map(hour=>({time:brokerTimeToUtc(day*86400+hour*3600),open:100,high:101,low:99,close:100})));
const closeAt=bar=>bar.time+14400;
// ATR is 2 on the flat series, so a signal closing at 103 puts the stop near 98.7.
function base(){const h4=h4Bars(),d1=daily(),startedAt=closeAt(h4[900]);return{h4,d1,startedAt,state:startPaper('replay','XAUUSD',startedAt,h4,d1)};}
const set=(h4,i,values)=>{h4[i]={...h4[i],...values};};
function signal(h4,open=103){set(h4,1000,{high:104,close:103});set(h4,1001,{open,high:open+.5,low:open-.5,close:open});}
/** Flat candles at one price, so nothing breaks out or stops by accident. */
const flat=(h4,from,to,price)=>{for(let i=from;i<=to;i++)set(h4,i,{open:price,high:price+.5,low:price-.5,close:price});};
function stepped(state,h4,d1,from,to){for(let i=from;i<=to;i++)state=advancePaper(state,h4,d1,closeAt(h4[i]));return state;}

test('D1 vote adds the signs of the 20/60/120/250 changes and needs a score of 2',()=>{
 const d=daily().slice(0,260);assert.equal(trendPass(d,249),false);assert.equal(trendPass(d,250),true);
 d[250].close=d[230].close-1;assert.equal(trendPass(d,250),true);
 d[250].close=d[190].close-1;assert.equal(trendPass(d,250),false);
});

test('entry is the next open, the stop is signal close minus 2 ATR, and risk is measured from the fill',()=>{
 const {h4,d1,state}=base();signal(h4,104);
 const first=advancePaper(state,h4,d1,closeAt(h4[1000]));
 assert.equal(first.books.single.rounds.length,0);
 const {stop,atr}=first.books.single.pending;assert.ok(Math.abs(stop-(103-2*atr))<1e-9);
 const ticket=advancePaper(first,h4,d1,closeAt(h4[1001])).books.single.rounds[0].tickets[0];
 assert.equal(ticket.entry,104);assert.equal(ticket.initialStop,stop);assert.equal(ticket.risk,104-stop);
});

test('the forming entry candle shows entry and SL from its open only',()=>{
 const {h4,d1,state}=base();signal(h4,104);
 const at=h4[1001].time+60,shown=advancePaper(state,h4.slice(0,1002),d1,at);
 const preview=shown.books.single.preview;assert.equal(preview.entry,104);assert.equal(shown.books.single.rounds.length,0);
 const other=h4.slice(0,1002);other[1001]={...other[1001],high:500,low:1,close:2};
 assert.deepEqual(advancePaper(state,other,d1,at).books,shown.books);
});

test('an open that leaves less than 0.15 ATR of risk is skipped',()=>{
 const {h4,d1,state}=base();set(h4,1000,{high:104,close:103});flat(h4,1001,1001,98);
 assert.equal(advancePaper(state,h4,d1,closeAt(h4[1001])).books.single.rounds.length,0);
});

test('whole load and candle-by-candle give identical books, including a first +2R on the signal candle',()=>{
 const {h4,d1,state}=base();signal(h4);
 // +2R is first touched by candle 1002, which is also the breakout that asks for the add.
 set(h4,1002,{open:103,high:113,low:103,close:112});flat(h4,1003,1003,112);
 set(h4,1004,{open:112,high:125,low:112,close:124});flat(h4,1005,1005,124);
 set(h4,1006,{open:124,high:124,low:60,close:61});flat(h4,1007,1010,61);
 const signalOnly=advancePaper(state,h4,d1,closeAt(h4[1002]));
 assert.equal(signalOnly.books.add2R.rounds[0].tickets[0].hit2R,true);assert.equal(signalOnly.books.add2R.pending.add,true);
 assert.equal(signalOnly.books.single.pending,undefined);
 const whole=advancePaper(state,h4,d1,closeAt(h4[1010])),step=stepped(state,h4,d1,1000,1010);
 assert.deepEqual(step.books,whole.books);
 assert.ok(whole.books.add2R.rounds[0].tickets.length>=2);assert.equal(whole.books.single.rounds[0].tickets.length,1);
 assert.equal(whole.books.add2R.rounds[0].tickets[1].openedAt,h4[1003].time);
 assert.ok(whole.books.add2R.rounds[0].closedAt);
 assert.equal(paperTotals(step.books.add2R,61,closeAt(h4[1010])).totalR,paperTotals(whole.books.add2R,61,closeAt(h4[1010])).totalR);
});

test('+1R halves the ticket and breakeven starts on the next candle, not the same one',()=>{
 const {h4,d1,state}=base();signal(h4);set(h4,1001,{open:103,high:108,low:102,close:107});
 const same=advancePaper(state,h4,d1,closeAt(h4[1001])).books.single.rounds[0].tickets[0];
 assert.equal(same.halfClosed,true);assert.equal(same.closedAt,undefined);assert.equal(same.stop,103);
 set(h4,1002,{open:101,high:102,low:100,close:101});
 const next=advancePaper(state,h4,d1,closeAt(h4[1002])).books.single.rounds[0].tickets[0];
 assert.equal(next.closePrice,101,'a gap below the raised stop fills at the open');
});

test('the old stop wins over +1R on one candle and the minimum cost is 0.015 percent of entry',()=>{
 const {h4,d1,state}=base();signal(h4);set(h4,1001,{open:103,high:110,low:97,close:105});
 const ticket=advancePaper(state,h4,d1,closeAt(h4[1001])).books.single.rounds[0].tickets[0];
 assert.equal(ticket.closePrice,ticket.initialStop);assert.equal(ticket.halfClosed,false);
 assert.ok(Math.abs(ticket.costsR-.5/ticket.risk)<1e-9);
 const dear=base();for(const bar of [...dear.h4,...dear.d1])for(const key of ['open','high','low','close'])bar[key]+=4000;
 signal(dear.h4,4103);set(dear.h4,1000,{high:4104,close:4103});set(dear.h4,1001,{open:4103,high:4104,low:4000,close:4001});
 const paid=advancePaper(startPaper('replay','XAUUSD',dear.startedAt,dear.h4,dear.d1),dear.h4,dear.d1,closeAt(dear.h4[1001])).books.single.rounds[0].tickets[0];
 assert.ok(Math.abs(paid.costsR-4103*.00015/paid.risk)<1e-9);
});

test('cap is three simultaneously open tickets',()=>{
 const {h4,d1,state}=base();signal(h4);let price=103;
 for(let i=1002;i<=1030;i++){const next=price+9;set(h4,i,{open:price,high:next+.5,low:price-.5,close:next});price=next;}
 const book=advancePaper(state,h4,d1,closeAt(h4[1030])).books.add2R;
 assert.equal(Math.max(...book.rounds.map(r=>r.tickets.filter(t=>t.closedAt===undefined).length)),3);
});

test('weekends and holidays pass, a long or short hole freezes, and filled data recovers to the same result',()=>{
 const {h4,d1,state}=base();signal(h4);flat(h4,1002,1150,103);
 const full=advancePaper(state,h4,d1,closeAt(h4[1150]));assert.equal(full.books.single.stale,false);
 for(const [from,count] of [[902,1],[950,39],[1020,3]]){
  const holed=[...h4.slice(0,from),...h4.slice(from+count)];
  const stuck=advancePaper(state,holed,d1,closeAt(h4[1150]));assert.equal(stuck.books.single.stale,true,`hole ${from}`);
  assert.deepEqual(advancePaper(stuck,h4,d1,closeAt(h4[1150])).books,full.books);
 }
 const at=(value)=>brokerTimeToUtc(Date.parse(value)/1000);
 assert.equal(paperMissingH4(at('2025-04-17T20:00Z'),at('2025-04-21T00:00Z')),0,'Good Friday');
 assert.equal(paperMissingH4(at('2025-12-24T16:00Z'),at('2025-12-26T00:00Z')),0,'Christmas');
 assert.ok(paperMissingH4(at('2025-06-02T00:00Z'),at('2025-06-04T00:00Z'))>0,'two weekday days');
});

test('a late daily candle holds the breakout instead of dropping it',()=>{
 const {h4,d1,state}=base();signal(h4);flat(h4,1002,1003,103);
 const cut=d1.filter(b=>b.time+86400<h4[1000].time-86400);
 const waiting=advancePaper(state,h4,cut,closeAt(h4[1003]));
 assert.equal(waiting.books.single.lastBarTime,h4[999].time);assert.match(waiting.books.single.reason,/รอแท่ง D1/);
 assert.deepEqual(advancePaper(waiting,h4,d1,closeAt(h4[1003])).books,advancePaper(state,h4,d1,closeAt(h4[1003])).books);
});

test('Live needs proof that the newest candle is complete, not only the wall clock',()=>{
 const {h4}=base(),bars=h4.slice(0,3),now=closeAt(bars[2])+999;
 assert.equal(paperClosedH4(bars,now,true).length,2);
 assert.equal(paperClosedH4(bars,now,true,closeAt(bars[2])-60).length,2);
 assert.equal(paperClosedH4(bars,now,true,closeAt(bars[2])).length,3);
 assert.equal(paperClosedH4(bars,now,false).length,3);
});

test('a repeated advance changes nothing and closed and floating R stay separate',()=>{
 const {h4,d1,state}=base();signal(h4);set(h4,1001,{open:103,high:110,low:103,close:110});
 const result=advancePaper(state,h4,d1,closeAt(h4[1001]));assert.deepEqual(advancePaper(result,h4,d1,closeAt(h4[1001])),result);
 const totals=paperTotals(result.books.single,110,closeAt(h4[1001]));
 assert.equal(totals.openTickets,1);assert.ok(totals.floatingR>0&&totals.realizedR>0);assert.equal(totals.totalR,totals.realizedR+totals.floatingR);
});

test('rewinding behind a Replay position held back by a late D1 keeps nothing from the future',()=>{
 const {h4,d1,state}=base();signal(h4);flat(h4,1002,1011,103);flat(h4,1012,1012,90);
 const stall=closeAt(h4[950]),oldD1=d1.filter(b=>b.time+86400<=stall);
 const at=i=>{const now=closeAt(h4[i]);return{now,bars:h4.slice(0,i+1),d1:d1.filter(b=>b.time+86400<=now)};};
 const run=(from,i,daily)=>{const p=at(i);return advancePaper(from,p.bars,daily??p.d1,p.now);};
 const held=run(state,1100,oldD1);
 assert.ok(held.books.single.lastBarTime<h4[1000].time);assert.equal(held.cursor,closeAt(h4[1100]));
 for(const back of [1001,1005]){
  const rewound=run(held,back),now=closeAt(h4[back]),fresh=run(state,back);
  assert.deepEqual(rewound.books,fresh.books);assert.equal(rewound.cursor,now);
  assert.ok(rewound.h4.every(b=>b.time+14400<=now));assert.ok(rewound.d1.every(b=>b.time+86400<=now));
  for(const t of rewound.books.single.rounds.flatMap(r=>r.tickets))assert.ok(t.openedAt<now&&(t.closedAt??0)<=now);
  assert.deepEqual(run(rewound,1100).books,run(state,1100).books);
 }
 // A paused chart delivers no bars: the saved state alone is cut at the position.
 const full=run(state,1100),cut=advancePaper(full,[],[],closeAt(h4[1005]));
 assert.equal(cut.books.single.rounds[0].closedAt,undefined);assert.ok(full.books.single.rounds[0].closedAt);
 const early=advancePaper(full,[],[],closeAt(h4[800]));assert.equal(early.books.single.rounds.length,0);assert.ok(early.h4.every(b=>b.time<=h4[800].time));
});

test('H4 Dual Paper Trade (v3) supports Buy Trail 5 ATR, Sell TP 2R, 0.5R/0.25R sizing, rewind, and v2 coexistence',()=>{
 const h4=h4Bars(),d1Up=daily(),startedAt=closeAt(h4[900]);
 // Legacy v2 state still advances cleanly through advanceAnyPaper.
 const legacy=startPaper('replay','XAUUSD',startedAt,h4,d1Up);
 assert.equal(isDualPaperState(legacy),false);
 assert.deepEqual(advanceAnyPaper(legacy,h4,d1Up,closeAt(h4[905])),advancePaper(legacy,h4,d1Up,closeAt(h4[905])));

 // Bull breakout Buy 0.5R with Trail 5 ATR (no fixed TP) and trailing stop raised after close.
 set(h4,1000,{high:104,close:103});
 set(h4,1001,{open:103,high:125,low:102.5,close:124});
 set(h4,1002,{open:124,high:124.5,low:100,close:101});
 const dualUp=startDualPaper('replay','XAUUSD',startedAt,h4,d1Up);
 assert.equal(isDualPaperState(dualUp),true);
 const afterEntry=advanceDualPaper(dualUp,h4,d1Up,closeAt(h4[1001]));
 const buyTicket=afterEntry.books.breakout.rounds[0].tickets[0];
 assert.equal(buyTicket.side,'long');assert.equal(buyTicket.weight,.5);assert.equal(buyTicket.exitKind,'trail');
 assert.equal(buyTicket.target,undefined);assert.ok(buyTicket.stop>buyTicket.initialStop,'Trail 5 ATR raises SL for next bar');
 const afterTrailStop=advanceDualPaper(afterEntry,h4,d1Up,closeAt(h4[1002]));
 const closedBuy=afterTrailStop.books.breakout.rounds[0].tickets[0];
 assert.ok(closedBuy.closedAt!==undefined&&closedBuy.closePrice===buyTicket.stop);

 // Bear-confirmed breakout Sell 0.25R with fixed TP 2R (swap 1%/yr) and Replay rewind.
 const h4Bear=h4Bars(),d1Bear=calendar.map((day,i)=>({time:brokerTimeToUtc(day*86400),open:400-i*.5,high:401-i*.5,low:399-i*.5,close:400-i*.5}));
 set(h4Bear,1000,{low:96,close:97});
 set(h4Bear,1001,{open:97,high:97.5,low:80,close:82});
 const dualBear=startDualPaper('replay','XAUUSD',startedAt,h4Bear,d1Bear);
 const sellDone=advanceDualPaper(dualBear,h4Bear,d1Bear,closeAt(h4Bear[1001]));
 const sellTicket=sellDone.books.breakout.rounds[0].tickets[0];
 assert.equal(sellTicket.side,'short');assert.equal(sellTicket.weight,.25);assert.equal(sellTicket.exitKind,'tp');
 assert.ok(sellTicket.target<sellTicket.entry&&sellTicket.initialStop>sellTicket.entry);
 assert.equal(sellTicket.closePrice,sellTicket.target);
 assert.ok(paperTotals(sellDone.books.breakout,82,closeAt(h4Bear[1001]),dualBear.costPerOz,dualBear.swapRate,dualBear.shortSwapRate).realizedR>0);
 // Rewinding before entry removes the future fill.
 const rewound=advanceDualPaper(sellDone,[],[],closeAt(h4Bear[1000]));
 assert.equal(rewound.books.breakout.rounds.length,0);
 assert.equal(rewound.books.breakout.pending?.side,'short');
});
