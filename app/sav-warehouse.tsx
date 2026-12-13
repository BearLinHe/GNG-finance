"use client";
import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { WarehouseToolbar, WarehouseSummary, WarehouseDetails, expenseBasis, type PendingFreight } from "./warehouse-expense-view";
import type { SavBill } from "@/lib/sav-warehouse-ledger";
import SavProfitList, { balanceTone, type SavProfitRow as Row } from "./sav-profit-list";
import ContainerDestinationMix from "./container-destination-mix";
import ContainerExpenseBreakdown from "./container-expense-breakdown";

type Period={start:string;end:string;confirmed:boolean};
type Account={code:string;label:string;cents:number};
type Data={periods:Period[];start:string;source:string;confirmed:boolean;digest:string;count:number;cost:number;expense:number;shared:number;accounts:Account[];pending:PendingFreight[];notes?:string[];rows?:Row[]};
type Detail={bills:SavBill[];lines:{accountCode:string;label:string;basis:string;cents:number}[]};
const usd=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const money=(v:number|null)=>v===null?"待核算":usd.format(v/100);
const url="/api/sav-accounting/warehouse";
async function read<T>(res:Response):Promise<T>{const j=await res.json();if(!res.ok)throw new Error(j.error||"读取失败");return j;}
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
    <ContainerExpenseBreakdown lines={data.lines.map((l,i)=>({...l,key:String(i),category:"warehouse"}))}/></>}</div>
  </dialog>;
}
export default function SavWarehouse({expenses,revision=0}:{expenses:boolean;revision?:number}){
  const [period,setPeriod]=useState(""),[rev,refresh]=useState(0),[data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [selected,select]=useState<Row|null>(null);
  useEffect(()=>{const ac=new AbortController();setData(null);setError("");select(null);
    fetch(url+"?period="+period+"&view="+(expenses?"expenses":"profit"),{signal:ac.signal,cache:"no-store"}).then(read<Data>).then(setData).catch(e=>{if(!ac.signal.aborted)setError(e.message);});
    return ()=>ac.abort();},[period,expenses,rev,revision]);
  async function post(f?:File){
    const form=new FormData();if(f)form.set("file",f);else if(!data||error||!window.confirm(`确认登记 ${data.start} 至 ${p?.end} 的已匹配支出？待核对金额不会计入任何柜。`))return;
    setBusy(true);setError("");
    try{const res=await read<{start?:string}>(await fetch(url,f?{method:"POST",body:form}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({start:data!.start,digest:data!.digest})}));
      if(res.start)setPeriod(res.start);refresh(n=>n+1);
    }catch(e){setError((f?f.name+" 导入失败：":"")+(e as Error).message);}finally{setBusy(false);}
  }
  const p=data?.periods.find(x=>x.start===data.start);
  if(!expenses)return <><SavProfitList data={data} period={period} changePeriod={setPeriod} onSelect={select} error={error}/>{selected&&data&&<Drawer key={selected.id} row={selected} start={data.start} close={()=>select(null)}/>}</>;
  return <section className="warehouse-workspace">
    <WarehouseToolbar id="sav-warehouse-period" periods={data?.periods.map(x=>({...x,value:x.start}))??[]}
      value={data?.start||period} busy={busy} onChange={setPeriod} onImport={f=>void post(f)}
      onRefresh={()=>refresh(n=>n+1)}>
      {p&&!p.confirmed&&<button className="button ghost" disabled={busy||Boolean(error)} onClick={()=>void post()}><Check size={15}/>确认登记</button>}
    </WarehouseToolbar>
    {error&&<p className="error" role="alert">{error}</p>}
    {busy&&<p role="status">处理中…</p>}
    {!data ? (!error&&<p className="muted" role="status">正在读取 SAV 核算…</p>) :
      !p ? <p className="muted">尚无已上传的仓库支出周期</p> : <>
        <WarehouseSummary cost={money(data.cost)} expense={money(data.expense)} total={money(data.cost+data.expense)}
          source={data.source} status={p.confirmed?"已登记":"待确认"} pending={data.pending}/>
        {data.notes && data.notes.length>2 ?
          <details className="ledger-notice" key={data.start}>
            <summary>分摊说明 · {data.notes.length} 条</summary>
            {data.notes.map((note,i)=><p key={i}>{note}</p>)}
          </details> : data.notes?.map((note,i)=><p className="ledger-notice" key={i}>{note}</p>)}
        <WarehouseDetails key={data.start} pending={data.pending} accounts={data.accounts.map(a=>({
          label:a.label,code:a.code,basis:expenseBasis(a.code,data.count+" 个拆柜均摊"),amount:money(a.cents)
        }))}/>
      </>}
  </section>;
}
