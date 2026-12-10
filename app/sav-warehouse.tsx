"use client";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, RefreshCw, Upload, X } from "lucide-react";
import type { SavBill } from "@/lib/sav-warehouse-ledger";
import SavProfitList, { balanceTone, type SavProfitRow as Row } from "./sav-profit-list";
import ContainerDestinationMix from "./container-destination-mix";

type Period={start:string;end:string;confirmed:boolean};
type Account={code:string;label:string;cents:number};
type Pending={label:string;ref:string;point?:string;container?:string;row:number;cents:number;reason:string};
type Data={periods:Period[];start:string;source:string;confirmed:boolean;digest:string;count:number;cost:number;expense:number;shared:number;accounts:Account[];pending:Pending[];rows?:Row[]};
type Detail={bills:SavBill[];lines:{label:string;basis:string;cents:number}[]};
const usd=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const money=(v:number|null)=>v===null?"待核算":usd.format(v/100);
const url="/api/sav-accounting/warehouse";
async function read<T>(res:Response):Promise<T>{const j=await res.json();if(!res.ok)throw new Error(j.error||"读取失败");return j;}
function Summary({items}:{items:[string,string,string][]}){
  return <div className="profit-overview">{items.map(([label,value,sub])=><div className="profit-overview-item" key={label}><span>{label}</span><strong>{value}</strong><small>{sub}</small></div>)}</div>;
}
function Drawer({row,start,close}:{row:Row;start:string;close:()=>void}){
  const el=useRef<HTMLDialogElement>(null),[data,setData]=useState<Detail|null>(null),[error,setError]=useState("");
  useEffect(()=>{const modal=el.current;modal?.showModal();return ()=>modal?.close();},[]);
  useEffect(()=>{const ac=new AbortController();fetch(url+"?period="+start+"&id="+row.id,{signal:ac.signal}).then(read<Detail>).then(setData).catch(e=>{if(!ac.signal.aborted)setError(e.message);});return ()=>ac.abort();},[row.id,start]);
  return <dialog ref={el} className="initial-inspector profit-inspector sav-warehouse-drawer" onCancel={close} onClick={e=>{if(e.target===el.current&&e.clientX<el.current!.getBoundingClientRect().left)close();}} aria-label="单柜盈亏详情">
    <div className="inspector-titlebar"><h2>单柜盈亏详情</h2><button className="drawer-close" aria-label="关闭详情" onClick={close}><X size={18}/></button></div>
    <div className="inspector-body"><div className="profit-detail-hero"><div><span className="mode-tag">拆柜</span><h3>{row.container}</h3><p>{row.customer}</p></div><div className={"profit-detail-result "+balanceTone(row.balance)}><span>收入减已匹配支出</span><strong>{money(row.balance)}</strong></div></div>
    <div className="profit-equation"><div className="income"><span>账单收入</span><strong>{money(row.income)}</strong></div><b>−</b><div className="expense"><span>匹配支出</span><strong>{row.lineCount?money(row.expense):"未登记"}</strong></div><b>=</b><div className={balanceTone(row.balance)}><span>盈亏差额</span><strong>{money(row.balance)}</strong></div></div>
    <ContainerDestinationMix site="sav" id={row.id}/>
    <div className="inspector-section-head"><h4>收入明细</h4><strong>{row.bills} 张有效源账单</strong></div>
    {error?<p role="alert">{error}</p>:!data?<p role="status">读取中…</p>:<>
    {data.bills.map((b,i)=><div className="matched-expense-row" key={i}><strong>{b.invoice}</strong><span>源系统账单 · {b.currency}</span><strong>{b.currency==="USD"?money(b.cents):"待核对"}</strong></div>)}
    <div className="inspector-section-head"><h4>支出明细</h4><strong>{money(row.expense)}</strong></div>
    <div className="matched-expense-list"><div className="matched-expense-columns"><span>费用项目</span><span>计入依据</span><span>计入金额</span></div>
    {data.lines.map((l,i)=><div className="matched-expense-row" key={i}><strong className="matched-expense-name">{l.label}</strong><span className="matched-expense-basis">{l.basis}</span><strong className="matched-expense-amount">{money(l.cents)}</strong></div>)}</div></>}</div>
  </dialog>;
}
export default function SavWarehouse({expenses,revision=0}:{expenses:boolean;revision?:number}){
  const [period,setPeriod]=useState(""),[rev,refresh]=useState(0),[data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [page,setPage]=useState(1),[selected,select]=useState<Row|null>(null),[pending,showPending]=useState(false);
  const file=useRef<HTMLInputElement>(null);
  useEffect(()=>{const ac=new AbortController();setData(null);setError("");setPage(1);select(null);
    fetch(url+"?period="+period+"&view="+(expenses?"expenses":"profit"),{signal:ac.signal,cache:"no-store"}).then(read<Data>).then(setData).catch(e=>{if(!ac.signal.aborted)setError(e.message);});
    return ()=>ac.abort();},[period,expenses,rev,revision]);
  async function post(f?:File){
    const form=new FormData();if(f)form.set("file",f);else if(!data||!window.confirm("确认登记本期已匹配支出？待核对金额不会计入任何柜。"))return;
    setBusy(true);setError("");
    try{const res=await read<{start?:string}>(await fetch(url,f?{method:"POST",body:form}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({start:data!.start,digest:data!.digest})}));
      if(res.start)setPeriod(res.start);refresh(n=>n+1);
    }catch(e){setError((e as Error).message);}finally{setBusy(false);if(file.current)file.current.value="";}
  }
  const p=data?.periods.find(x=>x.start===data.start);
  if(!expenses)return <><SavProfitList data={data} period={period} changePeriod={setPeriod} onSelect={select} error={error}/>{selected&&data&&<Drawer key={selected.id} row={selected} start={data.start} close={()=>select(null)}/>}</>;
  const count=(pending?data?.pending?.length:data?.accounts?.length)||0,totalPages=Math.max(1,Math.ceil(count/50));
  const slice=<T,>(a:T[])=>a.slice((page-1)*50,page*50);
  return <>
    <div className="toolbar initial-toolbar sav-warehouse-toolbar"><div className="field"><label htmlFor="sav-warehouse-period">核算周期</label><select id="sav-warehouse-period" value={data?.start||period} onChange={e=>setPeriod(e.target.value)}>{data?.periods.map(p=><option key={p.start} value={p.start}>{p.start} 至 {p.end}{p.confirmed?"":" · 预览"}</option>)}</select></div>
    <input ref={file} type="file" hidden accept=".xlsx" onChange={e=>{if(e.target.files?.[0])void post(e.target.files[0]);}}/>
    <button className="button primary" disabled={busy} onClick={()=>file.current?.click()}><Upload size={15}/>导入 Excel</button>
    {p&&!p.confirmed?<button className="button ghost" disabled={busy} onClick={()=>void post()}><Check size={15}/>确认登记</button>:null}
    <button className="button ghost" aria-label="刷新" onClick={()=>refresh(n=>n+1)} disabled={busy}><RefreshCw size={15}/></button></div>
    {error?<p className="error" role="alert">{error}</p>:null}{busy?<p role="status">处理中…</p>:null}
    {!data?(!error&&<p className="muted" role="status">正在读取 SAV 核算…</p>):!p?<p className="muted">尚无已上传的仓库支出周期</p>:<>
    <Summary items={[["成本合计",money(data.cost),data.source],["费用合计",money(data.expense),"仅取支出科目"],["周期支出合计",money(data.cost+data.expense),p.confirmed?"已登记":"待确认"],["未分柜运费",money(data.pending.reduce((s,x)=>s+x.cents,0)),data.pending.length+" 条待核明细"]]}/>
    <div className="grid container-profit-grid"><section className="panel"><div className="panel-head"><h2 className="panel-title">{pending?"待核运费":"仓库支出明细"}</h2>
      <button className="button ghost" onClick={()=>{showPending(!pending);setPage(1);}}>{pending?"返回支出明细":"待核对 · "+data.pending.length}</button></div>
      <div className="table-wrap"><table className="initial-table sav-warehouse-table"><thead><tr>{(pending?["费用项目","原表行","预约 / 柜号","待核原因","金额"]:["费用项目","科目编码","计入方式","周期金额"]).map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>
      {pending?slice(data.pending).map((v,i)=><tr key={i}><td>{v.label}</td><td>{v.row}</td><td>{[v.ref,v.container,v.point].filter(Boolean).join(" · ")}</td><td>{v.reason}</td><td>{money(v.cents)}</td></tr>):slice(data.accounts).map(a=><tr key={a.code}><td>{a.label}</td><td>{a.code}</td><td>{a.code==="108.2.1.1"?"按柜号":a.code==="108.2.1.2"?"多卸按整车排车板数；单卸按预约排车板数":a.code==="108.2.2.1"?"按预约排车板数":data.count+" 个拆柜均摊"}</td><td>{money(a.cents)}</td></tr>)}
      {!count&&<tr><td colSpan={6}>没有符合条件的明细</td></tr>}</tbody></table></div>
      <div className="pagination"><span>共 {count} 条</span><button className="button ghost" aria-label="上一页" disabled={page<=1} onClick={()=>setPage(page-1)}><ChevronLeft size={15}/></button><span>{page} / {totalPages}</span><button className="button ghost" aria-label="下一页" disabled={page>=totalPages} onClick={()=>setPage(page+1)}><ChevronRight size={15}/></button></div></section></div>
      </>}
  </>;
}
