import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {aggregate,brokerTimeToUtc} from '../src/lib/engine.ts';
import {periodEnd,replayProvider} from '../src/lib/pine-data.ts';
import {periods} from '../src/lib/live-market.ts';
import {adaptPineSource,optimizePrepared} from '../src/lib/pine-compat.ts';
let callback,progressCallback,partialCallback,historyCallback,sequence=0;
globalThis.self={postMessage:value=>{
 if(value.historyRequest)historyCallback?.(value.historyRequest);
 else if(value.progress)progressCallback?.(value);
 else if(value.partial)partialCallback?.(structuredClone(value));
 else callback(value);
}};
await import('../src/lib/pine.worker.ts');
const base=Array.from({length:2400},(_,i)=>({time:1700000100+i*60,open:2000+Math.sin(i/8)*3+i/100,high:2004+Math.sin(i/8)*3+i/100,low:1996+Math.sin(i/8)*3+i/100,close:2000.4+Math.sin(i/8)*3+i/100,volume:10+(i%7)}));
async function run(source,{bars=base,baseBars=bars,seconds=60,baseSeconds=60,scripts,plotLimit,live,calendar='utc'}={}){return new Promise(resolve=>{callback=resolve;self.onmessage({data:{id:++sequence,source,bars,baseBars,seconds,baseSeconds,calendar,scripts,plotLimit,live}})});}
const assertGood=r=>assert.deepEqual(r.errors,[],r.errors.join(' | '));
test('Live publishes a finished study before it evaluates the next script',async()=>{
 const events=[];
 const bars=base.slice(0,30);
 const scripts=[
  {id:'first',name:'First',source:'//@version=6\nindicator("First")\nplot(close,"First close")'},
  {id:'second',name:'Second',source:'//@version=6\nindicator("Second")\nplot(open,"Second open")'},
 ];
 partialCallback=value=>events.push(value);
 progressCallback=value=>events.push(value.progress);
 try{
  const result=await new Promise(resolve=>{callback=resolve;self.onmessage({data:{
   id:++sequence,scripts,bars,seconds:60,live:{asOf:bars.at(-1).time+60,minutes:bars},
  }});});
  assertGood(result);
  const first=events.findIndex(event=>event.partial);
  assert.ok(first>=0&&first<events.indexOf('Second'));
  assert.deepEqual(events[first].studies.map(study=>study.id),['first']);
  assert.equal(events[first].plots[0].data.at(-1).value,bars.at(-1).close);
  assert.deepEqual(result.studies.map(study=>study.id),['first','second']);
 }finally{partialCallback=undefined;progressCallback=undefined;}
});
test('the live Pine worker reports candle execution before returning its plots',async()=>{
 const progress=[];
 const bars=base.slice(0,30);
 progressCallback=value=>progress.push(value.progress);
 try{
  const source='//@version=6\nindicator("Tracked")\nplot(close,"Close")';
  const result=await new Promise(resolve=>{callback=resolve;self.onmessage({data:{
   id:++sequence,scripts:[{id:'tracked',name:'Tracked',source}],bars,seconds:60,
   live:{asOf:bars.at(-1).time+60,minutes:bars},
  }});});
  assertGood(result);
  assert.ok(progress.some(text=>text.startsWith('Tracked · ')&&text.endsWith('1/30')));
  assert.equal(result.plots[0].data.at(-1).value,bars.at(-1).close);
 }finally{progressCallback=undefined;}
});
test('EBW Basic builds the requested tuple history even when its chart guard would be false on the requested timeframe', async () => {
 const source=`//@version=6
indicator("EBW-Fibo 1.10.32 · Basic")
f_confirmedLevels() =>
    [high[1], low[1]]
bool useParent = timeframe.in_seconds() < 900
float priorHigh = na
if useParent
    [hi, lo] = request.security(syminfo.tickerid, "15", f_confirmedLevels(), lookahead=barmerge.lookahead_on, calc_bars_count=240)
    priorHigh := hi
plot(priorHigh, "Previous high")`;
 const result = await run(source);
 assertGood(result);
 const complete = aggregate(base,900);
 assert.ok(Math.abs(result.plots[0].data.at(-1).value-complete.at(-2).high)<1e-8);
});
test('All Indy 1.4.20 skips a missing lower-timeframe packet before reading its close time', async () => {
 const source=`//@version=6
indicator("All Indy 1.4.20 • Zone Context")
type s_Momentum
    int closedAt = na
    float value = na
array<s_Momentum> samples = array.new<s_Momentum>(2)
array.set(samples, 0, s_Momentum.new(time_close, 42.0))
float result = na
for index = array.size(samples) - 1 to 0
    s_Momentum sample = array.get(samples, index)
    if sample.closedAt <= time_close
        result := sample.value
        break
plot(result, "Last closed sample")`;
 assert.match(adaptPineSource(source),/if not na\(sample\) and sample\.closedAt <= time_close/);
 const result=await run(source,{bars:base.slice(0,30)});
 assertGood(result);
 assert.equal(result.plots[0].data.at(-1).value,42);
});
test('live higher-timeframe requests include the developing bucket built from revealed chart candles', async () => {
 const start=Date.UTC(2025,0,6,6)/1000;
 const bars=Array.from({length:6},(_,i)=>({time:start+i*900,open:100+i,high:103+i,low:98+i,close:101+i,volume:10}));
 const asOf=start+6*900;
 const native=aggregate(bars.slice(0,4),3600,'eightcap');
 const provider=replayProvider(bars,900,'eightcap',asOf,false,[],undefined,{tf:'15',bars},[],async()=>native);
 const rows=await provider.getMarketData('XAUUSD','60',240);
 assert.equal(rows.length,2);
 const last=rows.at(-1);
 assert.deepEqual([last.openTime,last.open,last.high,last.low,last.close,last.volume],[(start+3600)*1000,104,108,102,106,20]);
});
test('Pine hline bands carry their bounds, line styles and enabled fill colour to the chart',async()=>{
 const source=`//@version=6
indicator("Oscillator")
a=hline(80,"Upper",linestyle=hline.style_dotted)
b=hline(20,"Lower",linestyle=hline.style_solid)
fill(a,b,color.new(#FF0000,90),title="Band")
plot(close,"Pane",display=display.pane)`;
 const bars=base.slice(0,30);
 const result=await run(source,{bars});
 assertGood(result);
 assert.equal(result.plots.find(p=>p.name==='Upper').lineStyle,'dotted');
 assert.equal(result.fills.length,1);
 const [band]=result.fills;
 assert.equal(band.overlay,false);
 assert.deepEqual(band.runs,[{color:'#FF00001A',points:[[bars[0].time,80,20],[bars.at(-1).time,80,20]]}]);
});
test('an oscillator indexed by bar_index minus a stored swing index reads the anchor candle',async()=>{
 const bars=base.slice(0,40);
 const source=`//@version=6
indicator("Swing oscillator")
type Swing
    int index
    float momentum = na
f_value(float oscillator, Swing anchor) =>
    Swing swing = anchor
    swing.momentum := oscillator[bar_index - swing.index]
    swing.momentum
var Swing a=Swing.new(7)
plot(f_value(close,a),"Anchor")`;
 const result=await run(source,{bars});
 assertGood(result);
 assert.ok(Math.abs(result.plots[0].data.at(-1).value-bars[7].close)<1e-8);
});
test('live Pine can read native lower-timeframe history earlier than the in-memory minute window', async () => {
 const start=Date.UTC(2025,0,6,6)/1000;
 const asOf=start+90*60;
 const nativeBars=Array.from({length:19},(_,index)=>({
  time:start+index*300,open:2000,high:2010,low:1990,close:2000+index/10,volume:10,
 }));
 const hourly=aggregate(nativeBars.slice(0,-1),3600,'eightcap');
 const queries=[];
 const warnings=[];
 const provider=replayProvider(hourly,3600,'eightcap',asOf,false,warnings,undefined,{tf:'60',bars:hourly},[],
  async query=>{queries.push(query);return nativeBars;});
 const native=await provider.getMarketData('XAUUSD','5',50);
 assert.equal(queries[0].period,'5m');
 assert.equal(queries[0].before,asOf);
 assert.equal(native.length,18);
 assert.equal(native[0].openTime,start*1000);
 assert.equal(native.at(-1).close,2001.7);
 assert.deepEqual(warnings,[]);
 const ten=await provider.getMarketData('XAUUSD','10',50);
 assert.equal(queries[1].period,'5m');
 assert.equal(ten.length,9);
 assert.equal(ten.at(-1).volume,20);
});
test('All Indy Basic guarded scans evaluate on the requested timeframe and keep the last confirmed value', async () => {
 const source=`//@version=6
indicator("All Indy 1.4.33 · Basic", dynamic_requests=true)
bool scanAll = input.bool(true)
int seconds = timeframe.in_seconds()
f_scanSource(simple int lag) =>
    close[lag]
var array<string> scanTFs = array.from("15")
float result = na
if scanAll and barstate.islast
    for tf in scanTFs
        if timeframe.in_seconds(tf) > seconds
            result := request.security(syminfo.tickerid, tf, f_scanSource(1), lookahead=barmerge.lookahead_on)
plot(result, "Confirmed scan")`;
 const start=Date.UTC(2025,0,6,6)/1000;
 const minutes=Array.from({length:37},(_,i)=>({time:start+i*60,open:2000+i,high:2002+i,low:1999+i,close:2001+i,volume:10}));
 const bars=aggregate(minutes,300,'eightcap'),asOf=start+37*60;
 const result=await new Promise(resolve=>{callback=resolve;self.onmessage({data:{id:++sequence,source,bars,seconds:300,calendar:'eightcap',live:{asOf,minutes}}})});
 assertGood(result);
 assert.equal(result.plots[0].data.at(-1).value,2030);
});
test('external v5 indicators on a live hourly chart see only available Eightcap candles across timeframes', async () => {
 const start = Date.UTC(2025,0,6,6)/1000;
 const minutes = Array.from({length:145},(_,i)=>({time:start+i*60,open:2000+i,high:2002+i,low:1999+i,close:2001+i,volume:10}));
 const bars = aggregate(minutes,3600,'eightcap');
 const asOf = minutes.at(-1).time+60;
 const source='//@version=5\nindicator("Imported hours",overlay=true)\nlength=input.int(2,"Length")\nplot(ta.sma(close,length),"SMA")\nlows=request.security_lower_tf(syminfo.tickerid,"1",low)\nplot(array.size(lows),"Minute count")';
 const result=await new Promise(resolve=>{callback=resolve;self.onmessage({data:{id:++sequence,source,bars,seconds:3600,calendar:'eightcap',live:{asOf,minutes}}})});
 assertGood(result);
 assert.equal(result.plots.find(p=>p.name==='SMA').data.at(-1).value,2132.5);
 assert.equal(result.plots.find(p=>p.name==='Minute count').data.at(-1).value,25);
 assert.equal(result.studies[0].inputs.length,1);
});
test('an Eightcap minute correction refreshes a lower-timeframe study on a live hourly chart', async () => {
 const start=Date.UTC(2025,0,6,6)/1000;
 const minutes=Array.from({length:150},(_,i)=>({time:start+i*60,open:2000,high:2100,low:1900,close:2000,volume:10}));
 const bars=aggregate(minutes,3600,'eightcap'),asOf=start+150*60;
 const scripts=[{id:'minute-revision',name:'First close',source:'//@version=6\nindicator("First close")\nvalues=request.security_lower_tf(syminfo.tickerid,"1",close)\nplot(array.size(values)>0?array.get(values,0):na,"First")'}];
 const evaluate=rows=>new Promise(resolve=>{callback=resolve;self.onmessage({data:{id:++sequence,bars,seconds:3600,calendar:'eightcap',scripts,live:{asOf,minutes:rows}}})});
 const initial=await evaluate(minutes);assertGood(initial);assert.equal(initial.plots[0].data[1].value,2000);
 const revised=minutes.map((b,i)=>i===60?{...b,close:2010}:b);
 const result=await evaluate(revised);assertGood(result);assert.equal(result.plots[0].data[1].value,2010);
});
test('windowed worker output retains full TA history and ten-candle batches match cold output',async()=>{
 const source='//@version=6\nindicator("Fast replay",overlay=true)\nvar array<float> values=array.new_float()\nvalues.push(close)\nplot(ta.ema(close,200),"EMA")\nplot(ta.rsi(close,14),"RSI")\nplot(array.size(values),"Count")\nplot(request.security(syminfo.tickerid,"15",ta.ema(close,8)),"HTF")';
 let warm;for(const n of [2300,2310,2320]){const b=base.slice(0,n);warm=await run('',{bars:b,scripts:[{id:'fast-live',name:'Fast',source}],plotLimit:2000});assertGood(warm);assert.equal(warm.studies[0].mode,n===2300?'initial':'incremental');assert.ok(warm.plots.every(p=>p.data.length===2000));}
 const b=base.slice(0,2320),cold=await run('',{bars:b,scripts:[{id:'fast-cold',name:'Cold',source}]});assertGood(cold);
 assert.deepEqual(warm.plots.map(p=>p.data),cold.plots.map(p=>p.data.slice(-2000)));
 assert.equal(warm.plots.find(p=>p.name==='Count').data.at(-1).value,2320,'batch evaluates every intermediate candle');
});
test('EMA, RSI and mixed oscillator plots contain real numeric output',async()=>{
 const ema=await run('//@version=6\nindicator("EMA", overlay=true)\nplot(ta.ema(close,20),title="EMA",color=color.orange)');assertGood(ema);assert.equal(ema.plots.length,1);assert.equal(ema.plots[0].overlay,true);assert.ok(Number.isFinite(ema.plots[0].data.at(-1).value));
 const rsi=await run('//@version=6\nindicator("RSI",overlay=false)\nplot(ta.rsi(close,14))\nhline(70,"High")\nhline(30,"Low")');assertGood(rsi);assert.equal(rsi.plots.length,3);assert.equal(rsi.plots[0].overlay,false);
});
test('main_period remains the chart TF inside dynamic security function branches',async()=>{
 const source='//@version=6\nindicator("Dynamic")\nf(string tf)=>\n    float x=na\n    if timeframe.in_seconds(tf)>timeframe.in_seconds(timeframe.main_period)\n        x:=request.security(syminfo.tickerid,tf,close[1],lookahead=barmerge.lookahead_on)\n    else\n        x:=request.security(syminfo.tickerid,tf,close,lookahead=barmerge.lookahead_off)\n    x\nplot(f("15"),title="15m")\nplot(f("60"),title="1h")';
 const r=await run(source);assertGood(r);assert.equal(r.plots.length,2);assert.ok(r.plots.every(p=>Number.isFinite(p.data.at(-1).value)));
});
test('dynamic Hero slices bind the requested TF after the first invocation takes the lower branch',async()=>{
 const source='//@version=6\nindicator("Hero slice")\nf_heroFetch(string tf)=>\n    float result=na\n    [watchT,watchLow,watchHigh]=request.security(syminfo.tickerid,tf,[time,low,high],calc_bars_count=2000)\n    if timeframe.in_seconds(tf)<timeframe.in_seconds(timeframe.main_period)\n        array<float> packets=request.security_lower_tf(syminfo.tickerid,tf,close,ignore_invalid_timeframe=true,calc_bars_count=2000)\n        result:=packets.size()>0?packets.get(packets.size()-1):na\n    else\n        result:=request.security(syminfo.tickerid,tf,close[1],calc_bars_count=2000)\n    result\nhero10=f_heroFetch("10")\nhero30=f_heroFetch("30")\nplot(hero10,title="Lower")\nplot(hero30,title="Closed")\nplot(request.security(syminfo.tickerid,"30",close[1],calc_bars_count=2000),title="Control")';
 const b=base.slice(0,2200);const r=await run('',{bars:aggregate(b,900),baseBars:b,seconds:900,scripts:[{id:'hero-slice',name:'Hero slice',source}]});assertGood(r);const value=name=>r.plots.find(p=>p.name===name).data.at(-1).value;assert.ok(Number.isFinite(value('Closed')));assert.ok(Math.abs(value('Closed')-value('Control'))<1e-8);
 const hourlySource=source.replace('tf,close,ignore_invalid_timeframe','tf,ta.ema(close,2),ignore_invalid_timeframe').replace('plot(request.security(syminfo.tickerid,"30",close[1],calc_bars_count=2000),title="Control")','array<float> control=request.security_lower_tf(syminfo.tickerid,"30",ta.ema(close,2),calc_bars_count=2000)\nplot(control.size()>0?control.get(control.size()-1):na,title="Control")');
 const h=await run('',{bars:aggregate(b,3600),baseBars:b,seconds:3600,scripts:[{id:'hourly-hero-slice',name:'Hourly Hero slice',source:hourlySource}]});assertGood(h);const hourlyValue=name=>h.plots.find(p=>p.name===name).data.at(-1).value;assert.ok(Number.isFinite(hourlyValue('Closed')),'second lower-TF call must retain its own packets');assert.ok(Math.abs(hourlyValue('Closed')-hourlyValue('Control'))<1e-8);
});
test('input overrides change values and force_overlay drawings survive oscillator declarations',async()=>{
 const source='//@version=6\nindicator("Inputs",overlay=false,max_lines_count=10)\nn=input.int(5,"Length")\nplot(ta.ema(close,n),title="EMA")\nif barstate.islast\n    line.new(bar_index-10,low,bar_index,high,force_overlay=true)\n    label.new(bar_index,high,"TEST",force_overlay=true)';
 const initial=await run('',{scripts:[{id:'input',name:'Input',source}]});assertGood(initial);const id=initial.studies[0].inputs.find(m=>m.title==='Length').id;
 const changed=await run('',{scripts:[{id:'input',name:'Input',source,inputs:{[id]:30}}]});assertGood(changed);assert.notEqual(changed.plots[0].data.at(-1).value,initial.plots[0].data.at(-1).value);assert.ok(changed.drawings.some(d=>d.kind==='line'&&d.overlay));assert.ok(changed.drawings.some(d=>d.kind==='label'&&d.overlay));
});
test('Zone Bridge injects source values by timestamp, never substitutes close',async()=>{
 const names=['00 SYNC','01 D1 LOW','02 D1 HIGH','03 D1 SCORE','04 D1 CHECK','05 D2 LOW','06 D2 HIGH','07 D2 SCORE','08 D2 CHECK','09 S1 LOW','10 S1 HIGH','11 S1 SCORE','12 S1 CHECK','13 S2 LOW','14 S2 HIGH','15 S2 SCORE','16 S2 CHECK'].map(n=>'ZB '+n);
 const producer='//@version=6\nindicator("All Indy (EBW) V10.4.4 bridge fixture")\n'+names.map((n,i)=>`plot(${i+100},"${n}",display=display.none)`).join('\n');
 const consumer='//@version=6\nindicator("EBW-Fibo 1.9 bridge fixture")\nx=input.source(close,"ZB 00 SYNC")\ny=input.source(close,"ZB 01 D1 LOW")\nplot(x+y,"Bridge")';
 const r=await run('',{scripts:[{id:'consumer',name:'Consumer',source:consumer},{id:'producer',name:'Producer',source:producer}]});assertGood(r);assert.equal(r.studies.find(s=>s.id==='consumer').bridge,true);assert.equal(r.plots.length,1);assert.equal(r.plots[0].data.at(-1).value,201);
});
test('incremental forming candles restore arrays, UDTs, tables and drawing state',async()=>{
 const source='//@version=6\nindicator("Stateful",overlay=true)\ntype Packet\n    float price=na\nvar array<float> a=array.new_float()\nvar Packet p=Packet.new()\nif barstate.isconfirmed\n    a.push(close)\np.price:=close\nplot(array.size(a),"Count")\nplot(ta.ema(close,12),"EMA")\nplot(p.copy().price,"UDT")\nplot(request.security(syminfo.tickerid,"15",ta.ema(close,8)),"HTF")\nvar table t=table.new(position.top_right,1,1)\nif barstate.islast\n    table.cell(t,0,0,str.tostring(array.size(a)))\n    line.new(bar_index-1,low,bar_index,high)';
 const all=base.slice(0,125);let incremental;
 for(const n of [120,121,122,125]){const b=all.slice(0,n);incremental=await run('',{bars:aggregate(b,300),baseBars:b,seconds:300,scripts:[{id:'live',name:'Live',source}]});assertGood(incremental);assert.equal(incremental.studies[0].mode,n===120?'initial':'incremental');}
 const cold=await run('',{bars:aggregate(all,300),baseBars:all,seconds:300,scripts:[{id:'cold',name:'Cold',source}]});assertGood(cold);
 const values=r=>r.plots.map(p=>({name:p.name,data:p.data}));assert.deepEqual(values(incremental),values(cold));assert.deepEqual(incremental.tables.map(t=>t.cells),cold.tables.map(t=>t.cells));
});
test('invalid syntax and external imports produce actionable errors',async()=>{assert.ok((await run('//@version=6\nindicator("Broken")\nplot(')).errors.length);assert.match((await run('//@version=6\nimport Vendor/Library/1 as lib\nindicator("Import")')).errors.join(''),/import/);});
test('compiler optimization preserves strings and executable default-index semantics',()=>{
 const fn=new Function('$','return [$.get($.get(undefined,0),0),"$.get(undefined,0)",$.get([7],0)]');const ctx={get:(v,i)=>Array.isArray(v)?v[i]:v};assert.deepEqual(optimizePrepared(fn)(ctx),fn(ctx));
});
test('full Fibo on a 15m chart stays incremental and matches a cold forming-candle result',async()=>{
 const source=fs.readFileSync(new URL('../public/indicators/ebw-fibo-1.9-full.pine',import.meta.url),'utf8');let step;
 for(const n of [2200,2201,2205]){const b=base.slice(0,n);step=await run('',{bars:aggregate(b,900),baseBars:b,seconds:900,scripts:[{id:'fibo-15-live',name:'Fibo 15m',source}]});assertGood(step);assert.equal(step.studies[0].mode,n===2200?'initial':'incremental');assert.ok(step.plots.length>0);}
 const b=base.slice(0,2205),cold=await run('',{bars:aggregate(b,900),baseBars:b,seconds:900,scripts:[{id:'fibo-15-cold',name:'Fibo 15m',source}]});assertGood(cold);const output=r=>r.plots.map(p=>({name:p.name,data:p.data}));assert.deepEqual(output(step),output(cold));assert.deepEqual(step.tables.map(t=>t.cells),cold.tables.map(t=>t.cells));
});
test('both bundled scripts match full originals and produce plots, overlays, tables and linked bridge',async()=>{
 const full=id=>fs.readFileSync(new URL('../public/indicators/'+id+'-full.pine',import.meta.url));
 const a=full('all-indy-v10.4.4'),f=full('ebw-fibo-1.9');assert.equal(createHash('sha256').update(a).digest('hex'),'66f0c426e0d827616711bd115ba90eaad5fce7c26b0f9334299e62dbc0487107');assert.equal(createHash('sha256').update(f).digest('hex'),'581f4746eea09bef25e2762ff4a49a7d8101fb111bf13ce99446988cd7b98d72');
 const sourceA=a.toString(),sourceF=f.toString();assert.match(sourceA,/ZB 16 S2 CHECK/);assert.match(sourceF,/cf_packet/);
 const b=base.slice(0,2200);const scripts=[{id:'all',name:'All Indy',source:sourceA,inputs:{in_1:true}},{id:'fibo',name:'EBW-Fibo',source:sourceF}];
 const r=await run('',{bars:aggregate(b,300),baseBars:b,seconds:300,scripts});assertGood(r);assert.equal(r.plots.filter(p=>p.indicatorId==='all').length,12);assert.ok(r.plots.some(p=>p.indicatorId==='fibo'&&p.overlay));assert.ok(r.drawings.some(d=>d.indicatorId==='all'&&d.overlay));assert.ok(r.drawings.some(d=>d.indicatorId==='fibo'&&d.overlay));assert.ok(r.tables.some(t=>t.indicatorId==='all'&&t.cells.flat().some(c=>c?.text?.includes('EBW /'))));assert.ok(r.tables.some(t=>t.indicatorId==='fibo'));assert.equal(r.studies.find(s=>s.id==='fibo').bridge,true);assert.ok(r.studies.every(s=>s.inputs.length>20));
 let step;for(const n of [2201,2205,2210,2260]){const forward=base.slice(0,n);step=await run('',{bars:aggregate(forward,300),baseBars:forward,seconds:300,scripts});assertGood(step);assert.equal(step.plots.length,r.plots.length);assert.equal(step.studies.find(s=>s.id==='fibo').bridge,true);assert.ok(step.studies.every(s=>s.mode==='incremental'),'Play must reuse both compiled studies and their live state');}
 const final=base.slice(0,2260);const cold=await run('',{bars:aggregate(final,300),baseBars:final,seconds:300,scripts:scripts.map(s=>({...s,id:'cold-'+s.id}))});assertGood(cold);
 const output=result=>result.plots.map(p=>({name:p.name,overlay:p.overlay,data:p.data}));assert.deepEqual(output(step),output(cold),'full-script forward results must match fresh calculation across forming and closed candles');
 assert.deepEqual(step.tables.map(t=>t.cells),cold.tables.map(t=>t.cells),'full-script dashboard values must match a fresh calculation');
});

