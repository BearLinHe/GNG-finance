"use client";
import { useMemo,useState } from "react";
import { Download } from "lucide-react";
import { money } from "@/lib/money";
import { freightAccounts } from "@/lib/warehouse-freight";
import { dray,truck,pickup } from "@/lib/warehouse-freight-plan";
import { freightReport,freightCsv } from "@/lib/warehouse-freight-report";
import type { FreightReview } from "@/lib/warehouse-freight-preview";

export function WarehouseFreightPreview({review}:{review:FreightReview}){
  const [view,setView]=useState<"containers"|"pending">("containers"),[search,setSearch]=useState("");
  const report=useMemo(()=>freightReport(review.draft.groups),[review]);
  const term=search.trim().toUpperCase(),usd=(n:number)=>money(n/100);
  function download(){
    const url=URL.createObjectURL(new Blob([freightCsv(report,view)],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download=`${review.draft.period.end}-${view==="pending"?"待核运费":"逐柜运费"}.csv`;
    a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <section className="freight-preview">
    {review.draft.notes && review.draft.notes.length>2 ?
      <details className="ledger-notice">
        <summary>分摊说明 · {review.draft.notes.length} 条</summary>
        {review.draft.notes.map((note,i)=><p key={i}>{note}</p>)}
      </details> : review.draft.notes?.map((note,i)=><p key={i} className="ledger-notice">{note}</p>)}
    <details className="freight-disclosure">
    <summary>运费分柜预览 · {report.containers.length} 柜 <span>运费总额 {usd(report.assigned+report.held+report.periodOnlyCents)} · 可分柜 {usd(report.assigned)} · 待核 {usd(report.held)}
      {!!report.periodOnly.length&&" · 仅计周期 "+usd(report.periodOnlyCents)}</span></summary>
    {report.periodOnly.map(p=><p key={p.code+":"+p.row} className="ledger-notice">{p.ref} · {p.point} · {usd(p.cents)} · {p.reason}</p>)}
    <div className="ledger-toolbar"><label><select aria-label="分柜视图" value={view} onChange={e=>{setView(e.target.value as typeof view);setSearch("");}}>
      <option value="containers">逐柜金额（{report.containers.length}）</option><option value="pending">待核记录（{report.pending.length}）</option></select></label>
      <input aria-label="筛选柜号或预约号" placeholder="柜号或预约号" value={search} onChange={e=>setSearch(e.target.value)}/>
      <button className="button ghost" onClick={download}><Download size={15}/>导出{view==="containers"?"逐柜金额":"待核记录"}</button></div>
    <div className="domestic-scroll"><table className="ledger-table">
      {view==="containers"?<><thead><tr>{["柜号 / 分柜依据","提还柜","卡派","自提","合计（USD）"].map(c=><th key={c}>{c}</th>)}</tr></thead>
        <tbody>{report.containers.filter(r=>r.container.includes(term)||r.lines.some(l=>l.ref.includes(term))).map(r=><tr key={r.orderId}><th>
          <details><summary>{r.container}</summary>{r.lines.map((l,i)=><p className="ledger-notice" key={i}>{freightAccounts[l.code]} · {l.ref} · {l.basis} · {usd(l.cents)}</p>)}</details>
        </th>{[dray,truck,pickup].map(code=><td key={code}>{usd(r.amounts[code]??0)}</td>)}<td><strong>{usd(r.total)}</strong></td></tr>)}</tbody></>:
        <><thead><tr>{["科目 / 原行","预约号 / 提还柜","目的仓 / 柜号","待核原因","待核（USD）"].map(c=><th key={c}>{c}</th>)}</tr></thead>
        <tbody>{report.pending.filter(p=>[p.ref,p.container,p.point].some(x=>x?.includes(term))).map(p=><tr key={p.code+":"+p.row+":"+p.ref}>
          <td>{freightAccounts[p.code]} · {p.row}</td><td>{p.ref||"无预约号"}</td><td>{p.container||p.point||"—"}</td><td>{p.reason}</td><td>{usd(p.cents)}</td></tr>)}</tbody></>}
    </table></div>
    </details>
    {review.conflict.length>0&&<p role="alert">本期已有不同的已核定分柜明细（{review.conflict.map(c=>freightAccounts[c]).join("、")}），不能覆盖。</p>}
    {review.booked&&<p role="status">相同金额和分柜明细已登记，无需重复入账。</p>}
  </section>;
}
