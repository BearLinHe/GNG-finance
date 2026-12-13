"use client";

import { useEffect, useRef, useState } from "react";
import { Pencil, RotateCcw, Save, Upload, X } from "lucide-react";
import { money } from "@/lib/money";
import { freightAccounts } from "@/lib/warehouse-freight";
import type { FreightReview } from "@/lib/warehouse-freight-preview";
import { WarehouseFreightPreview } from "./warehouse-freight-preview";
import {oakRentCode,netRentCents,sameRentOffsets,type RentOffsets} from "@/lib/warehouse-accounts";
import { accountTotal, currentAccountingPeriod, leafAccounts, registeredWarehousePeriods, validateAccountRows, validatePeriod, warehouseAccounts, warehousePeriodKey as key,
  type AccountAmount, type WarehouseChange, type WarehousePeriod, type WarehousePreview } from "@/lib/warehouse-accounts";
import { useFinancePageFacts } from "./finance-page-context";
import "./warehouse-expense-periods.css";

type Posted = WarehousePeriod & AccountAmount & {freightTotalCents?:number|null; pending?:{ref:string; cents:number;reason?:string;point?:string;container?:string;row?:number}[];
  periodOnly?:{ref:string;cents:number;reason:string;point?:string}[]};
const url = "/api/warehouse-expense-periods";

async function responseJson<T>(res: Response): Promise<T> {
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || "请求失败");
  return body;
}

