import {focusIds,focusedChartBars,focusHistoryBars,focusHistoryInput,focusHistoryTarget,installFocusedIndicators,isManagedIndicator,rendererZoneCluster} from '../src/lib/focused-indicators.ts';
import fs from 'node:fs';import {gunzipSync} from 'node:zlib';import assert from 'node:assert/strict';import test from 'node:test';import {builtinIndicators,sourceHash,upgradeBundledIndicators} from '../src/lib/builtin-indicators.ts';
const legacy=id=>gunzipSync(fs.readFileSync(new URL('./fixtures/'+id+'-legacy.pine.gz',import.meta.url))).toString();const full=item=>fs.readFileSync(new URL('../public/'+item.file,import.meta.url),'utf8');const spec=(source,id='study')=>({id,name:'My indicator',source,enabled:false,inputs:{test:1}});
test('recognized shipped truncations upgrade to exact full source while keeping IDs and settings',async()=>{
 for(const item of builtinIndicators){assert.equal(await sourceHash(legacy(item.id).replace(/\r\n/g,'\n').trimEnd()),item.legacyHash);assert.equal(await sourceHash(full(item)),item.sha256);const r=await upgradeBundledIndicators([spec(legacy(item.id))],async i=>full(i));assert.equal(r.changed,true);assert.equal(r.indicators[0].source,full(item));assert.equal(r.indicators[0].id,'study');assert.equal(r.indicators[0].enabled,false);assert.deepEqual(r.indicators[0].inputs,{test:1});assert.equal(r.indicators[0].builtinId,item.id);}
});
test('custom edits and already complete sources are never overwritten by automatic migration',async()=>{
 const item=builtinIndicators[0],input=[spec(legacy(item.id)+'\n// my edits','custom'),spec(full(item),'full')];let requests=0;const r=await upgradeBundledIndicators(input,async()=>{requests++;throw Error('must not load')});assert.equal(r.changed,false);assert.equal(requests,0);assert.deepEqual(r.indicators,input);
});
test('offline migration preserves the saved script and explains how to retry',async()=>{const input=[spec(legacy(builtinIndicators[0].id))];const r=await upgradeBundledIndicators(input,async()=>{throw Error('offline')});assert.equal(r.changed,false);assert.deepEqual(r.indicators,input);assert.match(r.errors[0],/Indicators/);});

test('EBW Focus is installed once, preserves its settings, and keeps previous scripts available',async()=>{
 const defaults=[{...spec('focused A','focus-a'),builtinId:focusIds[0],enabled:true},{...spec('focused B','focus-b'),builtinId:focusIds[1],enabled:true}];
 const previous=spec('known source','old');
 previous.enabled=true;
 const customized={...previous,id:'custom',source:'known source\n// user settings'};
 const saved=[{...defaults[0],enabled:false,inputs:{in_0:true}},previous,customized];
 const matched=new Set([await sourceHash(previous.source)]);
 const result=await installFocusedIndicators(saved,defaults,matched);
 assert.deepEqual(result.map(i=>[i.id,i.enabled]),[['focus-a',false],['focus-b',true],['old',false],['custom',true]]);
 assert.deepEqual(result[0].inputs,{in_0:true});
 assert.equal(result[2].source,previous.source);
 assert.deepEqual(await installFocusedIndicators(result,defaults,matched),result);
});

test('All Indy Focus is excluded from renderer gold clustering but other studies are not',()=>{
  assert.equal(rendererZoneCluster(focusIds[0]),false,'the Focus study draws its own overlap outline');
  assert.equal(rendererZoneCluster(focusIds[1]),true,'the Fibo study keeps the renderer overlay');
  assert.equal(rendererZoneCluster('all-indy-v10.4.4'),true,'Legacy keeps the renderer overlay');
  assert.equal(rendererZoneCluster(undefined),true,'custom Pine keeps the renderer overlay');
  assert.equal(isManagedIndicator('webhook'),true,'Webhook is shipped, not a free-form Pine draft');
  assert.equal(isManagedIndicator(undefined),false);
});

test('Focus retains the warmup origin across updates and bounds cold calculation',()=>{
 const bars=Array.from({length:3300},(_,time)=>({time,open:1,high:1,low:1,close:1,volume:1}));
 const first=focusedChartBars(bars);
 assert.equal(first.length,3000);
 assert.equal(first[0].time,300);
 const grown=[...bars,{...bars.at(-1),time:3300}];
 assert.equal(focusedChartBars(grown,first)[0].time,300);
 const next=bars.concat(bars.slice(0,250).map(bar=>({...bar,time:bar.time+3300})));
 assert.equal(focusedChartBars(next,first).length,3000);
 assert.equal(focusedChartBars(next,first)[0].time,550);
});

test('Focus presets let each study choose a bounded chart history without reducing the default price history',()=>{
 const short={[focusHistoryInput.id]:750};
 const long={[focusHistoryInput.id]:5400};
 assert.equal(focusHistoryBars(),3000);
 assert.equal(focusHistoryBars({[focusHistoryInput.id]:''}),3000);
 assert.equal(focusHistoryBars({[focusHistoryInput.id]:10000}),6000);
 assert.equal(focusHistoryTarget([{builtinId:focusIds[0],inputs:short}]),3000);
 assert.equal(focusHistoryTarget([{builtinId:focusIds[0],inputs:short},{builtinId:focusIds[1],inputs:long}]),5400);
 const bars=Array.from({length:5500},(_,time)=>({time,open:1,high:1,low:1,close:1,volume:1}));
 assert.equal(focusedChartBars(bars,undefined,focusHistoryBars(long))[0].time,100);
});
