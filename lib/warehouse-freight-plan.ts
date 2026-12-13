import { freightAccounts, type FreightLine } from "./warehouse-freight";

export const dray = "107.2.1.1", truck = "107.2.1.2", pickup = "107.2.2.1";
export type FreightTrip={day:string;trailer:string;driver:string;sequence:string;block?:number};
export type Charge = { code:string; row:number; ref:string; cents:number; point?:string; container?:string;
  orderMode?:"unload"|"direct_delivery";
  privateLoad?:{container:string;pallets:number;zip:string}; chargeRows?:number[];
  alternate?:string; trip?:FreightTrip; legacyTruck?:boolean; reportedPallets?:number; emptyStop?:boolean;
  mbl?:string; orderDay?:string; leg?:string; day?:string; issue?:string; invoiceId?:string; paidAt?:string; rejected?:boolean; method?:string };
export type Order = {id:number; container:string; mbl:string|null; day:string|null; mode?:string};
export type Appointment = {id:string; ref:string; method:string; point:string|null; enabled:boolean; completed:boolean; rejected:boolean;
  tripId?:string|null; stop?:number|null; zip?:string; noLoad?:boolean; shipped?:boolean; conflict?:boolean; headerPallets?:number|null;
  day?:string|null; trailer?:string|null; driver?:string|null; cancelled?:boolean;
  lines:{id:number|null; container:string|null; pallets:number|null; mode?:string; pickup?:string|null}[]};
type Payment = {row:number; invoiceId:string; paidAt:string; cents:number};
type Detail = FreightLine & {row:number; invoiceId?:string; paidAt?:string; payments?:Payment[]};
export type Held = {ref:string; cents:number; reason:string; row:number; point?:string; container?:string; invoiceId?:string; paidAt?:string};
export type Allocation = {totalCents:number; byOrder:Record<string,Detail[]>; pending:Held[];periodOnly?:Held[]};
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

export function matchesPoint(a:Appointment,point?:string) {
  return Boolean(point && (a.point===point || (a.method==="私仓" && /^[A-Z]{2} \d{5}$/.test(point) && a.zip===point)));
}
export function resolveFreightStop(c:Charge,appointments:Appointment[]):{reason:string}|{appointment:Appointment;weights:Weight[]} {
  const matches=appointments.filter(a=>a.ref===c.ref&&a.method===(c.method??freightAccounts[c.code])&&matchesPoint(a,c.point));
  const detailed=matches.filter(a=>a.lines.length>0),enabled=detailed.filter(a=>a.enabled);
  const candidates=enabled.length?enabled:detailed;
  if(candidates.length!==1)return {reason:!matches.length?"预约号、派送方式或目的仓未匹配":candidates.length?"多个预约有排车明细，无法唯一确定收费趟次":"预约没有分柜排车明细"};
  return appointmentWeights(candidates[0]);
}

export function appointmentWeights(appointment:Appointment):{reason:string}|{appointment:Appointment;weights:Weight[]} {
  const weights=new Map<number,Weight>();
  if(appointment.conflict)return {reason:"同一预约对应多个源车次或出库状态冲突"};
  if(!appointment.lines.length)return {reason:"预约没有分柜排车明细"};
  for(const l of appointment.lines){
    if(!l.id||!l.container||!Number.isSafeInteger(l.pallets)||l.pallets!<=0)return {reason:"预约分柜明细缺少有效订单或正数排车板数"};
    const w=weights.get(l.id)??{id:l.id,container:l.container,pallets:0};
    w.pallets+=l.pallets!;weights.set(w.id,w);
  }
  return {appointment,weights:[...weights.values()]};
}

function pickupPayments(rows:Charge[]):Payment[]|string {
  const invoices=new Set<string>(),payments:Payment[]=[];
  for(const r of rows){
    if(r.issue||!r.ref||!r.point||r.point!==rows[0].point||r.method!==rows[0].method)
      return "同一自提预约的明细不完整或目的仓、派送方式不一致";
    const invoiceId=r.invoiceId?.trim(),paidAt=r.paidAt?.trim();
    if(!invoiceId||!paidAt||!Number.isFinite(Date.parse(paidAt.replace(/\[[^\]]+\]$/,"")))||r.cents<=0)
      return "同一自提预约有多笔费用，缺少独立的发票号、付款日期或正数金额";
    if(invoices.has(invoiceId.toUpperCase()))return "同一自提预约内发票号重复，不能重复分摊";
    invoices.add(invoiceId.toUpperCase());payments.push({row:r.row,invoiceId,paidAt,cents:r.cents});
  }
  return payments;
}

