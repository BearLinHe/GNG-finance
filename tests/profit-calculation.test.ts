import assert from "node:assert/strict";
import test from "node:test";
import { calculateContainerExpenses, calculatePeriodLedgerExpenses, getMonthlyExpenseAllocationScope } from "../lib/profit-calculation";
import type { ExpenseStandard } from "../lib/system-db";

type ProfitFacts = Parameters<typeof calculateContainerExpenses>[0];

test("direct freight replaces all three pooled costs without changing the common-cost pool", () => {
  const start="2026-09-26",end="2026-10-25";
  const common=standard({id:4,category:"warehouse",is_period_ledger:true,account_code:"107.3.3",period_start:start,period_end:end,operation_mode:"unload"});
  const direct=["107.2.1.1","107.2.1.2","107.2.2.1"].map((account_code,i)=>({
    ...common,id:i+1,account_code,freight_revision:"a",freight_total_cents:10000,freight_pending:[{ref:"pending",cents:4400}]
  }));
  const f=facts({unloadDate:start,periodAllocations:{[`unload:${start}:${end}`]:{position:1,containerCount:2}}});
  const list=[common,...direct];
  const line={ref:"预约 123",container:"TEST1",basis:"按排车板数 1/2",cents:1650};
  const result=calculatePeriodLedgerExpenses({...f,freight:{1:[{...line,ref:"提柜"},{...line,ref:"还柜"}],2:[line]}},list);
  assert.equal(result.totalExpense,99.5);
  assert.equal(result.hasAllocatedCosts,true);
  assert.equal(result.expenseLines.length,4);
  assert.deepEqual(result.expenseLines.map(l=>l.accountCode).sort(),["107.2.1.1","107.2.1.1","107.2.1.2","107.3.3"]);
  assert.equal(calculatePeriodLedgerExpenses(f,list).totalExpense,50);
  for(const s of [{...direct[0],freight_revision:null},{...direct[0],amount:101}]){
    const r=calculatePeriodLedgerExpenses(f,[common,s]);assert.equal(r.totalExpense,50);assert.equal(r.hasAllocatedCosts,false);
  }
  const cross=calculatePeriodLedgerExpenses({...f,unloadDate:"2026-09-21",freight:{3:[line]}},list);
  assert.equal(cross.totalExpense,16.5);assert.equal(cross.hasAllocatedCosts,false);
});

const periodKey = "pickup:2026-08-26:2026-09-25";

test("OAK pools net rent by unload period, conserves cents and does not charge direct or SAV orders",()=>{
  for(const [gotionStorageIncome,n,expected] of [[20586,264,8510166],[21256.80,373,8443086],[110000,3,-431234]]){
    const rent=standard({is_period_ledger:true,category:"warehouse",account_code:"107.3.3",amount:151087.66,
      operation_mode:"unload",rentOffsets:{rentIncome:45400,gotionStorageIncome}});
    const amounts=Array.from({length:n},(_,i)=>calculatePeriodLedgerExpenses(facts({unloadDate:"2026-09-01",
      periodAllocations:{"unload:2026-08-26:2026-09-25":{containerCount:n,position:i+1}}}),[rent]).totalExpense);
    assert.equal(amounts.reduce((s,a)=>s+Math.round(a*100),0),expected);
    assert.equal(calculatePeriodLedgerExpenses(facts({operationMode:"direct_delivery",unloadDate:"2026-09-01"}),[rent]).expenseLines.length,0);
    const f=facts({unloadDate:"2026-09-01",periodAllocations:{"unload:2026-08-26:2026-09-25":{containerCount:1,position:1}}});
    assert.equal(calculatePeriodLedgerExpenses(f,[{...rent,account_code:"108.3.3"}]).totalExpense,151087.66);
  }
});

test("dray already in a direct tariff is not added twice; other order freight stays unchanged",()=>{
  const dray=standard({is_period_ledger:true,category:"warehouse",account_code:"107.2.1.1",freight_revision:"v1",freight_total_cents:10000});
  const other={...dray,id:2,account_code:"107.2.1.2"};
  const line={ref:"test",container:"TEST",basis:"actual",cents:10000};
  const f=facts({operationMode:"direct_delivery",freight:{1:[line],2:[line]}});
  assert.equal(calculatePeriodLedgerExpenses(f,[dray,other]).totalExpense,200);
  assert.equal(calculatePeriodLedgerExpenses({...f,directQuoteIncludesDray:true},[dray,other]).totalExpense,100);
  assert.equal(calculatePeriodLedgerExpenses({...f,directQuoteIncludesDray:true,operationMode:"unload"},[dray,other]).totalExpense,200);
});

