import { freightAccounts, type FreightLine } from "./warehouse-freight";

export const dray = "107.2.1.1", truck = "107.2.1.2", pickup = "107.2.2.1";
export type Charge = { code:string; row:number; ref:string; cents:number; point?:string; container?:string;
  mbl?:string; orderDay?:string; leg?:string; day?:string; issue?:string; invoiceId?:string; paidAt?:string; rejected?:boolean; method?:string };
export type Order = {id:number; container:string; mbl:string|null; day:string|null};
export type Appointment = {id:string; ref:string; method:string; point:string; enabled:boolean; completed:boolean; rejected:boolean;
  lines:{id:number|null; container:string|null; pallets:number|null}[]};
type Detail = FreightLine & {row:number; invoiceId?:string; paidAt?:string};
export type Held = {ref:string; cents:number; reason:string; row:number; point?:string; container?:string; invoiceId?:string; paidAt?:string};
export type Allocation = {totalCents:number; byOrder:Record<string,Detail[]>; pending:Held[]};
export type FreightPlan = Record<string,Allocation>;

// Largest remainder, with source order ID as a stable tie-breaker. Never lose a cent.
type Weight={id:number;container:string;pallets:number};
export function allocateFreightCents(cents:number, weights:Weight[]) {
  const total = weights.reduce((s,w)=>s+BigInt(w.pallets),BigInt(0));
  const shares = weights.map(w=>{
    const scaled=BigInt(Math.abs(cents))*BigInt(w.pallets);
    return {...w,cents:Number(scaled/total),remainder:scaled%total};
  }).sort((a,b)=>a.remainder===b.remainder?a.id-b.id:a.remainder>b.remainder?-1:1);
  const left=Math.abs(cents)-shares.reduce((s,w)=>s+w.cents,0);
  shares.forEach((s,i)=>{s.cents=(s.cents+(i<left?1:0))*Math.sign(cents);});
  return shares;
}

export function resolveFreightStop(c:Charge,appointments:Appointment[]):{reason:string}|{appointment:Appointment;weights:Weight[]} {
  const matches=appointments.filter(a=>a.ref===c.ref&&a.method===(c.method??freightAccounts[c.code])&&a.point===c.point);
  const detailed=matches.filter(a=>a.lines.length>0),enabled=detailed.filter(a=>a.enabled);
  const candidates=enabled.length?enabled:detailed;
  if(candidates.length!==1)return {reason:!matches.length?"预约号、派送方式或目的仓未匹配":candidates.length?"多个预约有排车明细，无法唯一确定收费趟次":"预约没有分柜排车明细"};
  const appointment=candidates[0], weights=new Map<number,Weight>();
  for(const l of appointment.lines){
    if(!l.id||!l.container||!Number.isSafeInteger(l.pallets)||l.pallets!<=0)return {reason:"预约分柜明细缺少有效订单或正数排车板数"};
    const w=weights.get(l.id)??{id:l.id,container:l.container,pallets:0};
    w.pallets+=l.pallets!;weights.set(w.id,w);
  }
  return {appointment,weights:[...weights.values()]};
}

export function buildFreightPlan(charges:Charge[], totals:Record<string,number>, orders:Order[], appointments:Appointment[]):FreightPlan {
  const plan:FreightPlan=Object.fromEntries(Object.entries(totals).map(([code,totalCents])=>[code,{totalCents,byOrder:{},pending:[]}]));
  const key=(c:Charge)=>JSON.stringify([c.code,c.leg,c.container??c.ref]);
  const counts=new Map<string,number>();
  for(const c of charges)counts.set(key(c),(counts.get(key(c))??0)+1);
  for(const c of charges){
    const group=plan[c.code];
    if(!group)throw new Error("运费明细缺少对应科目："+c.code);
    const base={row:c.row,ref:c.ref,point:c.point,invoiceId:c.invoiceId,paidAt:c.paidAt};
    const hold=(reason:string)=>group.pending.push({...base,cents:c.cents,container:c.container,reason});
    if(c.issue){hold(c.issue);continue;}
    if(counts.get(key(c))!==1){hold("财务清单内重复，需区分收费趟次");continue;}
    if(c.code===dray){
      let matches=orders.filter(o=>o.container===c.container);
      if(matches.length>1)matches=matches.filter(o=>c.mbl&&o.mbl===c.mbl&&(!c.orderDay||o.day===c.orderDay));
      if(matches.length!==1){hold("柜号未匹配到唯一有效源订单");continue;}
      (group.byOrder[matches[0].id]??=[]).push({...base,container:matches[0].container,cents:c.cents,basis:`财务${c.leg}清单第 ${c.row} 行`});
      continue;
    }
    const stop=resolveFreightStop(c,appointments);
    if("reason" in stop){hold(stop.reason);continue;}
    const {appointment:a,weights}=stop,total=weights.reduce((s,w)=>s+w.pallets,0);
    for(const w of allocateFreightCents(c.cents,weights))
      (group.byOrder[w.id]??=[]).push({...base,container:w.container,cents:w.cents,
        basis:`排车板数 ${w.pallets}/${total} · ${a.completed?"已送达":"财务已列费，未确认送达"}${!a.enabled?" · 预约已停用":""}${a.rejected||c.rejected?" · 拒收收费":""} · 财务第 ${c.row} 行`});
  }
  for(const [code,g] of Object.entries(plan)){
    const sum=[...Object.values(g.byOrder).flat(),...g.pending].reduce((s,l)=>s+l.cents,0);
    if(sum!==g.totalCents)throw new Error(`${freightAccounts[code]}明细与周期科目相差 ${((sum-g.totalCents)/100).toFixed(2)} USD，未入账`);
  }
  return plan;
}
