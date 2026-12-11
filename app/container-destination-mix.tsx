"use client";
import {useEffect,useRef,useState} from "react";
import {ChartPie,RefreshCw,X} from "lucide-react";
import type {DestinationMix,MixKind,MixMetric,MixSite} from "@/lib/container-destination-mix";
import styles from "./container-destination-mix.module.css";

const metrics={pallets:"板数",volume:"体积",points:"仓点数"},units={pallets:"板",volume:"m³",points:"个仓点"};
const kinds:MixKind[]=["amazon","other","unknown"];
const mixTitle=(site:MixSite)=>site==="sav"?"Amazon + Walmart / 其他仓点占比":"Amazon / 非 Amazon 仓点占比";
const percent=(n:number,total:number)=>total>0?(n*100/total).toFixed(1)+"%":"—";
const qty=(n:number)=>n.toLocaleString("zh-CN",{maximumFractionDigits:3});

export function DestinationMixCell({container,customer,onOpen,site="oak"}:{container:string;customer?:string|null;onOpen:()=>void;site?:MixSite}){
  return <div className="profit-container-shortcuts">
    <div className="container-cell"><strong>{container}</strong><span>{customer||"未关联客户"}</span></div>
    <button type="button" className="icon-button" title={"查看 "+mixTitle(site)}
      aria-label={container+" 仓点占比"} aria-haspopup="dialog"
      onClick={e=>{e.stopPropagation();onOpen();}}><ChartPie size={15} aria-hidden="true"/></button>
  </div>;
}

export default function ContainerDestinationMix({site,id}:{site:MixSite;id:number}){
  const labels={amazon:site==="sav"?"Amazon + Walmart":"Amazon",other:site==="sav"?"其他仓点":"非 Amazon",unknown:"待确认"};
  const [data,setData]=useState<DestinationMix|null>(null),[error,setError]=useState(""),[rev,retry]=useState(0);
  const [choice,choose]=useState<MixMetric|null>(null);
  useEffect(()=>{
    const ac=new AbortController();setData(null);setError("");choose(null);
    (async()=>{try{
      const res=await fetch("/api/container-destination-mix?"+new URLSearchParams({site,id:String(id)}),{signal:ac.signal,cache:"no-store"});
      const j=await res.json();if(!res.ok)throw Error(j.error);
      if(!ac.signal.aborted)setData(j);
    }catch(e){if(!ac.signal.aborted)setError(e instanceof Error?e.message:"读取失败");}})();
    return ()=>ac.abort();
  },[site,id,rev]);
  const metric=choice??(data?.all.pallets?"pallets":data?.all.volume?"volume":data?.all.points?"points":"pallets"),total=data?.all[metric]??0;
  return <section className={styles.section} aria-label="目的仓点占比">
    <div className={styles.head}><h4>{mixTitle(site)}</h4>{!!data?.points.length&&<div role="group" aria-label="占比口径" className={styles.switcher}>
      {(Object.keys(metrics) as MixMetric[]).map(m=><button type="button" key={m} aria-pressed={metric===m} onClick={()=>choose(m)}>{metrics[m]}</button>)}
    </div>}</div>
    {error?<div role="alert">{error} <button type="button" className="icon-button" title="重新读取仓点" aria-label="重新读取仓点" onClick={()=>retry(v=>v+1)}><RefreshCw size={14}/></button></div>
      :!data?<small role="status">正在读取目的仓点…</small>:!data.points.length?<small>源订单暂无目的仓点明细</small>:<>
      <div className={styles.caption}>{total>0?`按${data.missing[metric]?"已知":""}${metrics[metric]} · 合计 ${qty(total)} ${units[metric]}`:`暂无可计算占比的${metrics[metric]}`}
        {metric==="pallets"&&total>0&&(data.estimatedLines?` · ${data.estimatedLines} 条明细使用预估板数`:" · 入库实板")}
        {metric==="points"&&" · 同一目的仓点只计一次"}{data.header&&" · 取直送订单目的仓"}
      </div>
      {data.missing[metric]>0&&<small className={styles.warning}>{data.missing[metric]} 条明细缺{metrics[metric]==="仓点数"?"目的仓点":metrics[metric]}，未计入分母</small>}
      {total>0&&<div aria-hidden="true" className={styles.bar}>{kinds.map(k=><span key={k} className={styles[k]} style={{width:(data.groups[k][metric]/total*100)+"%"}}/>)}</div>}
      <div className={styles.figures}>{kinds.filter(k=>k!=="unknown"||data.points.some(p=>p.kind===k)).map(k=>{
        const n=data.groups[k][metric],partial=data.points.some(p=>p.kind===k&&p.missing[metric]>0);
        return <div key={k}><span><i className={styles[k]}/>{labels[k]}</span><strong>{partial&&!n?"—":percent(n,total)}</strong>
          <small>{total&&(!partial||n)?qty(n)+" "+units[metric]+(partial?"（部分）":""):"—"}</small></div>;
      })}</div>
      <details className={styles.details}><summary>仓点明细</summary><table><thead><tr><th>目的仓点</th><th>分类</th><th>{metrics[metric]}</th><th>占比</th></tr></thead>
        <tbody>{[...data.points].sort((a,b)=>b[metric]-a[metric]).map(p=><tr key={p.key}><td>{p.label}</td><td>{labels[p.kind]}</td>
          <td>{(!p[metric]&&(p.missing[metric]||!data.details&&metric!=="points"))?"—":qty(p[metric])}{p.missing[metric]>0&&p[metric]>0?"（部分）":""}</td>
          <td>{p.missing[metric]&&!p[metric]?"—":percent(p[metric],total)}</td></tr>)}</tbody></table>
      </details>
    </>}
  </section>;
}

export function DestinationMixDialog({site,id,container,close}:{site:MixSite;id:number;container:string;close:()=>void}){
  const dlg=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=dlg.current;d?.showModal();return ()=>d?.close();},[]);
  return <dialog ref={dlg} className={styles.dialog} aria-label={container+" 目的仓点占比"} onCancel={close} onClick={e=>{if(e.target===dlg.current){const r=dlg.current!.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();}}}>
    <div className="inspector-titlebar"><h2>{container}</h2><button className="drawer-close" aria-label="关闭仓点占比" title="关闭" onClick={close}><X size={17}/></button></div>
    <ContainerDestinationMix site={site} id={id}/>
  </dialog>;
}