test("new warehouse ledger replaces all legacy estimates and conserves cents across the full unload period", () => {
  const cost = standard({is_period_ledger:true,account_code:"107.2.4",category:"warehouse",operation_mode:"unload",amount:100});
  const legacy = standard({amount:135000});
  const order = facts({unloadDate:"2026-08-26"});
  const key = "unload:2026-08-26:2026-09-25";
  assert.deepEqual([1,2,3].map(position => calculatePeriodLedgerExpenses({...order,
    periodAllocations:{[key]:{containerCount:3,position}}}, [legacy,cost]).totalExpense), [33.34,33.33,33.33]);
  assert.equal(calculatePeriodLedgerExpenses(order,[legacy]).hasAllocatedCosts,false);
  assert.equal(calculatePeriodLedgerExpenses({...order,unloadDate:"2026-09-26"},[cost]).hasAllocatedCosts,false);
  assert.equal(calculatePeriodLedgerExpenses({...order,periodAllocations:{}},[cost]).hasAllocatedCosts,false);
  assert.equal(calculatePeriodLedgerExpenses({...order,periodAllocations:{[key]:{containerCount:1,position:1}}},[{...cost,amount:0}]).hasAllocatedCosts,true);
  assert.equal(getMonthlyExpenseAllocationScope(standard({is_period_ledger:true,category:"domestic"})),"unload");
});

test("October period costs follow unload dates inclusively and exclude direct orders, even with rejection receipts", () => {
  const start = "2026-09-26", end = "2026-10-25", key = `unload:${start}:${end}`;
  for (const category of ["warehouse", "transport", "domestic"] as const) {
    const cost = standard({ is_period_ledger:true, category, operation_mode:"unload", period_start:start, period_end:end });
    const calculate = (unloadDate: string, overrides: Partial<ProfitFacts> = {}) => calculatePeriodLedgerExpenses(facts({
      unloadDate, pickupDate:"2026-10-26", periodAllocations:{[key]:{position:1,containerCount:2}}, ...overrides
    }), [cost]);
    for (const day of [start,end]) assert.equal(calculate(day).totalExpense,50);
    for (const day of ["2026-09-25","2026-10-26"]) assert.equal(calculate(day,{pickupDate:start}).hasAllocatedCosts,false);
    for (const directRejectionUnload of [true,false]) {
      assert.equal(calculate(start,{operationMode:"direct_delivery",directRejectionUnload}).expenseLines.length,0);
    }
  }
});

test("multiple accounts conserve each balance without concentrating rounding cents on the first unload", () => {
  const key = "unload:2026-09-26:2026-10-25";
  const costs = [1,2,3,4].map(id => standard({id,amount:10,is_period_ledger:true,category:"warehouse",
    operation_mode:"unload",period_start:"2026-09-26",period_end:"2026-10-25"}));
  const results = [1,2,3].map(position => calculatePeriodLedgerExpenses(facts({unloadDate:"2026-10-01",
    periodAllocations:{[key]:{containerCount:3,position}}}),costs));
  assert.deepEqual(results.map(r => r.totalExpense),[13.34,13.33,13.33]);
  costs.forEach((_,i) => assert.equal(results.reduce((c,r) => c+Math.round(r.expenseLines[i].amount*100),0),1000));
});

function standard(overrides: Partial<ExpenseStandard> = {}): ExpenseStandard {
  return {
    id: 1,
    category: "transport",
    standard_kind: "monthly",
    standard_name: "Chassis rent",
    amount: 100,
    unit: "month",
    billing_month: "2026-08-01",
    period_start: "2026-08-26",
    period_end: "2026-09-25",
    vendor_name: null,
    application_rule: "monthly_prorated",
    operation_mode: "direct_delivery",
    description: null,
    is_active: true,
    created_at: "2026-10-15",
    updated_at: "2026-10-15",
    ...overrides
  };
}

function facts(overrides: Partial<ProfitFacts> = {}): ProfitFacts {
  return {
    sourceOrderId: 1,
    operationMode: "unload",
    directRejectionUnload: false,
    pickupDate: "2026-09-01",
    unloadDate: "2026-10-01",
    pickupOut: false,
    returnEmpty: false,
    warehouseAllocations: [],
    methodAllocations: [],
    rejectionTrips: [],
    deliveryTrips: [],
    monthlyAllocationContainerCount: 1,
    monthlyAllocationPosition: 1,
    unloadMonthlyAllocationContainerCount: 1,
    unloadMonthlyAllocationPosition: 1,
    directMonthlyAllocationContainerCount: 1,
    directMonthlyAllocationPosition: 1,
    pickupMonthlyAllocationContainerCount: 3,
    pickupMonthlyAllocationPosition: 1,
    periodAllocations: { [periodKey]: { containerCount: 3, position: 1 } },
    ...overrides
  };
}

