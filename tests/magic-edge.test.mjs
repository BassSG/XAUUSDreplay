import test from 'node:test';
import assert from 'node:assert/strict';
import {brokerTimeToUtc} from '../src/lib/engine.ts';
import {paperTradingDay} from '../src/lib/paper-trade.ts';
import {MAGIC_EDGE, evaluateMagicEdge, magicEdgeBars, magicEdgeDrawings, magicEdgeGroup, magicEdgeOverdue, magicEdgeTooEarly, tradingStopped} from '../src/lib/magic-edge.ts';

const H4=14400;
const calendar=[];for(let day=Date.parse('2023-01-03')/86400000;calendar.length<420;day++)if(paperTradingDay(day))calendar.push(day);
const slots=calendar.slice(300).flatMap(day=>[0,4,8,12,16,20].map(hour=>brokerTimeToUtc(day*86400+hour*3600)));
const daily=(step=.1)=>calendar.map((day,i)=>{const close=100+i*step;return{time:brokerTimeToUtc(day*86400),open:close,high:close+1,low:close-1,close};});
const flat=()=>slots.map(time=>({time,open:100,high:101,low:99,close:100}));
const S=300,closeAt=i=>slots[i]+H4; // signal candle index; ATR is 2 on the flat series
const broken=()=>{const h4=flat();h4[S]={...h4[S],high:103.5,close:103};return h4;};
const at=(h4,i,now=closeAt(i),d1=daily(),chart)=>evaluateMagicEdge(magicEdgeBars({h4:h4.slice(0,i+1),d1},now,chart),now);
const candle=(time,values)=>({time,volume:0,open:103,high:103.2,low:102.8,close:103,...values});

test('waits for a close above the 55-candle high; a wick alone is not a confirmation',()=>{
 const h4=flat();h4[S]={...h4[S],high:108,close:100.5};
 const plan=at(flat(),S);
 assert.equal(plan.state,'wait');assert.equal(plan.trigger,101);assert.equal(plan.votes,4);assert.equal(plan.estimate,true);
 assert.equal(at(h4,S).state,'wait');
 assert.equal(at(broken(),S-1).state,'wait');
});

test('a confirmed close gives Buy with SL 2 ATR under the close and TP 2R from the real open',()=>{
 const h4=broken(),wait=at(h4,S),risk=wait.levels.entry-wait.levels.stop;
 assert.equal(wait.state,'go');assert.equal(wait.levels.entry,103);assert.equal(wait.validUntil,undefined);
 assert.ok(risk>4&&risk<4.8);assert.ok(Math.abs(wait.levels.target-103-2*risk)<1e-9);
 const chart={bars:[candle(slots[S]),candle(slots[S+1],{open:104,high:104.2,low:103.8,close:104})],seconds:H4,live:true,settled:closeAt(S)};
 const go=at(h4,S,slots[S+1]+60,daily(),chart);
 assert.equal(go.state,'go');assert.equal(go.levels.entry,104);assert.equal(go.levels.stop,wait.levels.stop);
 assert.ok(Math.abs(go.levels.target-(104+2*(104-go.levels.stop)))<1e-9);assert.equal(go.validUntil,slots[S+1]+H4);
});

test('no Buy while fewer than three of four daily comparisons point up, and it names the close that would change that',()=>{
 const plan=at(broken(),S,closeAt(S),daily(-.1));
 assert.equal(plan.state,'off');assert.equal(plan.votes,0);assert.equal(plan.trendUp,false);assert.ok(plan.trendAbove>0);assert.equal(plan.levels,undefined);
 const d1=daily(),i=d1.findLastIndex(bar=>bar.time+86400<=closeAt(S));
 d1[i]={...d1[i],close:d1[i-20].close-.01};assert.equal(at(broken(),S,closeAt(S),d1).votes,3);assert.equal(at(broken(),S,closeAt(S),d1).state,'go');
 d1[i]={...d1[i],close:d1[i-60].close-.01};assert.equal(at(broken(),S,closeAt(S),d1).votes,2);assert.equal(at(broken(),S,closeAt(S),d1).state,'off');
});

