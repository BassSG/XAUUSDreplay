import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {createLivePineWorker} from './live-pine-worker';
import {createPineHistoryLoader,DEFAULT_PREFETCH_PERIODS,prefetchLiveHistory} from './live-feed';
import {getPineLibraries,subscribePineLibraries} from './pine-libraries';
import type {LivePineFrame,PineHistoryQuery} from './live-pine';
import type {Bar,CandleCalendar} from './engine';
import type {ScriptJob} from './pine.worker';
import {recordDisplayedFrame, selectPineFallback, type DisplayedPineFrame, type PineFrame, type PineScriptRef, type StudyStatus} from './pine-fallback';
import {isStaleWorkerEvent, MAX_PINE_WORKERS, mergeWorkerFrames, partitionScriptsForWorkers} from './pine-worker-pool';
export type {StudyStatus} from './pine-fallback';
type Job={id:number;key:string;scope:string;source:string;bars:Bar[];baseBars:Bar[];seconds:number;baseSeconds:number;calendar:CandleCalendar;scripts?:ScriptJob[];bundled:boolean;plotLimit:number;live?:LivePineFrame;libraries?:Record<string,string>};
type Snapshot=PineFrame;
type WorkerHandle=ReturnType<typeof createLivePineWorker>|Worker;
type WorkerEntry={worker:WorkerHandle;isLive:boolean;busy:boolean};
const empty:PineFrame={key:'',plots:[],fills:[],shapes:[],drawings:[],tables:[],studies:[],strategies:[],alerts:[],errors:[],warnings:[]};
function hash(s:string){let h=2166136261;for(let i=0;i<s.length;i++)h=Math.imul(h^s.charCodeAt(i),16777619);return (h>>>0).toString(36)+':'+s.length;}
function frameKey(scope:string,bars:Bar[],baseBars:Bar[],live?:LivePineFrame,revision=0,historyVersion=0){return [scope,bars.length,baseBars.length,JSON.stringify(bars.at(-1)),JSON.stringify(baseBars.at(-1)),live?.asOf,revision,historyVersion].join('|');}
export function usePine(source:string|undefined,enabled:boolean|undefined,bars:Bar[],seconds:number,sessionId:string|undefined,scripts?:ScriptJob[],baseBars:Bar[]=bars,baseSeconds=seconds,calendar:CandleCalendar='utc',bundled=false,live?:LivePineFrame, paused=false){
 const [,refresh]=useState(0),[error,setError]=useState(''),[run,setRun]=useState(0),[progress,setProgress]=useState({key:'',text:''});
 const [metadata,setMetadata]=useState<StudyStatus[]>([]);
 const [historyVersion,setHistoryVersion]=useState(0);
 const frames=useRef(new Map<string,Snapshot>()),counter=useRef(0);
 const epochRef=useRef(0);
 const poolRef=useRef<WorkerEntry[]>([]);
 const tailTimerRef=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const liveData=useRef<{bars:Bar[];minutes:Bar[];revision:number}|null>(null);
 const lastFinal=useRef<{scope:string;key:string}|null>(null);
 const pauseWork=useRef<(()=>void)|null>(null);
 const lastLive=useRef<{scope:string;through:number;frame:Snapshot}|null>(null);
 const completedLive=useRef<{scope:string;frame:Snapshot}|null>(null);
 const displayedFrames=useRef<DisplayedPineFrame[]>([]);
 const symbol=live?.symbol;
 const isLiveMode=!!live;
 const isLiveNonReplay=!!live && !live.replay;
 const onTailUpdated=useCallback(()=>{
  if(!isLiveNonReplay)return;
  clearTimeout(tailTimerRef.current);
  tailTimerRef.current=setTimeout(()=>setHistoryVersion(v=>v+1),150);
 },[isLiveNonReplay]);
 const loadHistory=useMemo(()=>createPineHistoryLoader(symbol,{onTailUpdated}),[symbol,onTailUpdated]);
 // Terminate all pooled workers only when this hook actually unmounts.
 useEffect(()=>()=>{
  clearTimeout(tailTimerRef.current);
  for(const entry of poolRef.current){entry.worker.terminate();}
  poolRef.current=[];
 },[]);
 // The broker can revise earlier OHLC without changing the length or last candle.
 if(live && (liveData.current?.bars!==bars || liveData.current.minutes!==live.minutes)){
  liveData.current={bars,minutes:live.minutes,revision:(liveData.current?.revision??0)+1};
 }
 const revision=live?liveData.current!.revision:0;
 const request=useRef<((job:Job)=>Promise<boolean>)|null>(null);
 const libraries=useSyncExternalStore(subscribePineLibraries,getPineLibraries,getPineLibraries);
 const scriptKey=useMemo(()=>hash(JSON.stringify(scripts?.length?scripts:source)??'')+hash(JSON.stringify(libraries)),[scripts,source,libraries]);
 // A Live history prepend queues a new snapshot without cancelling work on
 // the already loaded bars. Replay still keys caches by the revealed start.
 const replayStart=live?'':[bars[0]?.time,baseBars[0]?.time].join(':');
 const scope=[sessionId,seconds,baseSeconds,calendar,symbol,bundled,isLiveMode,replayStart,scriptKey,run].join('|');
 const visualScope=[sessionId,seconds,baseSeconds,calendar,symbol,bundled,isLiveMode,replayStart].join('|');
 const displayAsOf=live?live.asOf:(baseBars.at(-1)?.time??0);
 const scriptRefs=useMemo<PineScriptRef[]>(()=>scripts?.length?scripts.map(script=>({id:script.id,name:script.name,
  signature:hash(JSON.stringify([script.source,script.inputs??{},script.builtinId??'']))})):[{id:'legacy',name:'Pine',signature:hash(source??'')}],[scripts,source]);
 const key=frameKey(scope,bars,baseBars,live,revision,isLiveNonReplay?historyVersion:0),expected=useRef(key);expected.current=key;
 const needed=!!enabled&&!!(source||scripts?.length);
 const params=useRef({scope,source:source||'',seconds,baseSeconds,calendar,scripts,bundled,needed,live,revision,paused,libraries,historyVersion});
 params.current={scope,source:source||'',seconds,baseSeconds,calendar,scripts,bundled,needed,live,revision,paused,libraries,historyVersion};
 // Parallel multi-TF prefetch for Live (never runs in Replay).
 useEffect(()=>{
  if(!needed||!isLiveNonReplay||!symbol||paused)return;
  const controller=new AbortController();
  const asOf=Math.max(displayAsOf,Math.floor(Date.now()/1000));
  void prefetchLiveHistory(symbol,DEFAULT_PREFETCH_PERIODS,asOf,controller.signal);
  return()=>controller.abort();
 },[needed,isLiveNonReplay,symbol,paused]);
 useEffect(()=>{
  const myEpoch=++epochRef.current;
  frames.current.clear();lastFinal.current=null;lastLive.current=null;completedLive.current=null;refresh(v=>v+1);setError('');setProgress({key:'',text:''});setMetadata([]);
  // Release any workers whose mode mismatches or that are actively stuck on an old scope.
  // Keep idle workers of the same mode alive across TF switches to preserve compiled scripts.
  const reusePool=(targetLive:boolean)=>{
   const kept:WorkerEntry[]=[];
   for(const entry of poolRef.current){
    if(entry.isLive!==targetLive||entry.busy){
     entry.worker.terminate();
    }else{
     entry.worker.postMessage({reset:true,keepCompiled:true});
     kept.push(entry);
    }
   }
   poolRef.current=kept;
  };
  if(!needed){reusePool(isLiveMode);return;}
  reusePool(isLiveMode);
  let historyAbort=new AbortController();
  type LaneRun={index:number;id:number;entry:WorkerEntry;done:boolean};
  type Task={job:Job;resolve:((ready:boolean)=>void)[]};
  type ActiveTask={job:Job;resolve:((ready:boolean)=>void)[];lanes:LaneRun[];laneFrames:(Snapshot|null)[];scriptOrder?:string[];remaining:number};
  const queue:Task[]=[];let active:ActiveTask|null=null,dead=false,deadline:ReturnType<typeof setTimeout>|undefined;
  function clearPoolBusy(entries?:LaneRun[]){
   if(entries){for(const lane of entries)lane.entry.busy=false;}
   else{for(const entry of poolRef.current)entry.busy=false;}
  }
  function terminateAllWorkers(){
   for(const entry of poolRef.current)entry.worker.terminate();
   poolRef.current=[];
  }
  function fail(message:string){
   dead=true;clearTimeout(deadline);historyAbort.abort();terminateAllWorkers();setError(message);
   active?.resolve.forEach(resolve=>resolve(false));for(const task of queue)task.resolve.forEach(resolve=>resolve(false));
   active=null;queue.length=0;
  }
  const arm=()=>{clearTimeout(deadline);deadline=setTimeout(()=>fail('ตัวประมวลผล Pine ไม่ตอบสนอง 180 วินาที กด Retry เพื่อลองใหม่'),180000)};
  function acquireWorker(index:number,liveWorker:boolean):WorkerEntry{
   let entry=poolRef.current[index];
   if(!entry||entry.isLive!==liveWorker){
    const worker:WorkerHandle=liveWorker?createLivePineWorker():new Worker(new URL('./pine.worker.ts',import.meta.url),{type:'module'});
    entry={worker,isLive:liveWorker,busy:false};
    poolRef.current[index]=entry;
   }
   return entry;
  }
  function attachHandlers(laneIndex:number,entry:WorkerEntry,laneJobId:number,running:ActiveTask){
   entry.worker.onmessage=(e:MessageEvent)=>{
    if(dead||!active||active!==running)return;
    if(isStaleWorkerEvent(epochRef.current,myEpoch,laneJobId,e.data?.id))return;
    const lane=running.lanes[laneIndex];
    if(!lane||lane.done)return;
    const result=e.data;
    if(result.historyRequest&&running.job.live?.nativeHistory){
     const {number,query}=result.historyRequest as {number:number;query:PineHistoryQuery};
     if(!Number.isSafeInteger(number)||!query||typeof query!=='object')return;
     arm();
     void loadHistory(query,running.job.live.asOf,historyAbort.signal,running.job.live.replay).catch(()=>[]).then(bars=>{
      if(!dead&&epochRef.current===myEpoch&&active===running&&!lane.done){
       entry.worker.postMessage({historyResponse:{number,bars}});
      }
     });
     return;
    }
    if(result.progress){
     arm();
     if(result.metadata)setMetadata(old=>[...old.filter(m=>m.id!==result.metadata.id),result.metadata]);
     if(running.job.live||running.job.key===expected.current)setProgress({key:running.job.key,text:'กำลังคำนวณ '+result.progress});
     return;
    }
    const laneFrame:Snapshot={key:running.job.key,plots:result.plots||[],fills:result.fills||[],shapes:result.shapes||[],drawings:result.drawings||[],tables:result.tables||[],studies:result.studies||[],strategies:result.strategies||[],alerts:result.alerts||[],errors:result.errors||[],warnings:result.warnings||[]};
    running.laneFrames[laneIndex]=laneFrame;
    if(result.partial){
     if(!running.job.live)return;
     arm();
     const merged=mergeWorkerFrames(running.laneFrames,running.job.key,running.scriptOrder);
     const previous=lastLive.current;
     const through=running.job.live.asOf;
     const visible=previous?.scope===scope&&previous.through<=through?mergeWorkerFrames([previous.frame,merged],running.job.key,running.scriptOrder):merged;
     lastLive.current={scope,through,frame:visible};
     completedLive.current={scope,frame:merged};
     refresh(v=>v+1);
     return;
    }
    lane.done=true;
    lane.entry.busy=false;
    running.remaining-=1;
    const merged=mergeWorkerFrames(running.laneFrames,running.job.key,running.scriptOrder);
    if(running.remaining>0){
     if(running.job.live){
      arm();
      const previous=lastLive.current;
      const through=running.job.live.asOf;
      const visible=previous?.scope===scope&&previous.through<=through?mergeWorkerFrames([previous.frame,merged],running.job.key,running.scriptOrder):merged;
      lastLive.current={scope,through,frame:visible};
      completedLive.current={scope,frame:merged};
      refresh(v=>v+1);
     }
     return;
    }
    clearTimeout(deadline);active=null;
    // Prepared frames stay private until the replay cursor selects their exact key.
    frames.current.set(merged.key,merged);
    if(running.job.live){lastFinal.current={scope,key:merged.key};completedLive.current={scope,frame:merged};lastLive.current={scope,through:running.job.live.asOf,frame:merged};}
    const points=()=>[...frames.current.values()].reduce((n,f)=>n+f.plots.reduce((sum,p)=>sum+p.data.length,0),0);
    while(frames.current.size>(running.job.live?2:6)||frames.current.size>2&&points()>400000){const oldest=[...frames.current.keys()].find(k=>k!==expected.current&&k!==merged.key);if(!oldest)break;frames.current.delete(oldest);}
    if(running.job.live||merged.key===expected.current)refresh(v=>v+1);
    running.resolve.forEach(resolve=>resolve(!merged.errors.length));
    send();
   };
   entry.worker.onerror=(e:{message:string})=>{
    if(dead||epochRef.current!==myEpoch)return;
    fail(e.message||'Pine runtime ไม่พร้อม');
   };
  }
  function send(){
   if(dead||active||!queue.length||params.current.paused)return;
   const task=queue.shift()!;
   const liveWorker=!!task.job.live;
   const partitioned=task.job.scripts?.length
    ? partitionScriptsForWorkers(task.job.scripts,MAX_PINE_WORKERS)
    : [undefined];
   const laneFrames:(Snapshot|null)[]=partitioned.map(()=>null);
   const scriptOrder=task.job.scripts?.map(s=>s.id);
   const running:ActiveTask={job:task.job,resolve:task.resolve,lanes:[],laneFrames,scriptOrder,remaining:partitioned.length};
   active=running;
   arm();
   partitioned.forEach((laneScripts,laneIndex)=>{
    const laneJobId=laneIndex===0?task.job.id:++counter.current;
    const entry=acquireWorker(laneIndex,liveWorker);
    entry.busy=true;
    running.lanes.push({index:laneIndex,id:laneJobId,entry,done:false});
    attachHandlers(laneIndex,entry,laneJobId,running);
    const lanePayload:Job={...task.job,id:laneJobId,scripts:laneScripts};
    entry.worker.postMessage(lanePayload);
   });
  }
  pauseWork.current=()=>{
   for(const task of queue.splice(0))task.resolve.forEach(resolve=>resolve(false));
   if(!active)return;
   const running=active;
   active=null;
   running.resolve.forEach(resolve=>resolve(false));
   clearTimeout(deadline);
   historyAbort.abort();historyAbort=new AbortController();
   // Terminate actively running workers on pause to free CPU immediately.
   for(const lane of running.lanes){
    lane.done=true;
    lane.entry.busy=false;
    lane.entry.worker.terminate();
   }
   poolRef.current=poolRef.current.filter(entry=>!running.lanes.some(lane=>lane.entry===entry));
  };
  request.current=job=>{
   if(dead||params.current.paused)return Promise.resolve(false);
   const cached=frames.current.get(job.key);if(cached)return Promise.resolve(!cached.errors.length);
   if(job.key===expected.current)for(let i=queue.length-1;i>=0;i--)if(queue[i].job.key!==job.key){queue[i].resolve.forEach(resolve=>resolve(false));queue.splice(i,1);}
   return new Promise(resolve=>{const pending=active?.job.key===job.key?active:queue.find(t=>t.job.key===job.key);if(pending)pending.resolve.push(resolve);else queue.push({job,resolve:[resolve]});send();});
  };
  return()=>{
   dead=true;request.current=null;pauseWork.current=null;clearTimeout(deadline);historyAbort.abort();
   const pendingActive=active;active=null;
   if(pendingActive){
    // Terminate only busy workers so idle workers stay warm across TF switches.
    const busySet=new Set(pendingActive.lanes.filter(l=>!l.done).map(l=>l.entry));
    for(const entry of busySet){entry.busy=false;entry.worker.terminate();}
    poolRef.current=poolRef.current.filter(entry=>!busySet.has(entry));
    clearPoolBusy(pendingActive.lanes);
    pendingActive.resolve.forEach(resolve=>resolve(false));
   }
   for(const task of queue)task.resolve.forEach(resolve=>resolve(false));
  };
 },[needed,scope,isLiveMode,loadHistory]);
 const prepare=useCallback((nextBars:Bar[],nextBaseBars:Bar[])=>{
  const p=params.current;if(!p.needed)return Promise.resolve(true);
  if(!request.current||!nextBars.length)return Promise.resolve(false);
  return request.current({id:++counter.current,key:frameKey(p.scope,nextBars,nextBaseBars,p.live,p.revision,p.live&&!p.live.replay?p.historyVersion:0),scope:p.scope,source:p.source,bars:nextBars,baseBars:nextBaseBars,seconds:p.seconds,baseSeconds:p.baseSeconds,calendar:p.calendar,scripts:p.scripts,bundled:p.bundled,plotLimit:p.live?0:2000,live:p.live,libraries:p.libraries});
 },[]);
 useEffect(()=>{if(paused)pauseWork.current?.();else if(needed&&bars.length)void prepare(bars,baseBars);},[key,needed,paused,prepare]);
 // No older or prefetched result can leak into a rewind or a forming candle.
 const current=needed?frames.current.get(key)??empty:empty,valid=current.key===key;
 useEffect(()=>{
  if(!valid||!needed||!current.key||!current.studies.length)return;
  const entry:DisplayedPineFrame={frame:current,visualScope,asOf:displayAsOf,scripts:scriptRefs,displayed:true};
  displayedFrames.current=recordDisplayedFrame(displayedFrames.current,entry);
 },[current.key,valid,needed,visualScope,displayAsOf,scriptRefs]);
 const fallback=valid?selectPineFallback(current,scriptRefs,visualScope,displayAsOf,displayedFrames.current):null;
 const frameError=current.errors.join(' · ')||error;
 const status=!needed?'':valid?(current.warnings.join(' · ')||(frameError?'บางอินดิเคเตอร์มีข้อผิดพลาด':'Pine พร้อมใช้งาน')):(progress.key===key||live&&progress.text)?progress.text:'กำลังเตรียมอินดิเคเตอร์';
 const previous=lastLive.current;
 const display=needed&&!valid&&live&&previous?.scope===scope&&previous.through<=live.asOf?previous.frame:fallback?.frame??current;
 const completed=completedLive.current?.scope===scope?completedLive.current.frame:current;
 const evaluatedIds=new Set(completed.studies.map(study=>study.id));
 const studies=valid?(fallback?.frame.studies??current.studies):[...completed.studies,...metadata.filter(study=>!evaluatedIds.has(study.id))];
 return {...display,settled:lastFinal.current?.scope===scope,settledKey:lastFinal.current?.scope===scope?lastFinal.current.key:undefined,key:current.key,requestedKey:key,completed,studies,stale:fallback?.stale??[],status,error:frameError,calculating:needed&&!valid&&!error,prepare,retry:()=>setRun(v=>v+1)};
}