test("existing transport expenses share one pickup pool across both operation modes", () => {
  assert.equal(getMonthlyExpenseAllocationScope(standard()), "pickup");
  assert.equal(getMonthlyExpenseAllocationScope(standard({ operation_mode: null })), "pickup");

  const containers = [
    facts({ sourceOrderId: 1, operationMode: "unload" }),
    facts({ sourceOrderId: 2, operationMode: "direct_delivery" }),
    facts({ sourceOrderId: 3, operationMode: "direct_delivery", directRejectionUnload: true })
  ];
  const results = containers.map((container, index) => calculateContainerExpenses({
    ...container,
    periodAllocations: { [periodKey]: { containerCount: 3, position: index + 1 } }
  }, [], [], [standard()]));

  assert.deepEqual(results.map((result) => result.totalExpense), [33.34, 33.33, 33.33]);
  assert.equal(results.reduce((sum, result) => sum + Math.round(result.totalExpense * 100), 0), 10000);
  assert.ok(results.every((result) => result.expenseLines.length === 1));
});

test("transport allocation includes both endpoints and uses pickup rather than unload date", () => {
  for (const pickupDate of ["2026-08-26", "2026-09-25", "2026-09-25 23:59:59+00"]) {
    const result = calculateContainerExpenses(facts({ pickupDate }), [], [], [standard()]);
    assert.equal(result.totalExpense, 33.34);
  }
  for (const pickupDate of ["2026-08-25", "2026-09-26", null]) {
    const result = calculateContainerExpenses(facts({ pickupDate, unloadDate: "2026-09-01" }), [], [], [standard()]);
    assert.equal(result.totalExpense, 0);
  }
});

test("operations outside unload and direct delivery do not share transport expenses", () => {
  const result = calculateContainerExpenses(facts({ operationMode: "loose_cargo" }), [], [], [standard()]);
  assert.equal(result.totalExpense, 0);
});

test("natural-month transport expenses also use the combined pickup count", () => {
  const monthly = standard({ period_start: null, period_end: null, billing_month: "2026-09-01" });
  for (const operationMode of ["unload", "direct_delivery"]) {
    assert.equal(calculateContainerExpenses(facts({ operationMode }), [], [], [monthly]).totalExpense, 33.34);
  }
});

test("warehouse expenses still follow unload dates and include rejection conversions", () => {
  const warehouse = standard({ category: "warehouse", operation_mode: "unload", amount: 200 });
  const warehouseFacts = facts({
    pickupDate: "2026-10-01",
    unloadDate: "2026-09-01",
    periodAllocations: { "unload:2026-08-26:2026-09-25": { containerCount: 2, position: 1 } }
  });
  assert.equal(calculateContainerExpenses(warehouseFacts, [], [], [warehouse]).totalExpense, 100);
  assert.equal(calculateContainerExpenses({ ...warehouseFacts, operationMode: "direct_delivery" }, [], [], [warehouse]).totalExpense, 0);
  assert.equal(calculateContainerExpenses({
    ...warehouseFacts,
    operationMode: "direct_delivery",
    directRejectionUnload: true
  }, [], [], [warehouse]).totalExpense, 100);
});

test("recurring warehouse rent keeps its unload-month allocation", () => {
  const rent = standard({
    category: "warehouse",
    operation_mode: "unload",
    amount: 135000,
    period_start: null,
    period_end: null,
    billing_month: null
  });
  const result = calculateContainerExpenses(facts({ unloadMonthlyAllocationContainerCount: 2 }), [], [], [rent]);
  assert.equal(result.totalExpense, 67500);
});

test("separate expense periods use independent counts and exclude non-overlapping costs", () => {
  const nextPeriod = standard({ id: 2, period_start: "2026-09-01", period_end: "2026-09-30", amount: 200 });
  const outsidePeriod = standard({ id: 3, period_start: "2026-10-01", period_end: "2026-10-31", amount: 1000 });
  const result = calculateContainerExpenses(facts({
    periodAllocations: {
      [periodKey]: { containerCount: 3, position: 1 },
      "pickup:2026-09-01:2026-09-30": { containerCount: 4, position: 1 }
    }
  }), [], [], [standard(), nextPeriod, outsidePeriod]);
  assert.deepEqual(result.expenseLines.map((line) => line.amount), [33.34, 50]);
  assert.equal(result.totalExpense, 83.34);
});
