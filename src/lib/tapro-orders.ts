import type {PineDrawing} from '../components/replay-chart';

// TAPro Signal stores its order log in this public Google Sheet. The app reads
// the same TAProSignalLog gid as the TAPro Android/PWA app; there is no inbound
// order webhook in TAPro. Google's gviz CSV endpoint allows browser CORS.
export const taproSheetId='1jG-yyEs6PrRH1TK8VjQ4setEscwXC0cwAUCVghh3DZk';
export const taproLogGid='42397460';
export const taproEndpoint=`https://docs.google.com/spreadsheets/d/${taproSheetId}/gviz/tq?tqx=out:csv&gid=${taproLogGid}`+
 '&tq=select%20A,B,C,D,E,F,H,I,J,AI,AJ,AK,AL,AM,AN,AZ,BA,BC,R,N,BD%20order%20by%20C%20desc%20limit%2020';

export type TaproOrder={
 runId:string;
 username:string;
 model:string;
 symbol:string;
 createdAt:number;
 entry:number|null;
 sl:number|null;
 tp:number|null;
 entryStatus:string;
 exitStatus:string;
 outcome:string;
 realizedR:number|null;
 entryTriggeredAt:number|null;
 exitTriggeredAt:number|null;
 pendingExpiresAt:number|null;
 orderType:string;
 plannedRR:number|null;
 netRR:number|null;
 side:'BUY'|'SELL'|'';
};
export type TaproActiveOrder=TaproOrder&{state:'WAIT'|'LIVE'};
export type TaproDrawingOrder=TaproActiveOrder&{side:'BUY'|'SELL'};

function csvRows(text:string):string[][]{
 const rows:string[][]=[];let row:string[]=[],value='',quoted=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='"'){
   if(quoted&&text[i+1]==='"'){value+='"';i++;}
   else quoted=!quoted;
  }else if(c===','&&!quoted){row.push(value);value='';}
  else if((c==='\n'||c==='\r')&&!quoted){
   if(c==='\r'&&text[i+1]==='\n')i++;
   row.push(value);
   if(row.some(cell=>cell.trim()))rows.push(row);
   row=[];value='';
  }else value+=c;
 }
 if(value||row.length){row.push(value);if(row.some(cell=>cell.trim()))rows.push(row);}
 return rows;
}

export function parseTaproCsv(text:string):TaproOrder[]{
 const rows=csvRows(text);
 const headers=(rows.shift()??[]).map(value=>value.replace(/^\uFEFF/,'').trim());
 if(!headers.includes('Run ID')||!headers.includes('CreatedAt'))throw Error('โครงสร้าง TAProSignalLog ไม่ตรง');
 return rows.map(row=>{
  const value=(name:string)=>row[headers.indexOf(name)]?.trim()??'';
  const numeric=(name:string)=>{const raw=value(name).replaceAll(',','');return raw===''||!Number.isFinite(Number(raw))?null:Number(raw);};
  const entry=numeric('Entry'),sl=numeric('SL'),tp=numeric('TP1');
  return {
   runId:value('Run ID'),username:value('Username'),model:value('Model'),symbol:value('Symbol'),
   createdAt:parseTaproTime(value('CreatedAt'))??0,
   entry,sl,tp,
   entryStatus:value('Entry Status'),exitStatus:value('Exit Status'),outcome:value('Outcome'),
   realizedR:numeric('Realized R'),
   entryTriggeredAt:parseTaproTime(value('Entry TriggeredAt')),
   exitTriggeredAt:parseTaproTime(value('Exit TriggeredAt')),
   pendingExpiresAt:parseTaproTime(value('Pending ExpiresAt')),
   orderType:value('Order Type'),plannedRR:numeric('Planned RR'),netRR:numeric('Net Planned RR'),
   side:entry!==null&&tp!==null?(tp>entry?'BUY':tp<entry?'SELL':''):entry!==null&&sl!==null?(sl<entry?'BUY':sl>entry?'SELL':''):'',
  };
 });
}

/** TAPro's sheet timestamps are Bangkok wall-clock values without an offset. */
export function parseTaproTime(value:string):number|null{
 const match=/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value.trim());
 if(!match)return null;
 return Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3]),Number(match[4]),Number(match[5]),Number(match[6]??0))/1000-7*3600;
}

