'use client';

import { useTransport } from './transport-context';
import { ArrowLeft, ArrowLeftRight, Banknote, CalendarDays, ChevronRight, FileText, Fuel, Plus, Save, ShieldCheck, Trash2, Truck, Wallet, Wrench } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { DriverAccountingResponse, DriverHandoff, DriverProfit, DriverTimeline, DriverUse } from '@/lib/oak-driver-accounting';
import { allDriversKey, type FleetResponse } from '@/lib/oak-driver-fleet';
import { DriverWeekSummary } from './transport-payops-work';
import { IncomeDialog, incomeMoney, json } from './oak-income-controls';
import styles from './oak-driver-accounting.module.css';
import { useFinancePageFacts } from './finance-page-context';
import { vehicleRange } from '@/lib/oak-vehicle-accounting';

const categories = [{ key: 'income', label: '作业收入' }, { key: 'labor', label: '司机 / 车主工资' }, { key: 'fuel', label: '油费' }, { key: 'insurance', label: '车辆保险' }, { key: 'maintenance', label: '车辆维修费' }, { key: 'other', label: '其他费用' }] as const;
type Category = typeof categories[number]['key'];

function RegisterVehicle({ driverKey, drivers, dateFrom, onClose, onSaved }: {
  driverKey: string; drivers: DriverAccountingResponse['drivers']; dateFrom: string;
  onClose: () => void; onSaved: (key: string | null) => void;
}) {
  const { api } = useTransport();
  const [vehicleOnly, setVehicleOnly] = useState(!drivers.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true); setError('');
    try {
      const { driverKey } = await json<{driverKey:string | null}>(await fetch(api + 'vehicles', {
        method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ ...fields, vehicleOnly })
      }));
      onSaved(driverKey);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return <IncomeDialog title="登记司机和车辆" busy={busy} onClose={onClose}>
    <form className="oak-income-form" onSubmit={save}>
      <div className="oak-income-fields">
        {error && <p role="alert" className="error">{error}</p>}
        <label className="field">车号<input name="vehicleNumber" required maxLength={30}/></label>
        <label className={styles.vehicleOnly}><input type="checkbox" checked={vehicleOnly} disabled={!drivers.length} onChange={e=>setVehicleOnly(e.target.checked)}/>仅登记车辆</label>
        {!vehicleOnly && <>
          <label className="field">司机姓名<select name="driverKey" required defaultValue={driverKey}>
            {drivers.map(driver => <option key={driver.key} value={driver.key}>{driver.name}</option>)}
          </select></label>
          <label className="field">用车开始日期<input name="dateFrom" type="date" required defaultValue={dateFrom}/></label>
        </>}
      </div>
      <footer className="oak-dialog-actions">
        <button type="button" className="button ghost" onClick={onClose} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy}><Save size={15}/>确认登记</button>
      </footer>
    </form>
  </IncomeDialog>;
}

