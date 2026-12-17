"use client";
import { useCallback, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { ProfitFilters, ProfitOverview, ProfitPagination } from "./container-profit-ui";
import DataTable from "./workspace-data-table";
import { DestinationMixCell, DestinationMixDialog } from "./container-destination-mix";
import {useFinancePageFacts} from "./finance-page-context";
import {filterSavProfits,savProfitScopes as scopes,type SavProfitScope as Scope,type SavProfitRow} from "@/lib/sav-profit-scope";
import {defaultProfitMetricQuery,hasProfitMetricFilter,hasProfitMetricQuery,writeProfitMetricQuery,type ProfitMetricQuery} from "@/lib/profit-metrics";
import {completionColumn,ProfitMetricFilters,ProfitSortHeader} from "./profit-metric-controls";
import {analyzeProfitMargins} from "@/lib/profit-margin";
import ProfitExportButton from "./profit-export-button";

export type {SavProfitRow} from "@/lib/sav-profit-scope";
type Period={start:string;end:string;confirmed:boolean};
const money=(c:number|null)=>c===null?"待核算":usd.format(c/100);
const usd=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
export const balanceTone=(c:number|null)=>c===null?"pending":c>0?"positive":c<0?"negative":"neutral";
const statuses:Record<string,string>={draft:"草稿",issued:"已开票",audited:"已审核"};
const profitColumns=(openMix:(r:SavProfitRow)=>void,query:ProfitMetricQuery,onChange:(v:ProfitMetricQuery)=>void):ColumnDef<SavProfitRow>[]=>[
  {header:"海柜",cell:({row:{original:r}})=><DestinationMixCell site="sav" container={r.container} customer={r.customer} onOpen={()=>openMix(r)}/>},
  {id:"nonAmazonPct",header:()=><ProfitSortHeader site="sav" metric="nonAmazonPct" query={query} onChange={onChange}/>,
    cell:({row:{original:r}})=>r.nonAmazonPct===null?"—":r.nonAmazonPct.toFixed(1)+"%"},
  completionColumn<SavProfitRow>(query,onChange),
  {header:"业务信息",cell:({row:{original:r}})=><div className="profit-order-meta"><span className="profit-mode-tag">拆柜</span><small>提柜 {r.pickup?.slice(5)||"—"} · 本期拆柜 {r.unload?.slice(5)||"—"}</small></div>},
  {header:"账单收入",cell:({row:{original:r}})=><div className="amount-cell income-amount"><strong>{money(r.income)}</strong><span>{r.bills} 张有效账单</span></div>},
  {header:"匹配支出",cell:({row:{original:r}})=><div className="amount-cell expense-amount"><strong>{r.lineCount?money(r.expense):"未登记"}</strong><span>{r.lineCount} 条支出明细</span></div>},
  {id:"netProfit",header:()=><ProfitSortHeader metric="netProfit" query={query} onChange={onChange}/>,
    cell:({row:{original:r}})=><div className={"profit-value "+balanceTone(r.balance)}><strong>{money(r.balance)}</strong><span>收入 - 已匹配支出</span></div>},
  {header:"账单状态",cell:({row:{original:r}})=>{
    const key=!r.bills?"empty":r.billStatuses.length>1?"mixed":r.billStatuses[0];
    const label=key==="empty"?"无有效账单":key==="mixed"?"混合状态":statuses[key]||key||"未填写";
    return <div className="source-status-cell"><span className={"invoice-status-badge "+key}>{label}</span></div>;
  }}
];
export default function SavProfitList({data,period,changePeriod,onSelect,error}:{
  data:{periods:Period[];start:string;digest:string;rows?:SavProfitRow[];pending:{cents:number}[]}|null;
  period:string;changePeriod:(v:string)=>void;onSelect:(r:SavProfitRow)=>void;error:string
}){
  const [query,setQuery]=useState(""),[customer,setCustomer]=useState(""),[scope,setScope]=useState<Scope>("unload");
  const [mix,setMix]=useState<Pick<SavProfitRow,"id"|"container">|null>(null);
  const [metrics,setMetrics]=useState(defaultProfitMetricQuery);
  const [from,setFrom]=useState<string|null>(null),[to,setTo]=useState<string|null>(null),[page,setPage]=useState(1),[size,setSize]=useState(100);
  const updateMetrics=useCallback((next:ProfitMetricQuery)=>{setMetrics(next);setPage(1);},[]);
  const columns=useMemo(()=>profitColumns(setMix,metrics,updateMetrics),[metrics,updateMetrics]);
  const p=data?.periods.find(x=>x.start===data.start),first=from??p?.start??"",last=to??p?.end??"";
  const invalid=scope!=="freight"&&Boolean(first&&last&&first>last);
  const filters={scope,from:scope==="freight"?"":first,to:scope==="freight"?"":last,query:query.trim(),customer:customer.trim()};
  const rows=p?filterSavProfits(data?.rows||[],p,filters,metrics):[];
  const exportFrom=scope==="freight"?p?.start:first||p?.start, exportTo=scope==="freight"?p?.end:last||p?.end;
  const margins=analyzeProfitMargins(rows);
  const metricParams=new URLSearchParams();
  writeProfitMetricQuery(metricParams,metrics);
  const pages=Math.max(1,Math.ceil(rows.length/size)),current=Math.min(page,pages),visible=rows.slice((current-1)*size,current*size);
  const total=(field:"income"|"expense"|"balance")=>rows.reduce((s,r)=>s+(r[field]??0),0);
  const pending=data?.pending?.reduce((s,r)=>s+r.cents,0)??0,missing=rows.filter(r=>r.balance===null).length;
  useFinancePageFacts("sav",()=>!p||!data?.rows||error||invalid||(period&&period!==data.start)
    ? {状态:error|| (invalid?"日期范围无效":"尚未载入 SAV 拆柜账期")}
    : {业务:"SAV 拆柜",筛选条件:{...filters,period:p.start,digest:data.digest,confirmed:p.confirmed,metricParams:metricParams.toString()},核算周期:[p.start,p.end],日期口径:scopes[scope],
      状态:p.confirmed?"已登记":"预览 · 未入账",全部筛选柜数:rows.length,待核柜数:missing,
      账单收入USD:rows.length&&rows.every(r=>r.income===null)?null:total("income")/100,匹配支出USD:total("expense")/100,
      收入减已匹配支出USD:margins.settledProfit===null?null:margins.settledProfit/100,已核算柜数:margins.settledCount,已核算收入USD:margins.settledIncome/100,已核算利润率百分比:margins.margin,本账期待分柜运费USD:pending/100});
  function reset(){setQuery("");setCustomer("");setScope("unload");setFrom(null);setTo(null);setMetrics(defaultProfitMetricQuery);setPage(1);}
  return <>
    <ProfitFilters query={query} onQuery={v=>{setQuery(v);setPage(1);}} queryLabel="柜号" placeholder="柜号"
      customer={customer} onCustomer={v=>{setCustomer(v);setPage(1);}} dateField={scope} dateFields={scopes} onDateField={v=>{setScope(v);setPage(1);}}
      period={<><label htmlFor="sav-warehouse-period">核算周期</label><select id="sav-warehouse-period" value={p?.start||period} onChange={e=>{changePeriod(e.target.value);setFrom(null);setTo(null);setPage(1);}}>{data?.periods.map(o=><option key={o.start} value={o.start}>{o.start} 至 {o.end}{o.confirmed?"":" · 预览"}</option>)}</select></>}
      from={scope==="freight"?p?.start||"":first} to={scope==="freight"?p?.end||"":last} min={p?.start} max={p?.end} disableDates={scope==="freight"}
      onFrom={v=>{setFrom(v);setPage(1);}} onTo={v=>{setTo(v);setPage(1);}}
      onClear={reset} canClear={Boolean(query||customer||scope!=="unload"||from!==null||to!==null||hasProfitMetricQuery(metrics))}
      advancedActive={Boolean(scope!=="unload"||from!==null||to!==null||hasProfitMetricFilter(metrics))}>
      <ProfitMetricFilters site="sav" query={metrics} onChange={updateMetrics}/>
    </ProfitFilters>
    {invalid&&<div className="error" role="alert">开始日期不能晚于结束日期</div>}
    {error?<div className="error" role="alert">{error}</div>:!data?<p className="muted" role="status">正在读取 SAV 核算…</p>:!p?<p className="muted">尚无已上传的仓库支出周期</p>:<>
    <ProfitOverview site="sav" data={margins} scope="筛选" items={[
      {label:"柜号总数",value:String(rows.length),note:"符合当前筛选"},
      {label:"筛选账单收入",value:money(rows.length&&rows.every(r=>r.income===null)?null:total("income")),note:rows.filter(r=>r.income===null).length+" 柜收入待核",tone:"income"},
      {label:"筛选匹配支出",value:money(total("expense")),note:"本柜实账及周期公共支出",tone:"expense"},
      {label:missing?"已核算柜收支差额":"收入减已匹配支出",value:rows.length?money(margins.settledProfit):"—",note:missing+" 柜待核算 · 本账期另有 "+money(pending)+" 运费待分柜",tone:"result "+balanceTone(margins.settledProfit)}
    ]}/>
    <div className="grid container-profit-grid"><section className="panel"><div className="panel-head"><h2 className="panel-title">单柜盈亏明细</h2>
    <div className="profit-panel-actions"><span className="panel-context">{p.confirmed?"已登记":"预览 · 未入账"} · 第 {current} / {pages} 页</span>
    <ProfitExportButton site="sav" title="SAV 拆柜单柜盈亏" scope={`${p.confirmed?"已登记":"预览 · 未入账"} · 核算周期：${p.start} 至 ${p.end} · ${scopes[scope]}：${exportFrom} 至 ${exportTo}`}
      filename={`SAV-拆柜单柜盈亏-${p.start}至${p.end}${p.confirmed?"":"-预览"}`}
      disabled={invalid?"日期范围无效":!rows.length?"没有符合条件的柜号":undefined}
      read={async()=>rows.map(r=>({id:r.id,container:r.container,customer:r.customer,nonAmazonPct:r.nonAmazonPct,
        business:["拆柜",r.pickup&&"提柜 "+r.pickup,r.unload&&"拆柜 "+r.unload].filter(Boolean).join(" · "),
        income:r.income===null?null:r.income/100,expense:r.lineCount?r.expense/100:null,profit:r.balance===null?null:r.balance/100,freight:r.freight}))}/>
    </div></div>
    <div className="table-wrap"><DataTable tableClassName="container-profit-table" columns={columns} data={visible} emptyText="没有符合条件的柜号" onRowClick={onSelect}/></div>
    <ProfitPagination total={rows.length} page={current} size={size} onPage={setPage} onSize={v=>{setSize(v);setPage(1);}}/></section></div></>}
    {mix&&<DestinationMixDialog site="sav" id={mix.id} container={mix.container} close={()=>setMix(null)}/>}
  </>;
}
