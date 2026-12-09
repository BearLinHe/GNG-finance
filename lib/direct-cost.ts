import {salesMode, type CheckedSale, type SalesTab, type SourceContainerMatch} from "./domestic-profit";

export type DirectCost = {orderId:number; container:string; destination:string; cents:number; file:string; sheet:string; row:number; invoice:string; beforeUnload?:boolean};
export type NonContainerCost = Pick<DirectCost,"container"|"invoice"|"cents">;

export function directCostSheet(file:string,sheet:string){
  if(salesMode(sheet)!=="direct_delivery"||/SAV/i.test(sheet))return false;
  const year=/(20\d{2})/.exec(file)?.[1], month=/^(\d{1,2})(?:月|[.\/])/.exec(sheet.trim())?.[1];
  return !year||Number(year)>2026||(Number(year)===2026&&(!month||Number(month)>=8));
}
export function checkDirectCosts(tab:SalesTab,sources:SourceContainerMatch[],saved:DirectCost[],excluded:NonContainerCost[]=[]):CheckedSale[] {
  if(!directCostSheet(tab.file,tab.sheet))throw new Error("请选择 2026 年 8 月起的 OAK 直送工作表");
  const seen=new Map<string,number>(), matches=new Map<string,SourceContainerMatch[]>(),existing=new Map(saved.map(e=>[e.orderId,e]));
  for(const r of tab.rows)seen.set(r.container,(seen.get(r.container)??0)+1);
  for(const s of sources)if(s.mode==="direct_delivery")matches.set(s.container,[...(matches.get(s.container)??[]),s]);
  return tab.rows.map(r=>{
    const review=(reason:string):CheckedSale=>({...r,status:"review",reason});
    if(r.department!=="OAK"||!r.container)return review("缺少 OAK 归属或柜号");
    if(seen.get(r.container)!==1)return review("工作表内柜号重复，不重复计费");
    const skip=excluded.find(e=>e.container===r.container&&e.invoice===r.invoice);
    if(skip)return skip.cents===r.cents?{...r,status:"excluded",reason:"已核对：非海柜费用，不计入单柜"}:review("非海柜费用原行金额已变更，请核对");
    if(r.cents===null||r.cents<=0)return review("本柜未填正数基础价，不按仓点补价");
    const priorUnload=saved.find(e=>e.beforeUnload&&e.container===r.container&&e.invoice===r.invoice&&e.sheet===tab.sheet&&e.file===tab.file);
    if(priorUnload)return priorUnload.cents===r.cents&&sources.some(s=>s.orderId===priorUnload.orderId&&s.container===r.container)?
      {...r,orderId:priorUnload.orderId,status:"existing",reason:"拒收改拆前直送成本已登记"}:review("拒收改拆的已登记记录与本行不符");
    const group=matches.get(r.container)??[];
    if(group.length!==1)return review(group.length?"有多笔同号直送订单":"OAK 没有匹配的直送柜");
    const orderId=group[0].orderId,prior=existing.get(orderId);
    if(prior&&(prior.cents!==r.cents||prior.container!==r.container))return review("与已登记直送基础价冲突，未覆盖");
    return {...r,orderId,status:prior?"existing":"ready",reason:prior?"已登记，不重复计入":"按 OAK 直送柜号匹配"};
  });
}