function TimelineEditor({ data, name, dateFrom, onClose, onSaved }: { data: DriverAccountingResponse; name: string; dateFrom: string; onClose: () => void; onSaved: () => void }) {
  const { api } = useTransport();
  const [uses, updateUses] = useState<DriverUse[]>(data.timeline.uses);
  const [handoffs, setHandoffs] = useState<(DriverHandoff & {dateTo:string})[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function setUses(change: (current: DriverUse[]) => DriverUse[]) {
    setHandoffs([]);
    setError('');
    updateUses(change);
  }
  const setUse = (index: number, fields: Partial<DriverUse>) => setUses(current => current.map((use, i) => i === index ? { ...use, ...fields } : use));
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const response = await fetch(`${api}driver-accounting`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data.timeline, uses, handoffs: handoffs.length ? handoffs : undefined })
      });
      if (response.status === 409) {
        const { conflicts } = await response.json() as {conflicts:DriverHandoff[]};
        setHandoffs(conflicts.map(c => ({...c, dateTo:''})));
        setBusy(false);
        return;
      }
      await json<DriverTimeline>(response);
      onSaved();
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  return <IncomeDialog wide title={`${name} · 换车记录`} busy={busy} onClose={onClose}>
    <form className="oak-driver-use-form" onSubmit={save}>
      <div className="oak-driver-use-body">
        {error ? <p className="error" role="alert">{error}</p> : null}
        <fieldset disabled={busy}>
          {handoffs.map((item, i) => {
            const truck = data.vehicles.find(v => v.id === item.vehicleId)?.vehicleNumber;
            const latest = new Date(Date.parse(item.takeover) - 86400000).toISOString().slice(0,10);
            const gap = (Date.parse(latest) - Date.parse(item.dateTo)) / 86400000;
            return <div className={styles.handoff} key={item.driverKey}>
              <div role="status">
                <strong>{truck} 号车 · {item.driverKey}（已不在本部门在用名单）</strong>
                <span>{item.dateFrom ?? '原始固定用车'} 至今 · {name} 于 {item.takeover} 接车</span>
                {gap >= 0 && (!item.dateFrom || item.dateTo >= item.dateFrom) && <span>{gap ? `两次用车间隔 ${gap} 天` : '连续交接'}</span>}
              </div>
              <label>原司机最后用车日
                <input type="date" autoFocus={i === 0} required min={item.dateFrom ?? undefined} max={latest}
                  value={item.dateTo} onChange={event => {
                    const dateTo = event.target.value;
                    setHandoffs(current => current.map((row, index) => index === i ? {...row, dateTo} : row));
                  }}/>
              </label>
            </div>;
          })}
          {uses.map((use, i) => <div className="oak-driver-use-row" key={i}>
            <label>车号<select required value={use.vehicleId} onChange={event => setUse(i, { vehicleId: event.target.value })}><option value="">选择车号</option>{data.vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.vehicleNumber}</option>)}</select></label>
            <label>{use.dateFrom === null ? '用车开始（原始固定用车）' : '用车开始'}<input required={use.dateFrom !== null} type="date" value={use.dateFrom ?? ''} onChange={event => setUse(i, { dateFrom: event.target.value })}/></label>
            <label>用车结束（可留空）<input type="date" min={use.dateFrom ?? undefined} value={use.dateTo ?? ''} onChange={event => setUse(i, { dateTo: event.target.value || null })}/></label>
            <button type="button" className="icon-button danger" title={`移除第 ${i + 1} 条用车记录`} onClick={() => setUses(current => current.filter((_, index) => index !== i))}><Trash2 size={15}/></button>
          </div>)}
          {!uses.length ? <p className="muted">尚未登记用车</p> : null}
          <button type="button" className="button ghost" disabled={uses.length >= 60} onClick={() => setUses(current => [...current, { vehicleId: '', dateFrom: current.length ? '' : dateFrom, dateTo: null }])}><Plus size={15}/>添加用车</button>
        </fieldset>
      </div>
      <footer className="oak-dialog-actions"><button type="button" className="button ghost" disabled={busy} onClick={onClose}>取消</button><button className="button primary" disabled={busy}><Save size={15}/>{busy ? '保存中…' : handoffs.length ? '确认交接并保存' : '保存换车记录'}</button></footer>
    </form>
  </IncomeDialog>;
}

function AmountDetails({ data, category, onClose }: { data: DriverAccountingResponse; category: Category; onClose: () => void }) {
  const line = data.profit[category];
  if (!line) return null;
  return <IncomeDialog wide title={`${categories.find(item => item.key === category)?.label} · 核算依据`} busy={false} onClose={onClose}>
    <div className="oak-driver-use-body">
      <div className={styles.detailSummary}><span>{line.estimated ? '暂估小计' : line.pending.length ? '已确认小计' : '周期合计'}</span><strong>{line.subtotal == null ? '待核对' : incomeMoney(line.subtotal)}</strong></div>
      {line.pending.length ? <ul className="oak-driver-pending" aria-label="待核对事项">{line.pending.map(issue => <li key={issue}>{issue}</li>)}</ul> : null}
      {line.sources.length ? <div className="oak-stan-table oak-driver-detail-table"><table><thead><tr><th>计入日期</th><th>来源</th><th>金额 / USD</th></tr></thead><tbody>
        {line.sources.map((source, index) => <tr key={index}><td>{source.dateFrom}{source.dateFrom !== source.dateTo ? <small>至 {source.dateTo}</small> : null}</td><td>{source.label}{source.estimateReason && <small>{source.estimateReason}</small>}</td><td>{incomeMoney(source.amount)}</td></tr>)}
      </tbody></table></div> : <p className="muted">{line.amount === 0 ? '本周期无需计入此项' : '暂无已确认金额'}</p>}
    </div>
  </IncomeDialog>;
}

