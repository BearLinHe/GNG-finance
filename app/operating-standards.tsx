"use client";

import { useEffect, useState } from "react";
import { Pencil, Plus, Save, Trash2, X } from "lucide-react";
import type { ExpenseStandard } from "@/lib/system-db";
import { money } from "@/lib/money";
import { currentAccountingPeriod } from "@/lib/warehouse-accounts";
import WarehouseExpensePeriods from "./warehouse-expense-periods";
import SalesCostImport from "./domestic-profit-import";
import OakDirectQuoteStandards from "./oak-direct-quote-standards";
import { useFinancePageFacts } from "./finance-page-context";

export type StandardCategory = "warehouse" | "transport" | "domestic";

export default function OperatingStandards(props: { category: StandardCategory; onSaved: () => void }) {
  return props.category === "warehouse" ? <WarehouseExpensePeriods onSaved={props.onSaved}/> :
    <OtherPeriods category={props.category} onSaved={props.onSaved}/>;
}

function OtherPeriods({ category, onSaved }: { category: "transport" | "domestic"; onSaved: () => void }) {
  const [rows, setRows] = useState<ExpenseStandard[]>([]);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [entry, setEntry] = useState<{ id?: number; standardName: string; amount: string; periodStart: string; periodEnd: string } | null>(null);
  const label = category === "transport" ? "车队支出" : "国内支出";
  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    fetch("/api/expense-standards?category=" + category, {cache:"no-store"}).then(async res => {
      const data = await res.json(); if (!res.ok) throw new Error(data.error);
      if (active) setRows(data.rows);
    }).catch(err => { if (active) setError(err.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [category, reload]);
  useFinancePageFacts("fees", () => loading || error ? null : { 类别: label, 记录数: rows.length });
  async function write(method: "POST" | "PATCH" | "DELETE", id?: number) {
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/expense-standards" + (id ? "/" + id : ""), { method,
        headers: { "Content-Type": "application/json" }, body: method === "DELETE" ? undefined : JSON.stringify({
          ...entry, category, amount: Number(entry?.amount)
        }) });
      if (!res.ok) throw new Error((await res.json()).error);
      setEntry(null); onSaved(); setReload(n => n + 1);
    } catch (err) { setError(err instanceof Error ? err.message : "保存失败"); }
    finally { setBusy(false); }
  }
  return <section className="period-ledger">
    {category==="transport"?<OakDirectQuoteStandards/>:<SalesCostImport onSaved={onSaved}/>}
    <div className="ledger-caption"><h2>{category==="domestic"?"国内周期公共支出":label+"明细"}</h2><button className="button primary" disabled={busy || !!entry} onClick={() => {
      const p = currentAccountingPeriod();
      setEntry({ standardName: "", amount: "", periodStart: p.start, periodEnd: p.end });
    }}><Plus size={16}/>新增支出</button></div>
    {error && <div role="alert" className="error">{error}</div>}
    {entry && <form className="ledger-toolbar" onSubmit={e => { e.preventDefault(); void write(entry.id ? "PATCH" : "POST", entry.id); }}>
      <label className="field">费用项目<input required maxLength={200} value={entry.standardName} onChange={e => setEntry({...entry, standardName:e.target.value})}/></label>
      <label className="field">开始日期<input required type="date" value={entry.periodStart} onChange={e => setEntry({...entry, periodStart:e.target.value})}/></label>
      <label className="field">结束日期<input required type="date" min={entry.periodStart} value={entry.periodEnd} onChange={e => setEntry({...entry, periodEnd:e.target.value})}/></label>
      <label className="field">金额（USD）<input required type="number" min="0" step="0.01" value={entry.amount} onChange={e => setEntry({...entry, amount:e.target.value})}/></label>
      <button type="button" className="icon-button" title="取消" disabled={busy} onClick={() => setEntry(null)}><X size={16}/></button>
      <button className="button primary" disabled={busy}><Save size={16}/>保存</button>
    </form>}
    <p className="ledger-notice">仅按核算期间内的拆柜数均摊</p>
    <div className="table-wrap"><table className="ledger-table"><thead><tr><th>费用项目</th><th>起止日期</th><th>金额（USD）</th><th>操作</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}><th scope="row">{row.standard_name}</th><td>{row.period_start} 至 {row.period_end}</td><td>{money(row.amount)}</td>
        <td><div className="ledger-actions"><button className="icon-button" title="编辑" disabled={busy || !!entry} onClick={() => setEntry({id:row.id, standardName:row.standard_name, amount:String(row.amount), periodStart:row.period_start!, periodEnd:row.period_end!})}><Pencil size={15}/></button>
          <button className="icon-button" title="删除" disabled={busy || !!entry} onClick={() => { if (window.confirm(`删除“${row.standard_name}”这笔支出？`)) void write("DELETE", row.id); }}><Trash2 size={15}/></button></div></td></tr>)}
        {!rows.length && <tr><td colSpan={4} className="expense-empty">{loading ? "读取中" : "暂无已登记支出"}</td></tr>}
      </tbody></table></div>
  </section>;
}
