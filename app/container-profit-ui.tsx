"use client";
import { type ReactNode, useId, useState } from "react";
import { ChartLine, Search, SlidersHorizontal, XCircle } from "lucide-react";
import type { analyzeProfitMargins } from "@/lib/profit-margin";
import {money} from "@/lib/money";
import ProfitMarginCurve from "./profit-margin-curve";
import {nonAmazonShareLabel,type MixSite} from "@/lib/container-destination-mix";

type Filters<T extends string> = {
  query: string; onQuery: (v:string)=>void; queryLabel: string; placeholder: string;
  customer: string; onCustomer: (v:string)=>void;
  dateField: T; dateFields: Record<T,string>; onDateField: (v:T)=>void;
  period: ReactNode; from: string; to: string; onFrom:(v:string)=>void; onTo:(v:string)=>void;
  min?: string; max?: string; disableDates?: boolean; onClear:()=>void; canClear:boolean; advancedActive:boolean; children?: ReactNode;
};
export function ProfitFilters<T extends string>(p:Filters<T>){
  const id=useId(),[advanced,setAdvanced]=useState(false);
  return <div className="toolbar initial-toolbar container-profit-toolbar">
    <div className="field"><label htmlFor={id+"query"}>{p.queryLabel}</label><div className="search-input-wrap"><Search size={16}/><input id={id+"query"} value={p.query} placeholder={p.placeholder} onChange={e=>p.onQuery(e.target.value)}/></div></div>
    <div className="field"><label htmlFor={id+"customer"}>客户</label><input id={id+"customer"} value={p.customer} placeholder="客户名称" onChange={e=>p.onCustomer(e.target.value)}/></div>
    <div className="field profit-period-field">{p.period}</div>
    <div className="profit-filter-actions"><button type="button" className="button ghost" aria-expanded={advanced} aria-controls="profit-advanced-filters" onClick={()=>setAdvanced(!advanced)}><SlidersHorizontal size={15}/>{advanced?"收起筛选":"更多筛选"}{p.advancedActive && <i aria-label="已启用" title="已启用更多筛选"/>}</button>
      <button type="button" className="icon-button" title="清空筛选" aria-label="清空筛选" onClick={p.onClear} disabled={!p.canClear}><XCircle size={16}/></button></div>
    <div className="profit-advanced-filters" id="profit-advanced-filters" hidden={!advanced}>
    <div className="field"><label htmlFor="profit-date-field">日期类型</label><select id="profit-date-field" value={p.dateField} onChange={e=>p.onDateField(e.target.value as T)}>{(Object.keys(p.dateFields) as T[]).map(k=><option key={k} value={k}>{p.dateFields[k]}</option>)}</select></div>
    <div className="field"><label htmlFor="profit-date-from">开始日期</label><input id="profit-date-from" type="date" value={p.from} min={p.min} max={p.max} disabled={p.disableDates} onChange={e=>p.onFrom(e.target.value)}/></div>
    <div className="field"><label htmlFor="profit-date-to">结束日期</label><input id="profit-date-to" type="date" value={p.to} min={p.min} max={p.max} disabled={p.disableDates} onChange={e=>p.onTo(e.target.value)}/></div>
    {p.children}
    </div>
  </div>;
}
export function ProfitOverview({items,data,scope,site="oak"}:{items:{label:string;value:string;note:string;tone?:string}[]; data:ReturnType<typeof analyzeProfitMargins>; scope:"筛选"|"本页";site?:MixSite}){
  const curveTitle=nonAmazonShareLabel(site)+"与利润率";
  const [showCurve,setShowCurve]=useState(false),rate=data.margin;
  const counted=`已核算 ${data.settledCount} 柜${data.excluded.pending?` · 排除 ${data.excluded.pending} 柜待核算`:""}`;
  const marginItem={label:scope+"利润率",value:rate!==null?rate.toFixed(2)+"%":!data.settledCount&&data.excluded.pending?"待核算":"—",
    note:!data.count?"无符合条件的柜":counted+(rate===null&&data.settledCount?" · 合计收入非正":""),
    tone:rate===null||rate===0?"":rate>0?"positive":"negative"};
  return <><div className="profit-overview profit-margin-overview">{[...items,marginItem].map(({label,value,note,tone})=><div className={`profit-overview-item ${tone||""}`} key={label}>
    <span>{label}</span><strong title={label===marginItem.label&&rate!==null?`已核算净盈亏 ${money(data.settledProfit!/100)} ÷ 已核算收入 ${money(data.settledIncome/100)}`:undefined}>{value}</strong><small>{note}</small>
    {label===marginItem.label&&<button type="button" className="profit-curve-trigger" aria-haspopup="dialog" aria-label={curveTitle+"曲线"} title={"查看"+curveTitle+"曲线"} onClick={()=>setShowCurve(true)}><ChartLine size={15}/>曲线</button>}
  </div>)}</div>
    {showCurve&&<ProfitMarginCurve data={data} site={site} scope={scope==="本页"?"本页":"全部筛选结果"} close={()=>setShowCurve(false)}/>}</>;
}
export function ProfitPagination(p:{total:number;page:number;size:number;disabled?:boolean;onPage:(v:number)=>void;onSize:(v:number)=>void}){
  const pages=Math.max(1,Math.ceil(p.total/p.size));
  return <div className="pagination"><div className="pagination-info">显示 {p.total?(p.page-1)*p.size+1:0}-{Math.min(p.page*p.size,p.total)} / {p.total}</div>
    <select className="page-size" aria-label="每页柜数" value={p.size} onChange={e=>p.onSize(Number(e.target.value))}>{[25,50,100,200,300].map(n=><option key={n} value={n}>{n} / 页</option>)}</select>
    <button className="button ghost" disabled={p.disabled||p.page<=1} onClick={()=>p.onPage(p.page-1)}>上一页</button><span className="page-current">{p.page} / {pages}</span><button className="button ghost" disabled={p.disabled||p.page>=pages} onClick={()=>p.onPage(p.page+1)}>下一页</button>
  </div>;
}
