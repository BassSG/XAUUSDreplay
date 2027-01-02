import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {activeTaproOrders,loadTaproSheetOrders,mergeTaproOrders,orderKey,parseTaproCsv,parseTaproTime,replayTaproCutoff,taproDrawings,taproOrderDesignation,taproPendingTerminalTime,taproZoneRightBars} from '../src/lib/tapro-orders.ts';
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

const tapro4Gid = '1572858063';
const tapro3Gid = '1380388935';
const latest = '2026-12-31 08:47:27';
const older = '2026-12-29 09:17:29';
const snapshotCsv = (...rows) => [
 'Run ID,Username,CreatedAt,UpdatedAt,Pending ExpiresAt',
 ...rows,
].join('\n');

test('sheet snapshots load both current sources and sort newest first', async () => {
 const requested = [];
 const orders = await loadTaproSheetOrders(42, async url => {
  const params = new URL(url).searchParams;
  const gid = params.get('gid');
  requested.push(gid);
  assert.equal(params.get('_'), '42');
  assert.equal(params.get('headers'), '1');
  assert.match(params.get('tq'), /order by C desc limit 100$/);
  return new Response(gid === tapro4Gid
   ? snapshotCsv(`new,sheet4,${latest},,2026-12-31 10:00:00`)
   : snapshotCsv(`old,sheet3,${older},,`));
 });
 assert.deepEqual(requested, [tapro4Gid, tapro3Gid]);
 assert.deepEqual(orders.map(order => order.runId), ['new', 'old']);
 assert.equal(orders[0].pendingExpiresAt, parseTaproTime('2026-12-31 10:00:00'));
});

test('duplicate Run IDs use the freshest UpdatedAt and prefer TAPRO_4 on ties', async () => {
 const orders = await loadTaproSheetOrders(42, async url => new Response(
  new URL(url).searchParams.get('gid') === tapro4Gid
   ? snapshotCsv(`updated,model,${older},${older},`, `tie,model,${latest},${latest},`)
   : snapshotCsv(`updated,model,${older},${latest},`, `tie,model,${older},${latest},`),
 ));
 const byId = new Map(orders.map(order => [order.runId, order]));
 assert.equal(orders.length, 2);
 assert.equal(byId.get('updated').updatedAt, parseTaproTime(latest));
 assert.equal(byId.get('tie').createdAt, parseTaproTime(latest));
});

test('a network, HTTP or CSV failure on either sheet leaves the other visible', async () => {
 for (const unavailable of [tapro4Gid, tapro3Gid]) {
  for (const failure of [
   () => { throw Error('network unavailable'); },
   () => new Response('', {status: 503}),
   () => new Response('<html>invalid CSV</html>'),
  ]) {
   const orders = await loadTaproSheetOrders(42, async url =>
    new URL(url).searchParams.get('gid') === unavailable
     ? failure()
     : new Response(snapshotCsv(`available,model,${latest},,`)));
   assert.deepEqual(orders.map(order => order.runId), ['available']);
  }
 }
});

