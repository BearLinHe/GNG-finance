"use client";
import {useEffect,useMemo,useState} from "react";
import type {ColumnDef} from "@tanstack/react-table";
import {filterDirectProfit,type SavDirectRow as Row} from "@/lib/sav-direct-profit";
import {savDrayCents,savMarkupPercent} from "@/lib/sav-direct-price";
import {defaultProfitMetricQuery,hasProfitMetricFilter,hasProfitMetricQuery,type ProfitMetricQuery} from "@/lib/profit-metrics";
import {analyzeProfitMargins} from "@/lib/profit-margin";
import type {ProfitExportRow} from "@/lib/container-profit-export";
import {money} from "@/lib/money";
import {warehousePeriodOptions} from "@/lib/warehouse-accounts";
import {ProfitFilters,ProfitOverview,ProfitPagination} from "./container-profit-ui";
import {DestinationMixCell,DestinationMixDialog} from "./container-destination-mix";
import ProfitDetailDrawer from "./profit-detail-drawer";
import {sourceInvoiceStatusLabels as statusLabels} from "@/lib/profit-detail-display";
import {completionColumn,ProfitMetricFilters,ProfitSortHeader} from "./profit-metric-controls";
import DataTable from "./workspace-data-table";
import ProfitExportButton from "./profit-export-button";
import {balanceTone} from "./sav-profit-list";
import {useFinancePageFacts} from "./finance-page-context";

type Period={start:string;end:string};
const endpoint="/api/sav-accounting/direct-profits";
const fields={pickup:"提柜日期",order:"订单日期"};
const usd=(n:number|null)=>n===null?"待核算":money(n/100);
function profitNote(r:Row){
  if(r.balance!==null)return "收入 - 基础成本 - 国内分成";
  if(r.income===null)return "账单收入待核";
  if(priceState(r)!=="booked")return "基础成本未登记";
  return r.domesticBasis;
}
const priceState=(r:Row)=>"reason" in r.quote?"missing":r.quote.bookedBasis?"booked":"trial";
const quoteText=(r:Row)=>"reason" in r.quote?r.quote.reason:r.quote.bookedBasis?"已登记 · "+r.quote.bookedBasis:r.quote.sourceRow
  ?`试算 · 送仓表第 ${r.quote.sourceRow} 行`:`试算 · 报价生效 ${r.quote.start}`;
