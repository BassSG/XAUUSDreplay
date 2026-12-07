import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {activeTaproOrders,mergeTaproOrders,orderKey,parseTaproCsv,parseTaproTime,replayTaproCutoff,taproDrawings} from '../src/lib/tapro-orders.ts';
import {parseTaproAt,parseTaproWebhookEvent,taproEventKindFromOrder} from '../src/lib/tapro-webhook-schema.ts';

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
 const drawings=taproDrawings(rows.map(order=>order.runId==='RUN-WAIT'?{...order,orderType:'limit'}:order),at1045,60);
 assert.equal(drawings.length,5,'two active boxes, two entry lines and one closed-history label');
 const waitKey=encodeURIComponent(orderKey(rows[0]));
 const wait=drawings.find(item=>item.id===`webhook-${waitKey}-box`);
 assert.ok(wait);
 assert.equal(wait.kind,'box');
 assert.equal(wait.indicatorId,'webhook-tapro');
 assert.equal(wait.indicatorName,'TAPro Signal');
 assert.equal(wait.top,3776.82);
 assert.equal(wait.bottom,3752.9);
 assert.equal(wait.left,parseTaproTime('2026-12-07 10:41:44')*1000);
 assert.match(wait.text,/WAIT.*BUY LIMIT/);
 assert.doesNotMatch(wait.text,/model-a|gpt-6\.1/i,'chart labels must not expose username or model');
 assert.notEqual(wait.text_size,'tiny','signal text must remain readable at chart scale');
 assert.match(wait.text,/Entry 3761.30 · SL 3752.90 · TP 3776.82/);
 assert.equal(drawings.filter(item=>item.kind==='line').length,2);
 const closedKey=encodeURIComponent(orderKey(rows[3]));
 const closed=drawings.find(item=>item.id===`webhook-${closedKey}-closed`);
 assert.ok(closed);
 assert.equal(closed.kind,'label');
 assert.match(closed.text,/TP/);
 assert.doesNotMatch(closed.text,/model-b|gpt-6\.1/i,'closed labels must not expose username or model');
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
  entry:order.entry,sl:order.sl,tp1:order.tp,tpMost:order.tpMost,plannedRR:order.plannedRR,realizedR:order.realizedR,orderType:'limit',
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

const eventTime=value=>parseTaproAt(value);
const bangkokText=seconds=>new Date((seconds+7*3600)*1000).toISOString().slice(0,19).replace('T',' ');
function replayOrder(runId,username,createdAt,changes={}){
 const created=eventTime(createdAt);
 assert.notEqual(created,null);
 return {runId,username,model:username,symbol:'XAU/USD',tradeType:'daytrade',createdAt:created,
  entry:100,sl:95,tp:110,tpMost:null,entryStatus:'Active',exitStatus:'WAITING',outcome:'OPEN',phase:'WAITING',
  realizedR:null,entryTriggeredAt:null,exitTriggeredAt:null,pendingExpiresAt:null,updatedAt:created,
  orderType:'limit',plannedRR:2,netRR:null,side:'BUY',...changes};
}
function replayEvent(order,kind,at,changes={}){
 const next={...order,...changes};
 const textTime=seconds=>seconds===null?null:bangkokText(seconds);
 const parsed=parseTaproWebhookEvent({schema:'tapro.signal.v1',eventId:`${order.runId}|${order.username}|${kind}|${at}`,kind,at,
  order:{runId:next.runId,username:next.username,symbol:next.symbol,tradeType:next.tradeType,model:next.model,
   entry:next.entry,sl:next.sl,tp1:next.tp,tpMost:next.tpMost,plannedRR:next.plannedRR,realizedR:next.realizedR,
   entryStatus:next.entryStatus,exitStatus:next.exitStatus,outcome:next.outcome,phase:next.phase,
   createdAt:textTime(next.createdAt),entryTriggeredAt:textTime(next.entryTriggeredAt),
   exitTriggeredAt:textTime(next.exitTriggeredAt),updatedAt:textTime(next.updatedAt)}});
 assert.equal(parsed.ok,true,parsed.ok?'':parsed.error);
 return parsed.event;
}