test('when both sheets fail the loader reports failure instead of an empty success', async () => {
 await assert.rejects(loadTaproSheetOrders(42, async () => new Response('', {status: 503})), /TAPro 503/);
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
 assert.equal(drawings.length,12,'two active tickets (risk, reward, entry and three tags); the closed ticket adds nothing');
 const waitKey=encodeURIComponent(orderKey(rows[0]));
 const risk=drawings.find(item=>item.id===`webhook-${waitKey}-sl-box`);
 const reward=drawings.find(item=>item.id===`webhook-${waitKey}-tp-box`);
 assert.ok(risk&&reward);
 assert.equal(risk.kind,'box');
 assert.equal(risk.indicatorId,'webhook-tapro');
 assert.equal(risk.indicatorName,'TAPro Signal');
 assert.equal(risk.top,3761.3);
 assert.equal(risk.bottom,3752.9);
 assert.equal(risk.left,parseTaproTime('2026-12-07 10:41:44')*1000);
 assert.equal(risk.border_color,'#ef4444E6','WAIT risk border is bright enough for a black phone chart');
 assert.equal(risk.bgcolor,'#ef444424','WAIT risk fill keeps the candles visible');
 assert.equal(risk.border_width,1.5);
 assert.equal(risk.border_style,'style_dotted','unfilled WAIT zones stay dotted');
 assert.equal(reward.top,3776.82);
 assert.equal(reward.bottom,3761.3);
 assert.equal(reward.border_color,'#22c55eE6');
 assert.equal(reward.bgcolor,'#22c55e24');
 const liveKey=encodeURIComponent(orderKey(rows[1]));
 const liveReward=drawings.find(item=>item.id===`webhook-${liveKey}-tp-box`);
 const liveRisk=drawings.find(item=>item.id===`webhook-${liveKey}-sl-box`);
 assert.ok(liveReward&&liveRisk);
 assert.equal(liveRisk.border_color,'#ef4444FF','a LIVE border is fully opaque');
 assert.equal(liveRisk.bgcolor,'#ef44442E');
 assert.equal(liveRisk.border_width,2);
 assert.equal(liveRisk.border_style,'style_solid');
 assert.equal(liveReward.border_color,'#22c55eFF');
 assert.equal(risk.text,undefined,'the chart boxes stay clean; the strip carries the sentence');
 assert.equal(drawings.some(item=>/model-a|gpt-6\.1/i.test(String(item.text??'')+String(item.tooltip??''))),false,
  'chart tags must not expose username or model');
 const tags=Object.fromEntries(drawings.filter(item=>item.id.startsWith(`webhook-${waitKey}-`)&&item.id.endsWith('-label')).map(item=>[item.id.split('-').at(-2),item]));
 assert.equal(tags.tp.text,'TP 3776.82');
 assert.equal(tags.tp.color,'#22c55e');
 assert.equal(tags.sl.text,'SL 3752.90');
 assert.equal(tags.sl.color,'#ef4444');
 assert.equal(tags.entry.text,'ENTRY 3761.30');
 assert.equal(tags.entry.color,'#60a5fa');
 assert.equal(drawings.filter(item=>item.kind==='line').length,2);
 assert.equal(drawings.find(item=>item.id===`webhook-${waitKey}-entry`)?.width,2.5,'WAIT entry is a thicker dashed line');
 assert.equal(drawings.find(item=>item.id===`webhook-${liveKey}-entry`)?.width,3,'LIVE entry is a thicker solid line');
 assert.equal(drawings.some(item=>item.id.endsWith('-closed')),false,'closed orders do not add historical chart labels');
 assert.equal(drawings.filter(item=>item.kind==='label'&&item.style==='style_label_left').length,6,
  'WAIT/LIVE order price tags remain on the chart');
});

for (const [state, outcome, side] of [['TP', 'WIN','SELL'], ['SL', 'LOSS','SELL'], ['TP','WIN','BUY'], ['SL','LOSS','BUY']]) {
 test('TAPro closed ' + state + ' ' + side + ' order draws no historical chart label',()=>{
  const exitAt='2026-12-07 09:30:00';
  const [order]=parseTaproCsv([header,
   'RUN-CLOSED-'+side+'-'+state+',model-b,2026-12-07 09:00:00,XAU/USD,daytrade,model,3650,'+(side==='BUY'?'3640':'3670')+','+(side==='BUY'?'3670':'3630')+',Triggered,' +
    (state==='TP'?'TP1':'SL') + ',' + outcome + ',,2026-12-07 09:00:00,' + exitAt + ',' + side + ' LIMIT',
  ].join('\n'));
  assert.equal(order.side,side);
  assert.equal(order.exitTriggeredAt,parseTaproTime(exitAt));
  const drawings=taproDrawings([order],parseTaproTime('2026-12-07 09:35:00'),60);
  assert.equal(drawings.some(item=>item.id.endsWith('-closed')),false);
  assert.equal(drawings.some(item=>item.kind==='label'&&/^(?:SL|TP) · (?:BUY|SELL)$/.test(item.text)),false);
  assert.equal(drawings.length,0,'closed BUY/SELL orders produce no chart drawing');
 });
}

