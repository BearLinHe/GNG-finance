"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Pencil, RotateCcw, Save, X } from "lucide-react";
import { money } from "@/lib/money";
import { freightAccounts } from "@/lib/warehouse-freight";
import type { FreightReview } from "@/lib/warehouse-freight-preview";
import { WarehouseFreightPreview } from "./warehouse-freight-preview";
import {oakRentCode,netRentCents,sameRentOffsets,type RentOffsets} from "@/lib/warehouse-accounts";
import { accountTotal, currentAccountingPeriod, leafAccounts, registeredWarehousePeriods, validateAccountRows, validatePeriod, warehouseAccounts, warehousePeriodKey as key,
  type AccountAmount, type WarehouseChange, type WarehousePeriod, type WarehousePreview } from "@/lib/warehouse-accounts";
import { useFinancePageFacts } from "./finance-page-context";
import { WarehouseToolbar, WarehouseSummary, WarehouseDetails, expenseBasis, type PendingFreight } from "./warehouse-expense-view";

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
  const [custom,setCustom]=useState(false);
  const [notes,setNotes]=useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState("");
  const [freight,setFreight]=useState<FreightReview|null>(null);
  const savedPeriod=useRef<WarehousePeriod|null>(null);
  const priorPeriod=useRef<WarehousePeriod|null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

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

  const periods = registeredWarehousePeriods(posted).map(p=>({...p,value:key(p),confirmed:true}));
  if (importPeriodLocked) {
    const match=periods.find(p=>p.value===key(period));
    if(match)match.confirmed=false;
    else periods.push({...period,value:key(period),confirmed:false});
  }
  const periodValue=!custom&&periods.some(p=>p.value===key(period))?key(period):"";
  const periodRows = posted.filter(r => key(r) === key(period));
  const freightRows = periodRows.filter(r => freightAccounts[r.code]);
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

  function cancel() { setDraft({});setRentDraft(null);setImportPeriodLocked(false); setEditing(false); setSource(""); setNotice(""); setError(""); setFreight(null); setNotes([]);setCustom(false); }
  function switchPeriod(next: WarehousePeriod, isCustom=true) {
    if (editing && !source && changes.length && !window.confirm("放弃尚未保存的修改，切换周期？")) return;
    if (!source) { setDraft({});setRentDraft(null); setNotice(""); setError(""); }
    setCustom(isCustom);setPeriod(next);
  }
  async function preview(input: File) {
    setBusy(true); setError(""); setNotice("");
    try {
      const data = new FormData(); data.set("file", input);
      const preview = await responseJson<WarehousePreview & {freight:FreightReview|null}>(await fetch(url, { method: "POST", body: data }));
      priorPeriod.current=period;
      setFreight(preview.freight);
      setCustom(false);setNotes(preview.notes??[]);
      setDraft(Object.fromEntries(preview.rows.map(r => [r.code, String(r.amount)])));
      const parsed=preview.rows.find(r=>r.code===oakRentCode)?.rentOffsets;
      setRentDraft(parsed?{rentIncome:String(parsed.rentIncome),gotionStorageIncome:String(parsed.gotionStorageIncome)}:null);
      setImportPeriodLocked(!!preview.period);
      setPeriod(preview.period ?? { start: "", end: "" });
      setSource(input.name); setEditing(true);
      setNotice(preview.freight?`已读取 ${preview.rows.length} 项周期科目。下方为分柜预览，待核金额不计入任何柜。`:
        `已识别 ${preview.rows.length} 项周期科目。未识别到运费明细页，本次仅登记科目总额。`);
    } catch (err) { setError(input.name+" 导入失败："+(err instanceof Error ? err.message : "无法读取文件")); }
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
  const pending:PendingFreight[]|null=freight
    ? Object.entries(freight.draft.groups).flatMap(([code,g])=>g.pending.map(p=>({...p,label:freightAccounts[code]})))
    : !ready || editing || !periodRows.length ? null : freightRows.flatMap<PendingFreight>(r=>{
      const label=freightAccounts[r.code],cents=Math.round(r.amount*100);
      if(r.freightTotalCents!==cents && (cents || r.freightTotalCents!=null))
        return [{label,ref:r.code,cents,reason:r.freightTotalCents==null?"缺少运费明细，暂未计入单柜":"分柜明细与科目金额不符，暂不计入单柜"}];
      return (r.pending??[]).map(p=>({...p,label}));
    });
  const periodOnlyCents=(freight?Object.values(freight.draft.groups):freightRows)
    .flatMap(g=>g.periodOnly??[]).reduce((sum,p)=>sum+p.cents,0);
  const reloadPeriod=()=>{savedPeriod.current=period;setReload(n=>n+1);};
  const visibleAccounts=editing&&!freight ? warehouseAccounts : warehouseAccounts.filter(({code,leaf})=>
    leaf ? rawValue(code)!=="" : rows.some(r=>r.code.startsWith(code+".")));
  return <section className="warehouse-workspace">
    <WarehouseToolbar id="wh-period" periods={periods} value={periodValue} busy={busy||!ready} locked={importPeriodLocked}
      onChange={v=>{const [start,end]=v.split("/");switchPeriod(start?{start,end}:currentAccountingPeriod(),!v);}}
      custom={<>
        <div className="field"><label htmlFor="wh-start">开始日期</label><input type="date" id="wh-start" disabled={busy}
          value={period.start} onChange={e=>switchPeriod({...period,start:e.target.value})}/></div>
        <div className="field"><label htmlFor="wh-end">结束日期</label><input type="date" id="wh-end" disabled={busy}
          value={period.end} onChange={e=>switchPeriod({...period,end:e.target.value})}/></div>
      </>}
      onImport={editing?undefined:f=>void preview(f)} onRefresh={editing?undefined:reloadPeriod}>
      {editing ? <>
        <button className="button primary" disabled={!ready || busy || (freight?freight.booked||!!freight.conflict.length:!changes.length) || !period.start || !period.end || period.start > period.end} onClick={() => void save()}>
          {source?<Check size={15}/>:<Save size={15}/>}{busy?"保存中":source?"确认登记":`确认保存（${changes.length}）`}
        </button>
        <button className="button ghost" disabled={busy} onClick={()=>{
          if(source&&priorPeriod.current)setPeriod(priorPeriod.current);
          cancel();
        }}><X size={15}/>取消</button>
      </> : <button className="button ghost" disabled={!ready||busy} onClick={()=>{setEditing(true);setNotice("");}}><Pencil size={15}/>手工录入</button>}
    </WarehouseToolbar>
    {error && <div role="alert" className="error">{error} <button className="icon-button" title="重新读取" disabled={busy} onClick={() => {
      if (!changes.length || window.confirm("放弃未保存的修改并重新读取？")) { cancel(); setReload(n => n + 1); }
    }}><RotateCcw size={15}/></button></div>}
    {busy&&!editing&&<p className="ledger-notice" role="status">正在读取 Excel…</p>}
    {notice && <p className="ledger-notice" role="status">{notice}</p>}
    <WarehouseSummary cost={total("107.2")} expense={total("107.3")}
      total={!ready?"—":rows.length?money(accountTotal("107",rows)):"未登记"}
      source={source||(!ready?"读取中":rows.length+" / "+leafAccounts.length+" 项已"+(editing?"填写":"登记"))}
      status={!ready?"读取中":editing?"待确认":rows.length?"已登记":"未登记"} pending={pending} periodOnlyCents={periodOnlyCents}/>
    {notes.map((note,i)=><p className="ledger-notice" key={i}>{note}</p>)}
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
    {ready && !editing && !busy && !error && !notice && existing.size === 0 && period.start && period.end &&
      <p className="ledger-notice" role="status">{period.start > period.end ? "结束日期不能早于开始日期。" :
        `${period.start} 至 ${period.end} 暂无已保存的仓库支出，可导入 Excel 或手工录入。`}</p>}
    {editing && changes.some(c => c.amount === null) && <p className="ledger-notice">确认后将移除已清空的科目：{changes.filter(c => c.amount === null).map(c => c.code).join("、")}</p>}
    {ready&&<WarehouseDetails key={key(period)+":"+editing} pending={pending} accounts={visibleAccounts.map(({code,name,leaf})=>({
      code,label:name,group:leaf?undefined:code.split(".").length===2?"section":"group",
      basis:leaf?expenseBasis(code,code===oakRentCode&&offsets?"扣除仓租及 Gotion 仓储收入后按拆柜数均摊":"按周期拆柜数均摊"):undefined,
      amount:!leaf?total(code):editing&&!freight?
        <input type="number" step="0.01" min="0" aria-label={name+" 金额"} placeholder="未登记" disabled={busy}
          value={rawValue(code)} onChange={e=>setDraft(old=>({...old,[code]:e.target.value}))}/>:
        rawValue(code)===""?"—":money(Number(rawValue(code))),
    }))}/>}
  </section>;
}
