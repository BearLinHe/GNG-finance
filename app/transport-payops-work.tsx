'use client';

import { Fragment, useEffect, useState } from 'react';
import { Check, ChevronDown, Pencil, Plus, RefreshCw, RotateCcw, Save, Settings2 } from 'lucide-react';
import { incomeAfterWages, payopsEligible, payopsStatuses, payopsTotal, workPendingCount, workPostingStatus, workWeekWages, type PayopsReport } from '@/lib/payops';
import PayrollDevice from './payroll-device';
import type { DriverWork, WorkLine, WorkReport } from '@/lib/payops-work';
import { IncomeDialog, OakIncomeRules, incomeMoney, json } from './oak-income-controls';
import { useTransport } from './transport-context';
import styles from './transport-payops-work.module.css';

type Selection = { driver: DriverWork; line?: WorkLine };
type RuleDraft = {name:string; workLabel:string; fromLocation:string; toLocation:string; amount:string; validFrom:string};

function WorkAction({selection:{driver,line}, period, close, saved, newRule}: {
  selection:Selection; period:NonNullable<WorkReport['period']>; close:()=>void; saved:()=>void; newRule:(draft:RuleDraft)=>void;
}) {
  const {api} = useTransport();
  const [amount,setAmount] = useState(line?.amount == null ? '' : String(line.amount));
  const [note,setNote] = useState(line?.manualNote ?? '');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function submit(restore = false) {
    if (busy || driver.postingExempt || driver.confirmedAt || (!line && workPostingStatus(driver) !== 'priced')) return;
    setBusy(true);
    setError('');
    try {
      await json(await fetch(api+'payops-work', {method:line?'PUT':'POST', redirect:'error',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify({
          week:period.dateFrom, driverId:driver.id, pricingKey:driver.pricingKey,
          ...(line ? {id:line.id, amount:restore ? null : amount, note} : {}),
        })}));
      saved();
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : '保存失败，请重试');
    }
  }
  return <IncomeDialog title={driver.name + (line ? ' · 修改作业收入' : ' · 确认收入入账')} busy={busy} onClose={close}>
    <form className="oak-income-form" onSubmit={e=>{e.preventDefault();void submit();}}>
      <div className={'oak-income-fields '+styles.action}>
        {error && <div role="alert" className="error">{error}</div>}
        {line ? <>
          <div><strong>{line.date} · {line.activity} · {line.from || '—'} → {line.to || '—'}</strong>
            <small>{[line.truck && '车号 '+line.truck,line.reference,line.basis].filter(Boolean).join(' · ')}</small></div>
          <label className="field">本段作业收入 / USD<input required type="number" inputMode="decimal" min="0" max="9999999999.99" step="0.01"
            value={amount} onChange={e=>setAmount(e.target.value)} onFocus={e=>e.target.select()} /></label>
          <label className="field">核定备注（可选）<input maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/></label>
          <button type="button" className="button ghost" disabled={busy} onClick={()=>newRule({
            name:[line.activity,line.from,line.to].filter(Boolean).join(' '), workLabel:line.activity, fromLocation:line.from ?? '',
            toLocation:line.to ?? '', amount, validFrom:period.dateFrom,
          })}><Plus size={15}/>按此路线新增计费标准</button>
        </> : <>
          <div>{period.dateFrom} 至 {period.dateTo} · {driver.lines.length} 段工单</div>
          <strong className={styles.amount}>入账收入 {incomeMoney(driver.income.amount)}</strong>
          <div>确认后将计入该司机的作业收入和盈亏，本周价格锁定，不再随标准变动。</div>
        </>}
      </div>
      <footer className={'oak-dialog-actions '+styles.actions}>
        {line?.manualNote !== undefined && <button type="button" className="button ghost oak-income-reset" disabled={busy}
          onClick={()=>void submit(true)}><RotateCcw size={15}/>恢复自动</button>}
        <button type="button" className="button ghost" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="button primary" disabled={busy}>{line?<Save size={15}/>:<Check size={15}/>}
          {busy?'保存中…':line?'保存本段':'确认入账'}</button>
      </footer>
    </form>
  </IncomeDialog>;
}