const icons={income:Banknote,labor:Wallet,fuel:Fuel,insurance:ShieldCheck,maintenance:Wrench,other:FileText};
function AmountLine({ line, category, label, onOpen }: { line: NonNullable<DriverProfit[Category]>; category:Category; label: string; onOpen: () => void }) {
  const Icon=icons[category];
  return <li><button type="button" className={styles.amountLine} title={`查看${label}核算依据`} onClick={onOpen}>
    <span className={styles.lineLabel}><Icon size={16} aria-hidden/>{label}</span>
    <span className={styles.figure} data-kind={category}><strong>{line.subtotal == null ? '—' : incomeMoney(line.subtotal)}</strong>
      {line.estimated && <small>按天暂估</small>}
      {line.note && <small>{line.note}</small>}
      {!!line.pending.length && <small>{line.subtotal == null ? '待核对' : '部分待核对'}</small>}</span>
    <ChevronRight size={15} aria-hidden/>
  </button></li>;
}

const money = (n: number | null) => n == null ? '—' : incomeMoney(n);
const sign = (n: number | null) => n == null || n === 0 ? undefined : n > 0 ? 'profit' : 'loss';

function FleetTable({ fleet, onSelect }: { fleet: FleetResponse['fleet']; onSelect: (key: string) => void }) {
  const { rows, totals, calculatedCount, calculatedNet, pendingCount, estimatedCount } = fleet;
  const hasEstimate = rows.some(r => r.status === '暂估');
  const columns = categories.filter(c => c.key !== 'other' || totals.other != null);
  if (!rows.length) return <p className={styles.state}>本部门暂无核算司机</p>;
  return <>
    <dl className={styles.fleetSummary} aria-label="车队汇总">
      <div><dt>车队司机</dt><dd>{rows.length} 人</dd>
        <small>{calculatedCount} 人可核算 · {pendingCount} 人待核对 · {rows.length - calculatedCount - pendingCount} 人无作业</small></div>
      <div><dt>已入账收入</dt><dd data-sign="profit">{money(totals.income)}</dd></div>
      <div><dt>{pendingCount ? '已知支出' : '支出合计'}</dt><dd>{money(totals.expense)}</dd>
        {!!estimatedCount && <small>{estimatedCount} 人油费按天暂估</small>}</div>
      <div><dt>{pendingCount ? '净盈亏（可核算部分）' : '车队净盈亏'}</dt><dd data-sign={sign(calculatedNet)}>{money(calculatedNet)}</dd>
        <small>计入 {calculatedCount} 人{hasEstimate ? ' · 含暂估' : ''}</small></div>
    </dl>
    <div className={styles.fleetTable}>
      <table aria-label="全部司机周期盈亏">
        <thead><tr><th scope="col">司机 / 车号</th>{columns.map(c => <th key={c.key} scope="col">{c.label}</th>)}
          <th scope="col">支出合计</th><th scope="col">净盈亏</th><th scope="col">状态</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.key}>
          <th scope="row"><button type="button" onClick={() => onSelect(row.key)} aria-label={row.name}>
            <span>{row.name}<small>{row.trucks.join(' / ') || '未登记用车'}{row.fromWork && ' · 工单暂估'}</small></span><ChevronRight size={15} aria-hidden/>
          </button></th>
          {columns.map(({key}) => {
            const note = key === 'fuel' && row.estimated ? '按天暂估' : key === 'insurance' ? row.insuranceNote : null;
            return <td key={key}>{money(row[key])}
              {note && <small>{note}</small>}
              {row.pending.includes(key) && row[key] != null && <small>部分待核对</small>}
            </td>;
          })}
          <td><b>{money(row.expense)}</b>{row.expense != null && row.pending.some(k => k !== 'income') && <small>已知支出</small>}</td>
          <td data-sign={sign(row.net)}><b>{money(row.net)}</b></td>
          <td data-status={row.status}>{row.status}</td>
        </tr>)}</tbody>
        <tfoot><tr><th scope="row">车队合计{pendingCount > 0 && <small>仅已知金额</small>}</th>
          {columns.map(({key}) => <td key={key}>{money(totals[key])}</td>)}
          <td>{money(totals.expense)}</td><td data-sign={sign(totals.net)}>{money(totals.net)}</td>
          <td>{pendingCount ? pendingCount + ' 人待核对' : hasEstimate ? '含暂估' : calculatedCount ? '已核算' : '无作业'}</td>
        </tr></tfoot>
      </table>
    </div>
  </>;
}

type AccountingData = DriverAccountingResponse | FleetResponse;

