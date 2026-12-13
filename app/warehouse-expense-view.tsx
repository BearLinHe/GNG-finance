"use client";

import { useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, RefreshCw, Upload } from "lucide-react";
import { money } from "@/lib/money";
import type { WarehousePeriod } from "@/lib/warehouse-accounts";
import "./warehouse-expense-periods.css";

type Option = WarehousePeriod & { value: string; confirmed?: boolean };
export function WarehouseToolbar({ id, periods, value, busy, locked, onChange, onImport, onRefresh, custom, children }: {
  id: string; periods: Option[]; value: string; busy: boolean; locked?: boolean;
  onChange: (value: string) => void; onImport?: (file: File) => void; onRefresh?: () => void;
  custom?: ReactNode; children?: ReactNode;
}) {
  const file = useRef<HTMLInputElement>(null);
  const sorted = [...periods].sort((a,b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  return <div className="toolbar warehouse-toolbar">
    <div className="field">
      <label htmlFor={id}>核算周期</label>
      <select id={id} disabled={busy || locked} value={value} onChange={e => onChange(e.target.value)}>
        {sorted.map(p => <option key={p.value} value={p.value}>{p.start} 至 {p.end}{p.confirmed === false ? " · 预览" : ""}</option>)}
        {custom && <option value="">自定义周期</option>}
      </select>
    </div>
    {!value && custom}
    <div className="ledger-actions">
      {onImport && <>
        <input type="file" ref={file} hidden accept=".xlsx" onChange={e => {
          const selected=e.target.files?.[0]; e.target.value=""; if(selected) onImport(selected);
        }}/>
        <button type="button" className="button primary" disabled={busy} onClick={() => file.current?.click()}><Upload size={15}/>导入 Excel</button>
      </>}
      {children}
      {onRefresh && <button type="button" className="button ghost" title="刷新" aria-label="刷新" disabled={busy} onClick={onRefresh}><RefreshCw size={15}/></button>}
    </div>
  </div>;
}

export type PendingFreight = {
  label: string; ref: string; point?: string; container?: string; row?: number; cents: number; reason?: string;
};
export function WarehouseSummary({ cost, expense, total, source, status, pending, periodOnlyCents }: {
  cost:string; expense:string; total:string; source:string; status:string; pending:PendingFreight[] | null;
  periodOnlyCents?:number;
}) {
  const items = [
    ["成本合计",cost,source],
    ["费用合计",expense,"仅取支出科目"],
    ["周期支出合计",total,status],
    ["待核运费",pending ? money(pending.reduce((sum,p)=>sum+p.cents,0)/100) : "—",
      pending ? pending.length+" 条待核明细"+(periodOnlyCents?" · 仅计周期 "+money(periodOnlyCents/100):"") : "暂无分柜明细"],
  ];
  return <div className="profit-overview warehouse-overview">
    {items.map(([label,value,sub])=><div className="profit-overview-item" key={label}>
      <span>{label}</span><strong>{value}</strong><small>{sub}</small>
    </div>)}
  </div>;
}

export function expenseBasis(code:string, shared:string) {
  switch(code.slice(3)) {
    case ".2.1.1": return "按柜号";
    case ".2.1.2": return "多卸按整车排车板数；单卸按预约排车板数";
    case ".2.2.1": return "按预约排车板数";
    default: return shared;
  }
}

type ExpenseRow = { label: string; code: string; basis?: string; amount: ReactNode; group?: "section" | "group" };
export function WarehouseDetails({ accounts, pending }: {accounts: ExpenseRow[]; pending: PendingFreight[] | null}) {
  const [review,setReview] = useState(false);
  const [subtotals,setSubtotals] = useState(false);
  const [page,setPage] = useState(1);
  const reviewing = review && !!pending;
  const count = reviewing ? pending.length : accounts.filter(a=>!a.group).length;
  const pages = reviewing ? Math.max(1, Math.ceil(count/50)) : 1;
  const headings = reviewing ? ["费用项目","原表行","预约 / 柜号","待核原因","金额（USD）"] : ["费用项目","科目编码","计入方式","周期金额（USD）"];
  return <section className="panel warehouse-details">
    <div className="panel-head">
      <h2 className="panel-title">{reviewing ? "待核运费" : "仓库支出明细"}</h2>
      <div className="ledger-actions">
        {!reviewing&&accounts.some(a=>a.group)&&<label><input type="checkbox" checked={subtotals}
          onChange={e=>setSubtotals(e.target.checked)}/> 显示小计</label>}
        {pending && <button type="button" className="button ghost" onClick={()=>{setReview(!review);setPage(1);}}>
          {reviewing ? "返回支出明细" : "待核对 · "+pending.length}
        </button>}
      </div>
    </div>
    <div className="table-wrap" key={String(reviewing)+page}>
      <table className="warehouse-details-table">
        <thead><tr>{headings.map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead>
        <tbody>{reviewing ? pending.slice((page-1)*50,page*50).map((p,i)=><tr key={i}>
          <td>{p.label}</td><td>{p.row??"—"}</td>
          <td>{[p.ref,p.container,p.point].filter(Boolean).join(" · ")||"—"}</td>
          <td>{p.reason||"待确定归属"}</td><td>{money(p.cents/100)}</td>
        </tr>) : accounts.filter(a=>subtotals||!a.group).map(a=><tr key={a.code} className={a.group && "ledger-"+a.group}>
          <td>{a.label}</td><td>{a.code}</td><td>{a.basis}</td><td>{a.amount}</td>
        </tr>)}
        {!count && <tr><td colSpan={headings.length}>{reviewing ? "本期没有待核对的运费" : "没有符合条件的明细"}</td></tr>}
        </tbody>
      </table>
    </div>
    <div className="pagination"><span className="pagination-info">共 {count} 条</span>
      {pages>1 && <>
        <button type="button" className="icon-button" title="上一页" aria-label="上一页" disabled={page<=1} onClick={()=>setPage(page-1)}><ChevronLeft size={15}/></button>
        <span>{page} / {pages}</span>
        <button type="button" className="icon-button" title="下一页" aria-label="下一页" disabled={page>=pages} onClick={()=>setPage(page+1)}><ChevronRight size={15}/></button>
      </>}
    </div>
  </section>;
}
