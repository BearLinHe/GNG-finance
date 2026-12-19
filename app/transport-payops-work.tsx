'use client';

import { Fragment, useEffect, useState } from 'react';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { payopsTotal } from '@/lib/payops';
import type { DriverWork, WorkReport } from '@/lib/payops-work';
import { IncomeDialog, incomeMoney, json } from './oak-income-controls';
import { useTransport } from './transport-context';
import styles from './transport-payops-work.module.css';

function Details({driver}: {driver: DriverWork}) {
  return <table className={styles.details} aria-label={driver.name + ' 每日工单'}>
    <thead><tr><th>日期 / 车号</th><th>作业</th><th>柜号 / 参考号</th><th>路线</th><th>里程 (mi)</th><th>作业收入</th><th>计价依据</th></tr></thead>
    <tbody>{driver.lines.map(line => <tr key={line.id}>
      <td>{line.date.slice(5)} · {line.truck || '未填车号'}{line.deferred && <small>跨周结薪</small>}</td>
      <td>{line.activity}</td><td>{line.reference || '—'}</td>
      <td>{line.from || '—'} → {line.to || '—'}</td><td>{line.miles.toLocaleString('en-US')}<span className={styles.mobile}> mi</span></td>
      <td className={line.amount == null ? styles.pending : undefined}>{line.status === 'included' ? '已含整趟' :
        line.status === 'conflict' ? '标准冲突' : line.amount == null ? '待计价' : incomeMoney(line.amount)}</td>
      <td>{line.basis}{line.freight && <small>卡派运费参考 {incomeMoney(line.freight.cents / 100)} · {line.freight.dateFrom} 期第 {line.freight.row} 行</small>}</td>
    </tr>)}</tbody>
  </table>;
}

export function DriverWeekSummary({ driver }: { driver: DriverWork }) {
  return <details className={styles.panel}>
    <summary className={styles.driverWeek}>
      <span><ChevronDown size={15} aria-hidden/>PayOps 周工单</span>
      <span>出车 {driver.days} 天</span><span>工单 {driver.lines.length} 段</span>
      {!!driver.income.pendingCount && <span className={styles.pending}>待计价 {driver.income.pendingCount} 段</span>}
      <span>试算收入（未入账）<b>{driver.income.pricedCount ? incomeMoney(driver.income.amount) : '待计价'}</b></span>
    </summary>
    <div className={styles.scroll}><Details driver={driver}/></div>
  </details>;
}