test('TAPro frames and price tags stop five bars past the newest candle on every timeframe',()=>{
 const at=parseTaproTime('2026-12-07 10:45:00');
 const [order]=parseTaproCsv(csv);
 assert.equal(taproZoneRightBars,5);
 for(const seconds of [60,300,900]){
  const right=(Math.max(at,order.createdAt+seconds)+seconds*taproZoneRightBars)*1000;
  const drawings=taproDrawings([order],at,seconds);
  const boxes=drawings.filter(item=>item.kind==='box');
  assert.equal(boxes.length,2,`${seconds}s keeps both risk and reward zones`);
  assert.ok(boxes.every(item=>item.right===right),`${seconds}s boxes stop five bars right of the last candle`);
  const entry=drawings.find(item=>item.kind==='line');
  assert.equal(entry?.x2,right,`${seconds}s entry line shares the extended right edge`);
  const tags=drawings.filter(item=>item.kind==='label'&&item.style==='style_label_left');
  assert.equal(tags.length,3);
  assert.ok(tags.every(item=>item.x===right),`${seconds}s TP/ENTRY/SL tags sit on the extended right edge`);
 }
 const fresh={...order,createdAt:at-10};
 const freshRight=(fresh.createdAt+300+300*taproZoneRightBars)*1000;
 const freshBoxes=taproDrawings([fresh],at,300).filter(item=>item.kind==='box');
 assert.ok(freshBoxes.length===2&&freshBoxes.every(item=>item.right===freshRight),
  'an order created inside the newest candle still extends five bars from its own close');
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

test('Replay shows a MISSED NO_TRADE signal from CreatedAt until its source Exit TriggeredAt',()=>{
 const sourceSnapshot=[
  'Run ID,Username,CreatedAt,Symbol,Trade Type,Model,Entry,SL,TP1,Entry Status,Exit Status,Outcome,Entry TriggeredAt,Exit TriggeredAt,Order Type,Pending Expires At,UpdatedAt',
  'SYNTHETIC-MISSED,fixture-user,2026-12-07 14:12:33,XAU/USD,daytrade,,3759.11,3751.99,3770.09,Not Filled,MISSED,NO_TRADE,,2026-12-07 15:15:00,,,2026-12-07 15:20:24',
 ].join('\n');
 const [order]=parseTaproCsv(sourceSnapshot);
 assert.equal(order.entryTriggeredAt,null);
 assert.equal(order.exitTriggeredAt,eventTime('2026-12-07T15:15:00+07:00'));
 assert.equal(order.updatedAt,eventTime('2026-12-07T15:20:24+07:00'));
 assert.equal(order.orderType,'','the source snapshot has no Order Type; do not infer LIMIT');
 assert.equal(taproOrderDesignation(order),'BUY','the side is derived from prices, but a missing Order Type is not guessed');
 assert.equal(taproOrderDesignation({...order,orderType:'BUY LIMIT'}),'BUY LIMIT','do not repeat BUY when the source type already includes the side');
 const before=eventTime('2026-12-07T14:12:32+07:00');
 const created=eventTime('2026-12-07T14:12:33+07:00');
 const during=eventTime('2026-12-07T15:14:59+07:00');
 const exited=eventTime('2026-12-07T15:15:00+07:00');
 const updated=eventTime('2026-12-07T15:20:24+07:00');
 assert.deepEqual(activeTaproOrders([order],before),[],'no signal before CreatedAt');
 assert.equal(activeTaproOrders([order],created)[0]?.state,'WAIT','CreatedAt is inclusive');
 const waiting=activeTaproOrders([order],during)[0];
 assert.equal(waiting?.state,'WAIT','MISSED is still pending before Exit TriggeredAt');
 assert.equal(waiting?.terminalTimeBasis,'source-exit-triggered-at');
 const signal=taproDrawings([order],during,60);
 const signalText=signal.map(item=>item.text).filter(Boolean).join(' | ');
 assert.match(signalText,/ENTRY 3759\.11/);
 assert.match(signalText,/SL 3751\.99/);
 assert.match(signalText,/TP 3770\.09/);
 assert.doesNotMatch(signalText,/LIVE|LIMIT/,'a missing Entry TriggeredAt and Order Type must not imply a fill or LIMIT');
 assert.equal(signal.filter(item=>item.kind==='box').length,2);
 assert.equal(signal.filter(item=>item.kind==='line').length,1);
 assert.deepEqual(activeTaproOrders([order],exited),[],'do not retain WAIT at the terminal timestamp');
 assert.deepEqual(activeTaproOrders([order],updated),[],'do not retain WAIT after exit or UpdatedAt');
});

test('Replay removes a closed TP/SL row that has no Exit TriggeredAt once UpdatedAt passes',()=>{
 const sourceSnapshot=[
  'Run ID,Username,CreatedAt,Symbol,Trade Type,Model,Entry,SL,TP1,Entry Status,Exit Status,Outcome,Entry TriggeredAt,Exit TriggeredAt,Order Type,Pending Expires At,UpdatedAt',
  'SYNTHETIC-CLOSED-SL,fixture-user,2026-11-13 01:16:58,XAU/USD,daytrade,,3880.57,3887.11,3872.59,Triggered,SL,LOSS,,,SELL LIMIT,,2026-11-13 16:30:24',
  'SYNTHETIC-CLOSED-TP,fixture-user,2026-11-13 01:16:58,XAU/USD,daytrade,,3880.57,3873.00,3887.11,Triggered,TP1,WIN,,,BUY LIMIT,,2026-11-13 16:30:24',
  'SYNTHETIC-CLOSED-NO-TIME,fixture-user,2026-11-13 01:16:58,XAU/USD,daytrade,,3880.57,3887.11,3872.59,Triggered,SL,LOSS,,,SELL LIMIT,,',
 ].join('\n');
 const [sl,tp,noTime]=parseTaproCsv(sourceSnapshot);
 assert.equal(sl.exitTriggeredAt,null);
 assert.equal(sl.updatedAt,eventTime('2026-11-13T16:30:24+07:00'));
 const before=eventTime('2026-11-13T16:29:59+07:00');
 const atUpdated=eventTime('2026-11-13T16:30:24+07:00');
 const row=activeTaproOrders([sl],before)[0];
 assert.equal(row?.state,'WAIT');
 assert.equal(row?.terminalTimeBasis,'updated-at-estimate');
 assert.deepEqual(activeTaproOrders([sl,tp],atUpdated),[],
  'a closed SL/TP row without Exit TriggeredAt must not stay WAIT for the rest of the chart');
 assert.equal(taproDrawings([sl],eventTime('2026-12-07T00:00:00+07:00'),60).some(item=>item.kind==='box'),false);
 assert.deepEqual(activeTaproOrders([noTime],eventTime('2026-11-13T01:16:58+07:00')),[],
  'a closed row with no terminal time is never projected as an open WAIT');
});

test('Replay separates verified terminal time from UpdatedAt estimate and ignores scheduled expiry on cancellation',()=>{
 const sourceSnapshot=[
  'Run ID,Username,CreatedAt,Symbol,Trade Type,Model,Entry,SL,TP1,Entry Status,Exit Status,Outcome,Entry TriggeredAt,Exit TriggeredAt,Order Type,Pending Expires At,UpdatedAt',
  'SYNTHETIC-CANCELLED,fixture-user,2026-12-07 14:12:33,XAU/USD,daytrade,,3759.11,3751.99,3770.09,Not Filled,CANCELLED,CANCELLED,,,BUY LIMIT,2026-12-07 15:00:00,2026-12-07 15:10:00',
  'SYNTHETIC-EXPIRED,fixture-user,2026-12-07 14:12:33,XAU/USD,daytrade,,3759.11,3751.99,3770.09,Not Filled,EXPIRED,CANCELLED,,,,,2026-12-07 15:10:00',
 ].join('\n');
 const [cancelled,expired]=parseTaproCsv(sourceSnapshot);
 assert.equal(taproPendingTerminalTime(cancelled).basis,'updated-at-estimate');
 assert.equal(taproPendingTerminalTime(cancelled).at,eventTime('2026-12-07T15:10:00+07:00'));
 assert.equal(taproPendingTerminalTime(expired).basis,'updated-at-estimate');
 const beforeScheduled=eventTime('2026-12-07T15:05:00+07:00');
 const atUpdated=eventTime('2026-12-07T15:10:00+07:00');
 const row=activeTaproOrders([cancelled],beforeScheduled)[0];
 assert.equal(row?.state,'WAIT','scheduled expiry at 15:00 does not prove cancellation at 15:00');
 assert.equal(row?.terminalTimeBasis,'updated-at-estimate');
 assert.deepEqual(activeTaproOrders([cancelled],atUpdated),[],'UpdatedAt is used as a marked estimate when no exact terminal event time exists');

 const verified={...cancelled,exitTriggeredAt:eventTime('2026-12-07T15:05:00+07:00')};
 assert.deepEqual(taproPendingTerminalTime(verified),{at:eventTime('2026-12-07T15:05:00+07:00'),basis:'source-exit-triggered-at'});
 assert.deepEqual(activeTaproOrders([verified],eventTime('2026-12-07T15:04:59+07:00')).map(order=>order.state),['WAIT']);
 assert.deepEqual(activeTaproOrders([verified],eventTime('2026-12-07T15:05:00+07:00')),[],
  'a verified cancellation time overrides a mismatching scheduled expiry and later UpdatedAt');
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
 assert.equal(drawingsAtCutoff.find(item=>item.id===`webhook-${encodeURIComponent(orderKey(live))}-tp-box`)?.top,112);
 assert.equal(drawingsAtCutoff.some(item=>item.id.endsWith('-closed')),false,
  'closed TP/SL labels stay hidden before their Exit TriggeredAt');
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
 assert.equal(drawingsAfterClose.some(item=>item.id.endsWith('-closed')),false,
  'closing an order in Replay never adds a historical label');
 assert.equal(drawingsAfterClose.some(item=>item.kind==='label'&&/^(WAIT|LIVE)/.test(item.text??'')),false,
  'active zones stay silent; the strip above the chart carries the WAIT label');
});

test('same Run ID for different Usernames gets unique active drawing IDs while closed rows add none',()=>{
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
 assert.equal(drawings.filter(item=>item.kind==='box').length,4,'each active order has a risk and a reward zone');
 assert.equal(drawings.filter(item=>item.kind==='line').length,2);
 assert.equal(drawings.filter(item=>item.kind==='label').length,6,'six active price tags and no closed labels');
 assert.equal(new Set(drawings.map(item=>item.id)).size,drawings.length);
});

test('sheet aggregation keeps distinct users with the same Run ID', async () => {
 const orders = await loadTaproSheetOrders(42, async url => new Response(
  snapshotCsv(`shared,${new URL(url).searchParams.get('gid') === tapro4Gid ? 'demo-a' : 'demo-b'},${latest},,`)));
 assert.deepEqual(orders.map(order => order.username), ['demo-a', 'demo-b']);
 assert.equal(new Set(orders.map(orderKey)).size, 2);
});

test('sheet refresh retains failures, publishes the other sheet early and clears warnings on recovery', async () => {
 const updates = [];
 const refresh = {cache: new Map(), failed: new Set(), latestSettled: new Map(), latestSuccessful: new Map(), onUpdate: (orders, warnings) =>
  updates.push({ids: orders.map(order => order.runId).sort(), warnings})};
 const poll = (a, b) => loadTaproSheetOrders(42, async (url, options) => {
  const result = new URL(url).searchParams.get('gid') === tapro4Gid ? a : b;
  assert.ok(options.signal);
  if (typeof result === 'function') return result(options.signal);
  if (!result) return new Response('', {status: 503});
  return new Response(snapshotCsv(`${result},demo,${latest},,`));
 }, refresh);
 await poll('old4', null);
 assert.deepEqual(updates.at(-1), {ids:['old4'], warnings:['TAPRO_3']});
 await poll('old4', 'old3');
 assert.deepEqual(updates.at(-1), {ids:['old3','old4'], warnings:[]});
 let rejectSlow;
 const pending = poll('new4', () => new Promise((_, reject) => { rejectSlow = reject; }));
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(updates.at(-1), {ids:['new4','old3'], warnings:[]});
 rejectSlow(new DOMException('simulated timeout', 'TimeoutError'));
 await pending;
 assert.deepEqual(updates.at(-1), {ids:['new4','old3'], warnings:['TAPRO_3']});
 await poll(null, null);
 assert.deepEqual(updates.at(-1), {ids:['new4','old3'], warnings:['TAPRO_4','TAPRO_3']});
 await poll('fresh4', 'fresh3');
 assert.deepEqual(updates.at(-1), {ids:['fresh3','fresh4'], warnings:[]});
});

for (const {name, completionOrder, expectedEntries} of [
 {name: 'A accepts a more recent successful snapshot after the latest refresh fails',
  completionOrder: [0, 2, 1], expectedEntries: [3600, 3600, 3601]},
 {name: 'B advances from the first late success to the next while the latest refresh is failed',
  completionOrder: [2, 0, 1], expectedEntries: [null, 3600, 3601]},
 {name: 'C ignores an older success arriving after a newer snapshot and the latest failure',
  completionOrder: [1, 2, 0], expectedEntries: [3601, 3601, 3601]},
]) {
 test(name, async () => {
  let snapshot;
  const refresh = {
   cache: new Map(), failed: new Set(), latestSettled: new Map(), latestSuccessful: new Map(),
   onUpdate: (orders, warnings) => {
    snapshot = {entry: orders.find(order => order.runId === 'sheet3-demo')?.entry ?? null, warnings};
   },
  };
  const responses = [3600, 3601, null].map(entry => entry === null
   ? new Response('', {status: 503})
   : new Response('Run ID,Username,CreatedAt,Entry\nsheet3-demo,demo,' + latest + ',' + entry));
  const pending = responses.map(() => Promise.withResolvers());
  const rounds = pending.map(gate => loadTaproSheetOrders(42, async url =>
   new URL(url).searchParams.get('gid') === tapro4Gid
    ? new Response(snapshotCsv(`sheet4-demo,demo,${latest},,`))
    : gate.promise, refresh));
  let warned = false;
  for (const [index, round] of completionOrder.entries()) {
   pending[round].resolve(responses[round]);
   await rounds[round];
   warned ||= round === 2;
   assert.deepEqual(snapshot.warnings, warned ? ['TAPRO_3'] : []);
   assert.equal(snapshot.entry, expectedEntries[index], 'latest successful TAPRO_3 entry');
  }
 });
}


test('gold plan price-pane filter keeps TAPro and honors explicit hiding', () => {
 const code = fs.readFileSync(new URL('../src/components/replay-chart.tsx', import.meta.url), 'utf8');
 const body = code.split('const {plots,fills,shapes,pineDrawings,pineTables}=useMemo(()=>{')[1].split('},[hiddenStudyIds')[0];
 const filter = new Function('hiddenStudyIds', 'priceExpanded', 'clearPricePane', 'studyDrawings',
  'studyPlots', 'studyFills', 'studyShapes', 'studyTables', ts.transpile(body));
 const tapro = taproDrawings(parseTaproCsv(csv), parseTaproTime('2026-12-07 10:45:00'),60);
 const pine = {indicatorId:'demo-pine',overlay:true};
 const pane = {indicatorId:'demo-pane',overlay:false};
 const run = (hidden, clear) => filter(new Set(hidden),false,clear,[...tapro,pine,pane],[],[],[],[]).pineDrawings;
 assert.deepEqual(run([],true), run([],false).filter(item => item !== pine));
 assert.deepEqual(run(['webhook-tapro'],true), [pane]);
});
