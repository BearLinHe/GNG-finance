import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { createAsyncReadCache } from './async-read-cache';
import { withSavReadonly } from './sav-source-db';
import { withTransportClient, isSavTransport, transportTimeZone } from './transport-db';
import { assertUniqueVehicleLinks, vehicleSubjectKey, type OakVehicle } from './oak-vehicles';
import { incomeText } from './oak-income';
import { IncomeInputError } from './oak-income-db';
import { workflowDate } from './oak-workflow';
import type { DriverUse } from './oak-driver-accounting';

const roster = createAsyncReadCache<string[]>({ ttlMs: 300000, maxEntries: 1 });

// Driver codes are suggestions, not a reliable truck assignment.
export function savDriverNames() {
  return roster.read('SAV', () => withSavReadonly(async client => {
    const result = await client.query<{name: string}>(`select distinct trim(d.driver_code) as name
      from drivers d join warehouses w on d.warehouse_id=w.warehouse_id
      where w.warehouse_code='SAV' and d.status='active' and trim(d.driver_code) <> ''
        and trim(d.driver_code) not in ('待定','外卖') and trim(d.driver_code) !~ '^[0-9]+$'`);
    return result.rows.map(row => row.name);
  })).catch(() => []); // Local ledgers and manual entry remain usable without CoreFlow.
}

export async function savTransportRange(client: PoolClient) {
  const { rows } = await client.query<{dateFrom:string; dateTo:string}>(`select start_day::text as "dateFrom", end_day::text as "dateTo" from (
    select period_from start_day,period_to end_day from oak_driver_imports
    union all select date_from,date_to from oak_vehicle_amounts where voided_at is null
  ) periods where start_day<=end_day and end_day-start_day<366 order by end_day desc,start_day limit 1`);
  if (rows[0]) return rows[0];
  const now = new Intl.DateTimeFormat('en-CA', {timeZone:transportTimeZone()}).format(new Date());
  const [year, month, day] = now.split('-').map(Number);
  const startMonth = day < 26 ? month - 2 : month - 1;
  const date = (m:number,d:number) => new Date(Date.UTC(year,m,d)).toISOString().slice(0,10);
  return {dateFrom:date(startMonth,26), dateTo:date(startMonth+1,25)};
}

export async function registerSavVehicle(value: unknown) {
  if (!isSavTransport()) throw new Error('SAV 运输部账套未选择');
  let vehicle: OakVehicle, dateFrom: string | null;
  try {
    const body = value as Record<string,unknown>;
    const vehicleOnly = body?.vehicleOnly === true;
    const driverName = vehicleOnly ? '' : incomeText(body?.driverName, 120, true)!;
    if (!vehicleOnly && /^\d*$/.test(vehicleSubjectKey(driverName))) throw new Error('请填写司机姓名，不能仅填写车号');
    dateFrom = vehicleOnly ? null : workflowDate(body.dateFrom);
    vehicle = { id: 'sav-' + randomUUID(), vehicleNumber: incomeText(body.vehicleNumber,30,true)!.toUpperCase(), driverName, aliases: [], version: 1 };
  } catch (error) { throw new IncomeInputError((error as Error).message); }
  return withTransportClient(async client => {
    for (const lock of [3,19]) await client.query('select pg_advisory_xact_lock(19431,$1)',[lock]);
    const current = await client.query<OakVehicle>('select id,vehicle_number as "vehicleNumber",driver_name as "driverName",aliases,version from oak_vehicles');
    try { assertUniqueVehicleLinks([...current.rows, vehicle]); }
    catch (error) { throw new IncomeInputError((error as Error).message); }
    const driverKey = dateFrom ? vehicleSubjectKey(vehicle.driverName) : null;
    await client.query('insert into oak_vehicles(id,vehicle_number,driver_name) values($1,$2,$3)',[vehicle.id,vehicle.vehicleNumber,vehicle.driverName]);
    if (driverKey && dateFrom) {
      const previous = (await client.query<{uses: DriverUse[]}>('select uses from oak_driver_vehicle_timelines where driver_key=$1',[driverKey])).rows[0]?.uses ?? [];
      if (previous.some(use => !use.dateTo || use.dateTo >= dateFrom)) throw new IncomeInputError('司机已有重叠的用车记录，请先核对换车日期');
      const uses = [...previous,{vehicleId:vehicle.id,dateFrom,dateTo:null}];
      await client.query(`insert into oak_driver_vehicle_timelines(driver_key,version,uses) values ($1,1,$2::jsonb)
        on conflict(driver_key) do update set version=oak_driver_vehicle_timelines.version+1,uses=excluded.uses`,[driverKey,JSON.stringify(uses)]);
    }
    await client.query(`insert into oak_workflow_audit(entity_kind,entity_id,event,details)
      values('vehicle',0,'登记司机车辆',$1::jsonb)`,[JSON.stringify({vehicle,driverKey,dateFrom})]);
    return { driverKey, vehicle };
  },'begin');
}
