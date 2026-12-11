import { dray, type Appointment, type FreightPlan, type Order } from "./warehouse-freight-plan";
import {buildSavFreightPlan} from "./sav-multistop";
import { savFreight, type SavWarehouseBook } from "./sav-warehouse-book";

export type SavMember = { id: number; container: string; unload: string };
export type SavLedger = Pick<SavWarehouseBook,"start"|"end"|"cost"|"expense"|"shared"|"notes"> & {
  source: string; members: SavMember[]; freight: FreightPlan;
};
export function shareCents(amount:number,count:number,position:number) {
  if(count<1||position<0||position>=count)throw new Error("无有效拆柜分摊位置");
  const n=Math.abs(amount);
  return Math.sign(amount)*(Math.floor(n/count)+(position<n%count?1:0));
}
export function planSavLedger(book:SavWarehouseBook,source:string,members:SavMember[],orders:Order[],appointments:Appointment[]):SavLedger {
  if(!members.length||new Set(members.map(m=>m.id)).size!==members.length)throw new Error("周期内无拆柜或存在重复订单，不可分摊");
  const charges=book.charges.map(c=>{
    if(c.legacyTruck&&c.method==="卡派"){
      const methods=new Set(appointments.filter(a=>a.ref===c.ref&&a.point===c.point).map(a=>a.method));
      if(methods.size>1)return {...c,issue:c.issue??"同一预约号和目的地有多种派送方式"};
      if(methods.has("私仓"))return {...c,method:"私仓"};
    }
    if(c.code===dray||!c.alternate||c.alternate===c.ref)return c;
    const byRef=(ref:string)=>appointments.some(a=>a.ref===ref&&a.method===c.method&&a.point===c.point);
    if(!byRef(c.alternate))return c;
    if(byRef(c.ref))return {...c,issue:"Shipment ID 和 Shipment Ref ID 对应不同预约"};
    return {...c,ref:c.alternate};
  });
  const freight=buildSavFreightPlan(charges,book.totals,orders,appointments);
  const allocated=Object.values(freight).reduce((s,g)=>s+g.totalCents,0)+book.shared.reduce((s,a)=>s+a.cents,0);
  if(allocated!==book.cost+book.expense)throw new Error("分配金额与总表不一致");
  return {start:book.start,end:book.end,cost:book.cost,expense:book.expense,source,shared:book.shared,
    members:[...members].sort((a,b)=>a.id-b.id),freight,...(book.notes?{notes:book.notes}:{})};
}

export type SavBill = { id:number; invoice:string; cents:number|null; currency:string; status:string };
export function savExpenseLines(ledgers:SavLedger[],id:number) {
  return ledgers.flatMap(l=>{
    const i=l.members.findIndex(m=>m.id===id),period=l.start+" 至 "+l.end;
    const common=i<0?[]:l.shared.map(a=>({accountCode:a.code,label:a.label,basis:period+" · "+(a.sourceCode??a.code)+" · "+l.members.length+" 个拆柜均摊",cents:shareCents(a.cents,l.members.length,i)}));
    const direct=Object.entries(l.freight).flatMap(([code,g])=>(g.byOrder[id]||[]).map(d=>({
      accountCode:savFreight[code],label:code===dray?"提还柜":code==="107.2.1.2"?"送目标仓点":"Amazon 自提",
      basis:[period,d.ref,d.point,d.invoiceId,d.basis].filter(Boolean).join(" · "),cents:d.cents})));
    return [...direct,...common];
  });
}
