export type SalesFee = {kind:"delivery"|"redelivery"|"unloading";cents:number};
export type SalesRow = {department:"OAK"; row:number; container:string; invoice:string; billCents:number|null; cents:number|null; destination?:string; reportedFees?:SalesFee[]};
export type SalesTab = {file:string; sheet:string; rows:SalesRow[]};
export type SourceContainerMatch = {orderId:number; container:string; mode:string; bills:{invoice:string;billCents:number|null}[]};
export type DomesticEntry = {id:string; orderId:number; container:string; mode:string; invoice:string; billCents:number|null; cents:number; file:string; sheet:string; row:number};
export type CheckedSale = SalesRow & {status:"ready"|"existing"|"review"|"excluded"; reason:string; orderId?:number; mode?:string};
export type SaleSelection = {row:number; orderId:number};
export const salesMode=(sheet:string)=>sheet.includes("直送")?"direct_delivery":sheet.includes("拆柜")?"unload":null;
export const keyText=(v:string)=>v.trim().toUpperCase();
export function checkSales(tab:SalesTab, sources:SourceContainerMatch[], saved:DomesticEntry[]):CheckedSale[] {
  const input=new Map<string,Map<string,number>>(),byContainer=new Map<string,SourceContainerMatch[]>(),byOrder=new Map<number,DomesticEntry[]>();
  for(const r of tab.rows){
    const counts=input.get(r.container)??new Map<string,number>();
    counts.set(r.invoice,(counts.get(r.invoice)??0)+1);input.set(r.container,counts);
  }
  for(const s of sources){const group=byContainer.get(s.container)??[];group.push(s);byContainer.set(s.container,group);}
  for(const e of saved){const group=byOrder.get(e.orderId)??[];group.push(e);byOrder.set(e.orderId,group);}
  return tab.rows.map(r=>{
    const review=(reason:string):CheckedSale=>({...r,status:"review",reason});
    if(r.department!=="OAK"||!r.container)return review("缺少 OAK 归属或柜号");
    if(r.cents===null)return review("国内分成缺失或公式没有数值结果");
    const counts=input.get(r.container)!;
    if(counts.get(r.invoice)!==1||(counts.has("")&&counts.size>1))return review("同柜销售行无法区分，请核对重复行");
    const matches=byContainer.get(r.container)??[];
    if(matches.length!==1)return review(matches.length?"同一柜号对应多笔 OAK 订单":"OAK 未找到此柜号");
    const source=matches[0];
    const prior=byOrder.get(source.orderId)??[],old=prior.filter(e=>e.invoice===r.invoice);
    if(old.length>1||old.some(e=>e.cents!==r.cents||e.container!==r.container))return review("与已登记分成冲突，未覆盖");
    if(!old.length&&prior.some(e=>!counts.has(e.invoice)))return review("同柜已有其他销售记录，需排除重复计费");
    const bill=source.bills.find(b=>b.invoice===r.invoice);
    const note=source.bills.length===0?"暂无有效源账单":bill?(bill.billCents===r.billCents?"":"账单金额不同"):
      source.bills.some(b=>r.billCents!==null&&b.billCents===r.billCents)?"账单号不同":r.billCents===null?"无销售账单金额":"账单号和金额均未对应";
    const reason=["OAK 柜号匹配",note,source.mode!==salesMode(tab.sheet)?"业务类型与工作表不同":"",r.cents<0?"负数冲减":""].filter(Boolean).join(" · ");
    return {...r,mode:source.mode,orderId:source.orderId,status:old.length?"existing":"ready",reason:old.length?"已登记，不重复计入":reason};
  });
}

export function parseSalesInput(v:SalesTab):SalesTab {
  if(!v||typeof v.file!=="string"||v.file.length>255||!v.file.trim()||typeof v.sheet!=="string"||v.sheet.length>80||
    !salesMode(v.sheet)||/SAV/i.test(v.sheet)||!Array.isArray(v.rows)||!v.rows.length||v.rows.length>10000)throw new Error("无效的 OAK 销售明细");
  const seen=new Set<number>();
  const money=(n:unknown)=>n===null||Number.isSafeInteger(n)&&Math.abs(n as number)<=99999999999;
  for(const r of v.rows){
    if(!r||r.department!=="OAK"||!Number.isInteger(r.row)||r.row<1||seen.has(r.row)||typeof r.container!=="string"||r.container.length>100||
      typeof r.invoice!=="string"||r.invoice.length>100||(r.destination!==undefined&&(typeof r.destination!=="string"||r.destination.length>1000))||!money(r.cents)||!money(r.billCents))throw new Error("无效的行号、柜号或金额");
    seen.add(r.row);
    if(r.reportedFees!==undefined&&(!Array.isArray(r.reportedFees)||r.reportedFees.length>3||
      r.reportedFees.some(f=>!f||!["delivery","redelivery","unloading"].includes(f.kind)||f.cents<=0||!money(f.cents))))throw new Error("无效的费用明细");
  }
  return {...v,rows:v.rows.map(r=>({...r,container:keyText(r.container),invoice:keyText(r.invoice)}))};
}