test('Replay shows expired pending orders only until their terminal update at the local cutoff',()=>{
 const sourceSnapshot=[
  'Run ID,Username,CreatedAt,Symbol,Trade Type,Model,Entry,SL,TP1,Entry Status,Exit Status,Outcome,Entry TriggeredAt,Exit TriggeredAt,Order Type,Pending Expires At,UpdatedAt',
  'SYNTHETIC-1021,fixture-user,2026-12-07 10:21:43,XAU/USD,daytrade,,3763.17,3752.90,3777.59,Not Filled,EXPIRED,CANCELLED,,,,,2026-12-07 10:40:26',
  'SYNTHETIC-1041,fixture-user,2026-12-07 10:41:44,XAU/USD,daytrade,,3761.30,3752.90,3776.82,Not Filled,EXPIRED,CANCELLED,,,,,2026-12-07 11:25:26',
 ].join('\n');
 const orders=parseTaproCsv(sourceSnapshot);
 assert.equal(orders[0].pendingExpiresAt,null,'these snapshot rows have no explicit pending expiry timestamp');
 assert.equal(orders[0].updatedAt,eventTime('2026-12-07T10:40:26+07:00'));
 assert.equal(orders[1].updatedAt,eventTime('2026-12-07T11:25:26+07:00'));
 const at1035=eventTime('2026-12-07T10:35:00+07:00');
 const at1046=eventTime('2026-12-07T10:46:00+07:00');
 const at1126=eventTime('2026-12-07T11:26:00+07:00');
 assert.deepEqual(activeTaproOrders(orders,at1035).map(order=>order.runId),['SYNTHETIC-1021']);
 assert.deepEqual(activeTaproOrders(orders,at1046).map(order=>order.runId),['SYNTHETIC-1041']);
 assert.deepEqual(activeTaproOrders(orders,at1126),[]);
});

test('Replay TAPro uses the revealed base-bar close and ignores future WAIT/LIVE/TP/SL events',()=>{
 const closeBeforeWait=replayTaproCutoff(eventTime('2026-12-07T10:00:00+07:00'),300,'utc');
 const atWait=replayTaproCutoff(eventTime('2026-12-07T10:05:00+07:00'),300,'utc');
 const replayCutoff=replayTaproCutoff(eventTime('2026-12-07T10:05:00+07:00'),300,'utc');
 const nextBaseCutoff=replayTaproCutoff(eventTime('2026-12-07T10:10:00+07:00'),300,'utc');
 const displayParentOpen=eventTime('2026-12-07T10:00:00+07:00');
 assert.equal(closeBeforeWait,eventTime('2026-12-07T10:05:00+07:00'));
 assert.equal(atWait,eventTime('2026-12-07T10:10:00+07:00'));
 assert.equal(replayCutoff,eventTime('2026-12-07T10:10:00+07:00'));
 assert.equal(displayParentOpen+900,eventTime('2026-12-07T10:15:00+07:00'),
  'the old 15m display-bar end is five minutes later than the revealed 5m close');
 assert.equal(nextBaseCutoff,eventTime('2026-12-07T10:15:00+07:00'));
 assert.equal(replayTaproCutoff(eventTime('2026-12-07T05:00:00+07:00'),86400,'eightcap'),
  eventTime('2026-12-08T05:00:00+07:00'),'Eightcap daily cutoff respects the broker calendar and Bangkok offset');

 const wait=replayOrder('RUN-WAIT','model-wait','2026-12-07T10:08:00+07:00');
 const live=replayOrder('RUN-LIVE','model-live','2026-12-07T10:02:00+07:00');
 const tp=replayOrder('RUN-TP','model-tp','2026-12-07T10:01:00+07:00',{
  entryStatus:'Triggered',entryTriggeredAt:eventTime('2026-12-07T10:03:00+07:00')});
 const sl=replayOrder('RUN-SL','model-sl','2026-12-07T10:01:00+07:00',{
  entryStatus:'Triggered',entryTriggeredAt:eventTime('2026-12-07T10:03:00+07:00')});
 const snapshot=[wait,live,tp,sl];
 const liveAtBoundary=replayEvent(live,'LIVE','2026-12-07T10:10:00+07:00',{
  entry:101,sl:96,tp:112,entryStatus:'Triggered',entryTriggeredAt:eventTime('2026-12-07T10:10:00+07:00'),
  updatedAt:eventTime('2026-12-07T10:10:00+07:00')});
 const tpAfterCutoff=replayEvent(tp,'TP','2026-12-07T10:12:00+07:00',{
  entry:901,sl:890,tp:920,exitStatus:'TP1',outcome:'WIN',exitTriggeredAt:eventTime('2026-12-07T10:12:00+07:00'),
  updatedAt:eventTime('2026-12-07T10:12:00+07:00')});
 const slAfterCutoff=replayEvent(sl,'SL','2026-12-07T10:13:00+07:00',{
  entry:801,sl:790,tp:820,exitStatus:'SL',outcome:'LOSS',exitTriggeredAt:eventTime('2026-12-07T10:13:00+07:00'),
  updatedAt:eventTime('2026-12-07T10:13:00+07:00')});
 const insertedWait=replayEvent(replayOrder('RUN-INSERTED','model-new','2026-12-07T10:09:00+07:00'),'WAIT',
  '2026-12-07T10:12:30+07:00',{updatedAt:eventTime('2026-12-07T10:12:30+07:00')});
 const future=[liveAtBoundary,tpAfterCutoff,slAfterCutoff,insertedWait];

 assert.deepEqual(activeTaproOrders(snapshot,closeBeforeWait).map(order=>order.runId),['RUN-LIVE','RUN-TP','RUN-SL']);
 assert.ok(activeTaproOrders(snapshot,atWait).some(order=>order.runId==='RUN-WAIT'),
  'WAIT appears only after its source CreatedAt');
 const atCutoff=mergeTaproOrders(snapshot,future,replayCutoff);
 const drawingsAtCutoff=taproDrawings(atCutoff,replayCutoff,300);
 assert.equal(activeTaproOrders(atCutoff,replayCutoff).find(order=>order.runId==='RUN-LIVE')?.state,'LIVE',
  'LIVE is visible when Entry TriggeredAt equals the base close');
 assert.equal(drawingsAtCutoff.find(item=>item.kind==='box'&&/^LIVE.*BUY/.test(item.text))?.top,112);
 assert.equal(drawingsAtCutoff.some(item=>item.kind==='label'&&/^(TP|SL)/.test(item.text)),false,
  'TP/SL labels stay hidden before their Exit TriggeredAt');
 assert.equal(drawingsAtCutoff.some(item=>item.text?.includes('model-new')),false,
  'a WAIT event recorded after the cutoff cannot create a past drawing');

 const changedFuture=[liveAtBoundary,
  replayEvent(tp,'TP','2026-12-07T10:12:00+07:00',{entry:999,sl:980,tp:1020,exitStatus:'TP1',outcome:'WIN',
   exitTriggeredAt:eventTime('2026-12-07T10:12:00+07:00'),updatedAt:eventTime('2026-12-07T10:12:00+07:00')}),
  slAfterCutoff,insertedWait];
 assert.deepEqual(taproDrawings(mergeTaproOrders(snapshot,changedFuture,replayCutoff),replayCutoff,300),drawingsAtCutoff,
  'changing or inserting post-cutoff events leaves earlier prices, states and labels unchanged');

 const afterClose=mergeTaproOrders(snapshot,future,nextBaseCutoff);
 const drawingsAfterClose=taproDrawings(afterClose,nextBaseCutoff,300);
 assert.ok(drawingsAfterClose.some(item=>item.kind==='label'&&/^TP.*BUY/.test(item.text)));
 assert.ok(drawingsAfterClose.some(item=>item.kind==='label'&&/^SL.*BUY/.test(item.text)));
 assert.ok(drawingsAfterClose.some(item=>item.kind==='box'&&/^WAIT.*BUY/.test(item.text)));
});