test('inline Replay Pine uses revealed minutes when a higher chart requests a forming lower timeframe',async()=>{
 const start=1700002800;
 const minutes=Array.from({length:35},(_,i)=>({time:start+i*60,open:2000+i,high:2002+i,low:1999+i,close:2001+i,volume:1}));
 minutes[27].high=9999;
 const revealed=minutes.slice(0,27);
 const asOf=start+27*60;
 const native=aggregate(minutes,300,'utc');
 const provider=replayProvider(revealed,60,'utc',asOf,false,[],undefined,
  {tf:'60',bars:aggregate(revealed,3600,'utc')},revealed,async()=>native,true);
 const lower=await provider.getMarketData('XAUUSD','5',20);
 assert.equal(lower.at(-1).openTime,(start+25*60)*1000);
 assert.equal(lower.at(-1).high,2028);
 assert.equal(lower.at(-1).close,2027);
 assert.ok(lower.every(bar=>bar.openTime<asOf*1000));
});

test('the shipped Focus pair calculates 3,000 Replay bars with bounded drawing output',async()=>{
 const scripts=[
  {id:'focus-all',builtinId:'ebw-focus-all-indy',name:'All Indy Focus',file:'all-indy-ebw-focus.pine'},
  {id:'focus-fibo',builtinId:'ebw-focus-fibo',name:'EBW Fibo Focus',file:'ebw-fibo-focus.pine'},
 ].map(({file,...job})=>({...job,source:fs.readFileSync(new URL('../src/indicators/'+file,import.meta.url),'utf8')}));
 for(const script of scripts)assert.match(script.source,/calc_bars_count=3000/);
 const bars=Array.from({length:3050},(_,i)=>({...base[i%base.length],time:1700000100+i*300}));
 const result=await run('',{scripts,bars,seconds:300,baseSeconds:300,plotLimit:2000});
 assertGood(result);
 assert.deepEqual(result.studies.map(study=>study.id),['focus-all','focus-fibo']);
 assert.ok(result.studies[0].inputs.some(input=>input.varId==='sdBoxLimit'&&input.defval===4&&input.maxval===8));
 assert.ok(result.studies[0].inputs.some(input=>input.varId==='structBoxLimit'&&input.defval===4&&input.maxval===4));
 assert.ok(result.studies[1].inputs.some(input=>input.varId==='frameLimit'&&input.defval===3));
 assert.ok(result.studies[1].inputs.some(input=>input.varId==='frameMode'&&input.defval==='กรอบเดียว'&&input.options?.includes('ปิด')&&input.options?.includes('ทั้งหมด')));
 assert.ok(result.studies[1].inputs.some(input=>input.varId==='showVacuum'&&input.defval===true));
 const osc=result.plots.filter(p=>p.indicatorId==='focus-all'&&p.style!=='hline');
 assert.equal(osc.length,3);
 assert.ok(osc.every(p=>!p.overlay&&p.data.some(point=>point.value!==null)));
 assert.ok(osc.every(p=>p.data.length===3000&&p.data[0].time===bars[50].time));
 assert.ok(result.drawings.filter(d=>d.kind==='box'&&d.indicatorId==='focus-all').length<=8);
 for(const d of result.drawings)assert.equal(d.builtinId,d.indicatorId==='focus-all'?'ebw-focus-all-indy':'ebw-focus-fibo','drawings carry the study builtin id');
 assert.equal(result.tables.length,0);
});

