import type { PoolClient } from 'pg';
import { readIncomeRules, readRatedDriverTasks } from './oak-income-db';
import { readIncomeActivitySources } from './oak-payroll-activity-db';
import type { VehicleRange } from './oak-vehicle-accounting';
import { readVehicleAmounts } from './oak-vehicle-amounts-db';
import { isArchivedIncomeWage, type ArchivedIncomeWorkbook } from './oak-vehicle-income';
import type { OakVehicle } from './oak-vehicles';

// Both the income list and driver P&L must use the same active workbook set.
export async function readActiveDriverLedger(client: PoolClient, vehicles: OakVehicle[], range: VehicleRange) {
  const { rows: archived } = await client.query<ArchivedIncomeWorkbook>(`
    select id::int, file_hash as "fileHash", file_name as "fileName",
      period_from::text as "dateFrom", period_to::text as "dateTo"
    from oak_driver_imports where income_archived_at is not null`);
  const excludedImportIds = archived.map(batch => batch.id);
  const rules = await readIncomeRules(client);
  const tasks = await readRatedDriverTasks(client, { ...range, excludedImportIds }, vehicles, rules);
  const amounts = (await readVehicleAmounts(client, range)).filter(record => !isArchivedIncomeWage(record, archived));
  const sources = await readIncomeActivitySources(client, vehicles, excludedImportIds);
  return { tasks, amounts, sources, archived, excludedImportIds, rules };
}

export async function hasArchivedDriverWork(client: PoolClient, range: VehicleRange, excludedImportIds: number[],
  keyFor: (name: string) => string | null, driverKey: string) {
  if (!excludedImportIds.length || !driverKey) return false;
  const { rows } = await client.query<{ name: string }>(`
    select distinct driver_name as name from oak_driver_tasks
    where import_id=any($1::bigint[]) and work_date between $2::date and $3::date`,
    [excludedImportIds, range.dateFrom, range.dateTo]);
  return rows.some(row => keyFor(row.name) === driverKey);
}
