import { AssistantInputError } from './finance-assistant';
import { customerProfitScope, readProfitRange } from './finance-customer-profit';
import { priceContainerRows } from './container-profit-rows';
import { getOrderDispatchEvidence, searchSourceContainerProfitRows } from './source-db';
import { loadOrderFreight, withSystemClient } from './system-db';

function lookupText(value:unknown,max:number) {
  if(value==null)return '';
  if(typeof value!=='string'||value.length>max||/[\x00-\x1f%_]/.test(value))throw new AssistantInputError('查询标识无效');
  return value.trim();
}
export async function customerContainers(args:Record<string,unknown>) {
  const name=lookupText(args.customerName,120);
  if(!name)throw new AssistantInputError('请先确定要查询的客户，可从客户排行榜读取');
  const page=args.page??1;
  if(typeof page!=='number'||!Number.isSafeInteger(page)||page<1||page>100)throw new AssistantInputError('无效的页码');
  const {scope,standards,domesticOrderIds}=await customerProfitScope({...args,customerName:name});
  const rows=await readProfitRange((n,pageSize)=>searchSourceContainerProfitRows({...scope,domesticOrderIds,page:n,pageSize}),async batch=>
    (await priceContainerRows(batch,standards)).map(({sourceOrderId,containerNumber,customerName,incomeAmount,expenseAmount,netProfit})=>
      ({sourceOrderId,containerNumber,customerName,incomeAmount,expenseAmount,netProfit})));
  const names=[...new Set(rows.map(r=>r.customerName?.trim()).filter((n):n is string=>!!n))];
  const exact=names.find(n=>n.toLowerCase()===name.toLowerCase());
  if(!exact&&names.length>1)throw new AssistantInputError('匹配多个客户，请选择：'+names.slice(0,12).join('、'));
  const customer=exact??names[0]??name;
  const list=rows.filter(r=>r.customerName?.trim()===customer).sort((a,b)=>
    Number(a.netProfit===null)-Number(b.netProfit===null)||(a.netProfit??0)-(b.netProfit??0)||a.sourceOrderId-b.sourceOrderId);
  const size=40;
  return {scope:{...scope,customerName:customer},total:list.length,pending:list.filter(r=>r.netProfit===null).length,
    confirmedNetUSD:list.some(r=>r.netProfit!==null)?list.reduce((s,r)=>s+Math.round((r.netProfit??0)*100),0)/100:null,
    page,hasMore:page*size<list.length,containers:list.slice((page-1)*size,page*size)};
}

const truck='107.2.1.2', pickup='107.2.2.1';
type Charge={start:string;end:string;account:string;ref:string;point:string|null;
  shipmentUSD:number;containerUSD:number|null;unallocated:boolean;invoiceId:string|null;paidAt:string|null};
type FreightKey={ref:string|null;point?:string|null;account:string|null|undefined};
export function matchesFreightKey(charge:FreightKey,sources:FreightKey[]){
  return sources.some(s=>s.ref===charge.ref&&s.account===charge.account&&
    (!s.point||!charge.point||s.point.trim().toUpperCase()===charge.point.trim().toUpperCase()));
}
function readCharges(orderId:number,refs:string[],start:string,end:string) {
  if(!refs.length)return Promise.resolve([] as Charge[]);
  return withSystemClient(async client=>(await client.query<Charge>(`
    with lines as (
      select f.period_start,f.period_end,f.account_code,z.order_key,z.item
      from warehouse_freight_actuals f
      cross join lateral (
        select b.key order_key,i item from jsonb_each(f.by_order) b cross join lateral jsonb_array_elements(b.value) i
        union all select null,p from jsonb_array_elements(f.pending) p
      ) z
      where f.account_code in ('107.2.1.2','107.2.2.1') and f.period_start<=$4::date and f.period_end>=$3::date
        and exists (select 1 from expense_standards s where s.account_code=f.account_code and s.period_start=f.period_start
          and s.period_end=f.period_end and s.is_active and s.is_period_ledger and s.category='warehouse')
        and z.item->>'ref'=any($2::text[])
    ) select period_start::text start,period_end::text "end",account_code account,item->>'ref' ref,item->>'point' point,
      (sum((item->>'cents')::bigint)/100.0)::float8 "shipmentUSD",
      (sum((item->>'cents')::bigint) filter(where order_key=$1::text)/100.0)::float8 "containerUSD",
      bool_or(order_key is null) unallocated,max(item->>'invoiceId') "invoiceId",max(item->>'paidAt') "paidAt"
    from lines group by period_start,period_end,account_code,item->>'ref',item->>'point'
    order by period_start,ref,account_code`,[orderId,refs,start,end])).rows);
}

export async function containerFreightTrace(args:Record<string,unknown>) {
  const containerNumber=lookupText(args.containerNumber,80).toUpperCase();
  if(!containerNumber)throw new AssistantInputError('请先确定柜号，可先查该客户的单柜明细');
  const point=lookupText(args.point,80).toUpperCase(),ref=lookupText(args.ref,120);
  const {scope,standards,domesticOrderIds}=await customerProfitScope(args);
  const offers=await searchSourceContainerProfitRows({...scope,domesticOrderIds,exactContainer:containerNumber,pageSize:10});
  if(!offers.length)throw new AssistantInputError('当前客户和日期筛选内没有这个柜号，不会扩大范围查账');
  if(offers.length!==1)throw new AssistantInputError('该范围内柜号对应多个订单，请缩小日期或指定客户');
  const [row]=offers;
  const [dispatch,freight,[priced]]=await Promise.all([getOrderDispatchEvidence(row.sourceOrderId),
    loadOrderFreight(standards,[row.sourceOrderId]),priceContainerRows(offers,standards)]);
  const periodStandards=standards.filter(s=>s.category==='warehouse'&&(s.account_code===truck||s.account_code===pickup)&&s.freight_revision&&
    s.period_start&&s.period_end&&s.period_start<=scope.dateTo&&s.period_end>=scope.dateFrom);
  const isPoint=(p:string|null|undefined)=>!point||p?.trim().toUpperCase()===point;
  const appointments=dispatch.appointments.filter(a=>isPoint(a.point)&&(!ref||ref===a.ref));
  const splits=periodStandards.flatMap(s=>(freight.get(row.sourceOrderId)?.[s.id]??[])
    .filter(l=>isPoint(l.point)&&(!ref||ref===l.ref)).map(l=>({account:s.account_code,ref:l.ref,point:l.point,basis:l.basis,containerUSD:l.cents/100})));
  const refs=[...new Set([...appointments.map(a=>a.ref),...splits.map(s=>s.ref)].filter((r):r is string=>!!r))];
  const keys=[...splits,...appointments.map(a=>({ref:a.ref,point:a.point,account:a.method==='自提'?pickup:a.method==='卡派'?truck:null}))];
  const charges=(await readCharges(row.sourceOrderId,refs,scope.dateFrom,scope.dateTo)).filter(c=>isPoint(c.point)&&matchesFreightKey(c,keys));
  return {scope:{...scope,customerName:row.customerName??scope.customerName},containerNumber,point:point||null,ref:ref||null,sourceOrderId:row.sourceOrderId,
    incomeUSD:priced.incomeAmount,expenseUSD:priced.expenseAmount,netUSD:priced.netProfit,
    cargo:dispatch.cargo.filter(c=>isPoint(c.point)),appointments,splits,charges,
    checkedRegisters:periodStandards.map(s=>({account:s.account_code,source:s.account_code===pickup?'亚马逊自提 · Amount paid':'OAK 送目标仓 · 价格（非付款凭证）',
      start:s.period_start,end:s.period_end}))};
}