test('Focus overrides change the chart window and draw the selected zone and Fibo layers',async()=>{
 const calendar='eightcap', seconds=14400;
 const root=new URL('../public/',import.meta.url);
 const {datasets}=JSON.parse(fs.readFileSync(new URL('data/catalog-v2.json',root),'utf8'));
 const sources=new Map(datasets.map(dataset=>{
   const chunk=dataset.chunks.at(-1);
   const data=JSON.parse(gunzipSync(fs.readFileSync(new URL(chunk.file,root))));
   return [dataset.timeframe,data.bars??data];
 }));
 const bars=sources.get(seconds).slice(-1400);
 const asOf=periodEnd(bars.at(-1).time,'240',calendar);
 const scripts=[
   {id:'zones-options',builtinId:'ebw-focus-all-indy',name:'Zones',file:'all-indy-ebw-focus.pine',
     inputs:{displayMode:'ทั้งหมด',showFreshStatus:false,mergeCrossKind:false,hideSweepRisk:false,sdBoxLimit:1,structBoxLimit:0,'ebw-history-bars':850}},
   {id:'fibo-options',builtinId:'ebw-focus-fibo',name:'Fibo',file:'ebw-fibo-focus.pine',
     inputs:{displayMode:'ทั้งหมด',frameMode:'กรอบเดียว',levelsLimit:1,showVacuum:false,showSwingLink:false,show1618:false,showTFPanel:true,'ebw-history-bars':1300}},
 ].map(({file,...job})=>({...job,source:fs.readFileSync(new URL('../src/indicators/'+file,import.meta.url),'utf8')}));
 const result=await new Promise(resolve=>{
   callback=resolve;
   historyCallback=({number,query})=>{
     const rows=sources.get(periods[query.period]).filter(bar=>bar.time<query.before).slice(-query.limit);
     queueMicrotask(()=>self.onmessage({data:{historyResponse:{number,bars:rows}}}));
   };
   self.onmessage({data:{id:++sequence,scripts,bars,seconds,calendar,live:{asOf,minutes:[],nativeHistory:true}}});
 }).finally(()=>{historyCallback=undefined;});
 assertGood(result);
 assert.equal(result.plots.find(plot=>plot.name==='RSI').data.length,850);
 const boxes=result.drawings.filter(drawing=>drawing.kind==='box'&&drawing.indicatorId==='zones-options');
 assert.equal(boxes.length,1);
 assert.match(boxes[0].text,/ · [DS] · [AB]$/);
 const frameLabels=result.drawings.filter(drawing=>drawing.kind==='label'&&drawing.indicatorId==='fibo-options'&&/รอ Break/.test(drawing.text));
 assert.equal(frameLabels.length,1,'single frame mode draws exactly one pending frame');
 assert.equal(frameLabels[0].style,'style_label_left','the compact frame tag sits at the right edge');
 const frame=result.drawings.find(drawing=>drawing.kind==='box'&&drawing.indicatorId==='fibo-options'&&drawing.right===frameLabels[0].x);
 assert.ok(frame,'the compact frame box ends at its tag');
 assert.match(frame.bgcolor,/00$/,'the compact frame has no fill');
 const targets=result.drawings.filter(drawing=>drawing.kind==='label'&&drawing.indicatorId==='fibo-options'&&/[↑↓].+%/.test(drawing.text));
 assert.ok(targets.length>0);
 assert.ok(targets.every(target=>!target.text.includes('161.8%')));
 assert.equal(result.tables.filter(table=>table.indicatorId==='fibo-options').length,1);
});

test('single pending frame picks the frame nearest price, not the first timeframe in scan order',async()=>{
 const calendar='eightcap', seconds=86400;
 const root=new URL('../public/',import.meta.url);
 const {datasets}=JSON.parse(fs.readFileSync(new URL('data/catalog-v2.json',root),'utf8'));
 const sources=new Map(datasets.map(dataset=>{
   const chunk=dataset.chunks.at(-1);
   const data=JSON.parse(gunzipSync(fs.readFileSync(new URL(chunk.file,root))));
   return [dataset.timeframe,data.bars??data];
 }));
 const original=sources.get(seconds).slice(-1400);
 const price=4100;
 const bars=original.slice(0,-1).concat([{...original.at(-1),close:price,high:Math.max(price,original.at(-1).open),low:Math.min(price,original.at(-1).open)}]);
 const asOf=periodEnd(bars.at(-1).time,'1440',calendar);
 const source=fs.readFileSync(new URL('../src/indicators/ebw-fibo-focus.pine',import.meta.url),'utf8');
 const inputs={showParent:false,showSecond:false,showVacuum:false,showTargets:false,showTFPanel:false,showSwingLink:false,show1618:false,frameLimit:8};
 const runFibo=mode=>{
   historyCallback=({number,query})=>{
     const rows=sources.get(periods[query.period]).filter(bar=>bar.time<query.before).slice(-query.limit);
     queueMicrotask(()=>self.onmessage({data:{historyResponse:{number,bars:rows}}}));
   };
   return run('',{bars,seconds,calendar,live:{asOf,minutes:[],nativeHistory:true},scripts:[{id:'fibo-nearest',name:'Fibo nearest',source,inputs:{...inputs,frameMode:mode}}]}).finally(()=>{historyCallback=undefined;});
 };
 const all=await runFibo('ทั้งหมด');
 assertGood(all);
 const labels=all.drawings.filter(drawing=>drawing.kind==='label'&&drawing.indicatorId==='fibo-nearest'&&/รอ Break/.test(drawing.text));
 assert.equal(labels.length,2,'the fixture keeps two pending frames');
 const distance=label=>{
   const box=all.drawings.find(drawing=>drawing.kind==='box'&&drawing.indicatorId==='fibo-nearest'&&(drawing.left===label.x||drawing.right===label.x));
   assert.ok(box,'each pending label pairs with its frame');
   return price<box.bottom?box.bottom-price:price>box.top?price-box.top:0;
 };
 const near=labels.find(label=>label.text.startsWith('1W'));
 const far=labels.find(label=>label.text.startsWith('1m'));
 assert.ok(near&&far,'the nearest frame is the later 1W candidate');
 assert.ok(distance(near)<distance(far),'the later candidate is closer to price than the first candidate');
 const single=await runFibo('กรอบเดียว');
 assertGood(single);
 const chosen=single.drawings.filter(drawing=>drawing.kind==='label'&&drawing.indicatorId==='fibo-nearest'&&/รอ Break/.test(drawing.text));
 assert.equal(chosen.length,1,'single mode keeps one pending frame');
 assert.match(chosen[0].text,/^1W · รอ Break/,'single mode must choose the nearer later candidate, not the first 1m candidate');
 assert.equal(chosen[0].style,'style_label_left');
});

const focusZoneSource=fs.readFileSync(new URL('../src/indicators/all-indy-ebw-focus.pine',import.meta.url),'utf8');
async function chartZoneBoxes(bars,inputs={},seconds=60,asOf,calendar='utc',replay=false) {
 const live=asOf===undefined?undefined:{asOf,minutes:[],...(replay?{replay:true}:{})};
 const result=await run('',{bars,seconds,baseSeconds:seconds,live,calendar,scripts:[{id:'chart-zones',builtinId:'ebw-focus-all-indy',name:'All Indy',
   source:focusZoneSource,inputs:{displayMode:'ทั้งหมด',showFreshStatus:false,mergeCrossKind:false,hideSweepRisk:false,scanAll:false,showParent:false,showStruct:false,showLiquidity:false,showStatus:true,...inputs}}]});
 assertGood(result);
 return result.drawings.filter(d=>d.kind==='box');
}

