import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {activeTaproOrders,mergeTaproOrders,parseTaproCsv,parseTaproTime,taproDrawings} from '../src/lib/tapro-orders.ts';
import {parseTaproWebhookEvent,taproEventKindFromOrder} from '../src/lib/tapro-webhook-schema.ts';

const header='Run ID,Username,CreatedAt,Symbol,Trade Type,Model,Entry,SL,TP1,Entry Status,Exit Status,Outcome,Realized R,Entry TriggeredAt,Exit TriggeredAt,Order Type,Pending ExpiresAt,Plan State,Current Price,Planned RR,Net Planned RR';
const csv=[
 header,
 'RUN-WAIT,model-a,2026-12-07 10:41:44,XAU/USD,daytrade,openai/gpt-6.1-sol-pro,3761.30,3752.90,3776.82,Active,WAITING,OPEN,,, ,,,,3768.01,1.85,',
 'RUN-LIVE,model-a,2026-12-07 10:00:00,XAU/USD,daytrade,openai/gpt-6.1-sol-pro,3700.00,3690.00,3720.00,Triggered,WAITING,OPEN,,2026-12-07 10:05:00,,limit,,,3710.00,2.00,1.90',
 'RUN-FUTURE,model-b,2026-12-07 11:00:00,XAU/USD,daytrade,openai/gpt-6.1-sol-pro,3800.00,3790.00,3820.00,Active,WAITING,OPEN,,,, ,,,,3805.00,2.00,',
 'RUN-CLOSED,model-b,2026-12-07 09:00:00,XAU/USD,daytrade,openai/gpt-6.1-sol-pro,3650.00,3640.00,3670.00,Triggered,TP1,WIN,2.0,2026-12-07 09:00:00,2026-12-07 09:30:00,limit,,,3660.00,2.00,2.00',
].join('\n');

test('TAPro CSV maps the same order log the app displays',()=>{
 const rows=parseTaproCsv(csv);
 assert.equal(rows.length,4);
 assert.equal(rows[0].runId,'RUN-WAIT');
 assert.equal(rows[0].entry,3761.3);
 assert.equal(rows[0].tp,3776.82);
 assert.equal(rows[0].side,'BUY');
 assert.equal(rows[3].realizedR,2);
 assert.equal(parseTaproTime('2026-12-07 10:41:44'),Date.UTC(2026,11,7,3,41,44)/1000);
});

test('orders and future exits are hidden at the replay cutoff',()=>{
 const rows=parseTaproCsv(csv);
 const at1045=activeTaproOrders(rows,parseTaproTime('2026-12-07 10:45:00'));
 assert.deepEqual(at1045.map(order=>[order.runId,order.state]),[['RUN-WAIT','WAIT'],['RUN-LIVE','LIVE']]);
 const at0915=activeTaproOrders(rows,parseTaproTime('2026-12-07 09:15:00'));
 assert.deepEqual(at0915.map(order=>[order.runId,order.state]),[['RUN-CLOSED','LIVE']]);
});

test('webhook drawings keep entry, SL, TP and the order state on the chart',()=>{
 const rows=parseTaproCsv(csv);
 const at1045=parseTaproTime('2026-12-07 10:45:00');
 const drawings=taproDrawings(rows,at1045,60);
 assert.equal(drawings.length,5,'two active boxes, two entry lines and one closed-history label');
 const wait=drawings.find(item=>item.id==='webhook-RUN-WAIT');
 assert.ok(wait);
 assert.equal(wait.kind,'box');
 assert.equal(wait.indicatorId,'webhook-tapro');
 assert.equal(wait.indicatorName,'TAPro Signal');
 assert.equal(wait.top,3776.82);
 assert.equal(wait.bottom,3752.9);
 assert.equal(wait.left,parseTaproTime('2026-12-07 10:41:44')*1000);
 assert.match(wait.text,/WAIT BUY/);
 assert.match(wait.text,/Entry 3761.30 · SL 3752.90 · TP 3776.82/);
 assert.equal(drawings.filter(item=>item.kind==='line').length,2);
 const closed=drawings.find(item=>item.id==='webhook-closed-RUN-CLOSED');
 assert.ok(closed);
 assert.equal(closed.kind,'label');
 assert.match(closed.text,/TP/);
 assert.equal(closed.x,parseTaproTime('2026-12-07 09:30:00')*1000);
});

