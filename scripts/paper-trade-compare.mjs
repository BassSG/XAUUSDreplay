// Offline, read-only comparison of paper-trade entries with Neon add-tickets.csv.
// Run from the project root: npm run paper:compare -- <path to add-tickets.csv>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {brokerTimeToUtc} from '../src/lib/engine.ts';
import {advancePaper,startPaper} from '../src/lib/paper-trade.ts';

const root=process.cwd();
const reference=process.argv[2];
if(!reference){console.error('Usage: npm run paper:compare -- <path to add-tickets.csv>');process.exit(1);}
const load=(prefix)=>{const dir=fs.readdirSync(path.join(root,'public/data')).find(name=>name.startsWith(prefix));
 if(!dir)throw Error(`Local dataset not found: ${prefix}`);
 return fs.readdirSync(path.join(root,'public/data',dir)).filter(name=>name.endsWith('.json.gz')).sort()
  .flatMap(name=>JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root,'public/data',dir,name)))));};
const parseTime=(value)=>{const [date,time]=value.split(' ');return brokerTimeToUtc(Date.parse(`${date}T${time}:00Z`)/1000);};
const h4=load('eightcap-4h-'),d1=load('eightcap-1d-');
const startedAt=h4[299].time+14400,localEnd=h4.at(-1).time+14400;
let state=startPaper('replay','XAUUSD',startedAt,h4,d1);
state=advancePaper(state,h4,d1,localEnd);
const byMode={single:state.books.single.rounds.flatMap(round=>round.tickets).filter(ticket=>ticket.closedAt),
 add2R:state.books.add2R.rounds.flatMap(round=>round.tickets).filter(ticket=>ticket.closedAt)};
const [header,...lines]=fs.readFileSync(reference,'utf8').trim().split(/\r?\n/);const columns=header.split(',');
const raw=lines.map(line=>Object.fromEntries(line.split(',').map((v,i)=>[columns[i],v])));
const referenceLastEntry=Math.max(...raw.map(r=>parseTime(r.entry_broker_time))),comparisonEntryEnd=referenceLastEntry+4*3600;
const rules=[['single','1 ticket'],['add2R','3 tickets add at +2R']];
const report={source:{reference,path:'public/data/eightcap-4h-569bb79832b6 + eightcap-1d-ec0b7382b48d',
 h4Start:h4[0].time,h4End:localEnd,d1Start:d1[0].time,d1End:d1.at(-1).time,simulationStart:startedAt,
 referenceLastEntryWallTime:new Date(referenceLastEntry*1000).toISOString(),entryComparisonEndWithOneH4Tolerance:new Date(comparisonEntryEnd*1000).toISOString()},rules:{}};