function stateAt(order:TaproOrder,asOf:number):'WAIT'|'LIVE'|null{
 if(!order.createdAt||order.createdAt>asOf)return null;
 const closed=order.exitStatus==='TP1'||order.exitStatus==='SL'||order.outcome==='WIN'||order.outcome==='LOSS';
 if(closed&&order.exitTriggeredAt!==null&&order.exitTriggeredAt<=asOf)return null;
 const dead=['NO_TRADE','CANCELLED','NOT_FILLED_MISSED'].includes(order.outcome)||
  ['EXPIRED','CANCELLED'].includes(order.exitStatus);
 if(dead)return null;
 const triggered=order.entryStatus==='Triggered'||order.entryTriggeredAt!==null;
 if(triggered&&(order.entryTriggeredAt===null||order.entryTriggeredAt<=asOf))return 'LIVE';
 if(order.entryTriggeredAt!==null&&order.entryTriggeredAt>asOf)return 'WAIT';
 if(order.pendingExpiresAt!==null&&order.pendingExpiresAt<=asOf)return null;
 if(order.entryStatus==='Active'||order.entryStatus==='Not Filled'||order.entryStatus==='Waiting'||
  order.outcome==='OPEN'||order.entryStatus==='')return 'WAIT';
 return null;
}

export function activeTaproOrders(orders:TaproOrder[],asOf:number,max=8):TaproActiveOrder[]{
 return orders
  .map(order=>({order,state:stateAt(order,asOf)}))
  .filter((row):row is {order:TaproOrder;state:'WAIT'|'LIVE'}=>Boolean(row.state))
  .filter(row=>row.order.symbol.replaceAll(' ','').toUpperCase().includes('XAU'))
  .sort((a,b)=>b.order.createdAt-a.order.createdAt)
  .slice(0,max)
  .map(row=>({...row.order,state:row.state}));
}

function price(value:number|null):string{return value===null||!Number.isFinite(value)?'—':value.toFixed(2);}
function modelName(order:TaproOrder):string{
 const raw=(order.model||order.username||'TAPro').split('/').at(-1)??'TAPro';
 return raw.length>24?raw.slice(0,23)+'…':raw;
}

export function taproDrawings(orders:TaproOrder[],asOf:number,seconds:number,max=8):PineDrawing[]{
 if(!asOf||!seconds)return [];
 const drawings:PineDrawing[]=[];
 for(const order of activeTaproOrders(orders,asOf,max)){
  if(order.entry===null||order.sl===null||order.tp===null)continue;
  if(![order.entry,order.sl,order.tp].every(Number.isFinite))continue;
  const top=Math.max(order.entry,order.sl,order.tp);
  const bottom=Math.min(order.entry,order.sl,order.tp);
  if(top<=bottom)continue;
  const color=order.state==='WAIT'?'#eab308':order.side==='BUY'?'#22c55e':'#ef4444';
  const rr=order.netRR??order.plannedRR;
  const lines=[
   `${order.state} ${order.side||'—'} · ${modelName(order)}`,
   `Entry ${price(order.entry)} · SL ${price(order.sl)} · TP ${price(order.tp)}`,
   `RR ${rr===null?'—':rr.toFixed(2)}${order.orderType?' · '+order.orderType.toUpperCase():''}`,
  ];
  const left=order.createdAt*1000;
  const right=Math.max(asOf,order.createdAt+seconds)*1000;
  drawings.push({
   id:'webhook-'+order.runId,kind:'box',indicatorId:'webhook-tapro',indicatorName:'Webhook',builtinId:'webhook',
   overlay:true,xloc:'bar_time',left,right,top,bottom,text:lines.join('\n'),
   bgcolor:color+'14',border_color:color+'CC',border_width:2,
   border_style:order.state==='WAIT'?'style_dashed':'style_solid',
   text_color:'#e5e7eb',text_size:'tiny',text_halign:'right',text_valign:'top',
  });
  drawings.push({
   id:'webhook-entry-'+order.runId,kind:'line',indicatorId:'webhook-tapro',indicatorName:'Webhook',builtinId:'webhook',
   overlay:true,xloc:'bar_time',x1:left,x2:right,y1:order.entry,y2:order.entry,
   color,width:2,style:'style_dashed',
  });
 }
 return drawings;
}