test('an unfinished daily candle never votes',()=>{
 const d1=daily(),i=d1.findIndex(bar=>bar.time+86400>closeAt(S-3));d1[i]={...d1[i],close:1};
 assert.equal(at(flat(),S-3,closeAt(S-3),d1).votes,4);
});

test('one round at a time: open, then done at TP or SL, with SL first inside one candle',()=>{
 const run=values=>{const h4=broken();h4[S+1]={...h4[S+1],open:103,high:103.2,low:102.8,close:103};
  return at(h4,S+1,slots[S+2]+60,daily(),{bars:[candle(slots[S+1]),candle(slots[S+2],values)],seconds:H4,live:true,settled:closeAt(S+1)});};
 assert.equal(run({}).state,'open');assert.equal(run({}).levels.openedAt,slots[S+1]);
 assert.deepEqual([run({high:120}).state,run({high:120}).result],['done','target']);
 assert.deepEqual([run({low:90}).state,run({low:90}).result],['done','stop']);
 assert.equal(run({high:120,low:90}).result,'stop');
 // A stronger breakout while the round is open must not start a second one.
 const h4=broken();h4[S+1]={...h4[S+1],open:103,high:105,low:102.8,close:104.8};
 assert.equal(at(h4,S+1).state,'open');assert.equal(at(h4,S+1).levels.signalTime,slots[S]);
});

test('an open right at the stop is skipped',()=>{
 const plan=at(broken(),S,slots[S+1]+60,daily(),{bars:[candle(slots[S]),candle(slots[S+1],{open:98.8,high:99,low:98.7,close:98.9})],seconds:H4,live:true,settled:closeAt(S)});
 assert.equal(plan.state,'skip');assert.equal(plan.levels,undefined);
});

test('rewinding Replay judges only what was closed at that time',()=>{
 const h4=broken(),source={h4,d1:daily()};
 for(const i of [S-1,S,S+1]) assert.deepEqual(evaluateMagicEdge(magicEdgeBars(source,closeAt(i)),closeAt(i)),at(h4,i));
 assert.equal(magicEdgeBars(source,closeAt(S)-1).h4.at(-1).time,slots[S-1]);
});

test('the open chart continues an older download, on H4 and on smaller candles',()=>{
 const h4=broken(),cut=S-14,d1=daily(),old=d1.filter(bar=>bar.time+86400<=closeAt(cut)),now=closeAt(S);
 const chart=h4.slice(cut-3,S+1).map(bar=>({...bar,volume:0}));
 const small=chart.flatMap(bar=>[0,1,2,3].map(n=>({time:bar.time+n*3600,volume:0,open:bar.open,high:bar.high,low:bar.low,close:n===3?bar.close:bar.open})));
 for(const [bars,seconds] of [[chart,H4],[small,3600]]){
  const got=magicEdgeBars({h4:h4.slice(0,cut+1),d1:old},now,{bars,seconds,live:false});
  assert.deepEqual(got.h4,h4.slice(0,S+1));assert.equal(got.forming,undefined);
  assert.ok(got.d1.length>old.length);assert.ok(got.d1.every((bar,i)=>bar.time===d1[i].time));
  assert.equal(evaluateMagicEdge(got,now).lastClosedAt,now);
 }
});

test('a Live candle that is not settled yet stays forming',()=>{
 const h4=broken(),bars=h4.slice(S-3,S+1).map(bar=>({...bar,volume:0})),source={h4:h4.slice(0,S),d1:daily()};
 const before=magicEdgeBars(source,closeAt(S)+1,{bars,seconds:H4,live:true,settled:closeAt(S-1)});
 assert.equal(before.h4.at(-1).time,slots[S-1]);assert.equal(before.forming.close,103);
 assert.equal(magicEdgeBars(source,closeAt(S)+1,{bars,seconds:H4,live:true,settled:closeAt(S)}).h4.at(-1).time,slots[S]);
});