const availabilityPrices=[
 ...Array.from({length:42},()=>[99.2,101,99,100.8]),
 [100,100.9,99.8,100.3],[100.3,100.75,99.95,100.05],[100,100.6,99.7,100.1],
 [100.1,103.2,100,103],
 ...Array.from({length:3},()=>[101.4,102.8,101.2,102.6]),
];
function availabilityDaily(calendar){
 const slots=[];let slot=Date.parse('2025-01-07T00:00:00Z')/1000;
 while(slots.length<availabilityPrices.length){
   const day=new Date(slot*1000).getUTCDay();
   if(day!==0&&day!==6)slots.push(slot);
   slot+=86400;
 }
 return {slots,bars:slots.map((time,i)=>({time:calendar==='eightcap'?brokerTimeToUtc(time):time,
   open:availabilityPrices[i][0],high:availabilityPrices[i][1],low:availabilityPrices[i][2],close:availabilityPrices[i][3],volume:20}))};
}
function availabilityWeekly(calendar){
 const firstMonday=Date.parse('2024-04-22T00:00:00Z')/1000;
 const slots=availabilityPrices.map((_,i)=>firstMonday+i*604800);
 return {slots,bars:slots.map((time,i)=>({time:calendar==='eightcap'?brokerTimeToUtc(time):time,
   open:availabilityPrices[i][0],high:availabilityPrices[i][1],low:availabilityPrices[i][2],close:availabilityPrices[i][3],volume:20}))};
}
function availabilityWeekdays(calendar,weekly){
 return weekly.slots.flatMap((slot,i)=>Array.from({length:5},(_,day)=>{
   const [open,high,low,close]=availabilityPrices[i],time=slot+day*86400;
   return {time:calendar==='eightcap'?brokerTimeToUtc(time):time,open,high,low,close,volume:20};
 }));
}
function availabilityFourHour(calendar,daily){
 return daily.slots.flatMap((slot,i)=>Array.from({length:6},(_,part)=>{
   const [open,high,low,close]=availabilityPrices[i];
   const time=slot+part*14400;
   return {time:calendar==='eightcap'?brokerTimeToUtc(time):time,open,high,low,close,volume:20};
 }));
}
function availabilityFirstCloseAfter(bars,tf,known,calendar){
 return bars.map(bar=>periodEnd(bar.time,tf,calendar)).find(close=>close*1000-1>known);
}
function availabilityFrame(bars,seconds,asOf,calendar){
 const tf=String(seconds/60);
 return bars.filter(bar=>bar.time<=asOf).map(bar=>periodEnd(bar.time,tf,calendar)<=asOf?bar:
   {...bar,high:bar.open,low:bar.open,close:bar.open,volume:0});
}
const availabilityTarget=boxes=>boxes.find(box=>Math.abs(box.top-100.9)<0.001&&Math.abs(box.bottom-99.7)<0.001);

test('All Indy D1 availability follows real UTC and Eightcap closes across DST',async()=>{
 const inputs={scanAll:false,showParent:false,showStruct:false,showSD:true,showLiquidity:false,showStatus:true};
 for(const calendar of ['utc','eightcap']){
   const {bars}=availabilityDaily(calendar);
   const evaluate=async(length,replay=false)=>{
     const window=bars.slice(0,length),asOf=periodEnd(window.at(-1).time,'D',calendar);
     return {asOf,boxes:await chartZoneBoxes(window,inputs,86400,asOf,calendar,replay)};
   };
   const before=await evaluate(46);
   assert.equal(availabilityTarget(before.boxes),undefined,`${calendar} hides the zone before its actual first available daily close`);
   const at=await evaluate(47);
   const replay=await evaluate(47,true);
   const target=availabilityTarget(at.boxes);
   assert.ok(target,`${calendar} draws the zone at its actual first available daily close`);
   const expected=Date.parse(calendar==='utc'?'2025-03-13T00:00:00Z':'2025-03-12T21:00:00Z');
   assert.equal(at.asOf*1000,expected,`${calendar} cutoff is the real candle boundary`);
   assert.equal(bars[47].time*1000,expected,'the first bar after the cutoff opens on that same boundary');
   assert.equal(target.left,expected,'x-left uses the next real candle boundary rather than the UTC epoch grid');
   const replayTarget=availabilityTarget(replay.boxes);
   assert.ok(replayTarget,'Replay has the same zone at the exact cutoff');
   const reloadTarget=availabilityTarget((await evaluate(47)).boxes);
   assert.deepEqual([target.left,target.bottom,target.top,target.text],
     [replayTarget.left,replayTarget.bottom,replayTarget.top,replayTarget.text],'Live and Replay match at the exact cutoff');
   assert.deepEqual([target.left,target.bottom,target.top,target.text],
     [reloadTarget.left,reloadTarget.bottom,reloadTarget.top,reloadTarget.text],'reload at the exact cutoff is stable');
   const later=availabilityTarget((await evaluate(48)).boxes);
   assert.ok(later);
   assert.equal(later.left,expected,'later bars preserve the original availability boundary');
 }
});

test('All Indy 1D reference and scanner use the Eightcap candle calendar on a 4H chart',async()=>{
 const calendar='eightcap',daily=availabilityDaily(calendar),chart=availabilityFourHour(calendar,daily);
 const sourceKnown=periodEnd(daily.bars[45].time,'D',calendar)*1000-1;
 const refReady=availabilityFirstCloseAfter(chart,'240',sourceKnown,calendar);
 const scanReady=availabilityFirstCloseAfter(daily.bars,'D',sourceKnown,calendar);
 assert.ok(refReady&&scanReady&&refReady<scanReady,'the chart and source calendars produce distinct, ordered boundaries');
 const evaluate=async(cutoff,inputs,replay=false)=>{
   const frame=availabilityFrame(chart,14400,cutoff,calendar);
   return chartZoneBoxes(frame,inputs,14400,cutoff,calendar,replay);
 };
 const refInputs={scanAll:false,showParent:true,parentInput:'1D',showChartZones:false,showStruct:false,showSD:true,showLiquidity:false,showStatus:true};
 const scanInputs={scanAll:true,showParent:false,showChartZones:false,showStruct:false,showSD:true,showLiquidity:false,showStatus:true,
   scan1:false,scan3:false,scan5:false,scan15:false,scan30:false,scan60:false,scan120:false,scan240:false,scanD:true,scanW:false};
 for(const [mode,inputs,ready] of [['reference',refInputs,refReady],['scanner',scanInputs,scanReady]]){
   const targetAt=async cutoff=>availabilityTarget(await evaluate(cutoff,inputs));
   assert.equal(await targetAt(ready-1),undefined,`${mode} stays hidden until the real candle boundary`);
   const target=await targetAt(ready);
   assert.ok(target,`${mode} shows the D1 zone at its actual readiness close`);
   assert.equal(target.left,ready*1000,`${mode} left edge matches the actual Eightcap boundary`);
   assert.ok(chart.some(bar=>bar.time===ready),`${mode} boundary opens a real 4H bar`);
   assert.match(target.text,/Fresh$/);
   const replay=availabilityTarget(await evaluate(ready,inputs,true));
   const reload=await targetAt(ready);
   assert.deepEqual([target.left,target.top,target.bottom,target.text],
     [replay.left,replay.top,replay.bottom,replay.text],`${mode} Live and Replay match`);
   assert.deepEqual([target.left,target.top,target.bottom,target.text],
     [reload.left,reload.top,reload.bottom,reload.text],`${mode} reload is stable at the same cutoff`);
 }
 assert.equal(refReady,Date.parse('2025-03-12T01:00:00Z')/1000,'reference uses the first actual 4H close after the daily source close');
 assert.equal(scanReady,Date.parse('2025-03-12T21:00:00Z')/1000,'scanner uses the next actual D1 close after the daily source close');
});

test('All Indy 1W scanner availability uses Eightcap weekly closes across DST',async()=>{
 const calendar='eightcap',weekly=availabilityWeekly(calendar),bars=availabilityWeekdays(calendar,weekly);
 const sourceKnown=periodEnd(weekly.bars[45].time,'1W',calendar)*1000-1;
 const ready=availabilityFirstCloseAfter(weekly.bars,'1W',sourceKnown,calendar);
 const followingWeek=weekly.bars.find(bar=>bar.time===ready);
 assert.ok(followingWeek,'a real weekly candle opens at the source-calendar availability boundary');
 assert.equal(ready,Date.parse('2025-03-16T21:00:00Z')/1000,'the weekly source close uses the actual post-DST offset');
 const inputs={scanAll:true,showParent:false,showChartZones:false,showStruct:false,showSD:true,showLiquidity:false,showStatus:true,
   scan1:false,scan3:false,scan5:false,scan15:false,scan30:false,scan60:false,scan120:false,scan240:false,scanD:false,scanW:true};
 const weeklyTarget=boxes=>boxes.find(box=>box.text.includes('1W')&&Math.abs(box.top-100.9)<0.001&&Math.abs(box.bottom-99.7)<0.001);
 const evaluate=async(cutoff,replay=false)=>{
   const frame=availabilityFrame(bars,86400,cutoff,calendar);
   return weeklyTarget(await chartZoneBoxes(frame,inputs,86400,cutoff,calendar,replay));
 };
 assert.equal(await evaluate(ready-1),undefined,'weekly zone remains hidden through the closed-week gap');
 const target=await evaluate(ready);
 assert.ok(target,'weekly scanner shows only when the next actual weekly close is available');
 assert.equal(target.left,ready*1000,'weekly x-left is the actual Eightcap weekly boundary');
 assert.match(target.text,/Fresh$/);
 const replay=await evaluate(ready,true),reload=await evaluate(ready);
 assert.deepEqual([target.left,target.top,target.bottom,target.text],[replay.left,replay.top,replay.bottom,replay.text],
   'weekly Live and Replay agree at the exact cutoff');
 assert.deepEqual([target.left,target.top,target.bottom,target.text],[reload.left,reload.top,reload.bottom,reload.text],
   'weekly reload is stable at the exact cutoff');
});

test('Focus draws the whole compact base only after departure and counts separate visits on either side',async()=>{
 const warm=Array.from({length:42},()=>[99.2,101,99,100.8]);
 const baseCandles=[[100,100.9,99.8,100.3],[100.3,100.75,99.95,100.05],[100,100.6,99.7,100.1]];
 const departure=[100.1,103.2,100,103];
 const firstVisit=[102,102.2,100.8,101.5], stay=[101.5,101.7,100.7,101.4], away=[101.4,102.8,101.2,102.6];
 for(const side of [1,-1]){
   const bars=([...warm,...baseCandles,departure,away,away,firstVisit,stay,away,firstVisit,away,firstVisit]).map(([open,high,low,close],i)=>({
     time:1700000100+i*60,volume:10,open:side===1?open:200-open,close:side===1?close:200-close,
     high:side===1?high:200-low,low:side===1?low:200-high,
   }));
   const start=warm.length,cut=start+baseCandles.length;
   const boxesAt=async n=>(await chartZoneBoxes(bars.slice(0,n))).filter(b=>b.text.includes(side===1?' · D ·':' · S ·'));
   assert.equal((await boxesAt(cut)).length,0);
   const confirming=bars.slice(0,cut+1);
   assert.equal((await chartZoneBoxes(confirming,{},60,bars[cut].time+59)).length,0,'a forming departure cannot create the zone');
   assert.equal((await boxesAt(cut+1)).length,0,'the departure close is not displayable yet');
   const [box]=await boxesAt(cut+2);
   assert.ok(box,'the cutoff at the boundary bar start shows the zone');
   assert.deepEqual([box.left,box.top,box.bottom],[bars[cut+2].time*1000,side===1?100.9:200-99.7,side===1?99.7:200-100.9]);
   assert.match(box.text,/Fresh$/);
   assert.equal((await chartZoneBoxes(confirming,{sdBaseLimit:2})).length,0,'a three-bar base must not be truncated to two bars');
   const wickHeavy={...bars[cut],[side===1?'high':'low']:side===1?110:90};
   assert.equal((await chartZoneBoxes([...confirming.slice(0,-1),wickHeavy])).length,0,'a wick-dominated departure does not qualify');
   assert.match((await boxesAt(cut+3))[0]?.text??'',/Fresh$/,'the boundary bar does not count a touch');
   assert.match((await boxesAt(cut+4))[0]?.text??'',/Tested$/,'the first post-availability touch counts once');
   assert.match((await boxesAt(cut+5))[0]?.text??'',/Tested$/,'staying inside is one visit');
   assert.match((await boxesAt(cut+6))[0]?.text??'',/Tested$/,'an exit alone does not add a count');
   assert.equal((await boxesAt(cut+7)).length,0,'a second exit and re-entry reaches the test quota');
   assert.equal((await chartZoneBoxes(confirming,{sdBaseLimit:2})).length,0,'an overlong base must not be truncated to its last candles');
   const wick={...bars[cut],high:side===1?110:bars[cut].high,low:side===1?bars[cut].low:90};
   assert.equal((await chartZoneBoxes([...confirming.slice(0,-1),wick])).length,0,'a long rejection wick is a weak departure');
 }
});

