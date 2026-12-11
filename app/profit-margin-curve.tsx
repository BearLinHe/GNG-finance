"use client";
import {useEffect,useRef,useState} from "react";
import {ChartLine,X} from "lucide-react";
import {marginAxis, type analyzeProfitMargins} from "@/lib/profit-margin";
import {money} from "@/lib/money";
import {nonAmazonShareLabel,type MixSite} from "@/lib/container-destination-mix";
import styles from "./profit-margin-curve.module.css";

type Analysis = ReturnType<typeof analyzeProfitMargins>;
function interval(i: number) {
  return i === 9 ? "90% 至 100%" : `${i*10}% 至不足 ${(i+1)*10}%`;
}

export default function ProfitMarginCurve({data, scope, close,site}: {data: Analysis; scope: string;close:()=>void;site:MixSite}) {
  const label=nonAmazonShareLabel(site),title=label+"与利润率";
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=dialog.current;d?.showModal();return ()=>d?.close();},[]);
  const [chosen, choose] = useState<number | null>(null);
  const {groups, excluded} = data;
  const current = chosen !== null && groups[chosen].count ? chosen : groups.findIndex(g=>g.count);
  const selected = groups[current];
  const ticks = marginAxis(groups.flatMap(g => g.margin === null ? [] : [g.margin]));
  const y = (v: number) => (100 * (ticks[ticks.length-1]-v) / (ticks[ticks.length-1]-ticks[0]))+"%";
  const x = (i: number) => (10*i+5)+"%";
  const skip = [excluded.pending && `待核算 ${excluded.pending} 柜`,
    excluded.nonPositiveIncome && `收入非正 ${excluded.nonPositiveIncome} 柜`,
    excluded.unknownShare && `占比未知 ${excluded.unknownShare} 柜`].filter(Boolean).join("、");
  return <dialog ref={dialog} className={styles.panel} aria-label={title} onCancel={close}
    onClick={e=>{if(e.target===dialog.current){const r=dialog.current.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();}}}>
    <header className={styles.head}><ChartLine size={16} aria-hidden="true"/><h2>{title}</h2>
      <span>{scope} · {data.plotted} 柜入图</span><button className="icon-button" type="button" aria-label="关闭曲线" title="关闭曲线" onClick={close}><X size={16}/></button></header>
    <div className={styles.body}>
      {selected ? <>
        <div className={styles.axes}><span>利润率</span><span>{label}（按板数） · 每 10 个百分点一组</span></div>
        <div className={styles.chart}>
          <div className={styles.scale} aria-hidden="true">{ticks.map(t=><span key={t} style={{top:y(t)}}>{Number(t.toPrecision(4))}%</span>)}</div>
          <div className={styles.plot}>
            <svg width="100%" height="100%" aria-hidden="true">
              {ticks.map(t=><line key={t} x1="0" x2="100%" y1={y(t)} y2={y(t)} stroke={t===0?"#92a3b1":"#e3e9ef"} strokeDasharray={t===0?undefined:"3 4"}/>)}
              {groups.map((g,i)=>{const prev=groups[i-1];return g.margin!==null && prev?.margin!=null &&
                <line key={i} x1={x(i-1)} y1={y(prev.margin)} x2={x(i)} y2={y(g.margin)} stroke="#11796a" strokeWidth="2"/>;})}
              {groups.map((g,i)=>g.margin!==null&&<circle key={i} cx={x(i)} cy={y(g.margin)} r={current===i?5:3.5} fill="#11796a" stroke="white" strokeWidth="1.5"/>)}
            </svg>
            <div className={styles.targets}>{groups.map((g,i)=><button key={i} type="button" disabled={!g.count}
              aria-pressed={current===i} aria-label={`${interval(i)}，${g.count} 柜${g.margin!==null?`，利润率 ${g.margin.toFixed(2)}%`:""}`}
              onFocus={()=>choose(i)} onMouseEnter={()=>{if(g.count)choose(i);}} onClick={()=>choose(i)}/>)}</div>
          </div>
          <div className={styles.xaxis} aria-hidden="true">{Array.from({length:6},(_,i)=><span key={i}>{i*20}%</span>)}</div>
        </div>
        <div className={styles.readout} aria-live="polite"><strong>{interval(current)}</strong><span>{selected.count} 柜</span>
          <span>收入 {money(selected.income/100)}</span><span>利润 {money(selected.profit/100)}</span>
          <b>利润率 {selected.margin!.toFixed(2)}%</b></div>
      </> : <div className={styles.empty}>当前范围没有可绘制的海柜</div>}
      {skip && <small className={styles.skip}>未入图：{skip}</small>}
    </div>
  </dialog>;
}
