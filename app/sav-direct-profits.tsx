"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {X} from "lucide-react";
import type {ColumnDef} from "@tanstack/react-table";
import {filterDirectProfit,type SavDirectRow as Row} from "@/lib/sav-direct-profit";
import {savDrayCents,savMarkupPercent} from "@/lib/sav-direct-price";
import {defaultProfitMetricQuery,hasProfitMetricQuery,type ProfitMetricQuery} from "@/lib/profit-metrics";
import {analyzeProfitMargins} from "@/lib/profit-margin";
import type {ProfitExportRow} from "@/lib/container-profit-export";
import {money} from "@/lib/money";
import {ProfitFilters,ProfitOverview,ProfitPagination} from "./container-profit-ui";
import {DestinationMixCell,DestinationMixDialog} from "./container-destination-mix";
import ContainerDestinationMix from "./container-destination-mix";
import {ProfitMetricFilters,ProfitSortHeader} from "./profit-metric-controls";
import DataTable from "./workspace-data-table";
import ProfitExportButton from "./profit-export-button";
import {useFinancePageFacts} from "./finance-page-context";

type Period={start:string;end:string};
const endpoint="/api/sav-accounting/direct-profits";
const fields={pickup:"提柜日期",order:"订单日期"};
const usd=(n:number|null)=>n===null?"待核算":money(n/100);
const statusLabels:Record<string,string>={draft:"草稿",audited:"已审核",issued:"已开票",approved:"已审核",paid:"已支付"};
const domesticNote="国内分成未登记";
const quoteText=(r:Row)=>"reason" in r.quote?r.quote.reason:`报价生效 ${r.quote.start}`;
async function read<T>(params:URLSearchParams,signal:AbortSignal):Promise<T>{
  const res=await fetch(endpoint+"?"+params,{signal,cache:"no-store"}),j=await res.json();
  if(!res.ok)throw Error(j.error||"读取失败");return j;
}
function exportRow(r:Row):ProfitExportRow{
  const q="totalCents" in r.quote?r.quote:null;
  return {id:r.id,container:r.container,customer:r.customer,nonAmazonPct:r.nonAmazonPct,
    business:["直送",r.pickup&&"提柜 "+r.pickup].filter(Boolean).join(" · "),income:r.income===null?null:r.income/100,
    expense:null,profit:null,freight:{truck:{cents:null,pallets:null},pickup:{cents:null,pallets:null}},
    directQuote:{point:r.points.join(" / "),cents:q?.totalCents??null,deliveryCents:q?.deliveryCents??null,start:q?.start??null,
      note:[domesticNote,quoteText(r)].join("；")}};
}
function DirectDetail({row:r,close}:{row:Row;close:()=>void}){
  const el=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=el.current;d?.showModal();return ()=>d?.close();},[]);
  const q="totalCents" in r.quote?r.quote:null;
  return <dialog ref={el} className="initial-inspector profit-inspector sav-warehouse-drawer" aria-label="单柜盈亏详情" onCancel={close}>
    <div className="inspector-titlebar"><h2>单柜盈亏详情</h2><button type="button" className="drawer-close" aria-label="关闭详情" onClick={close}><X size={18}/></button></div>
    <div className="inspector-body"><div className="profit-detail-hero"><div><span className="mode-tag">直送</span><h3>{r.container}</h3><p>{r.customer||"未关联客户"} · {r.points.join(" / ")||"目的仓待确认"}</p></div>
      <div className="profit-detail-result pending"><span>净盈亏</span><strong>待核算</strong></div></div>
    <div className="profit-equation"><div className="income"><span>账单收入</span><strong>{usd(r.income)}</strong></div><i aria-hidden="true">−</i><div className="expense"><span>基础成本（试算）</span><strong>{q?usd(q.totalCents):"待核价"}</strong></div><i aria-hidden="true">−</i><div><span>国内分成</span><strong>未登记</strong></div></div>
    <p className="panel-context">订单日期 {r.orderDay||"—"} · 提柜日期 {r.pickup||"—"}</p>
    <ContainerDestinationMix site="sav" id={r.id}/>
    <div className="inspector-section-head"><h4>收入明细</h4><strong>{r.bills.length} 张有效源账单</strong></div>
    {r.bills.map((b,i)=><div key={i} className="matched-expense-row"><strong>{b.invoice||"未填账单号"}</strong><span>{statusLabels[b.status||""]||b.status||"状态未填"}</span>
      <strong>{b.cents===null||!b.currency?"金额或币种待核对":b.currency==="USD"?usd(b.cents):b.currency+" "+(b.cents/100).toFixed(2)}</strong></div>)}
    {!r.bills.length&&<p className="inspector-empty">暂无有效源账单</p>}
    <div className="inspector-section-head"><h4>支出明细</h4><strong>未入账</strong></div>
    <div className="matched-expense-row"><strong>直送基础成本</strong><span>{q?`${q.point} · 送货 ${usd(q.deliveryCents)} + 提还柜 ${usd(savDrayCents)}，合计 × ${1+savMarkupPercent/100} · ${quoteText(r)}`:quoteText(r)}</span><strong>{q?usd(q.totalCents):"待核价"}</strong></div>
    <div className="matched-expense-row"><strong>国内利润分成</strong><span>按柜号登记</span><strong>未登记</strong></div></div>
  </dialog>;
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
    .filter(r=>!quoteScope||(quoteScope==="priced")===("totalCents" in r.quote)),[current,query,customer,metrics,quoteScope]);
  const analysis=useMemo(()=>analyzeProfitMargins(rows),[rows]),pages=Math.max(1,Math.ceil(rows.length/size)),number=Math.min(page,pages);
  const income=rows.filter(r=>r.income!==null),priced=rows.flatMap(r=>"totalCents" in r.quote?[r.quote.totalCents]:[]);
  const incomeTotal=income.reduce((s,r)=>s+r.income!,0),quoteTotal=priced.reduce((s,n)=>s+n,0);
  const period=periods?.find(p=>field==="pickup"&&p.start===from&&p.end===to);
  const resetPage=(f:()=>void)=>{f();setPage(1);};
  function updateMetrics(v:ProfitMetricQuery){resetPage(()=>setMetrics(v));}
  const columns:ColumnDef<Row>[]=[
    {header:"海柜",cell:({row:{original:r}})=><DestinationMixCell site="sav" container={r.container} customer={r.customer} onOpen={()=>setMix(r)}/>},
    {id:"mix",header:()=><ProfitSortHeader site="sav" metric="nonAmazonPct" query={metrics} onChange={updateMetrics}/>,cell:({row:{original:r}})=>r.nonAmazonPct===null?"—":r.nonAmazonPct.toFixed(1)+"%"},
    {header:"业务信息",cell:({row:{original:r}})=><div className="profit-order-meta"><span className="profit-mode-tag">直送 · {r.points.join(" / ")||"目的仓待确认"}</span><small>提柜 {r.pickup||"—"}</small></div>},
    {header:"账单收入",cell:({row:{original:r}})=><div className="amount-cell income-amount"><strong>{usd(r.income)}</strong><span>{r.bills.length} 张有效账单</span></div>},
    {header:"基础成本（试算）",cell:({row:{original:r}})=><div className="amount-cell expense-amount"><strong>{"totalCents" in r.quote?usd(r.quote.totalCents):"待核价"}</strong><span>{quoteText(r)}</span></div>},
    {header:"净盈亏",cell:()=> <div className="profit-value pending"><strong>待核算</strong><span>{domesticNote}</span></div>},
    {header:"账单状态",cell:({row:{original:r}})=>{const s=new Set(r.bills.map(b=>b.status)),code=!s.size?"empty":s.size>1?"mixed":[...s][0]||"";
      return <span className={"invoice-status-badge "+code}>{code==="empty"?"无有效账单":code==="mixed"?"混合状态":statusLabels[code]||code||"未填"}</span>;}}
  ];
  useFinancePageFacts("sav",()=>({业务:"SAV 直送",日期口径:fields[field],开始日期:from,结束日期:to,柜号或仓点:query,客户:customer,报价筛选:quoteScope==="priced"?"已匹配":quoteScope?"待核价":"全部",
    ...(current&&!current.error?{筛选柜数:rows.length,账单收入USD:income.length?incomeTotal/100:null,匹配报价柜数:priced.length,基础成本试算USD:priced.length?quoteTotal/100:null,净盈亏:null,原因:domesticNote}:{状态:periodError||current?.error||"尚未载入"})}));
  return <><ProfitFilters query={query} onQuery={v=>resetPage(()=>setQuery(v))} queryLabel="柜号 / 仓点" placeholder="柜号或目的仓点"
    customer={customer} onCustomer={v=>resetPage(()=>setCustomer(v))} dateField={field} dateFields={fields} onDateField={v=>resetPage(()=>setField(v))}
    period={<><label htmlFor="sav-direct-period">提柜核算周期</label><select id="sav-direct-period" disabled={!periods} value={period?.start||(from||to?"custom":"")}
      onChange={e=>{const p=periods?.find(x=>x.start===e.target.value);setField("pickup");resetPage(()=>setRange({from:p?.start||"",to:p?.end||""}));}}>
      <option value="">全部日期</option>{!period&&(from||to)&&<option value="custom" disabled>自定义日期</option>}
      {periods?.map(p=><option key={p.start} value={p.start}>{p.start} 至 {p.end}</option>)}</select></>}
    from={from} to={to} onFrom={v=>resetPage(()=>setRange({from:v,to}))} onTo={v=>resetPage(()=>setRange({from,to:v}))}
    advancedActive={Boolean(quoteScope||field!=="pickup"||(!period&&(from||to))||metrics.nonAmazonPct.value)}
    canClear={Boolean(quoteScope||from||to||query||customer||field!=="pickup"||hasProfitMetricQuery(metrics))}
    onClear={()=>{setQuoteScope("");setQuery("");setCustomer("");setField("pickup");setRange({from:"",to:""});setMetrics(defaultProfitMetricQuery);setPage(1);}}>
    <div className="field"><label htmlFor="sav-direct-quote">基础报价</label><select id="sav-direct-quote" value={quoteScope} onChange={e=>resetPage(()=>setQuoteScope(e.target.value))}>
      <option value="">全部</option><option value="priced">已匹配</option><option value="missing">待核价</option></select></div>
    <ProfitMetricFilters site="sav" metrics={["nonAmazonPct"]} query={metrics} onChange={updateMetrics}/>
  </ProfitFilters>
  {periodError||invalid||current?.error?<p role="alert" className="error">{periodError||(invalid?"开始日期不能晚于结束日期":current?.error)}</p>:
    loading?<p role="status" className="muted">正在读取 SAV 直送柜…</p>:<>
    <ProfitOverview site="sav" data={analysis} scope="筛选" items={[
      {label:"柜号总数",value:String(rows.length),note:"符合当前筛选"},
      {label:"筛选账单收入",value:income.length?usd(incomeTotal):"—",note:(rows.length-income.length)+" 柜收入待核",tone:"income"},
      {label:"基础成本（试算）",value:priced.length?usd(quoteTotal):"—",note:`${priced.length} 柜已匹配报价 · ${rows.length-priced.length} 柜待核价`,tone:"expense"},
      {label:"净盈亏",value:rows.length?"待核算":"—",note:rows.length?domesticNote:"无符合条件的柜"}
    ]}/>
    <div className="grid container-profit-grid"><section className="panel"><div className="panel-head"><h2 className="panel-title">单柜盈亏明细</h2>
    <div className="profit-panel-actions"><span className="panel-context">试算 · 未入账 · 第 {number} / {pages} 页</span>
    <ProfitExportButton site="sav" title="SAV 直送单柜盈亏" scope={fields[field]+"："+from+" 至 "+to+" · 基础报价未入账"}
      filename={`SAV-直送单柜盈亏-${from}至${to}`} disabled={!period?"请先选择提柜核算周期":!rows.length?"无符合条件的柜号":undefined} read={async()=>rows.map(exportRow)}/></div></div>
    <div className="table-wrap"><DataTable tableClassName="container-profit-table" columns={columns} data={rows.slice((number-1)*size,number*size)} emptyText="没有符合条件的直送柜" onRowClick={setDetail}/></div>
    <ProfitPagination total={rows.length} page={number} size={size} onPage={setPage} onSize={v=>resetPage(()=>setSize(v))}/></section></div></>}
    {detail&&<DirectDetail row={detail} close={()=>setDetail(null)}/>}
    {mix&&<DestinationMixDialog site="sav" id={mix.id} container={mix.container} close={()=>setMix(null)}/>}
  </>;
}
