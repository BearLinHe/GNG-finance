import { dray, pickup, type Appointment, type FreightPlan, type Order } from "./warehouse-freight-plan";
import {buildTripFreightPlan} from "./warehouse-freight-trips";
import {prepareFreight} from "./warehouse-freight-rules";
import { savFreight, type SavWarehouseBook } from "./sav-warehouse-book";
import type { SavDirectTransfer } from "./sav-direct-price";

export type SavMember = { id: number; container: string; unload: string };
export type SavLedger = Pick<SavWarehouseBook,"start"|"end"|"cost"|"expense"|"shared"|"notes"> & {
  source: string; members: SavMember[]; freight: FreightPlan;
  directTransfers?: SavDirectTransfer[];
};
export function shareCents(amount:number,count:number,position:number) {
  if(count<1||position<0||position>=count)throw new Error("无有效拆柜分摊位置");
  const n=Math.abs(amount);
  return Math.sign(amount)*(Math.floor(n/count)+(position<n%count?1:0));
}
export function planSavLedger(book:SavWarehouseBook,source:string,members:SavMember[],orders:Order[],appointments:Appointment[],
  directPoints=new Map<number,(string|null)[]>()):SavLedger {
  if(!members.length||new Set(members.map(m=>m.id)).size!==members.length)throw new Error("周期内无拆柜或存在重复订单，不可分摊");
  const adjusted=prepareFreight(book.charges,book.totals,orders,appointments,directPoints);
  const notes=[...book.notes??[],...adjusted.notes];
  const valid=appointments.map(a=>({...a,lines:a.lines.map(l=>l.mode&&l.mode!=="unload"?{...l,id:null}:l)}));
  const suffixRows=adjusted.charges.filter(c=>{
    if(c.code!==dray||!c.invoiceId||!c.container||c.leg!=="提还柜")return false;
    const original=book.charges.find(r=>r.code===dray&&r.row===c.row);
    const same=book.charges.filter(r=>r.code===dray&&r.container===c.container&&r.leg===c.leg);
    return original?.container===c.container+"-2"&&same.length===1&&same[0].invoiceId&&same[0].invoiceId!==c.invoiceId&&
      same[0].cents===c.cents&&orders.filter(o=>o.container===c.container).length===1&&
      !orders.some(o=>o.container===c.container&&o.mode==="direct_delivery");
  });
  const totals={...adjusted.totals};
  for(const c of suffixRows)totals[dray]-=c.cents;
  const freight=buildTripFreightPlan(adjusted.charges.filter(c=>!suffixRows.includes(c)),totals,orders,valid);
  for(const c of suffixRows){
    const group=freight[dray];
    group.totalCents+=c.cents;
    (group.periodOnly??=[]).push({...c,reason:"同柜已有提还柜费，后缀行不重复分柜"});
    notes.push("提还柜第 "+c.row+" 行 "+c.container+"-2 原柜已计费，仅保留周期支出");
  }
  let cost=book.cost;
  for(const [code,g] of Object.entries(freight)){
    cost-=book.totals[code]-g.totalCents;
    // A missing source record is a period cost, not a zero charge. Never use this
    // fallback for conflicting destinations, ambiguous IDs or incomplete trips.
    if(code===pickup||code===dray)g.pending=g.pending.filter(d=>{
      const c=adjusted.charges.find(x=>x.code===code&&x.row===d.row&&x.ref===d.ref);
      if(!c||c.issue)return true;
      const matched=appointments.filter(a=>a.ref===c.ref||a.ref===c.alternate);
      const absent=code===pickup
        ? c.invoiceId && c.paidAt && Number.isFinite(Date.parse(c.paidAt.replace(/\[.*\]$/,""))) && c.cents>0 && (
          d.reason==="预约号、派送方式或目的仓未匹配"&&!matched.length||
          d.reason==="预约没有分柜排车明细"&&matched.length===1&&matched[0].headerPallets===0&&!matched[0].conflict)
        : d.reason==="柜号未匹配到唯一有效源订单" && c.container && !orders.some(o=>o.container===c.container);
      if(!absent)return true;
      (g.periodOnly??=[]).push(d);
      notes.push((code===pickup?"自提":"提还柜")+"第 "+d.row+" 行 "+(d.container||d.ref)+" 源系统无对应分柜明细，$"+(d.cents/100).toFixed(2)+" 仅计周期支出，不分柜");
      return false;
    });
  }
  const allocated=Object.values(freight).reduce((s,g)=>s+g.totalCents,0)+book.shared.reduce((s,a)=>s+a.cents,0);
  if(allocated!==cost+book.expense)throw new Error("分配金额与总表不一致");
  return {start:book.start,end:book.end,cost,expense:book.expense,source,shared:book.shared,
    members:[...members].sort((a,b)=>a.id-b.id),freight,...(notes.length?{notes}:{}),
    ...(adjusted.directTransfers.length?{directTransfers:adjusted.directTransfers}:{})};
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