function Details({driver,edit}: {driver: DriverWork; edit?:(line:WorkLine)=>void}) {
  return <table className={styles.details} aria-label={driver.name + ' 每日工单'}>
    <thead><tr><th>日期 / 车号</th><th>作业</th><th>柜号 / 参考号</th><th>路线</th><th>里程 (mi)</th><th>作业收入</th><th>计价依据</th></tr></thead>
    <tbody>{driver.lines.map(line => <tr key={line.id}>
      <td>{line.date.slice(5)} · {line.truck || '未填车号'}{line.deferred && <small>跨周结薪</small>}</td>
      <td>{line.activity}</td><td>{line.reference || '—'}</td>
      <td>{line.from || '—'} → {line.to || '—'}</td><td>{line.miles.toLocaleString('en-US')}<span className={styles.mobile}> mi</span></td>
      <td className={!driver.postingExempt && line.amount == null ? styles.pending : undefined}>{driver.postingExempt ? '—' : line.status === 'included' ? '已含整趟' :
        edit && !driver.confirmedAt ? <button className={styles.price} title={'修改作业收入 · '+(line.reference || line.activity)}
          onClick={()=>edit(line)}>{line.status === 'conflict' ? '标准冲突' : line.amount == null ? '待计价' : incomeMoney(line.amount)}
          <Pencil size={12}/></button> : line.amount == null ? '待计价' : incomeMoney(line.amount)}</td>
      <td>{line.basis}{line.freight && <small>卡派运费参考 {incomeMoney(line.freight.cents / 100)} · {line.freight.dateFrom} 期第 {line.freight.row} 行</small>}</td>
    </tr>)}</tbody>
  </table>;
}

export function DriverWeekSummary({ driver }: { driver: DriverWork }) {
  const pending = workPendingCount(driver);
  return <details className={styles.panel}>
    <summary className={styles.driverWeek}>
      <span><ChevronDown size={15} aria-hidden/>PayOps 周工单</span>
      <span>出车 {driver.days} 天</span><span>工单 {driver.lines.length} 段</span>
      {!!pending && <span className={styles.pending}>待计价 {pending} 段</span>}
      {driver.postingExempt ? <span>无需核算 · {driver.postingExempt}</span> :
        <span>{driver.confirmedAt ? '已入账收入' : '试算收入（未入账）'}<b>{driver.income.pricedCount ? incomeMoney(driver.income.amount) : '待计价'}</b></span>}
    </summary>
    <div className={styles.scroll}><Details driver={driver}/></div>
  </details>;
}

type WeeklyWages = ReturnType<typeof workWeekWages> | '未授权' | '读取失败' | '读取中';

function useWeeklyWages(api:string, report?:WorkReport) {
  const [revision, refresh] = useState(0);
  const [result,setResult] = useState<{report:WorkReport; wages:WeeklyWages}>();
  useEffect(() => {
    if (!report?.period) return;
    const {period} = report;
    const controller = new AbortController();
    const {signal} = controller;
    // Keep salary data out of the public work API, price snapshots and postings.
    async function load():Promise<WeeklyWages> {
      const response = await fetch(api+'payops?'+new URLSearchParams({period:period.dateFrom}),
        {signal,cache:'no-store',redirect:'error'});
      if (response.status === 403 || response.status === 401) return '未授权';
      if (response.status === 404) return new Map();
      const data = await json<PayopsReport>(response);
      return workWeekWages(period,data.statements);
    }
    void load().then(wages=>{if (!signal.aborted) setResult({report,wages});})
      .catch(()=>{if (!signal.aborted) setResult({report,wages:'读取失败'});});
    return ()=>controller.abort();
  },[api,report,revision]);
  return {wages:result && result.report===report ? result.wages : '读取中' as const, reload:()=>refresh(v=>v+1)};
}

function WageCells({driver,wages}:{driver:DriverWork; wages:WeeklyWages}) {
  const wage = typeof wages === 'string' ? undefined : wages.get(driver.id);
  const balance = incomeAfterWages(driver,wage);
  return <>
    <td className={styles.wage}>{wage ? <>
      <b>{incomeMoney(wage.amount)}</b>
      <small>{payopsStatuses[wage.status]}{wage.changed && ' · 有修改'}</small>
    </> : <small>{typeof wages === 'string' ? wages : wage === null ? '工资单重复' : '暂无工资单'}</small>}</td>
    <td className={styles.balance}>{balance != null && wage ? <>
      <b className={balance < 0 ? styles.pending : styles.amount}>{incomeMoney(balance)}</b>
      {(!driver.confirmedAt || !payopsEligible(wage)) && <small>试算</small>}
    </> : '—'}</td>
  </>;
}

