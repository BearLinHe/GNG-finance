"use client";
import {useEffect,useRef,useState} from "react";
import {Check,ChevronLeft,ChevronRight,Upload,X} from "lucide-react";
import {money} from "@/lib/money";
import type {CheckedSale,DomesticEntry,SalesTab} from "@/lib/domestic-profit";
import type {openSalesWorkbook} from "@/lib/domestic-sales-workbook";
import {directCostSheet,feeLabels} from "@/lib/direct-cost";
import type {DirectCost} from "@/lib/direct-cost";

const size=30;
async function json<T>(api:string,method:string,body?:unknown):Promise<T>{
  const res=await fetch(api,{method,cache:"no-store",headers:body?{"Content-Type":"application/json"}:undefined,body:body?JSON.stringify(body):undefined});
  if(!res.ok){const msg=await res.json().catch(()=>({}));throw new Error(msg.error||"读取国内分成失败");}
  return res.json();
}
const errText=(e:unknown)=>e instanceof Error?e.message:"文件读取失败";
export default function SalesCostImport({onSaved,direct=false}:{onSaved:()=>void;direct?:boolean}){
  const label=direct?"直送基础成本":"国内分成",api=direct?"/api/oak-direct-cost":"/api/domestic-profit";
  const input=useRef<HTMLInputElement>(null);
  const [book,setBook]=useState<Awaited<ReturnType<typeof openSalesWorkbook>>|null>(null);
  const [name,setName]=useState(""),[tab,setTab]=useState<SalesTab|null>(null),[sheet,setSheet]=useState("");
  const [recent,setRecent]=useState<(DomesticEntry|DirectCost)[]>([]),[reload,setReload]=useState(0),[checked,setChecked]=useState<CheckedSale[]>([]);
  const [busy,setBusy]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState(""),[negative,setNegative]=useState(false);
  const [filter,setFilter]=useState("all"),[page,setPage]=useState(0);
  useEffect(()=>{let live=true;json<{rows:(DomesticEntry|DirectCost)[]}>(api,"GET").then(d=>{if(live)setRecent(d.rows);}).catch(e=>{if(live)setError(errText(e));});
    return()=>{live=false;};},[api,reload]);
  function clear(){setTab(null);setChecked([]);setSheet("");setNegative(false);setPage(0);setFilter("all");}
  async function open(file:File){
    clear();setBook(null);setName(file.name);setError("");setNotice("");setBusy("正在读取销售表…");
    try{if(!/\.xlsx$/i.test(file.name)||file.size>24*1024*1024)throw new Error("请选择小于 24 MB 的 .xlsx 销售表");
      const {openSalesWorkbook}=await import("@/lib/domestic-sales-workbook");
      const loaded=await openSalesWorkbook(await file.arrayBuffer(),direct?"directCost":"domestic");
      const sheets=loaded.sheets.filter(s=>!direct||directCostSheet(file.name,s));
      if(!sheets.length)throw new Error("没有符合期间的 OAK 直送工作表");
      setBook({...loaded,sheets});
    }catch(e){setError(errText(e));}finally{setBusy("");}
  }
  async function preview(s:string){
    clear();setSheet(s);setError("");setNotice("");if(!book||!s)return;setBusy("正在匹配 OAK 柜号…");
    try{const next={file:name,sheet:s,rows:await book.read(s)};const data=await json<{rows:CheckedSale[]}>(api,"POST",next);
      setTab(next);setChecked(data.rows);
    }catch(e){setError(errText(e));}finally{setBusy("");}
  }
  const ready=checked.filter(r=>r.status==="ready"),negativeCount=ready.filter(r=>Number(r.cents)<0).length;
  const eligible=ready.filter(r=>Number(r.cents)>=0||negative);
  const filtered=checked.filter(r=>filter==="all"||r.status===filter),pages=Math.max(1,Math.ceil(filtered.length/size));
  async function confirm(){
    if(!tab||!eligible.length||busy)return;
    setError("");setBusy("正在登记"+label+"…");
    try{const {saved}=await json<{saved:number}>(api,"PUT",{tab,selected:eligible.map(r=>({row:r.row,orderId:r.orderId})),allowNegative:negative});
      const ids=new Set(eligible.map(r=>r.row));setChecked(rows=>rows.map(r=>ids.has(r.row)?{...r,status:"existing",reason:"已登记"}:r));
      setNotice(`本次新增 ${saved} 笔${label}。`);setReload(n=>n+1);onSaved();
    }catch(e){setError(errText(e));}finally{setBusy("");}
  }
  return <section className="domestic-import">
    <div className="ledger-caption"><h2>按 OAK 柜号登记{label}</h2><div className="ledger-actions">
      <input type="file" accept=".xlsx" hidden ref={input} onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void open(f);}}/>
      <button className="button primary" disabled={!!busy} onClick={()=>input.current?.click()}><Upload size={16}/>导入销售 Excel</button>
    </div></div>
    {book&&<div className="ledger-toolbar"><label className="field">销售工作表<select value={sheet} disabled={!!busy} onChange={e=>void preview(e.target.value)}>
      <option value="">选择工作表</option>{book.sheets.map(s=><option key={s}>{s}</option>)}</select></label>
      <span className="ledger-notice">{name}</span><button className="icon-button" title="关闭预览" disabled={!!busy} onClick={()=>{clear();setBook(null);setError("");}}><X size={16}/></button></div>}
    {busy&&<span role="status">{busy}</span>}{error&&<div role="alert" className="error">{error}</div>}{notice&&<p role="status" className="ledger-notice">{notice}</p>}
    {tab?<><div className="ledger-caption"><label className="field">导入预览<select value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}>
      <option value="all">全部 {checked.length} 行</option><option value="ready">可导入 {ready.length} 行</option>
      <option value="review">待核对 {checked.filter(r=>r.status==="review").length} 行</option><option value="existing">已登记 {checked.filter(r=>r.status==="existing").length} 行</option>
      {direct&&<option value="excluded">非海柜费用 {checked.filter(r=>r.status==="excluded").length} 行</option>}
    </select></label><div className="ledger-actions">
      {negativeCount>0&&<label><input type="checkbox" checked={negative} disabled={!!busy} onChange={e=>setNegative(e.target.checked)}/> 包含负数冲减（{negativeCount} 笔）</label>}
      <button className="button primary" disabled={!!busy||!eligible.length} onClick={()=>void confirm()}><Check size={16}/>确认导入 {eligible.length} 笔 · {money(eligible.reduce((n,r)=>n+r.cents!,0)/100)}</button></div></div>
      <div className="domestic-scroll"><table className="ledger-table"><thead><tr>{["原行","柜号","账单号",direct?"目的地":"账单金额",label,"核对结果"].map(t=><th key={t}>{t}</th>)}</tr></thead>
        <tbody>{filtered.slice(page*size,(page+1)*size).map(r=><tr key={r.row}><td>{r.row}</td><td>{r.container||"—"}</td><td>{r.invoice||"—"}</td>
          <td>{direct?r.destination||"—":r.billCents===null?"—":money(r.billCents/100)}</td><td>{r.cents===null?"—":money(r.cents/100)}</td><td>{r.reason}</td></tr>)}</tbody></table></div>
      {pages>1&&<div className="ledger-actions"><button className="icon-button" aria-label="上一页" disabled={!page} onClick={()=>setPage(page-1)}><ChevronLeft size={16}/></button>{page+1} / {pages}
        <button className="icon-button" aria-label="下一页" disabled={page+1>=pages} onClick={()=>setPage(page+1)}><ChevronRight size={16}/></button></div>}
    </>:!book&&<><div className="ledger-notice">最近登记 · 最多 100 笔</div>
      <div className="domestic-scroll"><table className="ledger-table"><thead><tr><th>柜号</th><th>账单号</th><th>工作表 / 行</th><th>{direct?"已登记费用":label}（USD）</th></tr></thead>
        <tbody>{recent.map(r=><tr key={"id" in r?r.id:r.orderId}><td>{r.container}</td><td>{r.invoice||"—"}</td><td title={r.file}>{r.sheet} · {r.row}</td><td>{"reviewedFees" in r&&r.reviewedFees?r.reviewedFees.lines.map(f=><div key={f.kind}>{feeLabels[f.kind]} {money(f.cents/100)}</div>):money(r.cents/100)}</td></tr>)}
          {!recent.length&&<tr><td colSpan={4}>暂无已登记{label}</td></tr>}</tbody></table></div></>}
  </section>;
}