test('Focus preserves both timeframe zones at a one-tick overlap and merges their shared half',async()=>{
 const warm5=[[103.8,104,103,103.1],[103.1,103.2,102.3,102.4],[102.4,102.5,101.6,101.7],[101.7,101.8,100.9,101],[101,101.1,99.8,100.2]];
 const base5=Array.from({length:5},()=>[100.4,101,100,100.6]);
 const depart5=Array.from({length:5},(_,i)=>[100.6+i*1.08,101.78+i*1.08,100.5+i*1.08,101.68+i*1.08]);
 const prefix=[...Array.from({length:30},()=>warm5).flat(),...base5,...depart5,
   [106,106.2,105.8,106],[106,106.15,105.7,105.8],[105.8,105.9,103.9,104],[104,104.1,101.55,101.65]];
 for(const [edge,threshold,expected] of [
   [100.99,50,[[100,101],[100.99,102]]],
   [100.5,50,[[100.5,101]]],
   [100.5,75,[[100,101],[100.5,102]]],
 ]){
   const rows=[...prefix,[101.65,102,edge,101.7],[101.7,104.1,101.6,104],...Array.from({length:9},()=>[104,104.5,103.8,104.1])];
   const bars=rows.map(([open,high,low,close],i)=>({time:1700000100+i*60,volume:10,open,high,low,close}));
   const boxes=await chartZoneBoxes(bars,{showParent:true,sdBoxLimit:8,mergeOverlapPct:threshold});
   const demand=boxes.filter(b=>b.text.includes(' · D ·')).sort((a,b)=>a.bottom-b.bottom);
   assert.ok(demand.every(b=>b.layer==='zone'));
   // A merged S/D box keeps its Demand colour: gold is reserved for STRUCT zones
   // that also line up with same-side S/D and carry extra evidence.
   assert.equal(demand.filter(b=>b.bgcolor.startsWith('#FFD166')).length,0);
   assert.ok(demand.every(b=>b.bgcolor.startsWith('#22B8A9')));
   assert.deepEqual(demand.map(b=>[b.bottom,b.top]),expected);
   if(demand.length===1){
     assert.equal(demand[0].text,'1m+5m · D · A · Fresh','the earlier touch happened before the merged zone became available');
     assert.equal(demand[0].left,bars[prefix.length+3].time*1000,'the merged box starts when both timeframes are available');
   }
 }
});

test('Focus grades S/D from departure, base and freshness, and hides below B before quota',async()=>{
  const warm=Array.from({length:40},()=>[99,101,99,100.8]);
  const base=[[99.4,100.8,99.2,100.0],[99.6,100.7,99.3,99.9]];
  const mk=rows=>rows.map(([open,high,low,close],i)=>({time:1700000100+i*60,volume:10,open,high,low,close}));
  // Ratio 1.2/1.6 = 0.75, body share 1.6/2.6, base 0.8 ATR, fresh: 22+5+5+30 = 62 -> B.
  const hold=[[102,102.4,101.8,102.2],[102.2,102.5,102,102.3]];
  const bBars=mk([...warm,...base,[100.4,102,99.4,102],...hold]);
  const [b]=await chartZoneBoxes(bBars,{showStatus:false});
  assert.ok(b,'a B zone is drawn once its first available bar exists');
  assert.match(b.text,/ · D · B$/);
  assert.equal((await chartZoneBoxes(bBars,{boxText:'ไม่แสดง',focusVisual:false,showStatus:false})).length,1,'hiding text or colour must not remove a B zone');
  // Same zone after the first visit: freshness drops 30 -> 12, score 44 -> hidden.
  const visited=mk([...warm,...base,[100.4,102,99.4,102],...hold,[101.4,101.9,99.8,101.2]]);
  assert.equal((await chartZoneBoxes(visited,{showStatus:false})).length,0,'a demoted zone must not fill the quota');
  // Weaker departure: 10+5+5+30 = 50, hidden from the start.
  const cBars=mk([...warm,...base,[99.8,102,99.4,101.4],...hold]);
  assert.equal((await chartZoneBoxes(cBars,{showStatus:false})).length,0,'a below-B zone is not drawn');
});

test('higher-timeframe S/D scanner ignores a lagged touch from the bar that ends at availability',async()=>{
 const warm=Array.from({length:40},()=>[99,101,99,100.8]);
 const base=[[99.4,100.8,99.2,100.0],[99.6,100.7,99.3,99.9]];
 const departure=[100.4,102,99.4,102];
 const boundaryTouch=[102,102.2,100.7,101.5];
 const hold=[102,102.4,101.8,102.2];
 const readyTouch=[101.4,101.9,99.8,101.2];
 const sourceBars=[...warm,...base,departure,boundaryTouch,hold,readyTouch,hold];
 const start=Math.ceil(1700000100/900)*900;
 const expand=rows=>rows.flatMap(([open,high,low,close],i)=>Array.from({length:3},(_,minute)=>({
   time:start+i*900+minute*300,volume:10,open,high,low,close,
 })));
 const bars=expand(sourceBars);
 const inputs={showChartZones:false,showSD:true,showStruct:false,showParent:false,scanAll:true,
   scan1:false,scan3:false,scan5:false,scan15:true,scan30:false,scan60:false,scan120:false,scan240:false,scanD:false,scanW:false,showStatus:true};
 const control=await chartZoneBoxes(expand([...warm,...base,departure,hold,hold]),inputs,300);
 assert.ok(control.find(box=>box.text.includes(' · D ·')),'the same source fixture draws when no boundary candle touches');
 const beforeReadyTouch=sourceBars.length-2;
 const fresh=await chartZoneBoxes(bars.slice(0,beforeReadyTouch*3),inputs,300);
 const boundary= fresh.find(box=>box.text.includes(' · D ·'));
 assert.ok(boundary,'the parent demand zone is visible before counting a post-ready visit');
 assert.match(boundary.text,/Fresh$/,'the lagged boundary-touch candle opened before availability');
 const retouched=await chartZoneBoxes(bars,inputs,300);
 assert.equal(retouched.find(box=>box.text.includes(' · D ·')),undefined,
   'the first clear touch after exit and availability demotes the B zone');
});

test('Focus labels every drawn zone with its A/B evidence grade',async()=>{
  const boxes=await chartZoneBoxes(focus15mBars(Date.parse('2025-03-31T09:15:00Z')/1000),focus15mInputs,900,undefined,'eightcap');
  const zones=zoneBoxes(boxes);
  assert.ok(zones.length>0);
  assert.ok(zones.every(box=>/ · (?:S|D|SB|SS)(?: \+[SD])? · [AB]$/.test(box.text)),zones.map(box=>box.text).join(' | '));
});

const focus15mCandle=900;
function focus15mBars(asOf,count=3000){
 const root=new URL('../public/',import.meta.url);
 const {datasets}=JSON.parse(fs.readFileSync(new URL('data/catalog-v2.json',root),'utf8'));
 const dataset=datasets.find(d=>d.timeframe===focus15mCandle);
 const from=asOf-count*focus15mCandle;
 const bars=dataset.chunks.filter(chunk=>chunk.end>=from&&chunk.start<=asOf).flatMap(chunk=>{
  const data=JSON.parse(gunzipSync(fs.readFileSync(new URL(chunk.file,root))));
  return data.bars??data;
 });
 return bars.filter(bar=>bar.time<=asOf).slice(-count);
}
const focus15mInputs={scanAll:true,showSD:true,showStruct:true,showParent:true,scan1:false,scan3:false,scan5:false,scan15:true,scan30:true,scan60:true,
 scan120:false,scan240:false,scanD:false,scanW:false,parentInput:'',showStatus:false,showLiquidity:false,
 sdBoxLimit:4,structBoxLimit:4};
const goldBoxes=boxes=>boxes.filter(box=>box.border_color==='#FFD166');
const zoneBoxes=boxes=>boxes.filter(box=>box.border_color!=='#FFD166');
const alpha=color=>parseInt(color.slice(7,9),16);

test('Focus outlines only the real same-side STRUCT/S/D overlap instead of filling the zone',async()=>{
 // 2025-03-31 09:15 UTC on the bundled Eightcap 15m history. The STRUCT box
 // keeps its kind colour; the gold dashed outline marks the shared band only.
 const asOf=Date.parse('2025-03-31T09:15:00Z')/1000;
 const bars=focus15mBars(asOf);
 const boxes=await chartZoneBoxes(bars,focus15mInputs,900,undefined,'eightcap');
 assert.equal(zoneBoxes(boxes).length,8);
 const gold=goldBoxes(boxes);
 assert.equal(gold.length,1);
 assert.equal(gold[0].text,'SB∩D');
 assert.equal(gold[0].builtinId,'ebw-focus-all-indy');
 assert.equal(gold[0].bgcolor.slice(7),'00','the guide has a clear border but a fully transparent fill');
 const struct=zoneBoxes(boxes).find(box=>box.text==='15m+30m · SB +D · A');
 assert.deepEqual([struct.top,struct.bottom],[3056.28,3054.64]);
 assert.ok(struct.bgcolor.startsWith('#60A5FA'),'the STRUCT zone keeps its own colour');
 assert.ok(gold[0].top<=struct.top&&gold[0].bottom>=struct.bottom,'the outline stays inside the STRUCT zone');
 const demand=zoneBoxes(boxes).find(box=>box.text==='15m+30m · D · A');
 assert.deepEqual([demand.top,demand.bottom],[3062.84,3060.7]);
 assert.ok(demand.bgcolor.startsWith('#22B8A9'));
 // Merged across 15m+30m but touching no S/D band: no gold outline.
 const merged=zoneBoxes(boxes).find(box=>box.text==='15m+30m · SB · A');
 assert.deepEqual([merged.top,merged.bottom],[3028.63,3027.6]);
 assert.ok(merged.bgcolor.startsWith('#60A5FA'));
 // Hiding the labels must not change the outlined overlap.
 const hidden=await chartZoneBoxes(bars,{...focus15mInputs,boxText:'ไม่แสดง'},900,undefined,'eightcap');
 const hiddenGold=goldBoxes(hidden);
 assert.equal(hiddenGold.length,1);
 assert.deepEqual([hiddenGold[0].top,hiddenGold[0].bottom],[gold[0].top,gold[0].bottom]);
});

test('Focus weights the chart timeframe above near and higher-TF context',async()=>{
 const asOf=Date.parse('2025-03-31T09:15:00Z')/1000;
 const boxes=await chartZoneBoxes(focus15mBars(asOf),focus15mInputs,900,undefined,'eightcap');
 const current=boxes.find(box=>box.text==='15m+30m · D · A');
 const near=boxes.find(box=>box.text==='30m · D · A');
 const context=boxes.find(box=>box.text==='1H · D · A');
 assert.equal(current.border_width,2);
 assert.equal(near.border_width,1);
 assert.equal(context.border_width,1);
 assert.ok(alpha(current.bgcolor)>alpha(near.bgcolor),'chart TF fill is stronger than nearby TF');
 assert.equal(alpha(context.bgcolor),0,'higher-TF context has no fill');
 assert.ok(alpha(current.border_color)>alpha(context.border_color),'chart TF border is stronger than context');
});