export default function PayopsWorkDialog({close, initialWeek = ''}: {close:()=>void; initialWeek?:string}) {
  const { api, site } = useTransport();
  const [week, setWeek] = useState(initialWeek);
  const [revision, refresh] = useState(0);
  const [report, setReport] = useState<WorkReport>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('');
  const [expanded, setExpanded] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    setExpanded('');
    const params = new URLSearchParams({view:'work', period:week});
    (async () => {
      const response = await fetch(api+'payops?'+params, {signal, cache:'no-store', redirect:'error'});
      const next = await json<WorkReport>(response);
      if (!signal.aborted) setReport(next);
    })().catch(err => {
      if (signal.aborted) return;
      setReport(undefined);
      setError(err instanceof TypeError || err instanceof SyntaxError ? '无法读取 PayOps 工单' : err.message);
    }).finally(()=>{ if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api,week,revision]);

  const q = search.trim().toLowerCase();
  const rows = (report?.drivers || []).filter(d => (!scope || (scope === 'pending' ? d.income.pendingCount : !d.income.pendingCount))
    && (!q || [d.name,...d.trucks].some(v => v.toLowerCase().includes(q))));
  const pending = rows.reduce((sum,d) => sum + d.income.pendingCount,0);
  const priced = rows.some(d => d.income.pricedCount);
  const amount = payopsTotal(rows.map(d => d.income.amount));
  const freight = new Map(rows.map(d => [d.id, d.lines.reduce((n,l)=>n+(l.freight?.cents ?? 0),0)]));
  const freightTotal = [...freight.values()].reduce((a,b)=>a+b,0);
  return <IncomeDialog title={site+' · PayOps 每周工单与作业收入'} wide busy={false} onClose={close}>
    <div className={styles.panel} aria-busy={loading}>
      <div className={styles.toolbar}>
        <select aria-label="出车工作周" disabled={loading || !report?.periods.length}
          value={week || report?.period?.dateFrom || ''} onChange={e=>setWeek(e.target.value)}>
          {!report?.periods.length && <option value="">{loading ? '读取中…' : '暂无工作周'}</option>}
          {report?.periods.map(p=><option key={p.dateFrom} value={p.dateFrom}>{p.dateFrom} 至 {p.dateTo}</option>)}
        </select>
        <input type="search" aria-label="搜索工单司机或车号" placeholder="司机或车号" value={search} onChange={e=>setSearch(e.target.value)}/>
        <select aria-label="工单计价状态" value={scope} onChange={e=>setScope(e.target.value)}>
          <option value="">全部司机</option><option value="pending">有待计价</option><option value="priced">全部已计价</option>
        </select>
        <button className="icon-button" title="刷新每周工单" disabled={loading} onClick={()=>refresh(v=>v+1)}><RefreshCw size={15}/></button>
      </div>
      {loading ? <p role="status">正在读取每周工单…</p> : error ?
        <div role="alert" className="error">{error}{week && <button className="button ghost" onClick={()=>setWeek('')}>最新工作周</button>}</div>
        : report && <>
        <div className={styles.totals}>
          <span>司机 <b>{rows.length}</b></span><span>工单路段 <b>{rows.reduce((n,d)=>n+d.lines.length,0)}</b></span>
          <span>待计价 <b className={styles.pending}>{pending} 段</b></span>
          {freightTotal>0 && <span>运费参考（未计入） <b>{incomeMoney(freightTotal/100)}</b></span>}
          <span>已计价收入（试算） <b className={styles.amount}>{priced ? incomeMoney(amount) : rows.length ? '待计价' : '—'}</b></span>
        </div>
        {!report.hasStandards && report.period && <p className={styles.pending}>{site} 本周无生效的运输部收入标准</p>}
        <div className={styles.scroll}>
          <table className={styles.summary} aria-label="每周司机作业收入">
            <thead><tr><th>司机 / 车号</th><th>出车</th><th>作业明细（段）</th><th>里程 (mi)</th><th>计价进度</th><th>已计价收入</th></tr></thead>
            <tbody>{rows.map(d => <Fragment key={d.id}>
              <tr data-open={expanded===d.id}>
                <td><button type="button" aria-expanded={expanded===d.id} onClick={()=>setExpanded(d.id===expanded?'':d.id)}>
                  <ChevronDown size={15}/><span>{d.name}<small>{d.trucks.join(' / ') || '未填车号'}</small></span></button></td>
                <td>{d.days} 天<small>{d.lines.length} 段</small></td>
                <td>{d.activities.map(a=>a.label+' × '+a.count).join(' · ')}
                  <small className={styles.mobile}>{d.days} 天 · {d.miles.toLocaleString('en-US')} mi</small></td>
                <td>{d.miles.toLocaleString('en-US')}</td>
                <td>已计 {d.income.pricedCount} 段{d.income.includedCount>0 && <small>整趟已含 {d.income.includedCount} 段</small>}
                  {d.income.pendingCount>0 && <small className={styles.pending}>待计价 {d.income.pendingCount} 段</small>}</td>
                <td>{d.income.pricedCount ? <b className={styles.amount}>{incomeMoney(d.income.amount)}</b> : <span className={styles.pending}>待计价</span>}
                  {d.income.pendingCount>0 && <small className={styles.mobile}>待计 {d.income.pendingCount} 段</small>}
                  {!!freight.get(d.id) && <small>运费参考 {incomeMoney(freight.get(d.id)!/100)}</small>}</td>
              </tr>
              {expanded===d.id && <tr><td colSpan={6} className={styles.expanded}><Details driver={d}/></td></tr>}
            </Fragment>)}</tbody>
          </table>
          {!rows.length && <p>没有符合条件的司机工单</p>}
        </div>
      </>}
    </div>
  </IncomeDialog>;
}
