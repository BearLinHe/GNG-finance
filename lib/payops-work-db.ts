import type { PoolClient } from 'pg';
import { incomeId, IncomeInputError, readIncomeRules } from './oak-income-db';
import { incomeAmount, incomeText } from './oak-income';
import { settlementWeek, workflowDate } from './oak-workflow';
import { driverDirectory } from './oak-driver-accounting';
import type { VehicleRange } from './oak-vehicle-accounting';
import type { OakVehicle } from './oak-vehicles';
import { PayopsError } from './payops-access';
import { queryPayopsDrivers, withPayopsRead } from './payops-db';
import { postingExemption, weeklyDriverWork, withPostedWork, type WorkFreight, type WorkLeg, type WorkPosting, type WorkPrice, type WorkReport } from './payops-work';
import { workPostingStatus } from './payops';
import { transportSite, withTransportClient } from './transport-db';
import { truck } from './warehouse-freight-plan';

async function freightReferences(client: PoolClient, site: 'OAK' | 'SAV', range: VehicleRange, legs: WorkLeg[]) {
  const refs = legs.filter(l=>l.operation === 'DEL' && !l.repeatedDelivery).map(l=>l.reference.trim()).filter(v=>/^\d+$/.test(v));
  if (!refs.length) return [];
  const periods = site === 'SAV' ? `
    select start_day, end_day, ledger->'freight'->$3::text->'byOrder' as allocations
    from public.sav_warehouse_periods where confirmed and start_day <= $2 and end_day >= $1` : `
    select period_start as start_day, period_end as end_day, by_order as allocations
    from public.warehouse_freight_actuals where account_code=$3 and period_start <= $2 and period_end >= $1`;
  // Reassemble a single posted freight row from its per-container cent allocations.
  // Multi-stop allocations are spread across several references and cannot be used here.
  const result = await client.query<WorkFreight>(`
    with periods as (${periods})
    select p.start_day::text as "dateFrom", p.end_day::text as "dateTo", l->>'ref' as reference,
      l->>'point' as point, (l->>'row')::int as row, sum((l->>'cents')::bigint)::float8 as cents
    from periods p cross join lateral jsonb_each(p.allocations) a
      cross join lateral jsonb_array_elements(a.value) l
    where l->>'ref'=any($4::text[])
    group by 1,2,3,4,5
    having bool_and(coalesce(l->>'basis','') like '排车板数 %') and (l->>'row')::int > 0`,
    [range.dateFrom,range.dateTo,truck,refs]);
  return result.rows;
}

// Saturday through Friday, based on actual work even if payroll was moved to another week.
async function workPeriods(client: PoolClient, departmentId: string) {
  const {rows} = await client.query<VehicleRange>(`
      select week_start::text as "dateFrom", (week_start + 6)::text as "dateTo" from (
        select distinct t.trip_date - ((extract(dow from t.trip_date)::int+1)%7) as week_start
        from pay.trips t join ops.drivers d on d.id=t.driver_id
        where d.department_id=$1
      ) weeks order by week_start desc`, [departmentId]);
  return rows;
}

async function workLegs(client: PoolClient, departmentId: string, period: VehicleRange) {
  const {rows} = await client.query<WorkLeg>(`
      with repeated as (
        select trim(r.load_no) as ref from pay.trips r join ops.drivers rd on rd.id=r.driver_id
        where rd.department_id=$1 and r.operation='DEL' and trim(r.load_no) ~ '^[0-9]+$'
        group by trim(r.load_no) having count(*)>1
      )
      select t.id::text, t.driver_id::text as "driverId", d.full_name as name,
        t.trip_date::text as date, t.truck_snapshot->>'truck_code' as truck,
        t.operation, op.label, t.load_no as reference, f.code as "from", dest.code as "to",
        repeated.ref is not null as "repeatedDelivery",
        t.miles::float8 as miles, t.settle_date is not null and t.settle_date <> $2::date as deferred
      from pay.trips t join ops.drivers d on d.id=t.driver_id
      left join ops.locations f on f.id=t.from_location_id
      left join ops.locations dest on dest.id=t.to_location_id
      left join ops.operation_types op on op.code=t.operation
      left join repeated on repeated.ref=trim(t.load_no)
      where d.department_id=$1 and t.trip_date between $2::date and $3::date
      order by d.full_name, t.driver_id, t.trip_date, t.sort_order nulls last, t.id`,
      [departmentId, period.dateFrom, period.dateTo]);
  return rows;
}

