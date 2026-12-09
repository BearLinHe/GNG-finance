"use client";
import {useEffect,useState} from "react";
import {money} from "@/lib/money";
import {directQuoteCents,type DirectQuote} from "@/lib/oak-direct-quote";
import {feeLabels,type DirectCost} from "@/lib/direct-cost";

export default function OakDirectQuoteStandards(){
  const [data,setData]=useState<{rates:DirectQuote[];rows:DirectCost[]}|null>(null);
  const [error,setError]=useState("");
  useEffect(()=>{const ctrl=new AbortController();
    fetch("/api/oak-direct-cost",{cache:"no-store",signal:ctrl.signal}).then(async res=>{
      const body=await res.json();if(!res.ok)throw new Error(body.error);setData(body);
    }).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    return ()=>ctrl.abort();
  },[]);
  const usd=(n:number)=>money(n/100);
  return <section className="domestic-import"><div className="ledger-caption"><h2>OAK 直送仓点报价</h2><span>HW 起运 · USD / 柜</span></div>
    {error?<p role="alert">{error}</p>:!data?<p role="status">读取中…</p>:<>
      {data.rates.length===0&&<p className="ledger-notice">暂无已登记报价</p>}
      {[...new Set(data.rates.map(q=>q.version))].map(v=>{
        const rates=data.rates.filter(q=>q.version===v),q=rates[0];
        return <div key={v}><p className="ledger-notice">{q.source} · 新订单自 {q.startsOn} 起 · 门费 {usd(q.gateCents)}、提还柜 {usd(q.drayCents)}、车架 {usd(q.chassisCents)}、仓储 {usd(q.storageCents)} · 加价 {q.markupPercent}%</p>
          <div className="domestic-scroll"><table className="ledger-table"><thead><tr><th>目的仓</th><th>送货价</th><th>直送标准价</th></tr></thead>
            <tbody>{rates.map(r=><tr key={r.destination}><th>{r.destination}</th><td>{usd(r.tripCents)}</td><td>{usd(directQuoteCents(r))}</td></tr>)}</tbody>
          </table></div></div>;
      })}
      <details><summary>最近登记的按柜费用（{data.rows.length} 笔）</summary>
        <div className="domestic-scroll"><table className="ledger-table"><thead><tr><th>柜号</th><th>账单号</th><th>目的仓</th><th>登记金额</th></tr></thead>
          <tbody>{data.rows.map(r=><tr key={r.orderId}><td>{r.container}</td><td>{r.invoice}</td><td>{r.destination}</td><td>{r.reviewedFees?
            r.reviewedFees.lines.map(f=><div key={f.kind}>{feeLabels[f.kind]} {usd(f.cents)}</div>):usd(r.cents)}</td></tr>)}</tbody>
        </table></div></details>
    </>}
  </section>;
}
