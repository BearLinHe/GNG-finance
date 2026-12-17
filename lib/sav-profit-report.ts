import {readSavOrderInfo,readSavBills,readSavLedgers} from "./sav-warehouse-db";
import {savExpenseLines,type SavLedger} from "./sav-warehouse-ledger";
import {filterSavProfits,type SavProfitFilters,type SavProfitRow} from "./sav-profit-scope";
import {summarizeCustomerProfits} from "./finance-customer-profit";
import {AssistantInputError,type AssistantPage} from "./finance-assistant";
import {readDestinationMetrics} from "./container-destination-db";
import {emptyDestinationMetrics} from "./container-destination-mix";
import {withSavReadonly} from "./sav-source-db";
import {readProfitMetricQuery} from "./profit-metrics";
import {exportFreight} from "./container-profit-export";

type Selection=SavProfitFilters & {period:string;digest:string;confirmed:boolean;metricParams?:string};
export function savRankingSelection(page?:AssistantPage):Selection|null{
  if(page?.module!=="sav"||page.title!=="拆柜单柜盈亏")return null;
  try{
    const f=JSON.parse(page.facts)?.筛选条件;
    const day=(v:unknown)=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&new Date(v).toISOString().slice(0,10)===v;
    if(!f||!day(f.period)||typeof f.digest!=="string"||!/^[a-f0-9]{64}$/.test(f.digest)||typeof f.confirmed!=="boolean"||
      !["unload","pickup","freight"].includes(f.scope)||!(f.from===""||day(f.from))||!(f.to===""||day(f.to))||
      (f.from&&f.to&&f.from>f.to)||typeof f.query!=="string"||typeof f.customer!=="string")return null;
    if(f.metricParams!==undefined&&(typeof f.metricParams!=="string"||f.metricParams.length>500))return null;
    return {period:f.period,digest:f.digest,confirmed:f.confirmed,scope:f.scope,from:f.from,to:f.to,query:f.query,customer:f.customer,
      ...(f.metricParams?{metricParams:f.metricParams}:{})};
  }catch{return null;}
}

export function savProfitOrderIds(l:SavLedger){
  const ids=new Set(l.members.map(m=>m.id));
  for(const g of Object.values(l.freight))for(const id of Object.keys(g.byOrder))ids.add(Number(id));
  return [...ids];
}

export async function readSavProfitRows(l:SavLedger,ledgers:SavLedger[]):Promise<SavProfitRow[]>{
  const info=await readSavOrderInfo(savProfitOrderIds(l),l.start,l.end);
  const ids=info.map(o=>o.id);
  const [bills,destinations]=await Promise.all([readSavBills(ids),withSavReadonly(c=>readDestinationMetrics(c,ids,"sav"))]);
  const members=new Map(l.members.map(m=>[m.id,m])),common=new Set(ledgers.flatMap(other=>other.members.map(m=>m.id)));
  return info.map(({id,container,customer,pickup})=>{
    const inv=bills.filter(b=>b.id===id);
    const income=inv.length&&inv.every(b=>b.currency==="USD"&&b.cents!==null)?inv.reduce((s,b)=>s+b.cents!,0):null;
    const lines=savExpenseLines(ledgers,id),expense=lines.reduce((s,x)=>s+x.cents,0);
    return {id,container,customer,pickup,hasFreight:Object.values(l.freight).some(g=>Boolean(g.byOrder[id])),unload:members.get(id)?.unload||null,
      income,expense,balance:income!==null&&common.has(id)?income-expense:null,...(destinations.get(id)??emptyDestinationMetrics),
      freight:exportFreight(lines),bills:inv.length,lineCount:lines.length,billStatuses:[...new Set(inv.map(b=>b.status))]};
  });
}

export async function savCustomerProfitRanking(f:Selection){
  const records=await readSavLedgers(),rec=records.find(r=>r.ledger.start===f.period);
  if(!rec||rec.digest!==f.digest||rec.confirmed!==f.confirmed)throw new AssistantInputError("SAV 账期数据已变化，请刷新拆柜页后重查。");
  const l=rec.ledger,ledgers=records.filter(r=>!rec.confirmed||r.confirmed).map(r=>r.ledger);
  const metrics=f.metricParams?readProfitMetricQuery(new URLSearchParams(f.metricParams)):undefined;
  const rows=filterSavProfits(await readSavProfitRows(l,ledgers),l,f,metrics);
  const scope={operationMode:"unload",dateField:({pickup:"pickupDate",unload:"unloadDate",freight:"freight"} as const)[f.scope],
    dateFrom:f.scope==="freight"||!f.from||f.from<l.start?l.start:f.from,dateTo:f.scope==="freight"||!f.to||f.to>l.end?l.end:f.to,search:f.query,customerName:f.customer};
  const summary=summarizeCustomerProfits(rows.map(r=>({sourceOrderId:r.id,customerName:r.customer,netProfit:r.balance===null?null:r.balance/100})));
  return {scope,periodStart:l.start,periodEnd:l.end,posted:rec.confirmed,
    periodUnallocatedUSD:Object.values(l.freight).reduce((s,g)=>s+g.pending.reduce((n,r)=>n+r.cents,0),0)/100,
    matchedBalanceUSD:summary.confirmedContainers?rows.reduce((s,r)=>s+(r.balance??0),0)/100:null,...summary};
}
