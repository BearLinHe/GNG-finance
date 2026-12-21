'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ClipboardList, Download, ExternalLink, History, LockKeyhole, RefreshCw, X } from 'lucide-react';
import { payopsEligible, payopsStatuses, payopsTotal, type PayopsPayrollPage, type PayopsReport, type PayopsStatement, type PayopsWeekStatus } from '@/lib/payops';
import { IncomeDialog, incomeMoney, json } from './oak-income-controls';
import OakVehicleAmounts, { type VehicleAmountsHandle } from './oak-vehicle-amounts';
import { useTransport } from './transport-context';
import PayopsWorkDialog from './transport-payops-work';
import styles from './transport-payops.module.css';

const labels = { income:'作业收入', labor:'工资', fuel:'油费', insurance:'保险', maintenance:'维修费', other:'其他费用' } as const;

function Preview({ report, close }: {report: PayopsReport; close: () => void}) {
  if (!report.preview) return null;
  const { profit, id } = report.preview;
  const sheet = report.statements.find(row => row.id === id)!;
  const items = (Object.keys(labels) as Array<keyof typeof labels>).flatMap(key => {
    const value = profit[key];
    return value ? [{name: labels[key], ...value}] : [];
  });
  return <section className={styles.preview} aria-label="司机盈亏试算">
    <header><b>{sheet.name} · 试算净盈亏</b><strong>{profit.net == null ? '待核对' : incomeMoney(profit.net)}</strong>
      <button className="icon-button" title="关闭试算" onClick={close}><X size={14}/></button></header>
    <div>{items.map(item => <span key={item.name}>{item.name} <b>{item.amount == null ? '待核对' : incomeMoney(item.amount)}</b></span>)}</div>
    {profit.labor.sources.map((source,i) => <small key={i}>{source.label} · {incomeMoney(source.amount)}</small>)}
    {items.filter(item => item.pending.length).map(item =>
      <small key={item.name}>{item.name}：{item.pending.join('；')}</small>)}
  </section>;
}

