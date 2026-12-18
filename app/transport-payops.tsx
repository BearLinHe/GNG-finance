'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ClipboardList, Database, ExternalLink, RefreshCw, X } from 'lucide-react';
import { payopsEligible, payopsStatuses, payopsTotal, type PayopsReport, type PayopsStatement } from '@/lib/payops';
import { IncomeDialog, incomeMoney, json } from './oak-income-controls';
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
      <small>未入账</small><button className="icon-button" title="关闭试算" onClick={close}><X size={14}/></button></header>
    <div>{items.map(item => <span key={item.name}>{item.name} <b>{item.amount == null ? '待核对' : incomeMoney(item.amount)}</b></span>)}</div>
    {profit.labor.sources.map((source,i) => <small key={i}>{source.label} · {incomeMoney(source.amount)}</small>)}
    {items.filter(item => item.pending.length).map(item =>
      <small key={item.name}>{item.name}：{item.pending.join('；')}</small>)}
  </section>;
}

function PayrollDialog({ close }: {close: () => void}) {
  const { api, site } = useTransport();
  const [report, setReport] = useState<PayopsReport>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const pending = useRef<AbortController>();
  const [expanded, setExpanded] = useState('');
  const [work, setWork] = useState(false);
  const clearPreview = useCallback(() => setReport(data => data?.preview ? { ...data, preview: undefined } : data), []);
  const read = useCallback(async (period = '', preview = '') => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    clearPreview();
    const params = new URLSearchParams({ period, preview });
    try {
      const response = await fetch(api + 'payops?' + params, {
        signal, cache: 'no-store', redirect: 'error'
      });
      if (signal.aborted) return;
      if ([401, 403, 503].includes(response.status)) setReport(undefined);
      if (response.status === 403) {
        const { workspace, error } = await response.json();
        if (signal.aborted) return;
        if (!workspace || new URL(workspace).origin === window.location.origin) {
          throw new Error(error || '无法打开受保护的工资页面');
        }
        window.location.assign(workspace);
        return;
      }
      const data = await json<PayopsReport>(response);
      if (!signal.aborted) setReport(data);
    } catch (err) {
      if (!signal.aborted) setError(err instanceof TypeError || err instanceof SyntaxError
        ? '无法读取 PayOps 工资单，请稍后重试' : (err as Error).message);
    } finally { if (!signal.aborted) setBusy(false); }
  }, [api, clearPreview]);
  useEffect(() => {
    void read();
    return () => pending.current?.abort();
  }, [read]);
  const start = report?.period?.dateFrom ?? '';
  useEffect(() => { setSearch(''); setStatus(''); setExpanded(''); }, [start]);
  const source = 'https://gg-payops.vercel.app/dashboard/payroll' + (report ? '?' + new URLSearchParams({dept:report.departmentId, period:start}) : '');
  const link = <a className={styles.link} href={source} target="_blank" rel="noreferrer">PayOps 原表 <ExternalLink size={13}/></a>;
  const rows = (report?.statements ?? []).filter(row => (!status || row.status === status) &&
    (row.name + ' ' + row.trucks).toLowerCase().includes(search.trim().toLowerCase()));
  const confirmed = rows.filter(row => row.status === 'DONE');
  const sum = (list: PayopsStatement[]) => incomeMoney(payopsTotal(list.map(row => row.amount)));
  if (work) return <PayopsWorkDialog initialWeek={start} close={()=>setWork(false)}/>;
  return <IncomeDialog title={site + ' · PayOps 司机工资'} busy={false} wide={!!report} onClose={close}>
    {!report ? <div className="oak-income-form" aria-busy={busy}>
      <div className="oak-income-fields">
        {busy && <div role="status">正在读取最新工资单…</div>}
        {error && <div role="alert" className="error">{error}</div>}
      </div>
      <footer className="oak-dialog-actions">{link}{!busy && <button className="button ghost" onClick={()=>void read()}>
        <RefreshCw size={15}/>重试</button>}</footer>
    </div> : <div className={styles.panel} aria-busy={busy}>
      <div className={styles.toolbar}>
        <select aria-label="PayOps 工资周期" disabled={busy} value={start} onChange={e=>void read(e.target.value)}>
          {!report.periods.length && <option value="">暂无工资周期</option>}
          {report.periods.map(p=><option key={p.dateFrom} value={p.dateFrom}>{p.dateFrom} 至 {p.dateTo}</option>)}
        </select>
        <input aria-label="搜索 PayOps 工资" placeholder="司机或车号" value={search} onChange={e=>{setSearch(e.target.value);clearPreview();}}/>
        <select aria-label="工资单状态" value={status} onChange={e=>{setStatus(e.target.value);clearPreview();}}>
          <option value="">全部状态</option>{Object.entries(payopsStatuses).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
        <button title="重新读取 PayOps" className="icon-button" disabled={busy} onClick={()=>void read(start)}><RefreshCw size={15}/></button>
        <button className="button ghost" disabled={busy} onClick={()=>setWork(true)}><ClipboardList size={15}/>每周工单</button>
        {link}
      </div>
      {error && <div role="alert" className="error">{error}</div>}
      <div className={styles.totals}>
        <span>{report.department} 部门 · {rows.length} 张</span>
        <span>应发合计（含未确认） <b>{rows.length ? sum(rows) : '暂无'}</b></span>
        <span>司机确认 {confirmed.length} 张 <b>{sum(confirmed)}</b></span>
      </div>
      <Preview report={report} close={clearPreview}/>
      <div className={styles.tableWrap}>
        <table aria-label="PayOps 工资单">
          <thead><tr><th>司机 / 车主</th><th>车号</th><th>作业工资</th><th>补贴合计</th><th>其他加项</th><th>应发工资</th><th>状态</th><th>盈亏</th></tr></thead>
          <tbody>{rows.map(row=><Statement key={row.id} row={row} expanded={row.id === expanded}
            toggle={()=>setExpanded(expanded === row.id ? '' : row.id)} busy={busy} preview={()=>void read(start, row.id)}/>)}
          {!rows.length && <tr><td colSpan={8}>没有符合条件的工资单</td></tr>}</tbody>
        </table>
      </div>
    </div>}
  </IncomeDialog>;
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
      <td>{payopsEligible(row) ? <button className={styles.action} disabled={busy} onClick={preview}>试算</button> : '待核对'}</td>
    </tr>
    {expanded && <tr className={styles.detail}><td colSpan={8}>
      <div>车号 {row.trucks || '未登记'} · 作业工资 {incomeMoney(row.base)} · 其他加项 {incomeMoney(row.extra)}</div>
      油补 {incomeMoney(row.fuel)} · 周末 {incomeMoney(row.weekend)} · 卸货 {incomeMoney(row.unload)} · 出勤 {incomeMoney(row.attendance)} · 工资单 #{row.id}
    </td></tr>}
  </>;
}

export default function TransportPayops({ disabled, work = false }: {disabled: boolean; work?: boolean}) {
  const { site } = useTransport();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('payops') !== (work ? 'work' : '1')) return;
    url.searchParams.delete('payops');
    window.history.replaceState(window.history.state, '', url);
    setOpen(true);
  }, [work]);
  return <>
    <button className="button ghost" disabled={disabled} onClick={()=>setOpen(true)}>
      {work ? <><ClipboardList size={15}/>每周工单</> : <><Database size={15}/>PayOps 工资</>}
    </button>
    {open && createPortal(work ? <PayopsWorkDialog key={site} close={()=>setOpen(false)}/> :
      <PayrollDialog key={site} close={()=>setOpen(false)}/>,document.body)}
  </>;
}
