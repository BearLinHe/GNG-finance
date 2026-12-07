export type SalesRow = {row:number; container:string; invoice:string; billCents:number|null; cents:number|null};
export type SalesTab = {file:string; sheet:string; rows:SalesRow[]};
export type SourceSale = {orderId:number; invoiceId:number; container:string; invoice:string; mode:string; billCents:number; voided:boolean};
export type DomesticEntry = SourceSale & {cents:number; file:string; sheet:string; row:number};
export type CheckedSale = SalesRow & {status:"ready"|"existing"|"review"; reason:string; invoiceId?:number; orderId?:number};
export const salesMode=(sheet:string)=>sheet.includes("直送")?"direct_delivery":sheet.includes("拆柜")?"unload":null;
export const keyText=(v:string)=>v.trim().toUpperCase();
export function checkSales(tab:SalesTab, sources:SourceSale[], saved:DomesticEntry[]):CheckedSale[] {
  const key=(r:{container:string;invoice:string})=>JSON.stringify([r.container,r.invoice]);
  const counts=new Map<string,number>(),byKey=new Map<string,SourceSale[]>(),existing=new Map(saved.map(r=>[r.invoiceId,r]));
  for(const r of tab.rows)counts.set(key(r),(counts.get(key(r))??0)+1);
  for(const r of sources){const group=byKey.get(key(r))??[];group.push(r);byKey.set(key(r),group);}
  return tab.rows.map(r=>{
    const review=(reason:string):CheckedSale=>({...r,status:"review",reason});
    if(!r.container||!r.invoice)return review("缺少柜号或账单号");
    if(counts.get(key(r))!==1)return review("工作表内同柜同账单重复");
    if(r.cents===null||r.billCents===null)return review("金额缺失或公式没有数值结果");
    const matches=(byKey.get(key(r))??[]).filter(s=>!s.voided&&s.mode===salesMode(tab.sheet));
    if(matches.length!==1)return review(matches.length?"匹配到多张源账单":"无对应业务的有效源账单");
    const source=matches[0];
    if(source.billCents!==r.billCents)return review("与源账单金额不一致");
    const old=existing.get(source.invoiceId);
    if(old&&(old.cents!==r.cents||old.billCents!==r.billCents||key(old)!==key(r)||old.orderId!==source.orderId))return review("与已登记分成冲突，未覆盖");
    return {...r,invoiceId:source.invoiceId,orderId:source.orderId,status:old?"existing":"ready",reason:old?"已登记，不重复计入":r.cents<0?"负数冲减国内支出":"可计入"};
  });
}

export function parseSalesInput(v:SalesTab):SalesTab {
  if(!v||typeof v.file!=="string"||v.file.length>255||!v.file.trim()||typeof v.sheet!=="string"||v.sheet.length>80||
    !salesMode(v.sheet)||/SAV/i.test(v.sheet)||!Array.isArray(v.rows)||!v.rows.length||v.rows.length>10000)throw new Error("无效的 OAK 销售明细");
  const seen=new Set<number>();
  const money=(n:unknown)=>n===null||Number.isSafeInteger(n)&&Math.abs(n as number)<=99999999999;
  for(const r of v.rows){
    if(!r||!Number.isInteger(r.row)||r.row<1||seen.has(r.row)||typeof r.container!=="string"||r.container.length>100||
      typeof r.invoice!=="string"||r.invoice.length>100||!money(r.cents)||!money(r.billCents))throw new Error("无效的行号、柜号或金额");
    seen.add(r.row);
  }
  return {...v,rows:v.rows.map(r=>({...r,container:keyText(r.container),invoice:keyText(r.invoice)}))};
}
