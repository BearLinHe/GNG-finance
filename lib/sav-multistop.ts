import {allocateFreightCents,buildFreightPlan,resolveFreightStop,truck,type Allocation,type Appointment,type Order} from "./warehouse-freight-plan";
import type {SavCharge} from "./sav-warehouse-book";

const normal=(v:string)=>v.normalize("NFKC").trim().toUpperCase();
const hasTripField=(v:string)=>Boolean(v&&!/^(?:-|—|无|未知|N\/A)$/i.test(v));
const money=(c:number)=>"$"+(c/100).toFixed(2);

function allocateTrip(stops:SavCharge[],appointments:Appointment[],counts:Map<string,number>,group:Allocation){
  const trip=stops[0].trip!,total=stops.reduce((s,c)=>s+c.cents,0);
  const label=[trip.day,trip.trailer&&"车 "+trip.trailer,trip.driver].filter(Boolean).join(" · ");
  group.totalCents+=total;
  function hold(reason:string){
    for(const c of stops)group.pending.push({row:c.row,ref:c.ref,point:c.point,cents:c.cents,reason:"多卸整车待核 · "+label+" · "+reason});
  }
  if(![trip.day,trip.trailer,trip.driver].every(hasTripField))return hold("缺送货日期、车号或司机");
  const seq=stops.map(c=>c.trip!.sequence.match(/^([1-9]\d*)\/([1-9]\d*)$/));
  if(seq.some(v=>!v||Number(v[2])!==stops.length||Number(v[1])>stops.length)||new Set(seq.map(v=>v?.[1])).size!==stops.length){
    return hold("卸货顺序不完整或有重复："+stops.map(c=>c.trip!.sequence||"未填写").join("、"));
  }
  const loads=new Map<number,{id:number;container:string;pallets:number;stops:SavCharge[]}>();
  for(const c of stops){
    if(c.issue||counts.get(c.ref)!==1)return hold("财务第 "+c.row+" 行："+(c.issue||"预约重复，无法区分收费趟次"));
    const stop=resolveFreightStop(c,appointments);
    if("reason" in stop)return hold("财务第 "+c.row+" 行 "+c.ref+"："+stop.reason);
    for(const w of stop.weights){
      const load=loads.get(w.id)??{...w,pallets:0,stops:[]};
      load.pallets+=w.pallets;load.stops.push(c);loads.set(w.id,load);
    }
  }
  const weights=[...loads.values()],pallets=weights.reduce((s,w)=>s+w.pallets,0);
  const basis=label+" · "+stops.length+" 卸整趟 "+money(total)+" · 财务行 "+stops.map(c=>c.row).join("、");
  for(const w of allocateFreightCents(total,weights)){
    const own=loads.get(w.id)!.stops;
    (group.byOrder[w.id]??=[]).push({row:own[0].row,ref:own.map(c=>c.ref).join("、"),point:[...new Set(own.map(c=>c.point))].join("、"),
      container:w.container,cents:w.cents,basis:basis+" · 本柜排车板数 "+w.pallets+"/"+pallets});
  }
}

export function buildSavFreightPlan(charges:SavCharge[],totals:Record<string,number>,orders:Order[],appointments:Appointment[]){
  const trips=new Map<string,SavCharge[]>(),counts=new Map<string,number>();
  for(const c of charges.filter(c=>c.code===truck)){
    counts.set(c.ref,(counts.get(c.ref)??0)+1);
    if(!c.trip)continue;
    const key=JSON.stringify([c.trip.day,normal(c.trip.trailer),normal(c.trip.driver),c.trip.block]);
    const stops=trips.get(key)??[];stops.push(c);trips.set(key,stops);
  }
  const grouped=new Set<SavCharge>(),pool:Allocation={totalCents:0,byOrder:{},pending:[]};
  for(const stops of trips.values()){
    if(stops.every(c=>["","-","1/1"].includes(c.trip!.sequence)))continue;
    for(const c of stops)grouped.add(c);
    allocateTrip(stops,appointments,counts,pool);
  }
  if(!grouped.size)return buildFreightPlan(charges,totals,orders,appointments);
  const singles=charges.filter(c=>!grouped.has(c)).map(c=>c.code===truck&&counts.get(c.ref)!==1?
    {...c,issue:c.issue||"财务清单内重复，需区分收费趟次"}:c);
  const plan=buildFreightPlan(singles,{...totals,[truck]:totals[truck]-pool.totalCents},orders,appointments);
  const g=plan[truck];g.totalCents+=pool.totalCents;g.pending.push(...pool.pending);
  for(const [id,lines] of Object.entries(pool.byOrder))(g.byOrder[id]??=[]).push(...lines);
  if([...Object.values(g.byOrder).flat(),...g.pending].reduce((s,l)=>s+l.cents,0)!==totals[truck])throw new Error("SAV 整车分摊与送仓科目不符");
  return plan;
}