export default function OakDriverAccounting({ active }: { active: boolean }) {
  const { api, site } = useTransport();
  const sav = site === 'SAV';
  const [registering, setRegistering] = useState(false);
  const [query, setQuery] = useState({ driverKey: allDriversKey, dateFrom: '', dateTo: '' });
  const initializing = !query.dateFrom && !query.dateTo;
  const [periods, setPeriods] = useState<DriverAccountingResponse['periods']>([]);
  const period = periods.find(p => p.dateFrom === query.dateFrom && p.dateTo === query.dateTo);
  const [drivers, setDrivers] = useState<DriverAccountingResponse['drivers']>([]);
  const [settled, setSettled] = useState<{ query: typeof query; data?: AccountingData; error?: string }>();
  const [editing, setEditing] = useState(false);
  const [detail, setDetail] = useState<Category | null>(null);
  let rangeError = '';
  if (!initializing && (!query.dateFrom || !query.dateTo)) rangeError = '请选择完整的核算起止日期';
  else if (!initializing) { try { vehicleRange(query); } catch (err) { rangeError = (err as Error).message; } }
  useEffect(() => {
    if (!active || rangeError || settled?.query === query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`${api}driver-accounting?${new URLSearchParams(initializing ? {driverKey:query.driverKey} : query)}`, { cache: 'no-store', signal: controller.signal })
        .then(json<AccountingData>).then(data => {
          if (controller.signal.aborted) return;
          setDrivers(data.drivers);
          setPeriods(data.periods);
          const resolved = initializing ? { ...data.range, driverKey: 'fleet' in data ? allDriversKey : data.timeline.driverKey } : query;
          if (resolved !== query) setQuery(resolved);
          setSettled({ query: resolved, data });
        }).catch(err => {
          if (!controller.signal.aborted) {
            setSettled({ query, error: (err as Error).message });
          }
        });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, query, rangeError, initializing, api, settled]);
  useEffect(() => { if (!active) setSettled(undefined); }, [active]);
  const current = settled?.query === query ? settled : null;
  const data = current?.data;
  const fleet = data && 'fleet' in data ? data.fleet : null;
  const result = data && 'profit' in data ? data : undefined;
  const error = rangeError || current?.error;
  const loading = !data && !error;
  const selectDriver = (driverKey: string) => setQuery(q => ({ ...q, driverKey }));
  const refresh = () => selectDriver(error === '未找到该司机' ? allDriversKey : query.driverKey);
  useEffect(()=>{
    const reload=()=>setQuery(q=>({...q}));
    window.addEventListener('oak-work-income-saved',reload);
    return ()=>window.removeEventListener('oak-work-income-saved',reload);
  },[]);
  const name = result?.drivers.find(item => item.key === result.timeline.driverKey)?.name ?? '';
  const number = (id: string | null) => result?.vehicles.find(item => item.id === id)?.vehicleNumber ?? '未登记';
  const net = result?.profit.net;
  const estimated = result?.profit.fuel.estimated || result?.profit.periods.some(p => p.fromWork);
  const lines = categories.filter(c => result?.profit[c.key]);
  useFinancePageFacts('vehicles',()=>result?{司机:name,核算开始:query.dateFrom,核算结束:query.dateTo,净盈亏:net,
    盈亏含暂估:!!estimated,收支:lines.map(c=>({项目:c.label,核算金额:result.profit[c.key]!.amount,含暂估:!!result.profit[c.key]!.estimated,已知小计:result.profit[c.key]!.subtotal,待核对数:result.profit[c.key]!.pending.length})),
    用车:result.profit.periods.map(p=>({车号:number(p.vehicleId),开始:p.dateFrom,结束:p.dateTo})).slice(0,30)}:null,active);

  return <section className={styles.workspace} aria-label="司机盈亏" aria-busy={loading}>
    <div className={styles.title}><h2>司机盈亏</h2><span>USD</span></div>
    <div className={styles.filters}>
      <label>司机<select aria-label="司机" value={query.driverKey} disabled={!drivers.length} onChange={e => setQuery({ ...query, driverKey: e.target.value })}>
        <option value={allDriversKey}>全部司机</option>
        {drivers.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
      </select></label>
      <label>PayOps 工作周<select value={period?.dateFrom ?? ''} disabled={!periods.length} onChange={event => {
        const selected = periods.find(p => p.dateFrom === event.target.value);
        if (selected) setQuery({ ...query, ...selected });
      }}>
        <option value="" disabled>{initializing && loading ? '读取中…' : '自定义日期'}</option>
        {[...periods].sort((a,b) => a.dateFrom.localeCompare(b.dateFrom)).map(p => <option key={p.dateFrom} value={p.dateFrom}>{p.dateFrom} 至 {p.dateTo}</option>)}
      </select></label>
      <label>核算开始<input type="date" required max={query.dateTo || undefined} value={query.dateFrom} onChange={e => setQuery({ ...query, dateFrom: e.target.value })}/></label>
      <label>核算结束<input type="date" required min={query.dateFrom || undefined} value={query.dateTo} onChange={e => setQuery({ ...query, dateTo: e.target.value })}/></label>
      {query.driverKey !== allDriversKey && <button className="button ghost" onClick={() => selectDriver(allDriversKey)}><ArrowLeft size={15}/>返回全部司机</button>}
      {sav && <button className="button ghost" disabled={loading} onClick={() => setRegistering(true)}><Plus size={15}/>登记司机和车辆</button>}
    </div>
    {registering && <RegisterVehicle driverKey={query.driverKey === allDriversKey ? drivers[0]?.key ?? '' : query.driverKey} drivers={drivers} dateFrom={query.dateFrom} onClose={() => setRegistering(false)}
      onSaved={driverKey => { setRegistering(false); setQuery(q => ({ ...q, driverKey: driverKey ?? q.driverKey })); }}/>}
    {error ? <div className="error" role="alert">{error} {!rangeError && <button className="button ghost" onClick={refresh}>重试</button>}</div> : null}
    {fleet ? <FleetTable fleet={fleet} onSelect={selectDriver}/> : result && !name ? <p className={styles.state}>PayOps 的 {site} 部门暂无在用司机</p> : result ? <>
      {result.weekWork ? <DriverWeekSummary driver={result.weekWork}/> : period && <span className={styles.notice}>该司机本周无 PayOps 工单</span>}
      <div className={styles.overview} aria-label="司机盈亏汇总">
        <section className={styles.balance} data-state={!result.activeWork?'even':net==null?'pending':net<0?'loss':net>0?'profit':'even'}>
          <div className={styles.balanceTitle}><h3>周期净盈亏</h3><span>{estimated && net!=null && result.activeWork ? '暂估' : ''}{!result.activeWork?'未核算':net==null?'待核对':net<0?'亏损':net>0?'盈利':'持平'}</span></div>
          <strong className={styles.net}>{net==null?'—':incomeMoney(net)}</strong>
          {result.archivedWork ? <span className={styles.notice}>{result.activeWork ? '部分 Excel 作业已归档，无法核算整段盈亏' : 'Excel 作业已归档，本期无有效入账作业'}</span>
            : !result.activeWork && <span className={styles.notice}>{result.weekWork?.postingExempt ||
              (result.weekWork ? '仅有 PayOps 工单试算，尚无入账作业' : '本期无有效入账作业')}</span>}
          <div className={styles.identity}><b>{name}</b><span><CalendarDays size={15}/>{query.dateFrom} 至 {query.dateTo}</span></div>
        </section>
        <section className={styles.breakdown}><h3>收支明细</h3><ul>{lines.map(c=><AmountLine key={c.key} category={c.key} label={c.label} line={result.profit[c.key]!} onOpen={()=>setDetail(c.key)}/>)}</ul></section>
      </div>
      <section className={styles.usage}><header><h3>周期内用车</h3><button className="button ghost" disabled={!result.vehicles.length} onClick={() => setEditing(true)}><ArrowLeftRight size={15}/>换车记录</button></header>
        {result.profit.periods.length?<ol>{result.profit.periods.map((period,i)=><li key={period.dateFrom}><div className={styles.truck}><Truck size={16}/><b>{number(period.vehicleId)}{period.vehicleId?' 号车':''}</b><small>{String(i+1).padStart(2,'0')}</small></div>
          <span>{period.dateFrom} 至 {period.dateTo}</span>{period.shared&&<em>用车日期重叠</em>}{period.fromWork && <em>本周用车按已入账工单暂估</em>}</li>)}</ol>:<p>本周期暂无用车记录</p>}
      </section>
    </> : !error && <p className={styles.state} role="status">{loading?'正在核算…':'暂无核算结果'}</p>}
    {result && editing ? <TimelineEditor data={result} name={name} dateFrom={query.dateFrom} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); refresh(); }}/> : null}
    {result && detail ? <AmountDetails data={result} category={detail} onClose={() => setDetail(null)}/> : null}
  </section>;
}