test('Focus never marks S/D-only or opposite-side overlaps gold',async()=>{
 const asOf=Date.parse('2025-06-16T17:15:00Z')/1000;
 const boxes=await chartZoneBoxes(focus15mBars(asOf),{...focus15mInputs,showStruct:false},900,undefined,'eightcap');
 assert.ok(boxes.length>0);
 assert.equal(goldBoxes(boxes).length,0);
});

test('Focus keeps at most one gold outline per side; a B buy stays its kind colour',async()=>{
 const asOf=Date.parse('2025-06-16T17:15:00Z')/1000;
 const boxes=await chartZoneBoxes(focus15mBars(asOf),focus15mInputs,900,undefined,'eightcap');
 const gold=goldBoxes(boxes);
 assert.equal(gold.filter(box=>box.text==='SS∩S').length,1,'at most one sell gold outline');
 assert.equal(gold.filter(box=>box.text==='SB∩D').length,1,'at most one buy gold outline (upgraded to A after scanAll 80->100 HTF normalization)');
});

test('Focus keeps only the top-ranked gold outline on each side when two qualify',async()=>{
 // 2025-06-16 00:45 UTC: both STRUCT buys carry a same-side Demand suffix, so
 // both pass the evidence rule; the cap keeps the higher-ranked pair only.
 const asOf=Date.parse('2025-06-16T00:45:00Z')/1000;
 const boxes=await chartZoneBoxes(focus15mBars(asOf),focus15mInputs,900,undefined,'eightcap');
 const structs=zoneBoxes(boxes).filter(box=>/ · S[BS]/.test(box.text));
 assert.equal(structs.length,2);
 assert.ok(structs.every(box=>/ \+D · [AB]$/.test(box.text)),'both buys line up with Demand');
 assert.deepEqual(goldBoxes(boxes).map(box=>box.text),['SB∩D']);
 const runnerUp=structs.find(box=>box.text==='15m+30m · SB +D · A');
 assert.deepEqual([runnerUp.top,runnerUp.bottom],[3386.36,3382.53]);
 assert.ok(runnerUp.bgcolor.startsWith('#60A5FA'));
});

test('Focus clips the gold outline to the shared part of a partial overlap',async()=>{
 // 2025-06-15 12:00 UTC: the same-side S/D only covers the lower part of the
 // STRUCT box, so the outline is clipped to that shared band, not the full zone.
 const asOf=Date.parse('2025-06-15T12:00:00Z')/1000;
 const boxes=await chartZoneBoxes(focus15mBars(asOf),focus15mInputs,900,undefined,'eightcap');
 const gold=goldBoxes(boxes);
 assert.equal(gold.length,1);
 assert.equal(gold[0].text,'SB∩D');
 const host=zoneBoxes(boxes).find(box=>box.text==='15m+30m · SB +D · A');
 assert.deepEqual([gold[0].top,gold[0].bottom],[3385.34,3382.53]);
 assert.ok(gold[0].top<host.top,'the outline does not claim the full STRUCT box');
 assert.ok(Math.abs(gold[0].bottom-host.bottom)<1e-9);
});

test('Focus STRUCT zones follow the confirmed source swing, its origin and the selected evidence filter',async()=>{
 const warm=Array.from({length:30},(_,i)=>{const c=110-0.25*i;return [c+0.1,c+0.56,c-0.56,c];});
 const swing=[
   [102.75,102.85,100.8,101.15],[101.15,102.65,101,102.4],[102.4,104.3,102.3,104],[104,106.15,103.9,105.8],
   [105.8,105.95,104.7,104.9],[104.9,105,104,104.3],[104.3,104.45,103.7,103.9],
 ];
 const departure=[[103.9,104.65,103.85,104.6],[104.6,105.5,104.55,105.45],[105.45,107.3,105.4,107.2]];
 const noGap=[[103.9,105.2,103.85,104.4],[104.4,105.5,104,105.45],[105.45,107.3,105.05,107.2]];
 const visits=[[104.5,104.9,104.3,104.4],[104.4,104.5,104.1,104.2],[104.6,105.6,104.5,105.4],[104.5,104.9,104.3,104.4]];
 const after=[[104.6,105,104.5,104.8],[104.62,104.9,104.5,104.7]];
 for(const buy of [true,false]){
   const boxes=async(tail,structScope='ทั้งหมด')=>{
     const bars=[...warm,...swing,...tail,...after].map(([o,h,l,c],i)=>({time:1700000100+i*300,volume:20,
       open:buy?o:220-o,high:buy?h:220-l,low:buy?l:220-h,close:buy?c:220-c}));
     return chartZoneBoxes(bars,{showSD:false,showStruct:true,z_swingLen:2,structScope},300);
   };
   assert.equal((await boxes(departure.slice(0,2))).length,0,'pending swing cannot draw a STRUCT box');
   const [zone]=await boxes(departure,'สวิงหลัก + FVG');
   assert.ok(zone);
   assert.deepEqual([zone.left,zone.top,zone.bottom],[(1700000100+41*300)*1000,buy?104.45:220-103.7,buy?103.7:220-104.45]);
   assert.equal(zone.text,`5m · ${buy?'SB':'SS'} · B · Fresh`);
   assert.match((await boxes([...departure,...visits.slice(0,2)]))[0]?.text??'',/Fresh$/,'the boundary touch and its continuation are not counted');
   assert.match((await boxes([...departure,...visits.slice(0,3)]))[0]?.text??'',/Fresh$/,'an exit alone does not add a count');
   assert.match((await boxes([...departure,...visits]))[0]?.text??'',/Tested$/,'an exit and re-entry count once');
   assert.equal((await boxes([...departure,...visits,visits[2],visits[0]])).length,0,'a second exit and re-entry reaches the test quota');
   assert.equal((await boxes(noGap,'สวิงหลัก')).length,1);
   assert.equal((await boxes(noGap,'สวิงหลัก + FVG')).length,0,'a close through the swing alone is insufficient for this filter');
   // A touch in the bar that closes at availability is not ordered yet. It
   // must not demote or hide the zone; the next ready bar can count.
   const changedSwing=[...departure,[107.2,107.3,103.62,103.65]];
   assert.equal((await boxes(changedSwing)).length,1,'a pre-ready touch is ignored');
   assert.match((await boxes(changedSwing))[0]?.text??'',/Fresh$/);
   assert.equal((await boxes([...changedSwing,after[0]])).length,1,'the pre-ready touch does not retire the zone');
  }
});

test('STRUCT counts the first touch on the bar that opens at availability',async()=>{
 const warm=Array.from({length:30},(_,i)=>{const c=110-0.25*i;return [c+0.1,c+0.56,c-0.56,c];});
 const swing=[
   [102.75,102.85,100.8,101.15],[101.15,102.65,101,102.4],[102.4,104.3,102.3,104],[104,106.15,103.9,105.8],
   [105.8,105.95,104.7,104.9],[104.9,105,104,104.3],[104.3,104.45,103.7,103.9],
 ];
 const departure=[[103.9,104.65,103.85,104.6],[104.6,105.5,104.55,105.45],[105.45,107.3,105.4,107.2]];
 const hold=[104.6,105,104.5,104.8], hit=[104.5,104.9,104.3,104.4];
 const base=[...warm,...swing,...departure];
 for(const buy of [true,false]){
   const boxes=async(tail)=>{
     const bars=[...base,...tail].map(([o,h,l,c],i)=>({time:1700000100+i*300,volume:20,
       open:buy?o:220-o,high:buy?h:220-l,low:buy?l:220-h,close:buy?c:220-c}));
     return chartZoneBoxes(bars,{showSD:false,showStruct:true,z_swingLen:2,structScope:'ทั้งหมด'},300);
   };
   const [ready]=await boxes([hold]);
   assert.ok(ready);
   assert.equal(ready.left,(1700000100+41*300)*1000);
   assert.match(ready.text,/Fresh$/,'41 bars end at the available boundary with no touch');
   assert.match((await boxes([hold,hit]))[0]?.text??'',/Tested$/,
     'the first hit opens exactly at availability and reaches the zone after opening outside it');
   assert.match((await boxes([hold,hit,hit]))[0]?.text??'',/Tested$/,'a continuing touch counts once');
   assert.match((await boxes([hold,hit,hit,hold]))[0]?.text??'',/Tested$/,'an exit does not add a visit');
   assert.equal((await boxes([hold,hit,hit,hold,hit])).length,0,'a later re-entry uses the existing second-touch quota');
   assert.match((await boxes([hit,hold]))[0]?.text??'',/Fresh$/,'a pre-ready hit followed by an exit remains Fresh');
   assert.match((await boxes([hit,hold,hit]))[0]?.text??'',/Tested$/,'a clear post-ready re-entry counts after the pre-ready exit');
  }
});

test('STRUCT invalidation and age still run on every packet around availability',async()=>{
 const warm=Array.from({length:30},(_,i)=>{const c=110-0.25*i;return [c+0.1,c+0.56,c-0.56,c];});
 const swing=[
   [102.75,102.85,100.8,101.15],[101.15,102.65,101,102.4],[102.4,104.3,102.3,104],[104,106.15,103.9,105.8],
   [105.8,105.95,104.7,104.9],[104.9,105,104,104.3],[104.3,104.45,103.7,103.9],
 ];
 const departure=[[103.9,104.65,103.85,104.6],[104.6,105.5,104.55,105.45],[105.45,107.3,105.4,107.2]];
 const after=[[104.6,105,104.5,104.8],[104.62,104.9,104.5,104.7]];
 const breakBar=[104,104.2,101.5,101.8];
 for(const buy of [true,false]){
   const boxes=async(tail,extra={})=>{
     const bars=[...warm,...swing,...tail,...after].map(([o,h,l,c],i)=>({time:1700000100+i*300,volume:20,
       open:buy?o:220-o,high:buy?h:220-l,low:buy?l:220-h,close:buy?c:220-c}));
     return chartZoneBoxes(bars,{showSD:false,showStruct:true,z_swingLen:2,structScope:'ทั้งหมด',...extra},300);
   };
   assert.equal((await boxes([...departure,after[0]])).length,1,'the zone is alive at the boundary');
   assert.equal((await boxes([...departure,breakBar])).length,0,'a break before availability retires the zone');
   assert.equal((await boxes([...departure,after[0],breakBar])).length,0,'a break at availability retires the zone');
   const hold=Array.from({length:28},()=>after[0]);
   assert.equal((await boxes([...departure,...hold],{book_maxAge:30})).length,1,'age 30 is still inside the limit');
   assert.equal((await boxes([...departure,...hold,after[0]],{book_maxAge:30})).length,0,'age 31 is over the limit');
 }
});
test('scanner source TF below the chart keeps its source-clock left edge',async()=>{
 const warm=Array.from({length:30},(_,i)=>{const c=110-0.25*i;return [c+0.1,c+0.56,c-0.56,c];});
 const swing=[
   [102.75,102.85,100.8,101.15],[101.15,102.65,101,102.4],[102.4,104.3,102.3,104],[104,106.15,103.9,105.8],
   [105.8,105.95,104.7,104.9],[104.9,105,104,104.3],[104.3,104.45,103.7,103.9],
 ];
 const departure=[[103.9,104.65,103.85,104.6],[104.6,105.5,104.55,105.45],[105.45,107.3,105.4,107.2]];
 const after=[[104.6,105,104.5,104.8],[104.62,104.9,104.5,104.7]];
 for(const buy of [true,false]){
   const five=([...warm,...swing,...departure,...after]).map(([o,h,l,c],i)=>({time:1700000100+i*300,volume:20,
     open:buy?o:220-o,high:buy?h:220-l,low:buy?l:220-h,close:buy?c:220-c}));
   const chart=aggregate(five,900);
   const asOf=chart.at(-1).time+900;
   const run=async source=>{
     const result=await new Promise(resolve=>{
       callback=resolve;
       historyCallback=({number,query})=>{
         const rows=query.period==='5m'?source.filter(bar=>bar.time<query.before).slice(-query.limit):[];
         queueMicrotask(()=>self.onmessage({data:{historyResponse:{number,bars:rows}}}));
       };
       self.onmessage({data:{id:++sequence,bars:chart,baseBars:chart,seconds:900,baseSeconds:900,calendar:'utc',
         live:{asOf,minutes:[],nativeHistory:true},
         scripts:[{id:'lower',builtinId:'ebw-focus-all-indy',name:'Lower',source:focusZoneSource,
           inputs:{displayMode:'ทั้งหมด',showFreshStatus:false,mergeCrossKind:false,hideSweepRisk:false,
             scanAll:true,showParent:false,scan1:false,scan3:false,scan5:true,scan15:false,scan30:false,
             scan60:false,scan120:false,scan240:false,scanD:false,scanW:false,showStruct:true,showSD:false,
             z_swingLen:2,structScope:'ทั้งหมด',showStatus:true,showLiquidity:false}}]}});
     }).finally(()=>{historyCallback=undefined;});
     assertGood(result);
     return result.drawings.filter(drawing=>drawing.kind==='box');
   };
   const [box]=await run(five);
   assert.ok(box,'the 5m scanner creates its zone on a 15m chart');
   assert.equal(box.text,`5m · ${buy?'SB':'SS'} · A · Fresh`);
   assert.equal(box.left,(1700000100+41*300)*1000,'the left edge is the 5m source availability');
   assert.deepEqual([box.top,box.bottom],[buy?104.45:220-103.7,buy?103.7:220-104.45]);
   const future=[...five,...Array.from({length:6},(_,i)=>({...five.at(-1),time:five.at(-1).time+(i+1)*300,
     open:five.at(-1).open+50,high:five.at(-1).high+50,low:five.at(-1).low+50,close:five.at(-1).close+50}))];
   const [again]=await run(future);
   assert.deepEqual([again.left,again.top,again.bottom,again.text],[box.left,box.top,box.bottom,box.text],
     'future 5m bars do not move the scanner zone');
 }
});

