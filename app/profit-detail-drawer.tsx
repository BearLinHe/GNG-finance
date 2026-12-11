"use client";
import {useEffect,useRef} from "react";
import {X} from "lucide-react";
import {formatDate,sourceInvoiceStatusLabels,sourceInvoiceTypeLabels,receivableStatusLabels} from "@/lib/profit-detail-display";
import type {ExpenseDisplayLine} from "@/lib/container-expense-groups";
import type {MixSite} from "@/lib/container-destination-mix";
import ContainerDestinationMix from "./container-destination-mix";
import ContainerExpenseBreakdown from "./container-expense-breakdown";

type Invoice={id:number;number:string;type:string;status:string;settlement:string|null;amount:string};
type Detail={
  site:MixSite;id:number;container:string;customer:string|null;mode:string;rejection?:boolean;
  income:string;expense:string;profit:string;tone:string;dates:(string|null)[];
  invoices:Invoice[];lines:ExpenseDisplayLine[];expenseDescription:string;expenseStatus:string;close:()=>void;
};
export default function ProfitDetailDrawer(p:Detail){
  const el=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=el.current,overflow=document.body.style.overflow;
    d?.showModal();document.body.style.overflow="hidden";
    return ()=>{d?.close();document.body.style.overflow=overflow;};},[]);
  return <dialog ref={el} className="initial-inspector profit-inspector profit-detail-dialog" aria-label={p.container+" 盈亏详情"}
    onCancel={p.close} onClick={e=>{if(e.target!==el.current)return;const b=el.current!.getBoundingClientRect();
      if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)p.close();}}>
    <div className="inspector-titlebar"><div><h2>单柜盈亏详情</h2><span>收入取全部有效账单，支出按标准自动匹配</span></div>
      <button type="button" className="drawer-close" aria-label="关闭盈亏详情" title="关闭" onClick={p.close}><X size={18}/></button></div>
    <div className="inspector-body">
      <div className="profit-detail-hero"><div><span className={"mode-tag"+(p.rejection?" rejection-unload":"")}>{p.mode}</span><h3>{p.container}</h3><p>{p.customer||"未关联客户"}</p></div>
        <div className={"profit-detail-result "+p.tone}><span>净盈亏</span><strong>{p.profit}</strong></div></div>
      <div className="profit-equation"><div className="income"><span>账单收入</span><strong>{p.income}</strong></div><i>−</i>
        <div className="expense"><span>匹配支出</span><strong>{p.expense}</strong></div><i>=</i>
        <div className={p.tone}><span>净盈亏</span><strong>{p.profit}</strong></div></div>
      <div className="inspector-dates">{["订单日期","ETA","提柜日期","还柜日期"].map((label,i)=><div key={label}><span>{label}</span><strong>{formatDate(p.dates[i])}</strong></div>)}</div>
      <ContainerDestinationMix key={p.id} site={p.site} id={p.id}/>
      <div className="inspector-section-head"><div><h4>收入明细</h4><p>同一柜号下全部非作废源系统账单</p></div><strong>{p.invoices.length} 张</strong></div>
      <div className="source-invoice-list compact">{p.invoices.map(b=><div className={"source-invoice-row "+b.status} key={b.id}>
        <div className="source-invoice-main"><div className="source-invoice-heading">
          <span className={"invoice-type-tag "+b.type}>{sourceInvoiceTypeLabels[b.type]||b.type||"其他"}</span><strong>{b.number}</strong></div>
          <div className="source-invoice-statuses"><span className={"invoice-status-badge "+b.status}>{sourceInvoiceStatusLabels[b.status]||b.status||"状态未填"}</span>
          <span className={"settlement-label "+(b.settlement||"none")}>{b.settlement?receivableStatusLabels[b.settlement]||b.settlement:"未进入应收"}</span></div></div>
        <div className="source-invoice-amount"><strong>{b.amount}</strong></div></div>)}
        {!p.invoices.length&&<div className="inspector-empty">源系统尚无有效账单</div>}</div>
      <div className="inspector-section-head"><div><h4>支出明细</h4><p>{p.expenseDescription}</p></div><strong>{p.expenseStatus}</strong></div>
      <ContainerExpenseBreakdown lines={p.lines}/>
      <div className="inspector-footer"><span className="readonly-note">{p.site==="sav"?"源数据库只读；基础报价为试算，未计入已登记支出":"源数据库只读；支出由本系统标准自动计算"}</span></div>
    </div>
  </dialog>;
}
