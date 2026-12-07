import {useEffect,useMemo,useState} from 'react';
import {parseTaproCsv,taproDrawings,taproEndpoint,type TaproOrder} from './tapro-orders';

const refreshMs=60_000;

export function useTaproOrders(enabled:boolean,asOf:number,seconds:number,max=8){
 const [orders,setOrders]=useState<TaproOrder[]>([]);
 const [error,setError]=useState('');
 const [loading,setLoading]=useState(false);
 const [lastSync,setLastSync]=useState<number|null>(null);
 useEffect(()=>{
  if(!enabled){setOrders([]);setError('');setLoading(false);setLastSync(null);return;}
  let alive=true;let timer:ReturnType<typeof setInterval>|undefined;
  const load=async()=>{
   if(!alive)return;
   setLoading(true);
   try{
    const response=await fetch(taproEndpoint+'&_='+Math.floor(Date.now()/refreshMs),{cache:'no-store'});
    if(!response.ok)throw Error('TAPro '+response.status);
    const rows=parseTaproCsv(await response.text());
    if(!alive)return;
    setOrders(rows);setError('');setLastSync(Date.now());
   }catch(reason){
    if(alive)setError(reason instanceof Error?reason.message:'โหลด TAPro Signal ไม่สำเร็จ');
   }finally{
    if(alive)setLoading(false);
   }
  };
  void load();
  timer=setInterval(()=>void load(),refreshMs);
  return()=>{alive=false;if(timer)clearInterval(timer);};
 },[enabled]);
 const drawings=useMemo(()=>enabled?taproDrawings(orders,asOf,seconds,max):[],[enabled,orders,asOf,seconds,max]);
 return {orders,drawings,error,loading,lastSync};
}
