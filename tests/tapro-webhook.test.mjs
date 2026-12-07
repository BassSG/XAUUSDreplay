import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import test from 'node:test';
import {createTaproWebhookReceiver} from '../server/tapro-webhook.ts';

const event={schema:'tapro.signal.v1',eventId:'RUN-TEST|model-a|WAIT|2026-12-07T10:41:44+07:00',kind:'WAIT',
 at:'2026-12-07T10:41:44+07:00',order:{runId:'RUN-TEST',username:'model-a',symbol:'XAU/USD',tradeType:'daytrade',
 model:'openai/gpt-6.1-sol-pro',entry:3761.3,sl:3752.9,tp1:3776.82,tpMost:null,plannedRR:1.85,realizedR:null,
 entryStatus:'Active',exitStatus:'WAITING',outcome:'OPEN',phase:'',createdAt:'2026-12-07 10:41:44',
 entryTriggeredAt:null,exitTriggeredAt:null,updatedAt:'2026-12-07 10:41:44'}};

test('TAPro webhook receiver authenticates, validates, deduplicates and returns events',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'tapro-webhook-'));
 const receiver=createTaproWebhookReceiver({token:'test-token',storePath:join(dir,'events.json')});
 const server=http.createServer((req,res)=>{void receiver.handle(req,res,()=>{res.statusCode=404;res.end('not found');});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve()));
 const address=server.address();
 const port=typeof address==='object'&&address?address.port:0;
 const url=`http://127.0.0.1:${port}`;
 try{
  const post=body=>fetch(url+'/api/tapro-webhook',{method:'POST',headers:{'content-type':'application/json','x-tapro-token':'test-token'},body:JSON.stringify(body)});
  let response=await post(event);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true,accepted:true,duplicate:false,eventId:event.eventId,stored:1});
  response=await post(event);
  assert.equal(response.status,200);
  assert.equal((await response.json()).duplicate,true);
  const sameWait={...event,eventId:'RUN-TEST|model-a|WAIT|2026-12-07T10:42:00+07:00',at:'2026-12-07T10:42:00+07:00'};
  response=await post(sameWait);
  assert.equal(response.status,200);
  assert.equal((await response.json()).duplicate,true,'same status with a different time is still not a new event');
  const live={...event,eventId:'RUN-TEST|model-a|LIVE|2026-12-07T10:45:00+07:00',kind:'LIVE',
   at:'2026-12-07T10:45:00+07:00',order:{...event.order,entryStatus:'Triggered',entryTriggeredAt:'2026-12-07 10:45:00',updatedAt:'2026-12-07 10:45:00'}};
  response=await post(live);
  assert.equal(response.status,200);
  assert.equal((await response.json()).duplicate,false);
  const lateWait={...event,eventId:'RUN-TEST|model-a|WAIT|2026-12-07T10:50:00+07:00',at:'2026-12-07T10:50:00+07:00'};
  response=await post(lateWait);
  assert.equal(response.status,200);
  assert.equal((await response.json()).duplicate,true,'a stale WAIT cannot follow LIVE');
  response=await post({...event,kind:'LIVE',eventId:'RUN-TEST|model-a|LIVE|2026-12-07T10:41:44+07:00'});
  assert.equal(response.status,400);
  response=await fetch(url+'/api/tapro-webhook',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(event)});
  assert.equal(response.status,401);
  response=await fetch(url+'/api/tapro-events?limit=10');
  assert.equal(response.status,200);
  const events=await response.json();
  assert.equal(events.events.length,2);
  assert.deepEqual(events.events.map(item=>item.kind),['WAIT','LIVE']);
  assert.equal(events.events[0].order.runId,'RUN-TEST');
  response=await fetch(url+'/api/tapro-webhook');
  assert.equal(response.status,200);
  const health=await response.json();
  assert.equal(health.ok,true);
  assert.equal(health.events,2);
  assert.equal(health.auth,true);
 }finally{
  await new Promise(resolve=>server.close(()=>resolve()));
  await rm(dir,{recursive:true,force:true});
 }
});

test('local receiver fails closed when no token is configured',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'tapro-webhook-'));
 const receiver=createTaproWebhookReceiver({storePath:join(dir,'events.json')});
 const server=http.createServer((req,res)=>{void receiver.handle(req,res,()=>{res.statusCode=404;res.end('not found');});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve()));
 const address=server.address();
 const port=typeof address==='object'&&address?address.port:0;
 const url=`http://127.0.0.1:${port}`;
 try{
  const response=await fetch(url+'/api/tapro-webhook',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(event)});
  assert.equal(response.status,503);
  const health=await (await fetch(url+'/api/tapro-webhook')).json();
  assert.equal(health.auth,false);
 }finally{
  await new Promise(resolve=>server.close(()=>resolve()));
  await rm(dir,{recursive:true,force:true});
 }
});
