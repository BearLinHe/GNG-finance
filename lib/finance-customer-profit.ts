import { AssistantInputError, dateRange } from './finance-assistant';
import { priceContainerRows } from './container-profit-rows';
import { searchSourceContainerProfitRows } from './source-db';
import { listExpenseStandards } from './system-db';

export const containerDateFields = ['pickupDate','unloadDate','orderDate','etaDate','returnDeadline'] as const;
type ProfitRow = { sourceOrderId:number; customerName:string|null; netProfit:number|null };

export function summarizeCustomerProfits(rows:ProfitRow[]) {
  const groups = new Map<string,{customer:string; confirmed:number; pending:number; cents:number}>();
  let pending = 0, unnamed = 0;
  for (const row of rows) {
    if (row.netProfit === null) pending++;
    const customer = row.customerName?.trim();
    if (!customer) { unnamed++; continue; }
    const group = groups.get(customer) ?? {customer, confirmed:0, pending:0, cents:0};
    if (row.netProfit === null) group.pending++;
    else { group.confirmed++; group.cents += Math.round(row.netProfit * 100); }
    groups.set(customer,group);
  }
  const ranked = [...groups.values()].filter(c=>c.confirmed).sort((a,b)=>b.cents-a.cents||a.customer.localeCompare(b.customer));
  const at = (value:number|undefined) => ranked.filter(c=>c.cents===value).map(({cents,...c})=>({...c,confirmedNetUSD:cents/100}));
  return {containers:rows.length, confirmedContainers:rows.length-pending, pendingContainers:pending,
    unnamedContainers:unnamed, customers:groups.size, rankedCustomers:ranked.length,
    highest:at(ranked[0]?.cents), lowest:at(ranked.at(-1)?.cents)};
}

type SourcePageRow = {sourceOrderId:number; totalCount:number};
export async function readProfitRange<T extends SourcePageRow>(
  readPage:(page:number,pageSize:number)=>Promise<T[]>,
  price:(batch:T[])=>Promise<ProfitRow[]>
) {
  const rows:ProfitRow[] = [], seen = new Set<number>();
  const pageSize = 300;
  let expected:number|undefined;
  for(let page=1;;page++) {
    const batch=await readPage(page,pageSize);
    expected ??= batch[0]?.totalCount ?? 0;
    if (expected>1500) throw new AssistantInputError('符合筛选的柜数超过 1500，请缩小期间；未计算部分排名');
    if (batch.length!==Math.min(pageSize,expected-rows.length) || batch.some(r=>r.totalCount!==expected))
      throw new AssistantInputError('账目数量在读取中发生变化，请重新查询');
    for(const row of batch){
      if(seen.has(row.sourceOrderId)) throw new AssistantInputError('读取中出现重复订单，请重新查询');
      seen.add(row.sourceOrderId);
    }
    if (batch.length) {
      const priced = await price(batch);
      if (priced.length!==batch.length) throw new AssistantInputError('部分柜未完成核算查询，请重试');
      for (const {sourceOrderId,customerName,netProfit} of priced) rows.push({sourceOrderId,customerName,netProfit});
    }
    if(rows.length===expected) return rows;
  }
}

export async function customerProfitRanking(args:Record<string,unknown>) {
  const {dateFrom,dateTo} = dateRange(args);
  if (Date.parse(dateTo)-Date.parse(dateFrom)>92*86400000) throw new AssistantInputError('一次最多分析 93 天，请缩小日期范围');
  const {operationMode,dateField} = args;
  if ((operationMode!=='unload' && operationMode!=='direct_delivery') ||
      !containerDateFields.some(f=>f===dateField)) throw new AssistantInputError('请明确业务和日期类型');
  const filter = (v:unknown) => {
    if (v===null || v===undefined) return '';
    if (typeof v!=='string'||v.length>120) throw new AssistantInputError('筛选内容无效');
    return v.trim();
  };
  const scope = {dateFrom,dateTo,dateField:String(dateField),operationMode,search:filter(args.search),customerName:filter(args.customerName)};
  const standards = await listExpenseStandards();
  const rows = await readProfitRange((page,pageSize)=>searchSourceContainerProfitRows({...scope,page,pageSize}), batch=>priceContainerRows(batch,standards));
  return {scope,...summarizeCustomerProfits(rows)};
}