export async function readDriverWorkScope(requested?: VehicleRange) {
  const site = transportSite();
  try {
    return await withPayopsRead(site, null, async (client, dept) => {
      const roster = await queryPayopsDrivers(client, dept);
      const periods = await workPeriods(client, dept.id);
      const period = requested ? periods.find(p => p.dateFrom === requested.dateFrom && p.dateTo === requested.dateTo) : periods[0];
      const legs = period ? await workLegs(client, dept.id, period) : [];
      return { roster, periods, legs };
    });
  } catch (error) {
    if (error instanceof PayopsError) throw error;
    throw new PayopsError(`${site} 的 PayOps 司机或工作周读取失败，请重试`, 503);
  }
}

export async function readWorkPrices(client: PoolClient, legs: WorkLeg[]) {
  if (!legs.length || !(await client.query("select to_regclass('oak_payops_work_prices') is not null as present")).rows[0]?.present) return [];
  return (await client.query<WorkPrice>(`select trip_id::text as id, source_key as "sourceKey", amount::float8, note, version
    from oak_payops_work_prices where trip_id=any($1::bigint[])`, [legs.map(l => l.id)])).rows;
}

export async function readWorkPostings(client: PoolClient, range: VehicleRange) {
  if (!(await client.query("select to_regclass('oak_payops_work_postings') is not null as present")).rows[0]?.present) return [];
  const {rows} = await client.query<WorkPosting>(`select week_start::text as "weekStart", snapshot, confirmed_at::text as "confirmedAt"
    from oak_payops_work_postings where week_start between $1::date - 6 and $2::date order by week_start, driver_id`,
    [range.dateFrom, range.dateTo]);
  // Keep original snapshots for audit, but never recognize a payroll copy as driver revenue.
  const site = transportSite();
  return rows.filter(p => !postingExemption(site, p.snapshot.name));
}

async function workContext(client: PoolClient, legs: WorkLeg[]) {
  const rules = await readIncomeRules(client);
  const prices = await readWorkPrices(client, legs);
  const fleet = (await client.query<OakVehicle>(`
    select id, vehicle_number as "vehicleNumber", driver_name as "driverName", aliases, version from oak_vehicles`)).rows;
  return {rules, prices, fleet};
}

export async function readPayopsWork(start: string | null): Promise<WorkReport> {
  const site = transportSite();
  const {periods, period, legs} = await withPayopsRead(site, start, async (client, dept) => {
    const periods = await workPeriods(client, dept.id);
    const period = start ? periods.find(p => p.dateFrom === start) : periods[0];
    if (!period && start) throw new PayopsError('该部门没有所选工作周的工单', 404);
    if (!period) return {periods, period:null, legs:[]};
    const legs = await workLegs(client, dept.id, period);
    return {periods, period, legs};
  });
  if (!period) return { periods, period, drivers:[], hasStandards:false };
  const {rules, fleet, prices, postings, freight} = await withTransportClient(async client => ({
    ...await workContext(client, legs),
    freight: await freightReferences(client,site,period,legs),
    postings: await readWorkPostings(client,period),
  }), 'begin isolation level repeatable read read only', {initOak:false});
  const hasStandards = rules.some(r => r.active && (!r.validFrom || r.validFrom <= period.dateTo)
    && (!r.validTo || r.validTo >= period.dateFrom));
  const drivers = withPostedWork(weeklyDriverWork(legs, site, rules, fleet, freight, prices), postings);
  return {periods, period, drivers, hasStandards};
}