function exportPayroll(site: string, start: string, rows: PayopsStatement[]) {
  const lines = [['司机 / 车主','车号','开始日期','结束日期','作业工资','油补','周末','卸货','出勤','其他加项','应发工资','PayOps 状态'],
    ...rows.map(r => [r.name,r.trucks,r.dateFrom,r.dateTo,r.base,r.fuel,r.weekend,r.unload,r.attendance,r.extra,r.amount,payopsStatuses[r.status]])];
  const csv = lines.map(line => line.map(v => typeof v === 'number' ? v.toFixed(2) :
    '"' + v.replace(/^\s*[=+@-]/,"'$&").replace(/"/g,'""') + '"').join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = site + '-PayOps-司机工资-' + start + '.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

function PayrollProgress({weeks, workspace}: {weeks: PayopsWeekStatus[]; workspace?: string}) {
  return <>
    <div className={styles.totals}>
      <span>PayOps 工资周期 <b>{weeks.length} 期</b></span>
      {workspace && <a className={styles.link} href={workspace} rel="noreferrer" target="_blank">
        <LockKeyhole size={14}/>查看工资金额 <ExternalLink size={13}/></a>}
    </div>
    <div className={styles.progress}>
      <table aria-label="PayOps 工资进度">
        <thead><tr><th>工资周期</th><th>工资单</th><th>草稿</th><th>已审核</th><th>已核对</th><th>司机确认</th><th>工单</th></tr></thead>
        <tbody>{weeks.map(w => <tr key={w.dateFrom + w.dateTo}>
          <td>{w.dateFrom} 至 {w.dateTo}</td><td>{w.DRAFT+w.REVIEWED+w.VERIFIED+w.DONE} 张</td>
          <td data-label="草稿">{w.DRAFT}</td><td data-label="已审核">{w.REVIEWED}</td>
          <td data-label="已核对">{w.VERIFIED}</td><td data-label="司机确认">{w.DONE}</td>
          <td><WeeklyWorkButton week={w.dateFrom} compact/></td>
        </tr>)}
        {!weeks.length && <tr><td colSpan={7}>PayOps 暂无工资单</td></tr>}</tbody>
      </table>
    </div>
  </>;
}

export default function TransportPayroll({historyRef, onDirtyChange}: {
  historyRef:RefObject<VehicleAmountsHandle>; onDirtyChange:(dirty:boolean)=>void;
}) {
  const { api, site } = useTransport();
  const [page, setPage] = useState<PayopsPayrollPage>();
  const report = page && 'statements' in page ? page : undefined;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const pending = useRef<AbortController>();
  const [expanded, setExpanded] = useState('');
  const [history, setHistory] = useState(false);
  async function closeHistory() {
    if (historyRef.current && !await historyRef.current.flush() && !window.confirm('明细未保存，放弃填写并关闭？')) return;
    setHistory(false);
  }
  const clearPreview = useCallback(() => setPage(data => data && 'preview' in data ? { ...data, preview: undefined } : data), []);
  const read = useCallback(async (period = '', preview = '') => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    clearPreview();
    const params = new URLSearchParams({ view:'payroll', period });
    if (preview) params.set('preview',preview);
    try {
      const response = await fetch(api + 'payops?' + params, {
        signal, cache: 'no-store', redirect: 'error'
      });
      if (signal.aborted) return;
      if ([401,403,503].includes(response.status)) setPage(undefined);
      const data = await json<PayopsPayrollPage>(response);
      if (!signal.aborted) setPage(data);
    } catch (err) {
      if (!signal.aborted) {
        if (!preview) setPage(undefined);
        setError(err instanceof TypeError || err instanceof SyntaxError
          ? '无法读取 PayOps 工资单，请稍后重试' : (err as Error).message);
      }
    } finally { if (!signal.aborted) setBusy(false); }
  }, [api, clearPreview]);
  useEffect(() => {
    void read();
    return () => pending.current?.abort();
  }, [read]);
  const start = report?.period?.dateFrom ?? '';
  useEffect(() => { setSearch(''); setStatus(''); setExpanded(''); }, [start]);
  const rows = (report?.statements ?? []).filter(row => (!status || row.status === status) &&
    (row.name + ' ' + row.trucks).toLowerCase().includes(search.trim().toLowerCase()));
  const confirmed = rows.filter(row => row.status === 'DONE');
  const sum = (list: PayopsStatement[]) => incomeMoney(payopsTotal(list.map(row => row.amount)));
  return <section className={styles.panel} aria-label={site+' 司机工资'}>
    <div className={'oak-inline-toolbar '+styles.heading}>
      <div className="oak-ledger-title"><h2>司机工资</h2><span>PayOps · {site} <b>USD</b></span></div>
      <button className="icon-button" title="历史工资台账" onClick={()=>setHistory(true)}><History size={16}/></button>
      <button title="重新读取 PayOps" className="icon-button" disabled={busy} onClick={()=>void read(start)}><RefreshCw size={15}/></button>
      {report && <button className="button ghost" disabled={busy || !rows.length} onClick={()=>exportPayroll(site,start,rows)}>
        <Download size={15}/>导出</button>}
      <WeeklyWorkButton week={start}/>
    </div>
    {history && createPortal(<IncomeDialog title="历史工资台账" wide busy={false} onClose={()=>void closeHistory()}>
      <div className="oak-income-manual-host"><OakVehicleAmounts ref={historyRef} category="labor" selection={null}
        onDirtyChange={onDirtyChange}/></div>
    </IncomeDialog>,document.body)}
    {error && <div role="alert" className="error">{error}</div>}
    {busy && !page && <p role="status">正在读取 PayOps 工资单…</p>}
    {page && 'weeks' in page && <PayrollProgress {...page}/>}
    {report && <>
      <div className={styles.toolbar}>
        <select aria-label="PayOps 工资周期" disabled={busy} value={start} onChange={e=>void read(e.target.value)}>
          {!report.periods.length && <option value="">暂无工资周期</option>}
          {[...report.periods].sort((a,b)=>a.dateFrom.localeCompare(b.dateFrom)).map(p=><option key={p.dateFrom} value={p.dateFrom}>{p.dateFrom} 至 {p.dateTo}</option>)}
        </select>
        <input aria-label="搜索 PayOps 工资" placeholder="司机或车号" value={search} onChange={e=>{setSearch(e.target.value);clearPreview();}}/>
        <select aria-label="工资单状态" value={status} onChange={e=>{setStatus(e.target.value);clearPreview();}}>
          <option value="">全部状态</option>{Object.entries(payopsStatuses).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
        <a className={styles.link} href={'https://gg-payops.vercel.app/dashboard/payroll?' + new URLSearchParams({dept:report.departmentId, period:start})}
          target="_blank" rel="noreferrer">PayOps 原表 <ExternalLink size={13}/></a>
      </div>
      <div className={styles.totals}>
        <span>{report.department} 部门 · {rows.length} 张</span>
        <span>应发合计（含未确认） <b>{rows.length ? sum(rows) : '暂无'}</b></span>
        <span>司机确认 {confirmed.length} 张 <b>{sum(confirmed)}</b></span>
      </div>
      <Preview report={report} close={clearPreview}/>
      <div className={styles.tableWrap} aria-busy={busy}>
        <table aria-label="PayOps 工资单">
          <thead><tr><th>司机 / 车主</th><th>车号</th><th>作业工资</th><th>补贴合计</th><th>其他加项</th><th>应发工资</th><th>PayOps 状态</th><th>盈亏</th></tr></thead>
          <tbody>{rows.map(row=><Statement key={row.id} row={row} expanded={row.id === expanded}
            toggle={()=>setExpanded(expanded === row.id ? '' : row.id)} busy={busy} preview={()=>void read(start, row.id)}/>)}
          {!rows.length && <tr><td colSpan={8}>没有符合条件的工资单</td></tr>}</tbody>
        </table>
      </div>
    </>}
  </section>;
}

function Statement({row, expanded, toggle, busy, preview}: {
  row: PayopsStatement; expanded: boolean; toggle: () => void; busy: boolean; preview: () => void;
}) {
  return <>
    <tr>
      <td><button className={styles.person} aria-expanded={expanded} onClick={toggle} title="工资构成"><ChevronDown size={14}/><b>{row.name}</b></button>{row.payeeType === 'owner' && <small>车主</small>}</td>
      <td>{row.trucks || '未登记'}</td>
      <td>{incomeMoney(row.base)}</td>
      <td><button className={styles.action} aria-expanded={expanded} title="补贴明细" onClick={toggle}>
        {incomeMoney(payopsTotal([row.fuel,row.weekend,row.unload,row.attendance]))}</button></td>
      <td>{incomeMoney(row.extra)}</td><td><b>{incomeMoney(row.amount)}</b></td>
      <td><span data-status={row.status}>{payopsStatuses[row.status]}</span>{row.changed && <small>核对后有修改</small>}</td>
      <td>{payopsEligible(row) ? <button className={styles.action} disabled={busy} onClick={preview}>试算</button> : '—'}</td>
    </tr>
    {expanded && <tr className={styles.detail}><td colSpan={8}>
      <div>车号 {row.trucks || '未登记'} · 作业工资 {incomeMoney(row.base)} · 其他加项 {incomeMoney(row.extra)}</div>
      油补 {incomeMoney(row.fuel)} · 周末 {incomeMoney(row.weekend)} · 卸货 {incomeMoney(row.unload)} · 出勤 {incomeMoney(row.attendance)} · 工资单 #{row.id}
    </td></tr>}
  </>;
}

export function WeeklyWorkButton({ week = '', compact = false }: {week?:string; compact?:boolean}) {
  const { site } = useTransport();
  const [open, setOpen] = useState(false);
  const [initialWeek, setInitialWeek] = useState('');
  useEffect(() => {
    if (compact) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('payops') !== 'work') return;
    url.searchParams.delete('payops');
    window.history.replaceState(window.history.state, '', url);
    setOpen(true);
  }, [compact]);
  return <>
    <button className={compact ? styles.action : 'button ghost'} onClick={()=>{setInitialWeek(week);setOpen(true);}}>
      <ClipboardList size={15}/>{compact ? '查看工单' : '每周工单'}
    </button>
    {open && createPortal(<PayopsWorkDialog key={site} initialWeek={initialWeek} close={()=>setOpen(false)}/>,document.body)}
  </>;
}
