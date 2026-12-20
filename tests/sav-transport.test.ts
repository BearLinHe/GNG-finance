import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driverDirectory, driverProfit } from '../lib/oak-driver-accounting';
import { resolveDriverLocation } from '../lib/oak-driver-locations';
import { summarizeDriverTasks, type DriverTask } from '../lib/oak-driver-types';
import { priceDriverDays } from '../lib/oak-income';
import { readRepairFeed } from '../lib/oak-repair-db';
import type { VehicleAmount } from '../lib/oak-vehicle-amounts';
import { runSavTransport, transportSite, transportTimeZone } from '../lib/transport-db';
import { readWorkspaceNavigation, workspaceNavigationUrl } from '../lib/workspace-navigation';

const driverName = 'David Gao';
const vehicle = { id: 'sav-77', vehicleNumber: '77', driverName, aliases: [], version: 1 };
const range = { dateFrom: '2026-09-07', dateTo: '2026-09-07' };
const task: DriverTask = {
  id: '1', importId: 1, sourceRow: 1, driverName, sheetName: driverName, workDate: range.dateFrom,
  section: '', reference: 'R002', nature: null, fromLocation: '94587', toLocation: '94561', miles: 100, notes: null, rawCells: {}
};

test('SAV keeps its transport module and view when sharing a link or reloading', () => {
  for (const view of ['vehicles','maintenance','labor','insurance','fuel','income','other','activities','rules','jobs','settlements']) {
    const query = '?module=sav-transport&oakView=' + view;
    const page = readWorkspaceNavigation(query);
    assert.equal(workspaceNavigationUrl('https://example.test/', page), '/' + query);
  }
});

test('SAV request scope is isolated across simultaneous reads and never pulls OAK repairs', async () => {
  const sav = runSavTransport(async () => {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(transportSite(), 'SAV');
    assert.equal(transportTimeZone(), 'America/New_York');
    const feed = await readRepairFeed([vehicle]);
    assert.equal(feed.status.manualOnly, true);
    assert.deepEqual(feed.records, []);
  });
  assert.equal(transportSite(), 'OAK');
  await sav;
  assert.equal(transportSite(), 'OAK');
  assert.equal(transportTimeZone(), 'America/Los_Angeles');
});

test('SAV does not inherit OAK driver names, routes or fixed round-trip prices', () => {
  const unassigned = { ...vehicle, driverName: '' };
  assert.deepEqual(driverDirectory([unassigned], ['Alex'], 'SAV').drivers, [{ key: 'alex', name: 'Alex' }]);
  assert.equal(resolveDriverLocation('SFO', 'SAV').precision, 'unresolved');
  assert.equal(resolveDriverLocation('31302', 'SAV').state, 'GA');
  const days = summarizeDriverTasks([task, { ...task, id: '2', sourceRow: 2, fromLocation: '94561', toLocation: '94587' }]);
  assert.equal(priceDriverDays(days, [], [])[0].revenue?.amount, 960);
  assert.equal(priceDriverDays(days, [], [], [], 'SAV')[0].revenue?.pendingCount, 2);
});

test('SAV uses only registered costs, distinguishes missing from zero and flags duplicate wages', async () => {
  const { keyFor } = driverDirectory([vehicle], [], 'SAV');
  const timeline = { driverKey: keyFor(driverName)!, version: 1, uses: [{ ...range, vehicleId: vehicle.id }] };
  const income = { status: 'priced', amount: 500, workLabel: null, basis: '', source: 'manual', ruleId: null,
    billingBasis: null, includedTaskId: null, review: null } as const;
  const repairStatus = (await runSavTransport(() => readRepairFeed([vehicle]))).status;
  const calculate = (amounts: VehicleAmount[]) => driverProfit({ site: 'SAV', range, timeline, timelines: [timeline], vehicles: [vehicle],
    tasks: [{ ...task, income }], amounts, sources: [], keyFor, repairStatus });
  const entry = (category: VehicleAmount['category'], amount: number): VehicleAmount => ({
    ...range, id: category, category, amount, vehicleId: vehicle.id, note: '', version: 1, requestKey: category,
    payeeType: category === 'labor' ? 'driver' : null, updatedAt: '', sourceReviewId: null
  });
  const amounts = [entry('labor', 200), entry('fuel', 80), entry('insurance', 10), entry('other', 12)];
  assert.equal(calculate(amounts).net, null);
  amounts.push(entry('maintenance', 0));
  assert.equal(calculate(amounts).net, 198);
  const duplicate = calculate([...amounts, { ...entry('labor', 200), id: 'second' }]);
  assert.equal(duplicate.net, null);
  assert.equal(duplicate.labor.subtotal, 200);
  assert.match(duplicate.labor.pending.join(), /重叠/);
});
