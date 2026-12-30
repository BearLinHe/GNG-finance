import type { PoolClient } from 'pg';
import { readIncomeRules, readRatedDriverTasks } from './oak-income-db';
import { readIncomeActivitySources } from './oak-payroll-activity-db';
import type { VehicleRange } from './oak-vehicle-accounting';
import { readActiveVehicleAmounts } from './oak-vehicle-amounts-db';
import type { OakVehicle } from './oak-vehicles';
import type { DriverTask } from './oak-driver-types';
import type { WorkPosting } from './payops-work';
import { readWorkPostings } from './payops-work-db';
import { settlementWeek } from './oak-workflow';

// Confirmed PayOps weeks are immutable. Do not re-rate them or count a later Excel upload twice.
export function mergePostedTasks(excel: DriverTask[], postings: WorkPosting[], range: VehicleRange,
  keyFor: (name:string) => string | null) {
  const covered = new Set<string>();
  const posted: DriverTask[] = [];
  for (const {snapshot, weekStart, confirmedAt} of postings) {
    covered.add(weekStart + ':' + (keyFor(snapshot.name) ?? snapshot.name));
    snapshot.lines.forEach((line, index) => {
      if (line.date < range.dateFrom || line.date > range.dateTo) return;
      const included = line.status === 'included';
      posted.push({
        id:'payops-' + line.id, postedWork:{driverId:snapshot.id, truck:line.truck, weekStart, confirmedAt},
        driverName:snapshot.name, sheetName:snapshot.name, section:'PayOps', fileName:'PayOps 周工单 ' + weekStart,
        sourceRow:index+1, workDate:line.date, reference:line.reference, nature:line.activity, fromLocation:line.from,
        toLocation:line.to, miles:line.miles, notes:line.manualNote ?? null, rawCells:{工单号:line.id, 工作周:weekStart, 入账时间:confirmedAt},
        income:{workLabel:line.activity, status:included?'included':'priced', amount:line.amount, basis:'PayOps 已入账 · ' + line.basis,
          source:included?'included':line.manualNote !== undefined?'manual':'rule', ruleId:null, billingBasis:null, includedTaskId:null, review:null},
      });
    });
  }
  return [...excel.filter(t => !covered.has(settlementWeek(t.workDate).start + ':' + (keyFor(t.driverName) ?? t.driverName))), ...posted];
}

// Both the income list and driver P&L must use the same active workbook set.
export async function readActiveDriverLedger(client: PoolClient, vehicles: OakVehicle[], range: VehicleRange,
  keyFor?: (name:string) => string | null) {
  const { amounts, archived } = await readActiveVehicleAmounts(client, range);
  const excludedImportIds = archived.map(batch => batch.id);
  const rules = await readIncomeRules(client);
  const excel = await readRatedDriverTasks(client, { ...range, excludedImportIds }, vehicles, rules);
  const postings = keyFor ? await readWorkPostings(client, range) : [];
  const tasks = keyFor && postings.length ? mergePostedTasks(excel, postings, range, keyFor) : excel;
  const sources = await readIncomeActivitySources(client, vehicles, excludedImportIds);
  return { tasks, amounts, sources, archived, excludedImportIds, rules, postings };
}

export async function archivedDriverKeys(client: PoolClient, range: VehicleRange, excludedImportIds: number[],
  keyFor: (name: string) => string | null) {
  if (!excludedImportIds.length) return new Set<string>();
  const { rows } = await client.query<{ name: string }>(`
    select distinct driver_name as name from oak_driver_tasks
    where import_id=any($1::bigint[]) and work_date between $2::date and $3::date`,
    [excludedImportIds, range.dateFrom, range.dateTo]);
  return new Set(rows.map(row => keyFor(row.name)).filter((key): key is string => !!key));
}

export async function hasArchivedDriverWork(client: PoolClient, range: VehicleRange, excludedImportIds: number[],
  keyFor: (name: string) => string | null, driverKey: string) {
  return !!driverKey && (await archivedDriverKeys(client, range, excludedImportIds, keyFor)).has(driverKey);
}
