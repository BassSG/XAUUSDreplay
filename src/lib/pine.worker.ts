import {PineTS,Indicator,MapImportResolver} from 'pinets';
import type {Bar,CandleCalendar} from './engine.ts';
import {adaptPineSource,bindBasicRequests,wrapPineContext,optimizePrepared,setPineMainTimeframe} from './pine-compat.ts';
import {periodEnd,replayProvider} from './pine-data.ts';
import {installReplaySnapshots} from './pine-stream.ts';
import {checkPineIndicator,pineVersionError,scanPineImports,type LivePineFrame,type PineHistoryLoader,type PineStrategySummary,type PineStrategyTrade,type PineAlert} from './live-pine.ts';
import {sameMarketBar} from './live-market.ts';
import {focusedChartBars,focusHistoryBars,focusHistoryInput,isFocusedIndicator,focusIds} from './focused-indicators.ts';
import {readPineBand,type PineBand} from './pine-bands.ts';
import {defaultMarketSymbol} from './market-symbol.ts';
installReplaySnapshots();
const secondaryRun=PineTS.prototype.runPretranspiled;
const preparedSlices=new WeakMap<Function,Function>();
const context=self as unknown as Worker;
let activeCalculation: {id: number; name: string; nextSignal: number} | undefined;

// PineTS can spend minutes inside one requested timeframe after its candles
// arrive. Report actual candle execution so the host can distinguish work
// that is advancing from a worker that has stopped answering.
function reportCalculation(scope: {idx: number; length: number; timeframe?: string}) {
 const calculation=activeCalculation;
 if(!calculation||scope.idx%16!==0)return;
 const now=performance.now();
 if(now<calculation.nextSignal)return;
 calculation.nextSignal=now+10000;
 const detail=scope.length>0?' · '+(scope.timeframe??'')+' · '+(scope.idx+1)+'/'+scope.length:'';
 context.postMessage({id:calculation.id,progress:calculation.name+detail});
}

PineTS.prototype.runPretranspiled=function(fn:Function,inputs?:Record<string,any>,periods?:number){
 let prepared=preparedSlices.get(fn);
 if(!prepared){
  const optimized=optimizePrepared(fn);
  prepared=wrapPineContext((scope:any)=>{reportCalculation(scope);return optimized(scope);});
  preparedSlices.set(fn,prepared);
 }
 return secondaryRun.call(this,prepared,inputs,periods);
};
export type ScriptJob={id:string;name:string;source:string;inputs?:Record<string,string|number|boolean>;builtinId?:string};
type Payload={id:number;key?:string;scope?:string;source?:string;bars:Bar[];baseBars?:Bar[];seconds:number;baseSeconds?:number;calendar?:CandleCalendar;scripts?:ScriptJob[];bundled?:boolean;history?:Record<string,Bar[]>;plotLimit?:number;live?:LivePineFrame;libraries?:Record<string,string>};
type Compiled={source:string;libKey:string;indicator:Indicator;meta:any[];bridge:Map<string,Map<number,number>>;runtime?:{pine:any;raw:any;provider:{current:any};bars:Bar[];baseBars:Bar[];minutes?:Bar[];settings:string}};
function unchangedMinutes(previous?:Bar[],next?:Bar[]){
 if(previous===next)return true;
 if(!previous?.length||!next?.length)return !previous?.length&&!next?.length;
 const start=previous.findIndex(b=>b.time===next[0].time);
 return start>=0&&next.length>=previous.length-start&&previous.slice(start).every((b,i)=>sameMarketBar(b,next[i]));
}
const compiled=new Map<string,Compiled>();
const resolvers=new Map<string,MapImportResolver>();
let historySequence=0;
const historyRequests=new Map<number,(bars:Bar[])=>void>();
const results=new Map<string,any>();
function latestObjects(raw:any,key:string){const data=raw.plots?.[key]?.data;return Array.isArray(data)&&data.length?(data.at(-1)?.value??[]):[];}
function color(v:any,fallback='#d7b46a'){return typeof v==='string'&&v&&v!=='na'?v:fallback;}
function plain(value:any){return JSON.parse(JSON.stringify(value,(k,v)=>['context','_udt','_definition'].includes(k)||typeof v==='function'?undefined:v));}
export const visibleDisplay=(v:unknown)=>v===undefined||v==='all'||typeof v==='string'&&v.includes('pane');