export default function PayopsWorkDialog({close, initialWeek = ''}: {close:()=>void; initialWeek?:string}) {
  const { api, site } = useTransport();
  const [week, setWeek] = useState(initialWeek);
  const [revision, refresh] = useState(0);
  const [report, setReport] = useState<WorkReport>();
  const {wages, reload} = useWeeklyWages(api,report);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('');
  const [expanded, setExpanded] = useState('');
  const [selection, setSelection] = useState<Selection>();
  const [rules, setRules] = useState<RuleDraft | true>();
  function saved() {
    setSelection(undefined);
    setLoading(true);
    refresh(v=>v+1);
    window.dispatchEvent(new Event('oak-work-income-saved'));
  }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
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
  const rows = (report?.drivers || []).map(d => ({...d, status:workPostingStatus(d), pending:workPendingCount(d)}))
    .filter(d => (scope ? scope === d.status : d.status !== 'exempt') && (!q || [d.name,...d.trucks].some(v => v.toLowerCase().includes(q))));
  const pending = rows.reduce((sum,d) => sum + d.pending,0);
  const estimates = rows.filter(d => !d.confirmedAt && d.income.pricedCount);
  const posted = rows.filter(d => d.confirmedAt);
  const amounts = typeof wages === 'string' ? [] : rows.flatMap(d => {
    const wage = wages.get(d.id);
    return wage ? [wage.amount] : [];
  });
  const freight = new Map(rows.map(d => [d.id, d.lines.reduce((n,l)=>n+(l.freight?.cents ?? 0),0)]));
  const freightTotal = [...freight.values()].reduce((a,b)=>a+b,0);
  return <><IncomeDialog title={site+' · PayOps 每周工单与收支'} wide busy={false} onClose={close}>
    <div className={styles.panel} data-weekly-work aria-busy={loading}>
      <div className={styles.toolbar}>
        <select aria-label="出车工作周" disabled={loading || !report?.periods.length}
          value={week || report?.period?.dateFrom || ''} onChange={e=>{setExpanded('');setWeek(e.target.value);}}>
          {!report?.periods.length && <option value="">{loading ? '读取中…' : '暂无工作周'}</option>}
          {report && [...report.periods].sort((a,b)=>a.dateFrom.localeCompare(b.dateFrom)).map(p=><option key={p.dateFrom} value={p.dateFrom}>{p.dateFrom} 至 {p.dateTo}</option>)}
        </select>
        <input type="search" aria-label="搜索工单司机或车号" placeholder="司机或车号" value={search} onChange={e=>setSearch(e.target.value)}/>
        <select aria-label="工单计价状态" value={scope} onChange={e=>setScope(e.target.value)}>
          <option value="">{site === 'OAK' ? '核算司机' : '全部司机'}</option><option value="pending">有待计价</option><option value="priced">待入账</option><option value="posted">已入账</option>
          {site === 'OAK' && <option value="exempt">无需核算</option>}
        </select>
        <button className="button ghost" onClick={()=>setRules(true)}><Settings2 size={15}/>计费标准</button>
        <button className="icon-button" title="刷新每周工单" disabled={loading} onClick={()=>refresh(v=>v+1)}><RefreshCw size={15}/></button>
      </div>
      {loading && (!report || (week && week !== report.period?.dateFrom)) ? <p role="status">正在读取每周工单…</p> : error ?
        <div role="alert" className="error">{error}{week && <button className="button ghost" onClick={()=>setWeek('')}>最新工作周</button>}</div>
        : report && <>
        <div className={styles.totals}>
          {scope === 'exempt' ? <span>无需核算 <b>{rows.length} 人</b></span> : <>
          <span>核算司机 <b>{rows.length}</b></span><span>核算路段 <b>{rows.reduce((n,d)=>n+d.lines.length,0)}</b></span>
          <span>待计价 <b className={styles.pending}>{pending} 段</b></span>
          {freightTotal>0 && <span>运费参考（未计入） <b>{incomeMoney(freightTotal/100)}</b></span>}
          <span>未入账试算 <b>{estimates.length ? incomeMoney(payopsTotal(estimates.map(d=>d.income.amount))) : pending ? '待计价' : '—'}</b></span>
          <span>已入账 <b className={styles.amount}>{posted.length ? incomeMoney(payopsTotal(posted.map(d=>d.income.amount))) : '—'}</b></span>
          </>}
          {wages === '未授权' ? <PayrollDevice refresh={reload}/> :
            <span>应发工资{amounts.length !== rows.length && typeof wages !== 'string' && `（${amounts.length}/${rows.length} 人）`}
              <b>{typeof wages === 'string' ? wages : amounts.length ? incomeMoney(payopsTotal(amounts)) : '—'}</b></span>}
        </div>
        {!report.hasStandards && report.period && <p className={styles.pending}>{site} 本周无生效的运输部收入标准</p>}
        <div className={styles.scroll}>
          <table className={styles.summary} aria-label="每周司机作业收入">
            <thead><tr><th>司机 / 车号</th><th>出车</th><th>作业明细（段）</th><th>里程 (mi)</th><th>计价进度</th><th>已计价收入</th><th>司机工资</th><th>收入减工资</th><th>入账状态</th></tr></thead>
            <tbody>{rows.map(d => <Fragment key={d.id}>
              <tr data-open={expanded===d.id}>
                <td><button type="button" aria-expanded={expanded===d.id} onClick={()=>setExpanded(d.id===expanded?'':d.id)}>
                  <ChevronDown size={15}/><span>{d.name}<small>{d.trucks.join(' / ') || '未填车号'}</small></span></button></td>
                <td>{d.days} 天<small>{d.lines.length} 段</small></td>
                <td>{d.activities.map(a=>a.label+' × '+a.count).join(' · ')}
                  <small className={styles.mobile}>{d.days} 天 · {d.miles.toLocaleString('en-US')} mi</small></td>
                <td>{d.miles.toLocaleString('en-US')}</td>
                {d.postingExempt ? <>
                  <td>{d.postingExempt}</td><td>—</td>
                  <WageCells driver={d} wages={wages}/>
                  <td className={styles.post}>无需核算<small className={styles.mobile}>{d.postingExempt}</small></td>
                </> : <>
                <td>已计 {d.income.pricedCount} 段{d.income.includedCount>0 && <small>整趟已含 {d.income.includedCount} 段</small>}
                  {d.pending>0 && <small className={styles.pending}>待计价 {d.pending} 段</small>}</td>
                <td>{d.income.pricedCount ? <b className={styles.amount}>{incomeMoney(d.income.amount)}</b> : <span className={styles.pending}>待计价</span>}
                  {d.pending>0 && <small className={styles.mobile}>待计 {d.pending} 段</small>}
                  {!!freight.get(d.id) && <small>运费参考 {incomeMoney(freight.get(d.id)!/100)}</small>}</td>
                <WageCells driver={d} wages={wages}/>
                <td className={styles.post}>{d.confirmedAt ? <>
                  <span className={styles.amount}>已入账</span>{d.sourceChanged && <small className={styles.pending}>原工单有变更</small>}
                </> : d.status !== 'priced' ? <span className={styles.pending}>暂不可入账</span> :
                  <button disabled={loading} title={'确认 '+d.name+' 本周作业收入'}
                  onClick={()=>setSelection({driver:d})}><Check size={14}/>确认入账</button>}</td>
                </>}
              </tr>
              {expanded===d.id && <tr><td colSpan={9} className={styles.expanded}>
                <Details driver={d} edit={loading ? undefined : line=>setSelection({driver:d,line})}/></td></tr>}
            </Fragment>)}</tbody>
          </table>
          {!rows.length && <p>没有符合条件的司机工单</p>}
        </div>
      </>}
    </div>
  </IncomeDialog>
    {selection && report?.period && <WorkAction selection={selection} period={report.period} close={()=>setSelection(undefined)}
      saved={saved} newRule={draft=>{setSelection(undefined);setRules(draft);}}/>}
    {rules && <IncomeDialog title="收入计价标准" wide busy={false} onClose={()=>setRules(undefined)}>
      <div className="oak-income-rules-host"><OakIncomeRules embedded initialRule={rules===true?undefined:rules}
        onChange={()=>{if(rules!==true)setRules(undefined);saved();}}/></div>
    </IncomeDialog>}
  </>;
}