const btc15=JSON.parse(fs.readFileSync(new URL('./fixtures/btc-usdt-15m-20261205.json',import.meta.url),'utf8'));
const btc30=JSON.parse(fs.readFileSync(new URL('./fixtures/btc-usdt-30m-20261205.json',import.meta.url),'utf8'));
const btcWindow=(rows,tf,asOf)=>rows.filter(bar=>bar.time+tf<=asOf);
const btcFrameWindow=(rows,tf,asOf)=>rows.filter(bar=>bar.time<asOf).map(bar=>bar.time+tf<=asOf?bar:{
 ...bar,high:bar.open,low:bar.open,close:bar.open,volume:0,
});
const btcTamper=(rows,tf,asOf)=>rows.map(bar=>bar.time+tf<=asOf?bar:{...bar,
 open:bar.open+1000,high:bar.high+1000,low:bar.low+1000,close:bar.close+1000});
async function btcZoneBoxes(asOf,inputs,bars=btcWindow(btc15,900,asOf),source={m15:btc15,m30:btc30},baseBars=bars,replay=false){
 const result=await new Promise(resolve=>{
   callback=resolve;
   historyCallback=({number,query})=>{
     const rows=query.period==='30'?source.m30:query.period==='15'?source.m15:[];
     const matched=rows.filter(bar=>bar.time<query.before).slice(-query.limit);
     queueMicrotask(()=>self.onmessage({data:{historyResponse:{number,bars:matched}}}));
   };
   self.onmessage({data:{id:++sequence,bars,baseBars,seconds:900,baseSeconds:900,calendar:'utc',
     live:{asOf,minutes:[],nativeHistory:true,replay},
     scripts:[{id:'btc',builtinId:'ebw-focus-all-indy',name:'BTC',source:focusZoneSource,inputs}]}});
 }).finally(()=>{historyCallback=undefined;});
 assertGood(result);
 return result.drawings.filter(drawing=>drawing.kind==='box');
}
const btcRef={scanAll:false,showParent:true,parentInput:'30',showStruct:true,showSD:false,
 showLiquidity:false,showStatus:true,structScope:'ทั้งหมด'};
const btcScan={...btcRef,scanAll:true,showParent:false,scan1:false,scan3:false,scan5:false,
 scan15:false,scan30:true,scan60:false,scan120:false,scan240:false,scanD:false,scanW:false};
const utc=s=>Date.parse(s)/1000;
const btcTarget=boxes=>boxes.find(box=>box.text.includes('SS')&&
 Math.abs(box.top-45427.81)<1&&Math.abs(box.bottom-44983.11)<1);
const btcShape=boxes=>{const box=btcTarget(boxes);return box&&[box.left,box.top,box.bottom,box.text];};
test('BTC 30m STRUCT box starts at its first available 15m bar in reference and scanner modes',async()=>{
 const before=utc('2026-12-05T12:45:00Z'); // 19:45 ICT: source bar still forming
 const lastClosed=utc('2026-12-05T13:00:00Z'); // 20:00 ICT: 19:30-20:00 source bar just closed
 const sourceClose=utc('2026-12-05T13:15:00Z'); // 20:15 ICT: first cutoff that can show the reference zone
 const refReady=utc('2026-12-05T13:30:00Z'); // 20:30 ICT: later reference step
 const scanReady=utc('2026-12-05T13:30:00Z'); // 20:30 ICT: first cutoff that can show the scanner zone
 const scanLater=utc('2026-12-05T13:45:00Z'); // 20:45 ICT: later scanner step
 for(const cutoff of [before,lastClosed]){
   assert.equal(btcTarget(await btcZoneBoxes(cutoff,btcRef)),undefined,'reference hides the zone before 20:15');
   assert.equal(btcTarget(await btcZoneBoxes(cutoff,btcScan)),undefined,'scanner hides the zone before 20:30');
 }
 assert.equal(btcTarget(await btcZoneBoxes(sourceClose,btcScan)),undefined,'scanner still waits at 20:15');
 const ref=btcTarget(await btcZoneBoxes(sourceClose,btcRef));
 assert.ok(ref,'reference shows the SS zone at the 20:15 cutoff');
 assert.equal(ref.left,Date.parse('2026-12-05T13:15:00Z'),'reference left edge is 20:15 ICT');
 assert.deepEqual([ref.top,ref.bottom],[45427.81,44983.11],'the zone prices come from the 15:30 ICT base');
 assert.match(ref.text,/Fresh$/,'a touch in the unavailable bar is not counted');
 assert.deepEqual(btcShape(await btcZoneBoxes(refReady,btcRef)),btcShape(await btcZoneBoxes(sourceClose,btcRef)),'reference stays stable at the next cutoff');
 const scan=btcTarget(await btcZoneBoxes(scanReady,btcScan));
 assert.ok(scan,'scanner shows the SS zone at the 20:30 cutoff');
 assert.equal(scan.left,Date.parse('2026-12-05T13:30:00Z'),'scanner left edge is 20:30 ICT');
 assert.match(scan.text,/Fresh$/);
 assert.deepEqual(btcShape(await btcZoneBoxes(scanLater,btcScan)),btcShape(await btcZoneBoxes(scanReady,btcScan)),'scanner stays stable at the next cutoff');
 const full=(await btcZoneBoxes(refReady,{...btcRef,boxText:'เต็ม'}))
   .find(box=>Math.abs(box.top-45427.81)<1&&Math.abs(box.bottom-44983.11)<1);
 assert.ok(full,'full box text still draws the target zone');
 assert.match(full.text,/ฐาน 15:30 · ยืนยัน 20:00 → เริ่มแสดง 20:15$/,'details keep base, source close and first display cutoff apart');
});

test('BTC scanner waits for the actual frame clock during a developing 15m candle',async()=>{
 const early=utc('2026-12-05T13:18:00Z'); // 20:18 ICT
 const justBefore=utc('2026-12-05T13:29:59Z'); // 20:29:59 ICT
 const ready=utc('2026-12-05T13:30:00Z'); // 20:30 ICT
 const referenceReady=utc('2026-12-05T13:15:00Z'); // 20:15 ICT
 for(const replay of [false,true]){
   const frame=(cutoff,inputs,source={m15:btc15,m30:btc30})=>{
     const bars=btcFrameWindow(btc15,900,cutoff);
     return btcZoneBoxes(cutoff,inputs,bars,source,bars,replay);
   };
   for(const cutoff of [early,justBefore]){
     const bars=btcFrameWindow(btc15,900,cutoff);
     assert.equal(bars.at(-1).time+900>cutoff,true,'the final bar is still forming');
     assert.deepEqual([bars.at(-1).open,bars.at(-1).high,bars.at(-1).low,bars.at(-1).close,bars.at(-1).volume],
       [bars.at(-1).open,bars.at(-1).open,bars.at(-1).open,bars.at(-1).open,0],'no future OHLC enters the live/replay frame');
     assert.equal(btcTarget(await frame(cutoff,btcScan)),undefined,
       `scanner remains hidden at ${new Date(cutoff*1000).toISOString()}`);
   }
   const ref=btcTarget(await frame(referenceReady,btcRef));
   assert.ok(ref,'the reference mode remains available at 20:15 ICT');
   assert.equal(ref.left,Date.parse('2026-12-05T13:15:00Z'));
   assert.match(ref.text,/Fresh$/);
   const scan=btcTarget(await frame(ready,btcScan));
   assert.ok(scan,'the scanner appears exactly at the 20:30 ICT cutoff');
   assert.equal(scan.left,Date.parse('2026-12-05T13:30:00Z'),'the scanner x-left matches first availability');
   assert.match(scan.text,/Fresh$/,'the display label preserves the zone state');
   const full=(await frame(ready,{...btcScan,boxText:'เต็ม'})).find(box=>
     Math.abs(box.top-45427.81)<1&&Math.abs(box.bottom-44983.11)<1);
   assert.ok(full,'the full scanner box keeps the known BTC bounds');
   assert.match(full.text,/ฐาน 15:30 · ยืนยัน 20:00 → เริ่มแสดง 20:30$/,'the full label uses the scanner availability time');
   const changedFuture=btcTarget(await frame(ready,btcScan,{
     m15:btcTamper(btc15,900,ready),m30:btcTamper(btc30,1800,ready),
   }));
   assert.deepEqual(changedFuture&&[changedFuture.left,changedFuture.top,changedFuture.bottom,changedFuture.text],
     [scan.left,scan.top,scan.bottom,scan.text],'later chart/HTF prices cannot move the live or replay cutoff');
 }
});

