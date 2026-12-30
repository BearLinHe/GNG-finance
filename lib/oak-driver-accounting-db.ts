import type { PoolClient } from 'pg';
import { effectiveDriverTimelines, payopsDriverDirectory, driverProfit, DriverHandoffRequired, planDriverHandoffs, postedWeekUses, validateDriverUses, type DriverTimeline, type DriverAccountingResponse } from './oak-driver-accounting';
import { readRepairFeed } from './oak-repair-db';
import { readFuelMileage } from './oak-fuel-db';
import { IncomeInputError } from './oak-income-db';
import { archivedDriverKeys, readActiveDriverLedger } from './active-driver-ledger';
import { allDriversKey, fleetRow, summarizeFleet, type FleetResponse } from './oak-driver-fleet';
import type { ProfitSettlement } from './oak-period-profit';
import { vehicleRange, type VehicleRange } from './oak-vehicle-accounting';
import type { OakVehicle } from './oak-vehicles';
import { isSavTransport, transportSite, transportTimeZone, withTransportClient } from './transport-db';
import { workWeekWages, type PayopsStatement } from './payops';
import { readConfirmedPayroll, readPayopsDrivers } from './payops-db';
import { readDriverWorkScope, readWorkPrices } from './payops-work-db';
import { postingExemption, weeklyDriverWork, withPostedWork } from './payops-work';

const getVehicles = async (client: PoolClient) => (await client.query<OakVehicle>(`select id,vehicle_number as "vehicleNumber",driver_name as "driverName",aliases,version from oak_vehicles order by id`)).rows;
export async function getTimelines(client: PoolClient, vehicles: OakVehicle[]): Promise<DriverTimeline[]> {
  const exists = (await client.query<{ present: boolean }>(`select to_regclass('oak_driver_vehicle_timelines') is not null as present`)).rows[0].present;
  const timelines = exists ? (await client.query<DriverTimeline>(`select driver_key as "driverKey",version,uses from oak_driver_vehicle_timelines`)).rows : [];
  return isSavTransport() ? timelines : effectiveDriverTimelines(timelines, vehicles);
}

type PayrollPreview = { sheet: PayopsStatement; week: PayopsStatement[] };
export function readDriverAccounting(params: URLSearchParams, preview?: PayrollPreview): Promise<DriverAccountingResponse>;
export function readDriverAccounting(params: URLSearchParams, preview: undefined, request: Request): Promise<DriverAccountingResponse | FleetResponse>;
export async function readDriverAccounting(params: URLSearchParams, preview?: PayrollPreview, request?: Request): Promise<DriverAccountingResponse | FleetResponse> {
  let requestedRange: VehicleRange | undefined;
  if (params.has('dateFrom') || params.has('dateTo')) {
    try { requestedRange = vehicleRange(Object.fromEntries(params)); }
    catch (error) { throw new IncomeInputError((error as Error).message); }
  }
  // A protected payroll preview belongs to its historical week, including former drivers.
  const { roster, periods, legs } = preview ? { roster: preview.week, periods: [], legs: [] } : await readDriverWorkScope(requestedRange);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: transportTimeZone() }).format(new Date());
  const range = requestedRange ?? periods[0] ?? { dateFrom: today, dateTo: today };
  const exactWeek = periods.some(p => p.dateFrom === range.dateFrom && p.dateTo === range.dateTo);
  const payroll = request && exactWeek ? await readConfirmedPayroll(transportSite(), request, range) : [];
  const wages = workWeekWages(range, payroll);
  const all = !!request && params.get('driverKey') === allDriversKey;
  return withTransportClient(async client => {
    const vehicles = await getVehicles(client);
    const site = transportSite();
    const byId = new Map(roster.map(driver => [driver.driverId, driver]));
    const workLegs = legs.filter(l => !postingExemption(site, l.name));
    const working = new Set(workLegs.map(l => l.driverId));
    const { keyFor, drivers, driverIds, defaultKey } = payopsDriverDirectory(vehicles, roster, site, working);
    const driverKey = preview ? keyFor(preview.sheet.name) : params.get('driverKey') || defaultKey;
    if (driverKey === null || (preview && preview.week.filter(row => keyFor(row.name) === driverKey).length !== 1)) {
      throw new IncomeInputError('PayOps 司机姓名无法唯一匹配，不能试算');
    }
    if (!all && driverKey && !drivers.some(driver => driver.key === driverKey)) throw new IncomeInputError('未找到该司机');
    const timelines = await getTimelines(client, vehicles);
    const timelineFor = (key: string) => timelines.find(item => item.driverKey === key) ?? { driverKey: key, version: 0, uses: [] };
    const repairPromise = readRepairFeed(vehicles);
    const { tasks, amounts, sources, excludedImportIds, rules, postings } = await readActiveDriverLedger(client, vehicles, range, keyFor);
    const archived = await archivedDriverKeys(client, range, excludedImportIds, keyFor);
    const settlements = (await client.query<ProfitSettlement>(`select s.id::text,s.subject,s.week_start::text as "weekStart",s.week_end::text as "weekEnd",
      s.payee_type as "payeeType",s.base_amount::float8 as "baseAmount",s.adjustments,s.status,'[]'::jsonb as "taskIds"
      from oak_weekly_settlements s where s.status='confirmed' and s.week_start<=$2::date and s.week_end>=$1::date`, [range.dateFrom, range.dateTo])).rows;
    const inferred = postedWeekUses(range, vehicles, timelines, driverIds, postings, workLegs);
    const uses = inferred.has(driverKey) ? [inferred.get(driverKey)!] : timelineFor(driverKey).uses;
    const fuel = amounts.filter(item => item.category === 'fuel' && (all || uses.some(use => use.vehicleId === item.vehicleId && (!use.dateFrom || use.dateFrom <= item.dateTo) && (!use.dateTo || use.dateTo >= item.dateFrom))));
    const vehicleMileage = await readFuelMileage(vehicles, fuel);
    const repair = await repairPromise;
    const invoices = repair.records.filter(r => r.dateFrom <= range.dateTo && r.dateTo >= range.dateFrom);
    const shared = { site, range, timelines, vehicles, tasks, amounts: [...amounts, ...invoices], repairStatus: repair.status, sources, keyFor, settlements, vehicleMileage };
    const calculate = (key: string) => {
      const postedDriverId = driverIds.get(key);
      const timeline = timelineFor(key);
      const payops = preview?.sheet ?? wages.get(postedDriverId ?? '') ?? undefined;
      const rosterType = byId.get(postedDriverId ?? '')?.payeeType;
      const archivedWork = archived.has(key);
      const activeWork = tasks.some(task => task.postedWork ? task.postedWork.driverId === postedDriverId : keyFor(task.driverName) === key);
      const profit = driverProfit({ ...shared, payops, rosterType, postedDriverId, archivedWork, timeline, weekUse: inferred.get(key) });
      return { timeline, postedDriverId, archivedWork, activeWork, profit };
    };
    if (all) {
      // Reuse one ledger snapshot. Live work prices are previews, not fleet revenue.
      const numbers = new Map(vehicles.map(v => [v.id, v.vehicleNumber]));
      const exempt = new Set(roster.filter(d => postingExemption(site, d.name)).map(d => d.driverId));
      const rows = drivers.filter(d => !exempt.has(driverIds.get(d.key)!)).map(driver => {
        const { profit, activeWork, archivedWork, postedDriverId } = calculate(driver.key);
        const trucks = new Set(profit.periods.flatMap(p => p.vehicleId ? numbers.get(p.vehicleId) ?? [] : []));
        return fleetRow(driver, profit, [...trucks], activeWork || archivedWork || working.has(postedDriverId!));
      });
      return { range, periods, drivers, fleet: summarizeFleet(rows) };
    }
    const { timeline, postedDriverId, activeWork, archivedWork, profit } = calculate(driverKey);
    const weekLegs = legs.filter(leg => leg.driverId === postedDriverId);
    const live = weekLegs.length
      ? weeklyDriverWork(legs, site, rules, vehicles, [], await readWorkPrices(client, weekLegs), {onlyDriverId:postedDriverId})
      : [];
    const weekWork = exactWeek ? withPostedWork(live, postings.filter(p => p.snapshot.id === postedDriverId))[0] ?? null : null;
    return { range, periods, drivers, activeWork, archivedWork, weekWork, vehicles: vehicles.filter(vehicle => vehicle.vehicleNumber).map(({ id, vehicleNumber }) => ({ id, vehicleNumber })), timeline, profit };
  }, 'begin isolation level repeatable read read only', { initOak: false });
}