test('an early holiday close counts once trading has stopped, also from 1m candles',()=>{
 const friday=slots.findIndex((time,i)=>i>S&&slots[i+1]-time>2*86400),h4=flat(),d1=daily(),now=closeAt(friday)+86400;
 // The feed keeps the last H4 and D1 to itself; trading stopped 36 minutes into that candle.
 const source={h4:h4.slice(0,friday),d1:d1.filter(bar=>bar.time<=slots[friday-6])};
 const bars=Array.from({length:276},(_,i)=>({time:slots[friday-1]+i*60,volume:0,open:100,high:101,low:99,close:i===275?100.5:100}));
 const chart={bars,seconds:60,live:true},open=magicEdgeBars(source,now,{...chart,settled:bars.at(-1).time+60}),closed=magicEdgeBars(source,now,chart);
 assert.equal(open.h4.at(-1).time,slots[friday-1]);
 assert.equal(closed.h4.at(-1).time,slots[friday]);assert.equal(closed.h4.at(-1).close,100.5);
 assert.equal(closed.d1.length,open.d1.length+1);assert.equal(closed.d1.at(-1).time,slots[friday-5]);
});

test('trading has stopped only when the market is closed and the candles reach its last quote',()=>{
 const quote={status:'closed',time:10000};
 assert.equal(tradingStopped(quote,9900),true);assert.equal(tradingStopped(quote,9960),true);
 assert.equal(tradingStopped(quote,9780),false);// a minute is still missing
 assert.equal(tradingStopped(quote,10020),false);// trading went on after that quote
 assert.equal(tradingStopped({...quote,status:'live'},9900),false);assert.equal(tradingStopped({...quote,status:'stale'},9900),false);
 assert.equal(tradingStopped(null,9900),false);assert.equal(tradingStopped(quote),false);
});

test('only the oldest Replay dates have too little history for the plan',()=>{
 assert.equal(magicEdgeTooEarly(Date.UTC(2021,0,20)/1000),true);assert.equal(magicEdgeTooEarly(Date.UTC(2021,2,1)/1000),false);
 assert.equal(magicEdgeTooEarly(Date.UTC(2026,10,11)/1000),false);
});

test('a daily candle built from H4 starts at broker midnight, also after a late open',()=>{
 const h4=flat(),day=h4.findIndex((_,i)=>i>S&&i%6===0),late=h4.filter((_,i)=>i!==day).slice(0,day+5),d1=daily();
 const until=late.at(-1).time+H4,got=magicEdgeBars({h4:late,d1:d1.filter(bar=>bar.time<h4[day].time)},until);
 assert.equal(got.d1.at(-1).time,h4[day].time);assert.equal(d1.find(bar=>bar.time===h4[day].time)?.time,h4[day].time);
});

test('short history falls back, missing candles say so, and a newer H4 is requested',()=>{
 const h4=flat(),d1=daily();
 assert.equal(evaluateMagicEdge(magicEdgeBars({h4:h4.slice(S-100,S+1),d1},closeAt(S)),closeAt(S)),undefined);
 assert.equal(evaluateMagicEdge(magicEdgeBars({h4:h4.slice(0,S+1),d1:d1.slice(-100)},closeAt(S)),closeAt(S)),undefined);
 assert.equal(at(h4,S,closeAt(S+2)).state,'data');
 assert.equal(at(h4.filter((_,i)=>i<S-40||i>S-28),S-11,closeAt(S)).state,'data');
 assert.equal(magicEdgeOverdue(slots[S],closeAt(S)),false);assert.equal(magicEdgeOverdue(slots[S],closeAt(S+1)),true);
 const friday=slots.findIndex((time,i)=>i>S&&slots[i+1]-time>2*86400);
 assert.equal(magicEdgeOverdue(slots[friday],slots[friday]+86400),false);
});

test('pinning draws one position in Live and three dashed levels in Replay under one group',()=>{
 const levels={signalTime:7,openedAt:8,entry:100,stop:96,target:108},live=magicEdgeDrawings(levels,1000,60,false,{scope:'chart',chartPeriod:'4h'},()=>'a');
 assert.equal(live.length,1);assert.equal(live[0].kind,'long');assert.deepEqual(live[0].points.map(point=>point.price),[100,108,96]);assert.equal(live[0].scope,'chart');
 const replay=magicEdgeDrawings(levels,1000,60,true);
 assert.deepEqual(replay.map(item=>item.text),['BUY 100.00','SL 96.00','TP 108.00']);
 assert.ok([...live,...replay].every(item=>item.group===magicEdgeGroup(levels)&&item.group==='magic-edge-7'));
 assert.equal(MAGIC_EDGE.reward,2);
});