test('BTC 30m zone counts the first touch only after availability and ignores later future data',async()=>{
 const beforeTouch=utc('2026-12-05T17:45:00Z'); // 00:45 ICT, before the 00:46 retest closes
 const afterTouch=utc('2026-12-05T18:15:00Z'); // 01:15 ICT, after the 00:45-01:00 bar closes
 const refBefore=btcTarget(await btcZoneBoxes(beforeTouch,btcRef));
 assert.ok(refBefore);
 assert.match(refBefore.text,/Fresh$/,'the touch bar has not closed yet');
 const refAfter=btcTarget(await btcZoneBoxes(afterTouch,btcRef));
 assert.ok(refAfter);
 assert.match(refAfter.text,/Defended$/,'the first retest after availability is counted');
 assert.match((btcTarget(await btcZoneBoxes(afterTouch,btcScan))).text,/Fresh$/,'the scanner has not processed the touch yet');
 const scanAfter=btcTarget(await btcZoneBoxes(utc('2026-12-05T18:30:00Z'),btcScan));
 assert.ok(scanAfter);
 assert.match(scanAfter.text,/Defended$/,'the scanner counts the same retest');
 const touch1m=JSON.parse(fs.readFileSync(new URL('./fixtures/btc-usdt-1m-touch-20261205.json',import.meta.url),'utf8'));
 const firstTouch=touch1m.find(bar=>bar.high>=44983.11);
 assert.ok(firstTouch,'the fixture contains the retest');
 assert.equal(new Date(firstTouch.time*1000).toISOString(),'2026-12-05T17:46:00.000Z','first touching minute is 00:46 ICT');
 assert.equal(firstTouch.high,44997.69);
 const trades=JSON.parse(fs.readFileSync(new URL('./fixtures/btc-usdt-trades-touch-20261205.json',import.meta.url),'utf8'));
 const firstTrade=trades.find(trade=>+trade.p>=44983.11);
 assert.ok(firstTrade,'the trade fixture contains the first crossing');
 assert.equal(new Date(firstTrade.T).toISOString(),'2026-12-05T17:46:51.964Z','first trade at 00:46:51.964 ICT');
 assert.equal(+firstTrade.p,44983.15);
 assert.equal(Math.floor(firstTrade.T/900000)*900000,Date.parse('2026-12-05T17:45:00Z'),'the touch is inside the 00:45 15m bar');
 // Later bars must not change the zone already shown at this cutoff.
 const later=btcTarget(await btcZoneBoxes(utc('2026-12-05T20:00:00Z'),btcRef));
 assert.deepEqual([later.left,later.top,later.bottom,later.text],[refAfter.left,refAfter.top,refAfter.bottom,refAfter.text]);
});
test('BTC 30m Replay steps reveal the zone at the 20:15 reward cutoff',async()=>{
 const cutoffs=['2026-12-05T12:45:00Z','2026-12-05T13:00:00Z','2026-12-05T13:15:00Z',
   '2026-12-05T13:30:00Z','2026-12-05T13:45:00Z','2026-12-05T14:00:00Z'];
 const live=[],replay=[];
 for(const cutoff of cutoffs){
   live.push(btcShape(await btcZoneBoxes(utc(cutoff),btcRef)));
   replay.push(btcShape(await btcZoneBoxes(utc(cutoff),btcRef,undefined,undefined,undefined,true)));
 }
 assert.deepEqual(replay,live,'Live and Replay use the same first-seen clock');
 assert.deepEqual(live.map(Boolean),[false,false,true,true,true,true],'the zone first appears at the 20:15 cutoff');
 assert.ok(live.slice(2).every(zone=>JSON.stringify(zone)===JSON.stringify(live[2])),'later steps never move or retouch the same zone');
});
test('BTC 30m reload at the same cutoff ignores every future chart and HTF bar',async()=>{
 const cases=[
   ['reference before touch',utc('2026-12-05T13:15:00Z'),btcRef],
   ['scanner before touch',utc('2026-12-05T13:30:00Z'),btcScan],
   ['reference after touch',utc('2026-12-05T18:15:00Z'),btcRef],
   ['scanner after touch',utc('2026-12-05T18:30:00Z'),btcScan],
 ];
 for(const mode of [false,true]) for(const [name,cutoff,inputs] of cases){
   const label=`${name} ${mode?'Replay':'Live'}`;
   const known15=btcWindow(btc15,900,cutoff),known30=btcWindow(btc30,1800,cutoff);
   const base=btcShape(await btcZoneBoxes(cutoff,inputs,known15,{m15:known15,m30:known30},known15,mode));
   assert.ok(base,`${label}: the zone exists at its cutoff`);
   const full=btcShape(await btcZoneBoxes(cutoff,inputs,known15,{m15:btc15,m30:btc30},btc15,mode));
   assert.deepEqual(full,base,`${label}: full future chart/HTF data must not change the cutoff`);
   const tampered15=btcTamper(btc15,900,cutoff),tampered30=btcTamper(btc30,1800,cutoff);
   const changed=btcShape(await btcZoneBoxes(cutoff,inputs,known15,{m15:tampered15,m30:tampered30},tampered15,mode));
   assert.deepEqual(changed,base,`${label}: changed future chart/HTF data must not change the cutoff`);
 }
});

test('All Indy Focus mode preserves SB/SS, dedupes TF labels, respects showFreshStatus=false, and is 0-repaint',async()=>{
 const asOf=Date.parse('2025-03-31T09:15:00Z')/1000;
 const bars=focus15mBars(asOf);
 const confirmed=bars.slice(0,-1);
 const opts={
   ...focus15mInputs,
   displayMode:'โฟกัส',
   showFreshStatus:true,
   mergeCrossKind:true,
   hideSweepRisk:true,
   showLiquidity:true,
 };
 const zones=zoneBoxes(await chartZoneBoxes(confirmed,opts,900,undefined,'eightcap'));
 assert.ok(zones.length>0,'Focus mode draws qualifying zones');
 assert.ok(zones.some(b=>/\bS[BS]\b/.test(b.text)),'Focus mode keeps STRUCT BUY/SELL boxes');
 for(const z of zones){
   const prefix=z.text.replace(/^★ /,'').split(' · ')[0];
   const tokens=prefix.split(/[>+]/).filter(Boolean);
   assert.equal(new Set(tokens).size,tokens.length,`duplicate TF token in label: ${z.text}`);
 }
 for(const b of zones.filter(z=>z.text.startsWith('★ '))){
   assert.ok(b.text.includes('Fresh')&&b.border_width===2,`Tier 1 style mismatch: ${b.text}`);
 }
 const noStatus=zoneBoxes(await chartZoneBoxes(confirmed,{...opts,showFreshStatus:false,showStatus:true},900,undefined,'eightcap'));
 assert.ok(noStatus.length>0);
 assert.ok(noStatus.every(b=>!/ · (Fresh|Tested|Defended)(?: |$)/.test(b.text)),'showFreshStatus=false must hide status text');
 const extremeForming=[...confirmed,{...bars.at(-1),high:bars.at(-1).high+45,low:bars.at(-1).low-30,close:bars.at(-1).close+40}];
 const liveBoxes=await chartZoneBoxes(extremeForming,opts,900,bars.at(-1).time+60,'eightcap');
 assert.deepEqual(
   zoneBoxes(liveBoxes).map(b=>[b.top,b.bottom,b.text]),
   zones.map(b=>[b.top,b.bottom,b.text]),
   'unconfirmed forming bar must not repaint Focus zones'
 );
});

test('EBW Fibo Focus mode supports Multi-TF Cluster without hiding isNext, toggles Vacuum, and is 0-repaint',async()=>{
 const asOf=Date.parse('2025-03-31T09:15:00Z')/1000;
 const bars=focus15mBars(asOf);
 const confirmed=bars.slice(0,-1);
 const fiboSource=fs.readFileSync(new URL('../src/indicators/ebw-fibo-focus.pine',import.meta.url),'utf8');
 const runFibo=async(data,inputs={},liveAsOf=undefined)=>run('',{
   bars:data,seconds:900,baseSeconds:900,calendar:'eightcap',
   live:liveAsOf===undefined?undefined:{asOf:liveAsOf,minutes:[]},
   scripts:[{id:'fibo-focus',builtinId:'ebw-focus-fibo',name:'EBW Fibo',source:fiboSource,
     inputs:{scanAll:true,showParent:true,showSecond:true,scan1:false,scan3:false,scan5:false,scan15:true,scan30:true,scan60:true,scan120:false,scan240:true,scanD:false,scanW:false,...inputs}}],
 });
 const focusRes=await runFibo(confirmed,{displayMode:'โฟกัส',showVacuumFocus:false,showVacuum:true});
 assertGood(focusRes);
 const fullRes=await runFibo(confirmed,{displayMode:'ทั้งหมด',showVacuum:true});
 assertGood(fullRes);
 const focusLabels=focusRes.drawings.filter(d=>d.kind==='label'&&/[↑↓].+%/.test(d.text));
 const fullLabels=fullRes.drawings.filter(d=>d.kind==='label'&&/[↑↓].+%/.test(d.text));
 assert.ok(focusLabels.length<=fullLabels.length,'Focus mode never adds clutter beyond Full mode');
 const focusVac=focusRes.drawings.filter(d=>d.kind==='box'&&/261\.8.*423\.6/.test(d.text??''));
 assert.equal(focusVac.length,0,'Focus mode hides Vacuum box by default');
 const clusters=focusRes.drawings.filter(d=>d.kind==='label'&&d.text.startsWith('★ '));
 for(const c of clusters){
   assert.ok(c.text.includes(' + '),`cluster must merge 2+ distinct TFs: ${c.text}`);
 }
 const extremeForming=[...confirmed,{...bars.at(-1),high:bars.at(-1).high+45,low:bars.at(-1).low-30,close:bars.at(-1).close+40}];
 const liveRes=await runFibo(extremeForming,{displayMode:'โฟกัส',showVacuumFocus:false,showVacuum:true},bars.at(-1).time+60);
 assertGood(liveRes);
 const liveLabels=liveRes.drawings.filter(d=>d.kind==='label'&&(/[↑↓].+%/.test(d.text)||d.text.startsWith('★ ')));
 const confirmedLabels=focusRes.drawings.filter(d=>d.kind==='label'&&(/[↑↓].+%/.test(d.text)||d.text.startsWith('★ ')));
 assert.deepEqual(liveLabels.map(l=>l.text),confirmedLabels.map(l=>l.text),'unconfirmed bar must not repaint Fibo Focus targets or clusters');
});

test('EBW Fibo anchors target lines and clusters to B (100%) and shows origin marks for every drawn TF',async()=>{
 const asOf=Date.parse('2025-03-31T09:15:00Z')/1000;
 const bars=focus15mBars(asOf);
 const confirmed=bars.slice(0,-1);
 const firstBarMs=confirmed[0].time*1000;
 const fiboSource=fs.readFileSync(new URL('../src/indicators/ebw-fibo-focus.pine',import.meta.url),'utf8');
 const runFibo=async inputs=>run('',{
   bars:confirmed,seconds:900,baseSeconds:900,calendar:'eightcap',
   scripts:[{id:'fibo-anchor-b',builtinId:'ebw-focus-fibo',name:'EBW Fibo',source:fiboSource,
     inputs:{scanAll:true,showParent:true,showSecond:true,scan1:false,scan3:false,scan5:false,scan15:true,scan30:true,scan60:true,scan120:false,scan240:true,scanD:false,scanW:false,showAnchorMarks:true,showReference:true,...inputs}}],
 });
 for(const mode of ['โฟกัส','ทั้งหมด']){
   const res=await runFibo({displayMode:mode});
   assertGood(res);
   const lines=res.drawings.filter(d=>d.kind==='line');
   const labels=res.drawings.filter(d=>d.kind==='label');
   const bMarks=labels.filter(l=>l.text==='B'||/ B$/.test(l.text));
   const cMarks=labels.filter(l=>l.text==='C');
   const targetLabels=labels.filter(l=>/[↑↓].+%/.test(l.text));
   const clusterLabels=labels.filter(l=>l.text.startsWith('★ '));
   for(const line of lines){
     assert.ok(line.x1>=firstBarMs,`${mode}: line x1 ${line.x1} must be clamped >= first bar ${firstBarMs}`);
   }
   for(const label of targetLabels){
     const tf=label.text.split(' ')[0];
     const tfB=bMarks.find(b=>(b.tooltip??'').startsWith(tf+' '));
     const tfC=cMarks.find(c=>(c.tooltip??'').startsWith(tf+' '));
     const matchingLine=lines.find(l=>Math.abs(l.y1-label.y)<0.01&&Math.abs(l.y2-label.y)<0.01);
     assert.ok(tfB,`${mode}: TF ${tf} with target "${label.text}" must show a B (100%) origin mark`);
     if(tf!=='15m'){
       assert.equal(tfB.text,`${tf} B`,`${mode}: non-chart B label must include TF name, got "${tfB.text}"`);
     }
     assert.ok(matchingLine,`${mode}: target "${label.text}" must have a matching horizontal line`);
     assert.equal(matchingLine.x1,tfB.x,`${mode}: target line for "${label.text}" must start at B (${tfB.x}), not ${matchingLine.x1}`);
     if(tfC&&tfC.x!==tfB.x){
       assert.notEqual(matchingLine.x1,tfC.x,`${mode}: target line for "${label.text}" must not start at C (${tfC.x})`);
     }
   }
   for(const cl of clusterLabels){
     const parts=cl.text.replace(/^★ /,'').split(' + ');
     for(const part of parts){
       const tf=part.trim().split(' ')[0];
       const tfB=bMarks.find(b=>(b.tooltip??'').startsWith(tf+' '));
       assert.ok(tfB,`${mode}: cluster member TF ${tf} in "${cl.text}" must still show its B (100%) origin mark`);
       if(tf!=='15m'){
         assert.equal(tfB.text,`${tf} B`,`${mode}: cluster member B label must include TF name, got "${tfB.text}"`);
       }
     }
   }
 }
});
