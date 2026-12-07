import { AssistantInputError, dateRange } from './finance-assistant';
import { priceContainerRows } from './container-profit-rows';
import { domesticLedgerScope } from './domestic-profit-db';
import { searchSourceContainerProfitRows } from './source-db';
import { listExpenseStandards, type ExpenseStandard } from './system-db';
import { registeredWarehousePeriods } from './warehouse-accounts';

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
  let rank = 0;
  const leaderboard = ranked.map(({cents,...c},i)=>{
    if (!i || cents!==ranked[i-1].cents) rank=i+1;
    return {...c,rank,confirmedNetUSD:cents/100};
  });
  const pendingOnly = [...groups.values()].filter(c=>!c.confirmed).map(({customer,pending})=>({customer,pending})).sort((a,b)=>a.customer.localeCompare(b.customer));
  const at = (value:number|undefined) => leaderboard.filter(c=>c.rank===value);
  return {containers:rows.length, confirmedContainers:rows.length-pending, pendingContainers:pending,
    unnamedContainers:unnamed, customers:groups.size, rankedCustomers:ranked.length,
    highest:at(1), lowest:at(leaderboard.at(-1)?.rank), leaderboard, pendingOnly};
}

type PeriodStandard = Pick<ExpenseStandard,'category'|'standard_kind'|'account_code'|'period_start'|'period_end'>;
export function latestCustomerProfitPeriod(standards:PeriodStandard[]) {
  const [period]=registeredWarehousePeriods(standards.flatMap(s=>
    s.category==='warehouse' && s.standard_kind==='monthly' && s.account_code && s.period_start && s.period_end
      ? [{start:s.period_start,end:s.period_end}] : []));
  if(!period) throw new AssistantInputError('目前没有已登记的仓库核算周期，请指定起止日期。');
  return {dateFrom:period.start,dateTo:period.end};
}

type SourcePageRow = {sourceOrderId:number; totalCount:number};
export async function readProfitRange<T extends SourcePageRow, R extends ProfitRow>(
  readPage:(page:number,pageSize:number)=>Promise<T[]>,
  price:(batch:T[])=>Promise<R[]>
) {
  const rows:R[] = [], seen = new Set<number>();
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
      rows.push(...priced);
    }
    if(rows.length===expected) return rows;
  }
}

export async function customerProfitScope(args:Record<string,unknown>) {
  const explicit = args.dateFrom===null && args.dateTo===null ? null : dateRange(args);
  const {operationMode,dateField} = args;
  if ((operationMode!=='unload' && operationMode!=='direct_delivery') ||
      !containerDateFields.some(f=>f===dateField)) throw new AssistantInputError('请明确业务和日期类型');
  const filter = (v:unknown) => {
    if (v===null || v===undefined) return '';
    if (typeof v!=='string'||v.length>120) throw new AssistantInputError('筛选内容无效');
    return v.trim();
  };
  const search=filter(args.search),customerName=filter(args.customerName);
  const checkRange=(range:{dateFrom:string;dateTo:string})=>{
    if (Date.parse(range.dateTo)-Date.parse(range.dateFrom)>92*86400000) throw new AssistantInputError('一次最多分析 93 天，请缩小日期范围');
    return range;
  };
  if(explicit)checkRange(explicit);
  const [standards,domestic] = await Promise.all([listExpenseStandards(),domesticLedgerScope()]);
  const scope = {...(explicit??checkRange(latestCustomerProfitPeriod(standards))),dateField:String(dateField),operationMode,search,customerName};
  return {scope,standards,domesticOrderIds:domestic.orderIds};
}

export async function customerProfitRanking(args:Record<string,unknown>) {
  const {scope,standards,domesticOrderIds}=await customerProfitScope(args);
  const rows = await readProfitRange((page,pageSize)=>searchSourceContainerProfitRows({...scope,domesticOrderIds,page,pageSize}), async batch=>
    (await priceContainerRows(batch,standards)).map(({sourceOrderId,customerName,netProfit})=>({sourceOrderId,customerName,netProfit})));
  return {scope,...summarizeCustomerProfits(rows)};
}
