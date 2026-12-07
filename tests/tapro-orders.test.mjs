import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {activeTaproOrders,parseTaproCsv,parseTaproTime,taproDrawings} from '../src/lib/tapro-orders.ts';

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
 assert.equal(drawings.length,4);
 const wait=drawings.find(item=>item.id==='webhook-RUN-WAIT');
 assert.ok(wait);
 assert.equal(wait.kind,'box');
 assert.equal(wait.indicatorId,'webhook-tapro');
 assert.equal(wait.top,3776.82);
 assert.equal(wait.bottom,3752.9);
 assert.equal(wait.left,parseTaproTime('2026-12-07 10:41:44')*1000);
 assert.match(wait.text,/WAIT BUY/);
 assert.match(wait.text,/Entry 3761.30 · SL 3752.90 · TP 3776.82/);
 assert.equal(drawings.filter(item=>item.kind==='line').length,2);
});

test('Webhook is registered in Indy but not enabled by default',()=>{
 const pine=fs.readFileSync(new URL('../src/indicators/webhook.pine',import.meta.url),'utf8');
 assert.match(pine,/indicator\("Webhook"/);
 const defaults=fs.readFileSync(new URL('../src/lib/focused-defaults.ts',import.meta.url),'utf8');
 assert.match(defaults,/name:'Webhook'/);
 assert.match(defaults,/name:'Webhook',source:webhook,enabled:false/);
});