export function buildFreightPlan(charges:Charge[], totals:Record<string,number>, orders:Order[], appointments:Appointment[],
  options:{combinePaidPickupInvoices?:boolean}={}):FreightPlan {
  const plan:FreightPlan=Object.fromEntries(Object.entries(totals).map(([code,totalCents])=>[code,{totalCents,byOrder:{},pending:[]}]));
  const key=(c:Charge)=>JSON.stringify([c.code,c.leg,c.container??c.ref]);
  const byKey=new Map<string,Charge[]>();
  for(const c of charges){const k=key(c),rows=byKey.get(k)??[];rows.push(c);byKey.set(k,rows);}
  for(const c of charges){
    const group=plan[c.code];
    if(!group)throw new Error("运费明细缺少对应科目："+c.code);
    const base={row:c.row,ref:c.ref,point:c.point,invoiceId:c.invoiceId,paidAt:c.paidAt};
    const hold=(reason:string)=>group.pending.push({...base,cents:c.cents,container:c.container,reason});
    if(c.issue){hold(c.issue);continue;}
    const rows=byKey.get(key(c))!;
    let payments:Payment[]|undefined;
    if(rows.length>1){
      if(c.code!==pickup||!options.combinePaidPickupInvoices){hold("财务清单内重复，需区分收费趟次");continue;}
      const result=pickupPayments(rows);
      if(typeof result==="string"){hold(result);continue;}
      payments=result;
    }
    if(c.code===dray){
      let matches=orders.filter(o=>o.container===c.container);
      if(matches.length>1){
        // A missing MBL is not a wildcard: require both the operation and order date.
        matches=matches.filter(o=>c.mbl?o.mbl===c.mbl&&(!c.orderDay||o.day===c.orderDay):
          c.orderMode&&c.orderDay&&o.mode===c.orderMode&&o.day===c.orderDay);
      }
      if(matches.length!==1){hold("柜号未匹配到唯一有效源订单");continue;}
      if(c.orderMode&&matches[0].mode&&c.orderMode!==matches[0].mode){hold("操作方式与源订单不一致");continue;}
      if(matches[0].mode==="direct_delivery"){hold("直送柜的提还柜费已包含在直送公式中，需核对原收费");continue;}
      (group.byOrder[matches[0].id]??=[]).push({...base,container:matches[0].container,cents:c.cents,basis:`财务${c.leg}清单第 ${c.row} 行`});
      continue;
    }
    const stop=resolveFreightStop(c,appointments);
    if("reason" in stop){hold(stop.reason);continue;}
    // Hold unresolved invoices individually above; split a verified appointment only once.
    if(payments&&c!==rows[0])continue;
    const {appointment:a,weights}=stop,total=weights.reduce((s,w)=>s+w.pallets,0);
    const cents=payments?payments.reduce((s,p)=>s+p.cents,0):c.cents;
    const evidence=payments?payments.map(p=>`财务第 ${p.row} 行 发票 ${p.invoiceId} $${(p.cents/100).toFixed(2)}`).join(" + "):`财务第 ${c.chargeRows?.join("、")??c.row} 行`;
    const source=payments?{...base,invoiceId:payments.map(p=>p.invoiceId).join(" / "),paidAt:payments.map(p=>p.paidAt).join(" / "),payments}:base;
    const rejected=a.rejected||rows.some(r=>r.rejected);
    for(const w of allocateFreightCents(cents,weights))
      (group.byOrder[w.id]??=[]).push({...source,container:w.container,cents:w.cents,
        basis:`排车板数 ${w.pallets}/${total} · ${a.completed?"已送达":"财务已列费，未确认送达"}${!a.enabled?" · 预约已停用":""}${rejected?(payments?" · 预约标记拒收":" · 拒收收费"):""} · ${evidence}`});
  }
  for(const [code,g] of Object.entries(plan)){
    const sum=[...Object.values(g.byOrder).flat(),...g.pending].reduce((s,l)=>s+l.cents,0);
    if(sum!==g.totalCents)throw new Error(`${freightAccounts[code]}明细与周期科目相差 ${((sum-g.totalCents)/100).toFixed(2)} USD，未入账`);
  }
  return plan;
}