for(const [mode,rule]of rules){
 const ref=raw.filter(r=>r.rule===rule).map(r=>({...r,time:parseTime(r.entry_broker_time),entry:+r.entry,ticketR:+r.ticket_R,roundR:+r.round_total_R}))
  .filter(r=>r.time>=startedAt&&r.time<=localEnd);
 const sim=byMode[mode].filter(t=>t.openedAt>=startedAt&&t.openedAt<=comparisonEntryEnd);
 const unused=new Set(sim.map((_,i)=>i));let exact=0,timeOnly=0,priceOnly=0,offsets={},unmatched=[],rMismatches=[],matched=[];
 for(const r of ref){let closest=-1,delta=Infinity;for(const i of unused){const d=Math.abs(sim[i].openedAt-r.time);if(d<delta){delta=d;closest=i;}}
  if(closest<0){unmatched.push({referenceTime:r.entry_broker_time,entry:r.entry,reason:'no remaining local ticket'});continue;}
  const t=sim[closest],priceDiff=Math.abs(t.entry-r.entry),offsetHours=(r.time-t.openedAt)/3600;
  if(delta===0&&priceDiff<=.01){exact++;if(Math.abs((t.netR??0)-r.ticketR)>.02)rMismatches.push({time:r.entry_broker_time,csvTicketR:r.ticketR,localNetR:+(t.netR??0).toFixed(3)});unused.delete(closest);continue;}
  if(delta===0){timeOnly++;unused.delete(closest);unmatched.push({referenceTime:r.entry_broker_time,entry:r.entry,localTime:new Date(t.openedAt*1000).toISOString(),localEntry:t.entry,reason:'timestamp matches, entry price differs'});continue;}
  if(delta<=14400&&priceDiff<=.01){priceOnly++;offsets[offsetHours]=(offsets[offsetHours]??0)+1;
   const stopDiff=+(Math.abs(t.initialStop-(+r.stop)).toFixed(2)),rDiff=+Math.abs((t.netR??0)-r.ticketR).toFixed(3);
   matched.push({time:r.entry_broker_time,utcOffsetHours:offsetHours,entry:r.entry,stopDifference:stopDiff,csvTicketR:r.ticketR,localNetR:+(t.netR??0).toFixed(3),rDifference:rDiff});
   if(rDiff>.02)rMismatches.push(matched.at(-1));unused.delete(closest);continue;}
  unmatched.push({referenceTime:r.entry_broker_time,entry:r.entry,localTime:new Date(t.openedAt*1000).toISOString(),localEntry:t.entry,offsetHours,reason:delta>14400?'no entry within one H4 bar':'entry price differs'});
 }
 report.rules[mode]={referenceRule:rule,referenceTickets:ref.length,localClosedTickets:sim.length,exactTimeAndPrice:exact,
  sameTimeDifferentPrice:timeOnly,withinOneH4AndSamePrice:priceOnly,referenceDifferent:ref.length-exact-priceOnly,
  localDifferent:sim.length-exact-priceOnly,brokerTimeOffsetHours:offsets,
  sameEntryAndInitialStopMatches:matched.filter(x=>x.stopDifference<=.02).length,
  sameEntryButInitialStopDifferent:matched.filter(x=>x.stopDifference>.02).length,
  sameEntryMatchedTicketRDiffs:rMismatches.length,firstTicketRDiffs:rMismatches.slice(0,12),
  simulatedClosedNetR:+sim.reduce((s,t)=>s+(t.netR??0),0).toFixed(3),referenceTicketNetR:+ref.reduce((s,t)=>s+t.ticketR,0).toFixed(3),
  referenceRoundNetR:+[...new Map(ref.map(r=>[r.round,r.roundR])).values()].reduce((s,v)=>s+v,0).toFixed(3),
  examples:unmatched.slice(0,12)};
}
const outDir=path.join(root,'output','paper-trade');fs.mkdirSync(outDir,{recursive:true});
fs.writeFileSync(path.join(outDir,'comparison.json'),JSON.stringify(report,null,2));
const md=['# Paper Trade vs Neon add-tickets.csv','',`Full simulation window: ${new Date(startedAt*1000).toISOString()} to ${new Date(localEnd*1000).toISOString()}`,
 `Entry comparison window ends one H4 after the CSV’s latest entry: ${new Date(comparisonEntryEnd*1000).toISOString()}.`,
 'CSV broker time (New York + 7h) is converted to UTC with the app’s brokerTimeToUtc. “Within one H4” permits a ±4 hour difference only when entry prices match within $0.01/oz.',
 'Local bars start in January 2021; CSV begins in 2005. Counts below include only entries within the local H4 dataset window and after 300 H4 bars of warm-up (same as the original script). Model “local closed tickets” excludes still-open tickets. Different row rules or broker-time offsets can cause mismatch.', ''];
for(const x of Object.values(report.rules))md.push(`## ${x.referenceRule}`,'',`- CSV entries in window: ${x.referenceTickets}`,
 `- Local closed tickets: ${x.localClosedTickets}`,
 `- Exact timestamp and price matches: ${x.exactTimeAndPrice}`,
 `- Same timestamp, different price: ${x.sameTimeDifferentPrice}`,
 `- Same price within ±1 H4: ${x.withinOneH4AndSamePrice}`,
 `- CSV rows different from local: ${x.referenceDifferent}`,
 `- Local rows different from CSV: ${x.localDifferent}`,
 `- Net closed ticket R local / CSV ticket R: ${x.simulatedClosedNetR} / ${x.referenceTicketNetR}`,
 `- CSV round total R (unique rounds only): ${x.referenceRoundNetR}`,
 `- Ticket R differs by more than 0.02 among matched entries: ${x.sameEntryMatchedTicketRDiffs}`,
 `- Broker timestamp offsets for ±1 H4 matches: ${JSON.stringify(x.brokerTimeOffsetHours)}`,
 `- First mismatches: ${JSON.stringify(x.examples.slice(0,4))}`,'');
fs.writeFileSync(path.join(outDir,'comparison.md'),md.join('\n'));
console.log(JSON.stringify(report,null,2));