export default function WarehouseExpensePeriods({ onSaved }: { onSaved: () => void }) {
  const [posted, setPosted] = useState<Posted[]>([]);
  const [period, setPeriod] = useState<WarehousePeriod>(currentAccountingPeriod);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [rentDraft,setRentDraft]=useState<{rentIncome:string;gotionStorageIncome:string}|null>(null);
  const [importPeriodLocked,setImportPeriodLocked]=useState(false);
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState("");
  const [freight,setFreight]=useState<FreightReview|null>(null);
  const savedPeriod=useRef<WarehousePeriod|null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    setReady(false);
    fetch(url, { cache: "no-store" }).then(responseJson<{ rows: Posted[] }>).then(data => {
      if (!active) return;
      setPosted(data.rows); setReady(true); setError("");
      const latest = registeredWarehousePeriods(data.rows)[0];
      if(savedPeriod.current){setPeriod(savedPeriod.current);savedPeriod.current=null;}
      else if (latest) setPeriod({ start: latest.start, end: latest.end });
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [reload]);

  const periods = registeredWarehousePeriods(posted).map(key);
  const periodRows = posted.filter(r => key(r) === key(period));
  const freightRows = periodRows.filter(r => freightAccounts[r.code]);
  const missingFreight = freightRows.filter(r => r.amount > 0 && r.freightTotalCents == null);
  const existing = new Map(periodRows.map(r => [r.code, r.amount]));
  const oldOffsets=periodRows.find(r=>r.code===oakRentCode)?.rentOffsets;
  const offsets:RentOffsets|undefined=rentDraft
    ? rentDraft.rentIncome.trim()&&rentDraft.gotionStorageIncome.trim()?{rentIncome:Number(rentDraft.rentIncome),gotionStorageIncome:Number(rentDraft.gotionStorageIncome)}:undefined
    : oldOffsets;
  const rawValue = (code: string) => draft[code] ?? existing.get(code)?.toString() ?? "";
  const rows = leafAccounts.flatMap(({ code }) => rawValue(code) !== "" && Number.isFinite(Number(rawValue(code))) ?
    [{ code, amount: Number(rawValue(code)) }] : []);
  const rentGross=rawValue(oakRentCode);
  const changes: WarehouseChange[] = Object.entries(rentDraft?{...draft,[oakRentCode]:rentGross}:draft).map(([code, value]) => ({
    code, previous: existing.get(code) ?? null, amount: value === "" ? null : Number(value),
    ...(code===oakRentCode&&offsets?{rentOffsets:offsets,previousRentOffsets:oldOffsets}:{}),
  })).filter(c => c.amount !== c.previous || (c.rentOffsets && !sameRentOffsets(c.rentOffsets,oldOffsets)));
  const total = (code: string) => !ready ? "—" : rows.some(r => r.code.startsWith(code + ".")) ? money(accountTotal(code, rows)) : "未登记";
  useFinancePageFacts("fees", () => ready && !editing ? { 类别: "仓库支出", 周期: period, 已登记明细数: rows.length,
    成本合计: total("107.2"), 费用合计: total("107.3") } : null);

  function cancel() { setDraft({});setRentDraft(null);setImportPeriodLocked(false); setEditing(false); setSource(""); setNotice(""); setError(""); setFreight(null); }
  function switchPeriod(next: WarehousePeriod) {
    if (editing && !source && changes.length && !window.confirm("放弃尚未保存的修改，切换周期？")) return;
    if (!source) { setDraft({});setRentDraft(null); setNotice(""); setError(""); }
    setPeriod(next);
  }
  async function preview(input: File) {
    setBusy(true); setError(""); setNotice("");
    try {
      const data = new FormData(); data.set("file", input);
      const preview = await responseJson<WarehousePreview & {freight:FreightReview|null}>(await fetch(url, { method: "POST", body: data }));
      setFreight(preview.freight);
      setDraft(Object.fromEntries(preview.rows.map(r => [r.code, String(r.amount)])));
      const parsed=preview.rows.find(r=>r.code===oakRentCode)?.rentOffsets;
      setRentDraft(parsed?{rentIncome:String(parsed.rentIncome),gotionStorageIncome:String(parsed.gotionStorageIncome)}:null);
      setImportPeriodLocked(!!preview.period);
      setPeriod(preview.period ?? { start: "", end: "" });
      setSource(input.name); setEditing(true);
      setNotice(preview.freight?`已读取 ${preview.rows.length} 项周期科目。下方为分柜预览，待核金额不计入任何柜。`:
        `已识别 ${preview.rows.length} 项周期科目。未识别到运费明细页，本次仅登记科目总额。`);
    } catch (err) { setError(err instanceof Error ? err.message : "无法读取文件"); }
    finally { setBusy(false); }
  }
  async function save(onlyRent=false) {
    setError(""); setBusy(true);
    try {
      validatePeriod(period);
      if(freight&&!onlyRent){
        await responseJson(await fetch(url,{method:"PUT",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({freight:{draft:freight.draft,signature:freight.signature}})}));
        savedPeriod.current=period;cancel();setNotice("周期科目及分柜明细已登记，待核运费未计入任何柜。");
        setReload(n=>n+1);onSaved();return;
      }
      const selection=onlyRent?changes.filter(c=>c.code===oakRentCode):changes;
      if(rentDraft && rentGross!=="" && !offsets)throw new Error("请同时填写两项租金抵扣，无收入请填 0");
      validateAccountRows(selection.map(c => ({ ...c, amount: c.amount ?? 0 })));
      await responseJson(await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period, changes:selection, source }) }));
      const changed = new Set(selection.map(c => c.code));
      setPosted(old => [...old.filter(r => key(r) !== key(period) || !changed.has(r.code)),
        ...selection.flatMap(c => c.amount === null ? [] : [{ ...old.find(r=>key(r)===key(period)&&r.code===c.code), ...period, code: c.code, amount: c.amount, ...(c.rentOffsets?{rentOffsets:c.rentOffsets}:{}) }])]);
      onSaved(); cancel(); setNotice(onlyRent?"本期仓租及抵扣已保存，其他支出和运费未改动。":"仓库支出科目金额已保存。");
    } catch (err) { setError(err instanceof Error ? err.message : "保存失败"); }
    finally { setBusy(false); }
  }
  return <section className="period-ledger">
    <div className="ledger-toolbar">
      <div className="field"><label htmlFor="wh-period">已登记周期</label>
        <select id="wh-period" disabled={busy||importPeriodLocked} value={periods.includes(key(period)) ? key(period) : ""}
          onChange={e => { const [start,end] = e.target.value.split("/"); switchPeriod(start ? {start,end} : currentAccountingPeriod()); }}>
          <option value="">自定义周期</option>{periods.map(p => <option key={p} value={p}>{p.replace("/", " 至 ")}</option>)}
        </select></div>
      <div className="field"><label htmlFor="wh-start">开始日期</label><input type="date" id="wh-start" disabled={busy||importPeriodLocked}
        value={period.start} onChange={e => switchPeriod({ ...period, start: e.target.value })}/></div>
      <div className="field"><label htmlFor="wh-end">结束日期</label><input type="date" id="wh-end" disabled={busy||importPeriodLocked}
        value={period.end} onChange={e => switchPeriod({ ...period, end: e.target.value })}/></div>
      <div className="ledger-actions">
        <input hidden type="file" accept=".xlsx" ref={file} onChange={e => { const selected = e.target.files?.[0]; e.target.value = ""; if (selected) void preview(selected); }}/>
        {editing ? <>
          <button className="button ghost" disabled={busy} onClick={cancel}><X size={16}/>取消</button>
          <button className="button primary" disabled={!ready || busy || (freight?freight.booked||!!freight.conflict.length:!changes.length) || !period.start || !period.end || period.start > period.end} onClick={() => void save()}><Save size={16}/>{busy ? "保存中" : freight?"确认分柜并入账":`确认保存（${changes.length}）`}</button>
        </> : <>
          <button className="button ghost" disabled={!ready || busy} onClick={() => { setEditing(true); setNotice(""); }}><Pencil size={16}/>手工录入</button>
          <button className="button primary" disabled={!ready || busy} onClick={() => file.current?.click()}><Upload size={16}/>{busy ? "读取中" : "导入 Excel"}</button>
        </>}
      </div>
    </div>
    {error && <div role="alert" className="error">{error} <button className="icon-button" title="重新读取" disabled={busy} onClick={() => {
      if (!changes.length || window.confirm("放弃未保存的修改并重新读取？")) { cancel(); setReload(n => n + 1); }
    }}><RotateCcw size={15}/></button></div>}
    {notice && <p className="ledger-notice" role="status">{source && <strong>{source} · </strong>}{notice}</p>}
    {rentGross!==""&&<div className="ledger-notice">
      <strong>拆柜租金分摊</strong>{" · "}{offsets
        ? `仓库租金 ${money(Number(rentGross))} − 仓租收入 ${money(offsets.rentIncome)} − 仓储收入-其他（仅 Gotion） ${money(offsets.gotionStorageIncome)} = ${money(netRentCents(Number(rentGross),offsets)/100)}`
        : "两项收入抵扣尚未登记，现有账期暂按原登记毛额分摊。"}
      {editing&&!source&&<div className="ledger-toolbar">{([["rentIncome","仓租收入"],["gotionStorageIncome","仓储收入-其他（仅 Gotion）"]] as const).map(([k,label])=>
        <label key={k} className="field">{label}<input type="number" min="0" step="0.01" disabled={busy}
          value={rentDraft?.[k]??oldOffsets?.[k]??""} onChange={e=>setRentDraft({...{rentIncome:String(oldOffsets?.rentIncome??""),gotionStorageIncome:String(oldOffsets?.gotionStorageIncome??"")},...rentDraft,[k]:e.target.value})}/></label>)}</div>}
      {editing&&source&&ready&&importPeriodLocked&&existing.has(oakRentCode)&&changes.some(c=>c.code===oakRentCode&&c.rentOffsets)&&
        <button type="button" className="button ghost" disabled={busy} onClick={()=>void save(true)}>仅确认本期仓租分摊</button>}
    </div>}
    {freight&&<WarehouseFreightPreview review={freight}/>}
    {ready && !editing && freightRows.map(r=>!!r.periodOnly?.length&&<details key={r.code} className="ledger-notice">
      <summary>{freightAccounts[r.code]}仅计周期 {r.periodOnly.length} 笔 · {money(r.periodOnly.reduce((s,p)=>s+p.cents,0)/100)}</summary>
      {r.periodOnly.map((p,i)=><p key={i}>{p.ref} · {p.point} · {money(p.cents/100)} · {p.reason}</p>)}</details>)}
    {ready && !editing && missingFreight.length > 0 && <p className="ledger-notice">
      运费已含在周期支出中，尚未计入单柜：{missingFreight.map(r => freightAccounts[r.code] + " " + money(r.amount)).join("、")}。
      上传含运费明细的损益表可预览分柜金额。
    </p>}
    {ready && !editing && freightRows.filter(r => r.freightTotalCents != null).map(r=>
      r.freightTotalCents !== Math.round(r.amount*100)
        ? <p className="ledger-notice" key={r.code}>{freightAccounts[r.code]}：分柜明细与科目金额不符，暂不计入单柜。</p>
        : !!r.pending?.length && <details key={r.code} className="ledger-notice"><summary>{freightAccounts[r.code]}待核 {r.pending.length} 笔 · {money(r.pending.reduce((s,p)=>s+p.cents,0)/100)}</summary>
          {r.pending.map((p,i)=><p key={i}>{p.ref||"无预约号"} · {p.container||p.point} · {money(p.cents/100)} · {p.reason||"待确定归属"}{p.row?` · 财务第 ${p.row} 行`:""}</p>)}</details>)}
    {ready && !editing && !busy && !error && !notice && existing.size === 0 && period.start && period.end &&
      <p className="ledger-notice" role="status">{period.start > period.end ? "结束日期不能早于开始日期。" :
        `${period.start} 至 ${period.end} 暂无已保存的仓库支出，可导入 Excel 或手工录入。`}</p>}
    {editing && changes.some(c => c.amount === null) && <p className="ledger-notice">确认后将移除已清空的科目：{changes.filter(c => c.amount === null).map(c => c.code).join("、")}</p>}
    <div className="ledger-summary">
      <div><span>成本合计</span><strong>{total("107.2")}</strong></div>
      <div><span>费用合计</span><strong>{total("107.3")}</strong></div>
      <div><span>{editing ? "预览支出合计" : "周期支出合计"}</span><strong>{!ready ? "—" : rows.length ? money(accountTotal("107", rows)) : "未登记"}</strong></div>
    </div>
    <div className="ledger-caption"><h2>仓库支出明细</h2><span>{!ready && !error ? "读取中" : `${rows.length} / ${leafAccounts.length} 项已${editing ? "填写" : "登记"}`} · 运费按柜计入，其他支出按周期拆柜数均摊</span></div>
    <table className="ledger-table"><thead><tr><th>科目 / 编码</th><th>周期金额（USD）</th></tr></thead>
      <tbody>{warehouseAccounts.map(({code, name, leaf}) => {
        const depth = code.split(".").length - 2;
        return <tr key={code} className={depth === 0 ? "ledger-section" : leaf ? "" : "ledger-group"}>
          <th scope="row" style={{ paddingInlineStart: 12 + depth * 14 }}><span>{name}</span> <small>{code}{freightAccounts[code] ? " · 按柜实账" : ""}</small></th>
          <td>{leaf && editing && freight ? (rawValue(code)===""?"—":money(Number(rawValue(code)))) : leaf && editing ? <input type="number" step="0.01" min="0" aria-label={name + " 金额"} placeholder="未登记"
            disabled={busy} value={rawValue(code)} onChange={e => setDraft(old => ({...old, [code]: e.target.value}))}/> :
            leaf ? existing.has(code) ? money(existing.get(code)!) : "—" : total(code)}</td>
        </tr>;
      })}</tbody>
    </table>
  </section>;
}