test('webhook events enforce the same WAIT/LIVE/TP/SL rules and merge only newer state',()=>{
 const rows=parseTaproCsv(csv);
 const wait=rows.find(order=>order.runId==='RUN-WAIT');
 const live=rows.find(order=>order.runId==='RUN-LIVE');
 assert.ok(wait&&live);
 const bangkok=seconds=>new Date((seconds+7*3600)*1000).toISOString().slice(0,19).replace('T',' ');
 const orderOf=(order,changes={})=>({
  runId:order.runId,username:order.username,symbol:order.symbol,tradeType:order.tradeType,model:order.model,
  entry:order.entry,sl:order.sl,tp1:order.tp,tpMost:order.tpMost,plannedRR:order.plannedRR,realizedR:order.realizedR,
  entryStatus:order.entryStatus,exitStatus:order.exitStatus,outcome:order.outcome,phase:order.phase,
  createdAt:bangkok(order.createdAt),entryTriggeredAt:null,exitTriggeredAt:null,updatedAt:'2026-12-07 10:50:49',...changes,
 });
 const waitEvent=parseTaproWebhookEvent({schema:'tapro.signal.v1',eventId:'RUN-WAIT|model-a|WAIT|2026-12-07T10:41:44+07:00',kind:'WAIT',order:orderOf(wait),at:'2026-12-07T10:41:44+07:00'});
 assert.equal(waitEvent.ok,true);
 const wrong=parseTaproWebhookEvent({schema:'tapro.signal.v1',eventId:'RUN-WAIT|model-a|LIVE|2026-12-07T10:45:00+07:00',kind:'LIVE',order:orderOf(wait),at:'2026-12-07T10:45:00+07:00'});
 assert.equal(wrong.ok,false);
 const liveEvent=parseTaproWebhookEvent({schema:'tapro.signal.v1',eventId:'RUN-LIVE|model-a|LIVE|2026-12-07T10:05:00+07:00',kind:'LIVE',order:orderOf(live,{entryStatus:'Triggered',entryTriggeredAt:'2026-12-07 10:05:00',updatedAt:'2026-12-07 10:05:00'}),at:'2026-12-07T10:05:00+07:00'});
 assert.equal(liveEvent.ok,true);
 const older=parseTaproWebhookEvent({schema:'tapro.signal.v1',eventId:'RUN-LIVE|model-a|WAIT|2026-12-07T10:00:00+07:00',kind:'WAIT',order:orderOf(live,{entryStatus:'Active',entryTriggeredAt:null,updatedAt:'2026-12-07 10:00:00'}),at:'2026-12-07T10:00:00+07:00'});
 assert.equal(older.ok,true);
 const snapshot=rows.map(order=>order.runId==='RUN-WAIT'?{...order,updatedAt:parseTaproTime('2026-12-07 10:55:00')}:order);
 const merged=mergeTaproOrders(snapshot,[waitEvent.event,liveEvent.event,older.event]);
 const byKey=Object.fromEntries(merged.map(order=>[order.runId,order]));
 assert.equal(byKey['RUN-WAIT'].updatedAt,parseTaproTime('2026-12-07 10:55:00'),'an older event never overwrites the CSV snapshot');
 assert.equal(byKey['RUN-WAIT'].entryStatus,'Active');
 assert.equal(byKey['RUN-LIVE'].entryStatus,'Triggered');
 assert.equal(taproEventKindFromOrder({entryStatus:'Active',exitStatus:'WAITING',outcome:'OPEN',phase:''}),'WAIT');
 assert.equal(taproEventKindFromOrder({entryStatus:'Triggered',exitStatus:'WAITING',outcome:'OPEN',phase:''}),'LIVE');
 assert.equal(taproEventKindFromOrder({entryStatus:'Triggered',exitStatus:'TP1',outcome:'WIN',phase:''}),'TP');
 assert.equal(taproEventKindFromOrder({entryStatus:'Triggered',exitStatus:'SL',outcome:'LOSS',phase:''}),'SL');
});

test('TAPro Signal is registered in Indy but not enabled by default',()=>{
 const pine=fs.readFileSync(new URL('../src/indicators/tapro-signal.pine',import.meta.url),'utf8');
 assert.match(pine,/indicator\("TAPro Signal"/);
 const defaults=fs.readFileSync(new URL('../src/lib/focused-defaults.ts',import.meta.url),'utf8');
 assert.match(defaults,/name:'TAPro Signal'/);
 assert.match(defaults,/name:'TAPro Signal',source:taproSignal,enabled:false/);
});
