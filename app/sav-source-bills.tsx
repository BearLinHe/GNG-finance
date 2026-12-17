"use client";
import { useEffect,useState } from "react";
import { ChevronLeft,ChevronRight,Search } from "lucide-react";
import {DestinationMixCell,DestinationMixDialog} from "./container-destination-mix";
import {defaultProfitMetricQuery,writeProfitMetricQuery,type ProfitMetricQuery} from "@/lib/profit-metrics";
import {CompletionCell,ProfitMetricFilters,ProfitSortHeader} from "./profit-metric-controls";
import type {DestinationMetrics} from "@/lib/container-destination-mix";
import {savDrayCents,savMarkupPercent,type SavDirectEstimate} from "@/lib/sav-direct-price";
type Bill={invoice:string;cents:number|null;currency:string;status:string};
type Result={total:number;rows:(Partial<DestinationMetrics> & {id:number;container:string;customer:string;pickup:string;bills:Bill[];directEstimate?:SavDirectEstimate})[]};
const usd=(c:number)=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(c/100);
export default function SavSourceBills({kind,profit=false}:{kind:string;profit?:boolean}){
  const [data,setData]=useState<Result|null>(null),[q,search]=useState(""),[page,setPage]=useState(1),[err,setErr]=useState("");
  const [selected,select]=useState<{id:number;container:string}|null>(null);
  const [metrics,setMetrics]=useState(defaultProfitMetricQuery);
  function changeMetrics(next:ProfitMetricQuery){setMetrics(next);setPage(1);}
  useEffect(()=>{const ac=new AbortController();setData(null);setErr("");const timer=setTimeout(()=>{
    const params=new URLSearchParams({kind,q,page:String(page)});
    if(profit){params.set("view","profit");writeProfitMetricQuery(params,metrics);}
    fetch("/api/sav-accounting/bills?"+params,{signal:ac.signal}).then(async res=>{const j=await res.json();if(!res.ok)throw Error(j.error);return j;}).then(result=>{if(!ac.signal.aborted)setData(result);}).catch(e=>{if(!ac.signal.aborted)setErr(e.message);});
  },150);return ()=>{clearTimeout(timer);ac.abort();};},[kind,page,q,profit,metrics]);
  return <><div className="toolbar initial-toolbar"><div className="field"><label htmlFor="sav-source-q">柜号 / 客户</label><div className="search-input-wrap"><Search size={16}/><input id="sav-source-q" value={q} onChange={e=>{search(e.target.value);setPage(1);}}/></div></div>
    {profit&&<ProfitMetricFilters site="sav" query={metrics} onChange={changeMetrics}/>}
  </div>
  {err?<p role="alert" className="error">{err}</p>:null}
  <div className="grid container-profit-grid"><section className="panel"><div className="panel-head"><h2 className="panel-title">{profit?"直送单柜盈亏":"源系统有效账单"}</h2><span className="panel-context">{data?data.total+" 柜":"读取中…"}</span></div>
  <div className="table-wrap"><table className="initial-table sav-warehouse-table"><thead><tr><th>柜号 / 客户</th>
    {profit&&<th><ProfitSortHeader site="sav" metric="nonAmazonPct" query={metrics} onChange={changeMetrics}/></th>}
    {profit&&<th><ProfitSortHeader site="sav" metric="completionPct" query={metrics} onChange={changeMetrics}/></th>}
    <th>提柜日期</th><th>账单明细</th><th>账单收入</th>{profit&&<><th>直送基础成本</th><th><ProfitSortHeader metric="netProfit" query={metrics} onChange={changeMetrics}/></th></>}</tr></thead><tbody>
  {data?.rows.map(r=><tr key={r.id}><td>{profit?<DestinationMixCell site="sav" container={r.container} customer={r.customer} onOpen={()=>select(r)}/>:<><strong>{r.container}</strong><small>{r.customer}</small></>}</td>
    {profit&&<td>{r.nonAmazonPct==null?"—":r.nonAmazonPct.toFixed(1)+"%"}</td>}
    {profit&&<td><CompletionCell row={r}/></td>}
    <td>{r.pickup||"—"}</td><td>{r.bills.length?<details><summary>{r.bills.length} 张账单</summary>{r.bills.map((b,i)=><p key={i}>{b.invoice} · {b.currency} {b.cents===null?"待核对":(b.cents/100).toFixed(2)}</p>)}</details>:"无有效账单"}</td><td>{r.bills.length&&r.bills.every(b=>b.currency==="USD"&&b.cents!==null)?usd(r.bills.reduce((s,b)=>s+b.cents!,0)):"待核算"}</td>{profit&&<><td>{r.directEstimate&&"totalCents" in r.directEstimate?<><strong>{usd(r.directEstimate.totalCents)}</strong><small>{r.directEstimate.bookedBasis?"已登记":"试算"} · {r.directEstimate.point} · {r.directEstimate.deliveryCents===null?"每柜固定价":<>({usd(r.directEstimate.deliveryCents)} + {usd(savDrayCents)}) × {1+savMarkupPercent/100}</>}</small></>:<>待核价<small>{r.directEstimate?.reason}</small></>}</td><td>待核算</td></>}</tr>)}
  {data&&!data.rows.length&&<tr><td colSpan={profit?8:4}>没有符合条件的柜号</td></tr>}</tbody></table></div>
  <div className="pagination"><button className="button ghost" disabled={page===1} aria-label="上一页" onClick={()=>setPage(page-1)}><ChevronLeft size={15}/></button><span>第 {page} 页</span><button className="button ghost" disabled={!data||page*50>=data.total} aria-label="下一页" onClick={()=>setPage(page+1)}><ChevronRight size={15}/></button></div></section></div>
  {profit&&selected&&<DestinationMixDialog key={selected.id} site="sav" id={selected.id} container={selected.container} close={()=>select(null)}/>}</>;
}