test('same Run ID for different Usernames gets unique box, entry-line and closed-label IDs',()=>{
 const a=replayOrder('RUN-SAME','model-a','2026-12-07T10:00:00+07:00');
 const b=replayOrder('RUN-SAME','model-b','2026-12-07T10:00:00+07:00',{entry:101,sl:96,tp:111});
 const c=replayOrder('RUN-SAME','model-c','2026-12-07T09:00:00+07:00',{
  entryStatus:'Triggered',exitStatus:'TP1',outcome:'WIN',entryTriggeredAt:eventTime('2026-12-07T09:05:00+07:00'),
  exitTriggeredAt:eventTime('2026-12-07T09:10:00+07:00')});
 const d=replayOrder('RUN-SAME','model-d','2026-12-07T09:00:00+07:00',{
  entryStatus:'Triggered',exitStatus:'SL',outcome:'LOSS',entryTriggeredAt:eventTime('2026-12-07T09:05:00+07:00'),
  exitTriggeredAt:eventTime('2026-12-07T09:12:00+07:00')});
 assert.equal(mergeTaproOrders([a,b,c,d],[]).length,4);
 const drawings=taproDrawings([a,b,c,d],eventTime('2026-12-07T10:20:00+07:00'),60);
 assert.equal(drawings.filter(item=>item.kind==='box').length,2);
 assert.equal(drawings.filter(item=>item.kind==='line').length,2);
 assert.equal(drawings.filter(item=>item.kind==='label').length,2);
 assert.equal(new Set(drawings.map(item=>item.id)).size,drawings.length);
});