async function read<T>(params:URLSearchParams,signal:AbortSignal):Promise<T>{
  const res=await fetch(endpoint+"?"+params,{signal,cache:"no-store"}),j=await res.json();
  if(!res.ok)throw Error(j.error||"读取失败");return j;
}
function exportRow(r:Row):ProfitExportRow{
  const q="totalCents" in r.quote?r.quote:null;
  return {id:r.id,container:r.container,customer:r.customer,nonAmazonPct:r.nonAmazonPct,
    business:["直送",r.pickup&&"提柜 "+r.pickup].filter(Boolean).join(" · "),income:r.income===null?null:r.income/100,
    expense:r.expense===null?null:r.expense/100,profit:r.balance===null?null:r.balance/100,freight:{truck:{cents:null,pallets:null},pickup:{cents:null,pallets:null}},
    directQuote:{point:r.points.join(" / "),cents:q?.totalCents??null,deliveryCents:q?.deliveryCents??null,start:q?.start??null,
      domesticCents:r.domesticCents,note:[r.domesticBasis,quoteText(r)].join("；")}};
}
function DirectDetail({row:r,close}:{row:Row;close:()=>void}){
  const q="totalCents" in r.quote?r.quote:null;
  return <ProfitDetailDrawer site="sav" id={r.id} container={r.container} customer={r.customer} mode="直送"
    income={usd(r.income)} expense={r.expense===null?"未登记":usd(r.expense)} profit={usd(r.balance)} tone={balanceTone(r.balance)}
    dates={[r.orderDay,r.eta,r.pickup,r.returnDeadline]}
    invoices={r.bills.map(b=>({id:b.id,number:b.invoice||"未填账单号",type:b.type||"",status:b.status||"",settlement:b.settlement,
      amount:b.cents===null||!b.currency?"金额或币种待核对":b.currency==="USD"?usd(b.cents):b.currency+" "+(b.cents/100).toFixed(2)}))}
    expenseDescription={q?.deliveryCents===null?"国内利润分成（按柜登记）＋ 直送基础成本（每柜固定价）":"国内利润分成（按柜登记）＋ 直送基础成本（SAV 送货价）"}
    expenseStatus={q?.bookedBasis&&r.domesticCents!==null?"支出已登记":r.expense!==null?"部分支出已登记":"支出待核"}
    lines={[
      {key:"direct-container-base",label:"直送基础成本",category:"transport",cents:q?.bookedBasis?q.totalCents:null,pendingLabel:q?"试算 "+usd(q.totalCents):"待核价",
        basis:q?.deliveryCents!=null?`${q.point} · (送货 ${usd(q.deliveryCents)} + 提还柜 ${usd(savDrayCents)}) × ${1+savMarkupPercent/100} · ${quoteText(r)}`:quoteText(r)},
      {key:"domestic-container-"+r.id,label:"国内利润分成",category:"domestic",cents:r.domesticCents,pendingLabel:r.domesticReview?"待核对":"未登记",basis:r.domesticBasis}
    ]} close={close}/>;
}
export default function SavDirectProfits({revision}:{revision:number}){
  const [periods,setPeriods]=useState<Period[]|null>(null),[periodError,setPeriodError]=useState("");
  const [range,setRange]=useState<{from:string;to:string}|null>(null),[field,setField]=useState<keyof typeof fields>("pickup");
  const [query,setQuery]=useState(""),[customer,setCustomer]=useState(""),[metrics,setMetrics]=useState(defaultProfitMetricQuery);
  const [quoteScope,setQuoteScope]=useState("");
  const [page,setPage]=useState(1),[size,setSize]=useState(100);
  const [detail,setDetail]=useState<Row|null>(null),[mix,setMix]=useState<Row|null>(null);
  const [result,setResult]=useState<{key:string;rows:Row[];error?:string}|null>(null);
  useEffect(()=>{const ac=new AbortController();setPeriodError("");
    read<{periods:Period[]}>(new URLSearchParams({view:"periods"}),ac.signal).then(j=>{
      if(ac.signal.aborted)return;setPeriods(j.periods);
      setRange(v=>v??{from:j.periods[0]?.start??"",to:j.periods[0]?.end??""});
    }).catch(e=>{if(!ac.signal.aborted)setPeriodError(e.message);});return ()=>ac.abort();
  },[revision]);
  const from=range?.from||"",to=range?.to||"",ready=range!==null,invalid=!!(from&&to&&from>to);
  const key=[field,from,to,revision].join("|");
  useEffect(()=>{if(!ready||invalid)return;
    const ac=new AbortController();setDetail(null);setMix(null);
    read<{rows:Row[]}>(new URLSearchParams({field,from,to}),ac.signal).then(j=>{if(!ac.signal.aborted)setResult({key,rows:j.rows});})
      .catch(e=>{if(!ac.signal.aborted)setResult({key,rows:[],error:e.message});});return ()=>ac.abort();
  },[ready,invalid,key,field,from,to]);
  const current=ready&&!invalid&&result?.key===key?result:null, loading=!current&&!invalid&&!periodError;
  const rows=useMemo(()=>filterDirectProfit(current?.rows??[],query,customer,metrics)
    .filter(r=>!quoteScope||quoteScope===priceState(r)),[current,query,customer,metrics,quoteScope]);
  const analysis=useMemo(()=>analyzeProfitMargins(rows),[rows]),pages=Math.max(1,Math.ceil(rows.length/size)),number=Math.min(page,pages);
  const income=rows.filter(r=>r.income!==null);
  const booked=rows.flatMap(r=>"totalCents" in r.quote&&r.quote.bookedBasis?[r.quote.totalCents]:[]);
  const trial=rows.flatMap(r=>"totalCents" in r.quote&&!r.quote.bookedBasis?[r.quote.totalCents]:[]);
  const missing=rows.length-booked.length-trial.length;
  const domestic=rows.filter(r=>r.domesticCents!==null);
  const shareTotal=domestic.reduce((s,r)=>s+r.domesticCents!,0);
  const incomeTotal=income.reduce((s,r)=>s+r.income!,0),bookedTotal=booked.reduce((s,n)=>s+n,0),trialTotal=trial.reduce((s,n)=>s+n,0);
  const period=periods?.find(p=>field==="pickup"&&p.start===from&&p.end===to);
  const resetPage=(f:()=>void)=>{f();setPage(1);};
  function updateMetrics(v:ProfitMetricQuery){resetPage(()=>setMetrics(v));}
  const columns:ColumnDef<Row>[]=[
    {header:"海柜",cell:({row:{original:r}})=><DestinationMixCell site="sav" container={r.container} customer={r.customer} onOpen={()=>setMix(r)}/>},
    {id:"mix",header:()=><ProfitSortHeader site="sav" metric="nonAmazonPct" query={metrics} onChange={updateMetrics}/>,cell:({row:{original:r}})=>r.nonAmazonPct===null?"—":r.nonAmazonPct.toFixed(1)+"%"},
    completionColumn<Row>(metrics,updateMetrics),
    {header:"业务信息",cell:({row:{original:r}})=><div className="profit-order-meta"><span className="profit-mode-tag">直送 · {r.points.join(" / ")||"目的仓待确认"}</span><small>提柜 {r.pickup||"—"}</small></div>},
    {header:"账单收入",cell:({row:{original:r}})=><div className="amount-cell income-amount"><strong>{usd(r.income)}</strong><span>{r.bills.length} 张有效账单</span></div>},
    {header:"直送基础成本",cell:({row:{original:r}})=><div className="amount-cell expense-amount"><strong>{"totalCents" in r.quote?usd(r.quote.totalCents):"待核价"}</strong><span>{quoteText(r)}</span></div>},
    {header:"国内分成",cell:({row:{original:r}})=><div className="amount-cell expense-amount">
      {r.domesticCents===null?<span>{r.domesticReview?"待核对":"未登记"}</span>:<strong>{usd(r.domesticCents)}</strong>}</div>},
    {id:"netProfit",header:()=><ProfitSortHeader metric="netProfit" query={metrics} onChange={updateMetrics}/>,
      cell:({row:{original:r}})=><div className={"profit-value "+balanceTone(r.balance)}><strong>{usd(r.balance)}</strong><span>{profitNote(r)}</span></div>},
    {header:"账单状态",cell:({row:{original:r}})=>{const s=new Set(r.bills.map(b=>b.status)),code=!s.size?"empty":s.size>1?"mixed":[...s][0]||"";
      return <span className={"invoice-status-badge "+code}>{code==="empty"?"无有效账单":code==="mixed"?"混合状态":statusLabels[code]||code||"未填"}</span>;}}
  ];
  useFinancePageFacts("sav",()=>({业务:"SAV 直送",日期口径:fields[field],开始日期:from,结束日期:to,柜号或仓点:query,客户:customer,报价筛选:quoteScope==="booked"?"已登记":quoteScope==="trial"?"试算":quoteScope?"待核价":"全部",
    ...(current&&!current.error?{筛选柜数:rows.length,账单收入USD:income.length?incomeTotal/100:null,基础成本登记柜数:booked.length,已登记基础成本USD:booked.length?bookedTotal/100:null,试算柜数:trial.length,基础成本试算USD:trial.length?trialTotal/100:null,待核价柜数:missing,
      国内分成登记柜数:domestic.length,已登记国内分成USD:domestic.length?shareTotal/100:null,已核算柜数:analysis.settledCount,
      已核算净盈亏USD:analysis.settledProfit===null?null:analysis.settledProfit/100,已核算利润率百分比:analysis.margin}:{状态:periodError||current?.error||"尚未载入"})}));
  return <><ProfitFilters query={query} onQuery={v=>resetPage(()=>setQuery(v))} queryLabel="柜号 / 仓点" placeholder="柜号或目的仓点"
    customer={customer} onCustomer={v=>resetPage(()=>setCustomer(v))} dateField={field} dateFields={fields} onDateField={v=>resetPage(()=>setField(v))}
    period={<><label htmlFor="sav-direct-period">提柜核算周期</label><select id="sav-direct-period" disabled={!periods} value={period?.start||(from||to?"custom":"")}
      onChange={e=>{const p=periods?.find(x=>x.start===e.target.value);setField("pickup");resetPage(()=>setRange({from:p?.start||"",to:p?.end||""}));}}>
      <option value="">全部日期</option>{!period&&(from||to)&&<option value="custom" disabled>自定义日期</option>}
      {warehousePeriodOptions(periods??[]).map(p=><option key={p.start} value={p.start}>{p.start} 至 {p.end}</option>)}</select></>}
    from={from} to={to} onFrom={v=>resetPage(()=>setRange({from:v,to}))} onTo={v=>resetPage(()=>setRange({from,to:v}))}
    advancedActive={Boolean(quoteScope||field!=="pickup"||(!period&&(from||to))||hasProfitMetricFilter(metrics))}
    canClear={Boolean(quoteScope||from||to||query||customer||field!=="pickup"||hasProfitMetricQuery(metrics))}
    onClear={()=>{setQuoteScope("");setQuery("");setCustomer("");setField("pickup");setRange({from:"",to:""});setMetrics(defaultProfitMetricQuery);setPage(1);}}>
    <div className="field"><label htmlFor="sav-direct-quote">基础报价</label><select id="sav-direct-quote" value={quoteScope} onChange={e=>resetPage(()=>setQuoteScope(e.target.value))}>
      <option value="">全部</option><option value="booked">已登记</option><option value="trial">试算</option><option value="missing">待核价</option></select></div>
    <ProfitMetricFilters site="sav" query={metrics} onChange={updateMetrics}/>
  </ProfitFilters>
  {periodError||invalid||current?.error?<p role="alert" className="error">{periodError||(invalid?"开始日期不能晚于结束日期":current?.error)}</p>:
    loading?<p role="status" className="muted">正在读取 SAV 直送柜…</p>:<>
    <ProfitOverview site="sav" data={analysis} scope="筛选" items={[
      {label:"柜号总数",value:String(rows.length),note:"符合当前筛选"},
      {label:"筛选账单收入",value:income.length?usd(incomeTotal):"—",note:(rows.length-income.length)+" 柜收入待核",tone:"income"},
      {label:booked.length?"已登记基础成本":"基础成本（试算）",value:booked.length?usd(bookedTotal):trial.length?usd(trialTotal):"—",note:`${booked.length} 柜已登记 · ${trial.length} 柜试算 · ${missing} 柜待核价`,tone:"expense"},
      {label:"已核算净盈亏",value:rows.length?usd(analysis.settledProfit):"—",note:domestic.length?`国内分成 ${domestic.length} 柜 · ${usd(shareTotal)}`:rows.length?"国内分成未登记":"无符合条件的柜",tone:"result "+balanceTone(analysis.settledProfit)}
    ]}/>
    <div className="grid container-profit-grid"><section className="panel"><div className="panel-head"><h2 className="panel-title">单柜盈亏明细</h2>
    <div className="profit-panel-actions"><span className="panel-context">第 {number} / {pages} 页</span>
    <ProfitExportButton site="sav" title="SAV 直送单柜盈亏" scope={fields[field]+"："+from+" 至 "+to+" · 已登记基础成本 "+booked.length+" 柜"}
      filename={`SAV-直送单柜盈亏-${from}至${to}`} disabled={!period?"请先选择提柜核算周期":!rows.length?"无符合条件的柜号":undefined} read={async()=>rows.map(exportRow)}/></div></div>
    <div className="table-wrap"><DataTable tableClassName="container-profit-table" columns={columns} data={rows.slice((number-1)*size,number*size)} emptyText="没有符合条件的直送柜" onRowClick={setDetail}/></div>
    <ProfitPagination total={rows.length} page={number} size={size} onPage={setPage} onSize={v=>resetPage(()=>setSize(v))}/></section></div></>}
    {detail&&<DirectDetail row={detail} close={()=>setDetail(null)}/>}
    {mix&&<DestinationMixDialog site="sav" id={mix.id} container={mix.container} close={()=>setMix(null)}/>}
  </>;
}