export async function saveDriverTimeline(value: unknown) {
  if (!value || typeof value !== 'object') throw new IncomeInputError('换车记录无效');
  const { driverKey, version, uses, handoffs } = value as Record<string, unknown>;
  if (typeof driverKey !== 'string' || !Number.isSafeInteger(version) || Number(version) < 0) throw new IncomeInputError('换车记录版本无效');
  const roster = await readPayopsDrivers(transportSite());
  return withTransportClient(async client => {
    await client.query('select pg_advisory_xact_lock(19431, 19)');
    const vehicles = await getVehicles(client);
    const { drivers } = payopsDriverDirectory(vehicles, roster, transportSite());
    if (!drivers.some(driver => driver.key === driverKey)) throw new IncomeInputError('未找到该司机');
    let valid;
    try { valid = validateDriverUses(uses, vehicles); }
    catch (error) { throw new IncomeInputError((error as Error).message); }
    const timelines = await getTimelines(client, vehicles);
    if ((timelines.find(item => item.driverKey === driverKey)?.version ?? 0) !== version) throw new IncomeInputError('换车记录已修改，请关闭后重新加载');
    const next = { driverKey, version: Number(version) + 1, uses: valid };
    let changes;
    try { changes = planDriverHandoffs(next, timelines, drivers, handoffs); }
    catch (error) {
      if (error instanceof DriverHandoffRequired) throw error;
      throw new IncomeInputError((error as Error).message);
    }
    // This table is deliberately independent of the vehicle and accounting ledgers.
    await client.query(`create table if not exists oak_driver_vehicle_timelines (
      driver_key text primary key, version integer not null, uses jsonb not null
    )`);
    for (const row of [...changes.map(c => c.after), next]) {
      await client.query(`insert into oak_driver_vehicle_timelines(driver_key,version,uses) values($1,$2,$3::jsonb)
        on conflict(driver_key) do update set version=excluded.version,uses=excluded.uses`, [row.driverKey, row.version, JSON.stringify(row.uses)]);
    }
    if (changes.length) {
      await client.query(`insert into oak_workflow_audit(entity_kind,entity_id,event,details)
        values('driver_timeline',0,'车辆交接',$1::jsonb)`, [JSON.stringify({changes, previous:timelines.find(t=>t.driverKey===driverKey), next})]);
    }
    return next;
  }, 'begin', { initOak: false });
}
