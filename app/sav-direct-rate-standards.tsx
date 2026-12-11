"use client";
import {useEffect,useState} from "react";
import {money} from "@/lib/money";
import {savDirectTotal,savDrayCents,savMarkupPercent,type SavDirectRate} from "@/lib/sav-direct-price";

export default function SavDirectRateStandards(){
  const [rates,setRates]=useState<SavDirectRate[]|null>(null),[error,setError]=useState(""),[start,setStart]=useState("");
  useEffect(()=>{
    const ac=new AbortController();
    fetch("/api/sav-accounting/bills?view=direct-rates",{signal:ac.signal,cache:"no-store"})
      .then(async r=>{if(!r.ok)throw Error("SAV 直送报价读取失败");return r.json();})
      .then(({rates}:{rates:SavDirectRate[]})=>{if(!ac.signal.aborted){setRates(rates);setStart(rates[0]?.start??"");}})
      .catch(e=>{if(!ac.signal.aborted)setError(e.message);});
    return ()=>ac.abort();
  },[]);
  const dates=[...new Set(rates?.map(r=>r.start))],visible=rates?.filter(r=>r.start===start);
  return <section className="domestic-import"><div className="ledger-caption"><h2>SAV 直送仓点报价</h2>
    {dates.length>0&&<label>报价起始日 <select value={start} onChange={e=>setStart(e.target.value)}>{dates.map(d=><option key={d}>{d}</option>)}</select></label>}</div>
    <p className="ledger-notice">每柜基础成本 =（送货价 + 提还柜 {money(savDrayCents/100)}）× {1+savMarkupPercent/100} · USD</p>
    {error?<p role="alert">{error}</p>:!rates?<p role="status">读取中…</p>:!visible?.length?<p>暂无仓点报价</p>:
    <div className="domestic-scroll"><table className="ledger-table"><thead><tr><th>目的仓</th><th>送货价</th><th>直送基础成本</th></tr></thead>
    <tbody>{visible.map(r=><tr key={r.point}><th>{r.point}</th><td>{money(r.deliveryCents/100)}</td><td>{money(savDirectTotal(r.deliveryCents)/100)}</td></tr>)}</tbody></table></div>}</section>;
}
