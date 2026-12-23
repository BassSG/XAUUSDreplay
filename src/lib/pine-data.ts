import {brokerTimeToUtc,utcToBrokerTime,type Bar,type CandleCalendar} from './engine.ts';
import {historyCatalog,loadBefore} from './history.ts';
import {periods, type Period} from './live-market.ts';
import {maxPineSourceBars, type PineHistoryLoader} from './live-pine.ts';
import {defaultMarketSymbol, isCryptoSymbol, isForexSymbol, isIndexSymbol, marketInfoFor, type MarketSymbol} from './market-symbol.ts';
export function timeframeSeconds(tf:string){
 const v=String(tf||'').trim().toUpperCase();if(/^\d+$/.test(v))return Number(v)*60;
 const m=v.match(/^(\d*)(S|D|W|M)$/);return m?Number(m[1]||1)*({S:1,D:86400,W:604800,M:2592000}[m[2] as 'S'|'D'|'W'|'M']):0;
}
export function bucketStart(time:number,tf:string,calendar:CandleCalendar){
 const raw=calendar==='eightcap'?utcToBrokerTime(time):time;const upper=tf.toUpperCase();let bucket=raw;
 if(/M$/.test(upper)){
  const mult=Number(upper.slice(0,-1)||1),d=new Date(raw*1000);const total=d.getUTCFullYear()*12+d.getUTCMonth();const month=Math.floor(total/mult)*mult;bucket=Date.UTC(Math.floor(month/12),month%12,1)/1000;
 }else if(/W$/.test(upper)){
  const mult=Number(upper.slice(0,-1)||1),d=new Date(raw*1000);const monday=(d.getUTCDay()+6)%7;const anchor=Date.UTC(1970,0,5)/1000;const mondayTime=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-monday)/1000;bucket=anchor+Math.floor((mondayTime-anchor)/(mult*604800))*mult*604800;
 }else{const sec=timeframeSeconds(tf);if(sec)bucket=Math.floor(raw/sec)*sec;}
 return calendar==='eightcap'?brokerTimeToUtc(bucket):bucket;
}
export function periodEnd(time:number,tf:string,calendar:CandleCalendar){
 const raw=calendar==='eightcap'?utcToBrokerTime(time):time;let end=raw+timeframeSeconds(tf);
 if(/M$/.test(tf.toUpperCase())){const d=new Date(raw*1000);end=Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+Number(tf.slice(0,-1)||1),1)/1000;}
 return calendar==='eightcap'?brokerTimeToUtc(end):end;
}
export function aggregatePineBars(bars:Bar[],tf:string,calendar:CandleCalendar){
 const out:Bar[]=[];for(const b of bars){const time=bucketStart(b.time,tf,calendar);const p=out.at(-1);
  if(p&&p.time===time){p.high=Math.max(p.high,b.high);p.low=Math.min(p.low,b.low);p.close=b.close;p.volume+=b.volume;}else out.push({...b,time});
 }return out;
}
export function toKlines(bars:Bar[],tf:string,calendar:CandleCalendar){
 return bars.map(b=>({openTime:b.time*1000,closeTime:periodEnd(b.time,tf,calendar)*1000-1,open:b.open,high:b.high,low:b.low,close:b.close,volume:b.volume,quoteAssetVolume:0,numberOfTrades:0,takerBuyBaseAssetVolume:0,takerBuyQuoteAssetVolume:0,ignore:0}));
}
export function replayProvider(baseBars:Bar[],baseSeconds:number,calendar:CandleCalendar,asOf:number,bundled:boolean,warnings:string[],injected?:Record<string,Bar[]>,primary?:{tf:string;bars:Bar[]},liveMinutes?:Bar[],liveHistory?:PineHistoryLoader,replay=false,symbol:MarketSymbol=defaultMarketSymbol){
 const cache=new Map<string,Promise<Bar[]>>();const baseTF=String(baseSeconds/60);const known=baseBars.filter(b=>periodEnd(b.time,baseTF,calendar)<=asOf);
 const getRows=(tf:string,limit=2000)=>{
  const key=tf+':'+limit;if(!cache.has(key))cache.set(key,(async()=>{
   const seconds=timeframeSeconds(tf);let rows:Bar[]=[];let sourceSeconds=baseSeconds;
   if(liveMinutes && primary){
    const chartSeconds=timeframeSeconds(primary.tf);
    if(liveHistory && seconds>=60){
     const nativePeriod=(Object.keys(periods) as Period[]).reverse().find(period =>
      /M$/i.test(tf)?period==='1d':seconds%periods[period]===0);
     if(nativePeriod){
      const sourceSeconds=periods[nativePeriod];
      const sourceTF=String(sourceSeconds/60);
      const before=bucketStart(asOf,sourceTF,calendar);
      const factor=seconds/sourceSeconds;
      const needed=Math.min(maxPineSourceBars,Math.ceil(Math.min(limit,3000)*factor)+(factor>1?2:0));
      const local=(sourceSeconds===chartSeconds?primary.bars:replay&&sourceSeconds===baseSeconds?known:sourceSeconds===60?liveMinutes:[])
       .filter(bar=>bar.time<before).slice(-needed);
      // Read the native candles when the chart and minute stream cannot cover
      // the requested warmup. Merge by UTC and discard any unclosed source bar.
      const touchesEnd=local.length>0&&local.at(-1)!.time>=before-sourceSeconds;
      const missing=touchesEnd?needed-local.length:needed;
      const remote=missing===0?[]:await liveHistory({
       period:nativePeriod,before:touchesEnd?local[0].time:before,limit:missing,
      });
      if(remote.length||missing===0){
       const byTime=new Map([...remote,...local].filter(bar=>bar.time<before).map(bar=>[bar.time,bar]));
       const history=[...byTime.values()].sort((a,b)=>a.time-b.time);
       // security() locates a chart bar inside a requested candle, even for
       // close[1] + lookahead_on. Supply the open native candle using only
       // bars already revealed at this frame. Never use a future native close.
       if(seconds>baseSeconds){
        const useChart=sourceSeconds>=chartSeconds&&sourceSeconds%chartSeconds===0;
        const fine=useChart?primary.bars:replay&&sourceSeconds>=baseSeconds&&sourceSeconds%baseSeconds===0?known:liveMinutes;
        if(fine.length&&fine[0].time<=before){
         const tail=fine.filter(b=>b.time>=before&&(useChart?b.time<asOf:replay?periodEnd(b.time,baseTF,calendar)<=asOf:b.time+60<=asOf));
         const forming=aggregatePineBars(tail,sourceTF,calendar)[0];
         if(forming?.time===before)history.push(forming);
        }
       }
       const output=seconds===sourceSeconds?history:aggregatePineBars(history,tf,calendar)
        .filter(bar=>bar.time>=history[0].time&&(seconds>=baseSeconds||periodEnd(bar.time,tf,calendar)<=asOf));
       return output.slice(-limit);
      }
     }
    }
    const usePrimary=seconds>=chartSeconds && seconds%chartSeconds===0;
    const useRevealed=replay && seconds>=baseSeconds && seconds%baseSeconds===0;
    const source=usePrimary?primary.bars:useRevealed?known:liveMinutes;
    if(seconds<60 || !source.length){warnings.push('ไม่มีแท่งย้อนหลังสำหรับ '+tf+' ในช่วงที่เปิด');return [];}
    const available=usePrimary||useRevealed?source:source.filter(b=>b.time+60<=asOf);
    if(!usePrimary && (!available.length || available[0].time>primary.bars[0].time))
     warnings.push('ประวัติข้ามไทม์เฟรม '+tf+' จำกัดตามแท่ง 1m ที่โหลดได้');
    const aggregated=aggregatePineBars(available,tf,calendar);
    // Drop a leading partial bucket. For lower-TF arrays use only closed intrabars.
    return aggregated.filter(b=>b.time>=available[0]?.time && (seconds>=baseSeconds || periodEnd(b.time,tf,calendar)<=asOf)).slice(-limit);
   }
   if(seconds===baseSeconds)rows=known;
   else if(injected?.[tf]){rows=injected[tf];sourceSeconds=seconds;}
   else if(bundled){
    const candidates=(await historyCatalog()).filter(d=>d.calendar===calendar&&d.start<asOf&&d.timeframe<=seconds&&seconds%d.timeframe===0).sort((a,b)=>b.timeframe-a.timeframe);
    const ds=candidates[0];if(ds){sourceSeconds=ds.timeframe;rows=await loadBefore(ds.id,asOf+1,Math.min(100000,Math.ceil(limit*seconds/sourceSeconds)+5));}
   }else if(seconds>=baseSeconds)rows=known;
   if(!rows.length){warnings.push('ไม่มีข้อมูล '+tf+' ณ จุด Replay นี้');return [];}
   rows=rows.filter(b=>periodEnd(b.time,String(sourceSeconds/60),calendar)<=asOf);
   if(sourceSeconds!==seconds)rows=aggregatePineBars(rows,tf,calendar);
   if(seconds>baseSeconds){
    rows=rows.filter(b=>periodEnd(b.time,tf,calendar)<=asOf);
    const start=bucketStart(asOf-1,tf,calendar);let partial=known.filter(b=>b.time>=start);
    // A short minute window may begin in the middle of the week/month.
    // Reconstruct its earlier portion from CLOSED coarse candles, then
    // append only the revealed fine candles at the edge.
    if(bundled&&partial[0]?.time!==start){
     const ds=(await historyCatalog()).filter(d=>d.calendar===calendar&&d.start<=start&&d.timeframe<seconds&&seconds%d.timeframe===0).sort((a,b)=>b.timeframe-a.timeframe)[0];
     if(ds){const head=(await loadBefore(ds.id,asOf+1,Math.min(100000,Math.ceil((asOf-start)/ds.timeframe)+5))).filter(b=>b.time>=start&&periodEnd(b.time,String(ds.timeframe/60),calendar)<=asOf);const edge=head.length?periodEnd(head.at(-1)!.time,String(ds.timeframe/60),calendar):start;partial=[...head,...known.filter(b=>b.time>=edge)];}
    }
    if(partial.length&&partial[0].time===start){const forming=aggregatePineBars(partial,tf,calendar).at(-1)!;if(!rows.some(b=>b.time===forming.time))rows.push(forming);}
   }
   return rows.filter(b=>b.time<asOf).sort((a,b)=>a.time-b.time).slice(-limit);
  })());return cache.get(key)!;
 };
 return {
  configure(){},
  async getMarketData(ticker:string,tf:string,limit?:number,sDate?:number,eDate?:number){
   if(ticker.split(':').at(-1)!==symbol)throw Error('ชุดข้อมูลนี้รองรับ '+symbol+' เท่านั้น');
   if(!timeframeSeconds(tf))throw Error('Timeframe ไม่รองรับ: '+tf);
   let rows=primary&&timeframeSeconds(tf)===timeframeSeconds(primary.tf)?primary.bars:await getRows(tf,limit||Math.max(2000,known.length));
   if(Number.isFinite(sDate))rows=rows.filter(b=>b.time*1000>=sDate!);
   if(Number.isFinite(eDate))rows=rows.filter(b=>b.time*1000<=Math.min(eDate!,asOf*1000));
   return toKlines(rows,tf,calendar);
  },
  async getSymbolInfo(){
    if(isIndexSymbol(symbol)){
     const info=marketInfoFor(symbol),pricescale=10**info.pricePrecision;
     return {ticker:symbol,tickerid:symbol,main_tickerid:symbol,description:info.description,type:'index',basecurrency:'USD',currency:info.quoteAsset,timezone:'Etc/UTC',session:'24x5',mintick:info.tickSize,minmove:1,pricescale,pointvalue:1,volumetype:'tick'};
    }
    if(isForexSymbol(symbol)){
     const info=marketInfoFor(symbol),pricescale=10**info.pricePrecision;
     return {ticker:symbol,tickerid:symbol,main_tickerid:symbol,description:info.label,type:'forex',basecurrency:info.baseAsset,currency:info.quoteAsset,timezone:'Etc/UTC',session:'24x5',mintick:info.tickSize,minmove:1,pricescale,pointvalue:1,volumetype:'tick'};
    }
   if(isCryptoSymbol(symbol)){
    const info=marketInfoFor(symbol),pricescale=10**info.pricePrecision;
    return {ticker:symbol,tickerid:symbol,main_tickerid:symbol,description:info.label,type:'crypto',basecurrency:info.baseAsset,currency:info.quoteAsset,timezone:'Etc/UTC',session:'24x7',mintick:info.tickSize,minmove:1,pricescale,pointvalue:1,volumetype:'base'};
   }
   return {ticker:symbol,tickerid:symbol,main_tickerid:symbol,description:'Gold / US Dollar',type:'commodity',basecurrency:'XAU',currency:'USD',timezone:'Etc/UTC',session:'24x5',mintick:.01,minmove:1,pricescale:100,pointvalue:100,mincontract:.01,volumetype:'tick'};
  }
 };
}