function parseChange(value: unknown, confirm: boolean) {
  try {
    if (!value || typeof value !== 'object') throw new Error('工单信息无效');
    const body = value as Record<string, unknown>;
    const dateFrom = workflowDate(body.week);
    const week = settlementWeek(dateFrom);
    if (week.start !== dateFrom) throw new Error('工作周需从周六开始');
    if (typeof body.pricingKey !== 'string' || !/^[a-f0-9]{64}$/.test(body.pricingKey)) throw new Error('请刷新工单后重试');
    const edit = confirm ? null : { id:incomeId(body.id), amount:body.amount === null ? null : incomeAmount(body.amount),
      note:body.amount === null ? '' : incomeText(body.note, 1000) || '' };
    return { period:{dateFrom, dateTo:week.end}, driverId:incomeId(body.driverId), pricingKey:body.pricingKey, edit };
  } catch (e) { throw new IncomeInputError(e instanceof Error ? e.message : '工单信息无效'); }
}

export async function changeWorkIncome(value: unknown, confirm: boolean) {
  const {period, driverId, pricingKey, edit} = parseChange(value, confirm);
  const site = transportSite();
  const week = await withPayopsRead(site, period.dateFrom, (client, dept) => workLegs(client, dept.id, period));
  const legs = week.filter(l => l.driverId === driverId);
  if (!legs.length) throw new IncomeInputError('该司机本周没有工单，请刷新');
  const exempt = postingExemption(site, legs[0].name);
  if (exempt) throw new IncomeInputError(exempt + '，无需单独计价或入账');

  return withTransportClient(async client => {
    // Serialize edits, posting and rate changes in Finance, never in PayOps.
    await client.query('select pg_advisory_xact_lock(19431, 1)');
    if (!edit) await client.query('select pg_advisory_xact_lock(19431, 2)');
    const ids = legs.map(l => l.id);
    const posted = await client.query(`select 1 from oak_payops_work_postings
      where (week_start=$1 and driver_id=$2) or trip_ids && $3::bigint[] limit 1`, [period.dateFrom,driverId,ids]);
    if (posted.rowCount) throw new PayopsError('本周或其中的路段已入账，请刷新', 409);
    const {rules, prices, fleet} = await workContext(client, legs);
    const [driver] = weeklyDriverWork(week, site, rules, fleet, [], prices, {onlyDriverId:driverId});
    if (driver.pricingKey !== pricingKey) throw new PayopsError('工单或计价已变更，请刷新后重新核对', 409);
    if (edit) {
      const line = driver.lines.find(l => l.id === edit.id);
      if (!line || line.status === 'included') throw new IncomeInputError('该路段不存在或已含在整趟收入内');
      if (edit.amount === null && line.manualNote === undefined) throw new IncomeInputError('该路段没有手动计价');
      await client.query(`insert into oak_payops_work_prices(trip_id, source_key, amount, note, version)
        values($1,$2,$3,$4,1) on conflict(trip_id) do update set source_key=excluded.source_key,
        amount=excluded.amount, note=excluded.note, version=oak_payops_work_prices.version+1, updated_at=now()`,
        [edit.id, line.sourceKey, edit.amount, edit.note]);
    } else {
      if (workPostingStatus(driver) !== 'priced') throw new IncomeInputError('请先完成该司机本周全部路段的计价');
      const {keyFor} = driverDirectory(fleet, [], site);
      const key = keyFor(driver.name);
      const excel = await client.query<{name:string}>(`select distinct t.driver_name as name from oak_driver_tasks t
        join oak_driver_imports i on i.id=t.import_id where i.income_archived_at is null
        and t.work_date between $1 and $2`, [period.dateFrom, period.dateTo]);
      if (excel.rows.some(r => r.name === driver.name || (key && keyFor(r.name) === key))) {
        throw new IncomeInputError('该司机本周已有 Excel 作业，请先核对，避免重复入账');
      }
      await client.query(`insert into oak_payops_work_postings(week_start,driver_id,trip_ids,snapshot)
        values($1,$2,$3::bigint[],$4::jsonb)`, [period.dateFrom,driverId,ids,JSON.stringify(driver)]);
    }
    await client.query(`insert into oak_workflow_audit(entity_kind,entity_id,event,details)
      values('payops_work',$1,$2,$3::jsonb)`, [driverId, !edit ? 'confirm' : edit.amount === null ? 'restore' : 'price',
      JSON.stringify({period,pricingKey,edit,income:driver.income})]);
    return {success:true};
  }, 'begin');
}