/**
 * PineTS reports `show_last` and `offset` but applies neither. Trim to the last
 * N bars first, then move each remaining point onto the bar `offset` steps away.
 * A point whose source bar is unknown keeps PineTS' own timing, and a point that
 * would land outside the bars the run has is dropped instead of being given an
 * invented time — so a forward offset never reads or fakes a future bar.
 */
function shapePlotPoints(points:any[],options:any,index:Map<number,number>,times:number[]):any[]{
 let out=points;
 const showLast=Number(options?.show_last);
 if(Number.isFinite(showLast)&&showLast>0&&out.length>showLast)out=out.slice(-showLast);
 const offset=Number(options?.offset);
 if(!Number.isFinite(offset)||offset===0||!out.length)return out;
 const step=Math.trunc(offset),shifted:any[]=[];
 for(const d of out){
  const from=index.get(Math.floor(d.time/1000));
  if(from===undefined)return out;
  const to=from+step;
  if(to<0||to>=times.length)continue;
  shifted.push({...d,time:times[to]*1000});
 }
 return shifted;
}
context.onmessage=async(event:MessageEvent)=>{
 if(event.data?.reset){
  for(const resolve of historyRequests.values())resolve([]);
  historyRequests.clear();
  results.clear();
  for(const item of compiled.values()){item.runtime=undefined;item.bridge=new Map();}
  if(event.data.keepCompiled===false)compiled.clear();
  return;
 }
 if(event.data?.historyResponse){
  const {number,bars}=event.data.historyResponse;
  historyRequests.get(number)?.(bars);
  historyRequests.delete(number);
  return;
 }
 const {id,key,scope,source,bars,baseBars=bars,seconds,baseSeconds=seconds,calendar='utc',scripts,bundled=false,history,plotLimit,live,libraries}=event.data as Payload;
 // Libraries are sources the user added themselves; nothing is fetched from a URL.
 // Reuse one resolver per library set so Indicator.resolveImports can skip re-linking.
 const libKey=JSON.stringify(libraries??{});
 let resolver=resolvers.get(libKey);
 if(!resolver){resolver=new MapImportResolver({libraries:libraries??{}});resolvers.set(libKey,resolver);}
 const symbol=live?.symbol??defaultMarketSymbol;
 const modeKey=live?(live.replay?'replay-live':'live'):'replay';
 const cacheKey=key?symbol+'|'+modeKey+'|'+(scope??'')+'|'+key+'|output:'+(plotLimit||'all'):undefined;
 if(cacheKey&&results.has(cacheKey)){context.postMessage({...results.get(cacheKey),id});return;}
 const jobs=(scripts?.length?scripts:[{id:'legacy',name:'Pine',source:source||''}]).slice().sort((a,b)=>Number(b.source.includes('indicator("All Indy (EBW) V10.4.4'))-Number(a.source.includes('indicator("All Indy (EBW) V10.4.4')));
 const plots:any[]=[],shapes:any[]=[],drawings:any[]=[],tables:any[]=[],warnings:string[]=[],errors:string[]=[],studies:any[]=[];
 const strategies:PineStrategySummary[]=[],alerts:PineAlert[]=[];
 const fills:PineBand[]=[];
 let bridge=new Map<string,Map<number,number>>();
 const asOf=live?.asOf??(baseBars.length?periodEnd(baseBars.at(-1)!.time,String(baseSeconds/60),calendar):0);
 const liveHistory:PineHistoryLoader|undefined=live?.nativeHistory?query=>new Promise(resolve=>{
  const number=++historySequence;
  historyRequests.set(number,resolve);
  context.postMessage({id,historyRequest:{number,query}});
 }):undefined;
 const timeframe=live && seconds===86400?'D':String(seconds/60);
 const realDate=Date;
 const FrameDate=new Proxy(realDate,{
  construct(target,args,newTarget){return Reflect.construct(target,args.length?args:[asOf*1000],newTarget);},
  apply(){return new realDate(asOf*1000).toString();},
  get(target,property,receiver){return property==='now'?()=>asOf*1000:Reflect.get(target,property,receiver);},
 });
 globalThis.Date=FrameDate;
 try{for(const job of jobs){
  setPineMainTimeframe(timeframe);
  activeCalculation=live?{id,name:job.name,nextSignal:0}:undefined;
  const study={id:job.id,name:job.name,inputs:[] as any[],error:'',bridge:false,ms:0,mode:'initial',kind:'indicator'};const started=performance.now();
  context.postMessage({id,progress:job.name});
  try{
   if(live)checkPineIndicator(job.source,libraries);
   const src=job.source;if(src.length>250000)throw Error('Pine Script ยาวเกิน 250,000 ตัวอักษร');
   const versionIssue=pineVersionError(src);
   if(versionIssue)throw Error(versionIssue);
   const missing=scanPineImports(src).filter(path=>!libraries?.[path]);
   if(missing.length)throw Error('ไม่พบซอร์สไลบรารีสำหรับ import '+missing.map(path=>`"${path}"`).join(', ')+' — เพิ่มซอร์สไลบรารีใน Pine Editor');
   let item=compiled.get(job.id);
   if(!item||item.source!==src||item.libKey!==libKey){
    const indicator=new Indicator(adaptPineSource(src));
    // Link the user's library sources before the first prepare(): transpiling an
    // unresolved import throws, and prepare() caches that failure.
    await indicator.resolveImports(resolver);
    const prepared=indicator.prepare();
    bindBasicRequests(src, prepared.ltfSlices as unknown as Record<string, Function> | undefined);
    item={source:src,libKey,indicator,meta:indicator.getInputsMeta(),bridge:new Map()};const entry=item,fn=optimizePrepared(prepared.fn);
    prepared.fn=wrapPineContext(async(ctx:any)=>{
     reportCalculation(ctx);
     const t=Math.floor(ctx.marketData[ctx.idx]?.openTime/1000);
     for(const m of entry.meta.filter(m=>m.type==='source'&&/^ZB \d\d /.test(m.title||''))){
      if(entry.bridge.size)ctx.inputs[m.id]=entry.bridge.get(m.title)?.get(t)??NaN;
     }
     return fn(ctx);
    },indicator);
    compiled.set(job.id,item);
   }
   const focused=isFocusedIndicator(job.builtinId);
   const lookback=focused?focusHistoryBars(job.inputs):undefined;
   item.indicator.inputs={...job.inputs};
   if(focused)delete item.indicator.inputs[focusHistoryInput.id];
   item.bridge=bridge;study.inputs=focused?[focusHistoryInput,...item.meta]:item.meta;
   study.bridge=src.includes('indicator("EBW-Fibo 1.9')&&bridge.size===17;
   context.postMessage({id,progress:job.name,metadata:study});
   const prior=item.runtime;
   // Retain runtime history while sending only the drawable window.
   const outputLimit=lookback??plotLimit;
   const outputFrom=outputLimit&&outputLimit>0?(bars[Math.max(0,bars.length-Math.floor(outputLimit))]?.time??0):0;
   const chartBars=focused?focusedChartBars(bars,prior?.bars,lookback):bars;
   const dataSource=replayProvider(baseBars,baseSeconds,calendar,asOf,bundled,warnings,history,{tf:timeframe,bars:chartBars},live?.minutes,liveHistory,live?.replay,symbol);
   // Bar order for plot offset: a shifted point lands on another bar's own
   // timestamp, never on a time invented from a fixed bar length.
   const barTimes=chartBars.map(b=>b.time);
   const barIndex=new Map<number,number>();
   for(let i=0;i<barTimes.length;i++)barIndex.set(barTimes[i],i);
   const settings=JSON.stringify([symbol,modeKey,scope??'',seconds,baseSeconds,calendar,bundled,job.inputs,focused,libKey]);
   const prefix=(previous:Bar[],next:Bar[])=>next.length>=previous.length&&previous.length>1&&previous.slice(0,-1).every((b,i)=>sameMarketBar(b,next[i]));
   let raw:any;
   if(prior&&prior.settings===settings&&prefix(prior.bars,chartBars)&&prefix(prior.baseBars,baseBars)&&unchangedMinutes(prior.minutes,live?.minutes)){
    study.mode='incremental';
    prior.provider.current=dataSource;prior.pine.eDate=asOf*1000;prior.raw.eDate=asOf*1000;
    await prior.pine.updateTail(prior.raw);raw=prior.raw;prior.bars=chartBars;prior.baseBars=baseBars;prior.minutes=live?.minutes;
   }else{
    const provider={current:dataSource};const liveProvider={configure(){},getMarketData:(...args:any[])=>(provider.current.getMarketData as any)(...args),getSymbolInfo:()=>provider.current.getSymbolInfo()};
    const pine=new PineTS(liveProvider as any,symbol,timeframe,undefined,chartBars[0]?.time*1000,asOf*1000);
    pine.setImportResolver(resolver);
    pine.setMaxLoops(100000);pine.setTimezone('Asia/Bangkok');pine.setAlertMode(live?'realtime':'all');raw=await pine.run(item.indicator) as any;
    item.runtime={pine,raw,provider,bars:chartBars,baseBars,minutes:live?.minutes,settings};
   }
   const strategyState=raw.strategy;
   if(strategyState){
    study.kind='strategy';
    const number=(value:any)=>Number.isFinite(Number(value))?Number(value):0;
    const seconds=(value:any)=>Number.isFinite(Number(value))?Math.floor(Number(value)/1000):0;
    const closed=Array.isArray(strategyState.closedtrades)?strategyState.closedtrades:[];
    const open=Array.isArray(strategyState.opentrades)?strategyState.opentrades:[];
    const mapTrade=(trade:any):PineStrategyTrade=>({
     entryTime:seconds(trade.entry_time), exitTime:trade.exit_time?seconds(trade.exit_time):undefined,
     size:number(trade.size), entryPrice:number(trade.entry_price), exitPrice:trade.exit_price!==undefined?number(trade.exit_price):undefined,
     profit:trade.profit!==undefined?number(trade.profit):undefined, entryId:trade.entry_id, exitId:trade.exit_id, status:trade.status==='open'?'open':'closed',
    });
    strategies.push({
     indicatorId:job.id, indicatorName:job.name, title:strategyState.config?.title||job.name,
     initialCapital:number(strategyState.initial_capital), equity:number(strategyState.equity), netprofit:number(strategyState.netprofit),
     grossprofit:number(strategyState.grossprofit), grossloss:number(strategyState.grossloss), openprofit:number(strategyState.openprofit),
     closedTrades:closed.length, openTrades:open.length, winTrades:number(strategyState.wintrades), lossTrades:number(strategyState.losstrades),
     maxDrawdown:number(strategyState.max_drawdown), trades:[...closed.slice(-50).map(mapTrade),...open.slice(-20).map(mapTrade)],
    });
   }
   for(const alert of Array.isArray(raw.alerts)?raw.alerts.slice(-50):[])alerts.push({
    indicatorId:job.id, indicatorName:job.name, type:String(alert.type||'alert'), id:String(alert.id||''), message:String(alert.message||''),
    title:alert.title?String(alert.title):undefined, time:Number.isFinite(Number(alert.time))?Math.floor(Number(alert.time)/1000):0, barIndex:Number(alert.bar_index)||0,
   });
   if(src.includes('indicator("All Indy (EBW) V10.4.4')){
    bridge=new Map(Object.entries(raw.plots??{}).filter(([key,p]:any)=>/^ZB \d\d /.test(p.title||key)).map(([key,p]:any)=>[p.title||key,new Map<number,number>(p.data.map((d:any)=>[Math.floor(d.time/1000),Number(d.value)]))]));
   }
   for(const [key,value] of Object.entries(raw.plots??{})){
    if(key.startsWith('__'))continue;const p=value as any;if(!Array.isArray(p?.data)||!visibleDisplay(p.options?.display))continue;
    const style=p.options?.style??'style_line',overlay=!!(p.options?.force_overlay||p.options?.overlay||raw.indicator?.overlay);
    if(style==='fill'){
     const band=readPineBand(p,raw.plots,job.id,overlay,outputFrom);
     if(band)fills.push(band);
     continue;
    }
    // PineTS reports show_last and offset but leaves both to the caller. Apply
    // them by bar order: offset moves a point onto another bar's timestamp and
    // never onto a bar the run does not have, so Replay still shows no future bar.
    const shaped=shapePlotPoints(p.data,p.options,barIndex,barTimes);
    if(style==='shape'||style==='char'){
     for(const d of shaped){if(!d?.options||!d.value||d.time<outputFrom*1000)continue;shapes.push({indicatorId:job.id,indicatorName:job.name,time:Math.floor(d.time/1000),shape:d.options.shape||style,location:d.options.location||'abovebar',color:color(d.options.color),text:d.options.text||d.options.char||'',textcolor:color(d.options.textcolor,'#ffffff'),size:d.options.size||'small'});}continue;
    }
    if(style==='background'||style==='barcolor'||style==='bar'||style==='candle'){
     const rows=shaped.map(d=>{
      const opts=d.options??{}, pointColor=typeof opts.color==='string'?opts.color:undefined;
      if(style==='bar'||style==='candle'){
       const v=Array.isArray(d.value)?d.value:null;
       // TradingView plots no bar whose OHLC contains na: the point stays in the
       // series without an ohlc so neighbours still measure their own bar width.
       const ok=!!v&&v.length===4&&v.every((x:any)=>typeof x==='number'&&Number.isFinite(x));
       return {time:Math.floor(d.time/1000),value:null,ohlc:ok?[v[0],v[1],v[2],v[3]] as [number,number,number,number]:undefined,
        color:pointColor,wickColor:typeof opts.wickcolor==='string'?opts.wickcolor:undefined,
        borderColor:typeof opts.bordercolor==='string'?opts.bordercolor:undefined};
      }
      // An na color paints nothing here, but the point still marks the bar so a
      // neighbouring band stops instead of bridging the gap.
      return {time:Math.floor(d.time/1000),value:d.value===true?1:null,color:pointColor};
     });
     // barcolor() recolours the chart's own bars, so it always belongs to pane 0.
     plots.push({indicatorId:job.id,indicatorName:job.name,name:p.title||key,style,
      overlay:style==='barcolor'?true:overlay,lineStyle:'',
      color:color(p.options?.color,style==='bar'||style==='candle'?'#2962FF':undefined),width:1,
      wickColor:typeof p.options?.wickcolor==='string'?p.options.wickcolor:undefined,
      borderColor:typeof p.options?.bordercolor==='string'?p.options.bordercolor:undefined,
      data:rows});
     continue;
    }
    if(!['style_line','style_linebr','style_stepline','line','hline','style_histogram','style_columns','style_area'].includes(style))continue;
    let lo=0,hi=shaped.length;while(lo<hi){const mid=(lo+hi)>>>1;if(shaped[mid].time<outputFrom*1000)lo=mid+1;else hi=mid;}
    plots.push({indicatorId:job.id,indicatorName:job.name,name:p.title||key,style,overlay,lineStyle:p.options?.linestyle??(style==='hline'?'dashed':'solid'),color:color(p.options?.color),width:Math.max(1,Math.min(4,p.options?.linewidth||1)),data:shaped.slice(lo).map((d:any)=>({time:Math.floor(d.time/1000),value:Number.isFinite(d.value)?d.value:null,color:typeof d.options?.color==='string'?d.options.color:undefined}))});
   }
   for(const [kind,key,overlay] of [['line','__lines__',false],['line','__lines_overlay__',true],['box','__boxes__',false],['box','__boxes_overlay__',true],['label','__labels__',false],['label','__labels_overlay__',true],['linefill','__linefills__',false],['linefill','__linefills_overlay__',true]] as const){
    const layer=kind==='box' ? (job.builtinId===focusIds[0]?'zone':job.builtinId===focusIds[1]?'background':undefined) : undefined;
    for(const d of latestObjects(raw,key)??[])if(d&&!d._deleted)drawings.push(plain({...d,kind,layer,overlay:overlay||d.force_overlay||raw.indicator?.overlay,indicatorId:job.id,indicatorName:job.name,builtinId:job.builtinId}));
   }
   for(const t of latestObjects(raw,'__tables__')??[])if(t&&!t._deleted)tables.push(plain({...t,indicatorId:job.id,indicatorName:job.name}));
   warnings.push(...(raw.warnings??[]).slice(0,3).map((w:any)=>job.name+': '+String(w?.message??w)));
  }catch(e){const item=compiled.get(job.id);if(item)item.runtime=undefined;study.error=e instanceof Error?e.message:String(e);errors.push(job.name+': '+study.error);}
  study.ms=Math.round(performance.now()-started);studies.push(study);
  if(live&&studies.length<jobs.length){
   context.postMessage({id,partial:true,plots,fills,shapes,drawings,tables,studies,strategies,alerts,errors,warnings:[...new Set(warnings)].slice(0,12)});
  }
 }}finally{activeCalculation=undefined;globalThis.Date=realDate;}
 for(const key of compiled.keys())if(!jobs.some(j=>j.id===key))compiled.delete(key);
 const result={id,plots,fills,shapes,drawings,tables,warnings:[...new Set(warnings)].slice(0,12),errors,studies,strategies,alerts};
 if(cacheKey&&!errors.length){results.set(cacheKey,result);while(results.size>8||[...results.values()].reduce((n,r)=>n+r.plots.reduce((v:number,p:any)=>v+p.data.length,0),0)>400000)results.delete(results.keys().next().value!);}
 context.postMessage(result);
};
