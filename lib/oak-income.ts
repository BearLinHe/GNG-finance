import type { DriverDay, DriverTask } from "./oak-driver-types";
import { vehicleForSubject, vehicleSubjectKey, type OakVehicle } from "./oak-vehicles";

export type IncomeRule = {
  id: number; name: string; workLabel: string; fromLocation: string | null; toLocation: string | null;
  amount: number; billingBasis: "segment" | "trip"; validFrom: string | null; validTo: string | null; active: boolean;
};
export type IncomeRuleInput = Omit<IncomeRule, "id">;
export const destinationWorkLabel = "不限作业";
export type IncomeReview = {
  taskId: string; mode: "label" | "manual" | "included"; workLabel: string | null;
  amount: number | null; includedTaskId: string | null; note: string;
};
export type TaskIncome = {
  status: "priced" | "pending" | "conflict" | "included"; workLabel: string | null; amount: number | null;
  basis: string; source: "rule" | "manual" | "included" | null; ruleId: number | null;
  billingBasis: "segment" | "trip" | null; includedTaskId: string | null; review: IncomeReview | null;
};
export type IncomeSummary = { amount: number; pricedCount: number; pendingCount: number; includedCount: number };
export const emptyIncomeSummary = (): IncomeSummary => ({ amount: 0, pricedCount: 0, pendingCount: 0, includedCount: 0 });
export const normalizeIncomeText = (value: string | null | undefined) => (value || "").normalize("NFKC").trim().replace(/\s+/g, "").toUpperCase();
export function normalizeIncomeWork(value: string | null | undefined) {
  const label = normalizeIncomeText(value);
  // Only the bare warehouse code and its direct-delivery label are equivalent.
  return label.match(/^([A-Z]{2,4}\d{1,2})(?:直送)?$/)?.[1] || label;
}

export function incomeWorkLabel(task: DriverTask) {
  if (task.nature?.trim() && !/^[-/]+$/.test(task.nature.trim())) return task.nature.trim();
  const reference = task.reference?.trim() || "";
  return /^(空车|带车架|挪柜|EMPTY)$/i.test(reference) ? reference : null;
}

export function incomeAmount(value: unknown): number {
  if ((typeof value !== "string" && typeof value !== "number") || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(String(value))) throw new Error("收入金额需为非负数，最多两位小数");
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount > 9999999999.99) throw new Error("收入金额超出范围");
  return amount;
}

function optionalDate(value: unknown) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000") || !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw new Error("生效日期无效");
  return value;
}
export function incomeText(value: unknown, max: number, required = false) {
  if (value != null && typeof value !== "string") throw new Error("文本格式无效");
  const text = typeof value === "string" ? value.trim() : "";
  if ((required && !text) || text.length > max) throw new Error(required && !text ? "请填写必填内容" : `内容不能超过 ${max} 字符`);
  return text || null;
}
export function validateIncomeRule(value: unknown): IncomeRuleInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("收入标准格式无效");
  const body = value as Record<string, unknown>;
  if (body.billingBasis !== "segment" && body.billingBasis !== "trip") throw new Error("请选择单段或整趟计价");
  if (typeof body.active !== "boolean") throw new Error("启用状态无效");
  const validFrom = optionalDate(body.validFrom); const validTo = optionalDate(body.validTo);
  if (validFrom && validTo && validFrom > validTo) throw new Error("生效开始日期不能晚于结束日期");
  const workLabel = incomeText(body.workLabel, 120, true)!;
  const toLocation = incomeText(body.toLocation, 100);
  if (normalizeIncomeWork(workLabel) === destinationWorkLabel && (!toLocation || body.billingBasis !== "segment")) {
    throw new Error("不限作业的标准需指定终点，并按单段计价");
  }
  return { name: incomeText(body.name, 120, true)!, workLabel,
    fromLocation: incomeText(body.fromLocation, 100), toLocation,
    amount: incomeAmount(body.amount), billingBasis: body.billingBasis, validFrom, validTo, active: body.active };
}

export function rulesOverlap(a: IncomeRuleInput, b: IncomeRuleInput) {
  return a.active && b.active && normalizeIncomeWork(a.workLabel) === normalizeIncomeWork(b.workLabel)
    && normalizeIncomeText(a.fromLocation) === normalizeIncomeText(b.fromLocation) && normalizeIncomeText(a.toLocation) === normalizeIncomeText(b.toLocation)
    && (a.validFrom || "0000-01-01") <= (b.validTo || "9999-12-31") && (b.validFrom || "0000-01-01") <= (a.validTo || "9999-12-31");
}

export function summarizeIncome(tasks: DriverTask[]): IncomeSummary {
  const summary = emptyIncomeSummary(); let cents = 0;
  for (const task of tasks) {
    const income = task.income;
    if (income?.status === "priced") { cents += Math.round(income.amount! * 100); summary.pricedCount++; }
    else if (income?.status === "included") summary.includedCount++;
    else summary.pendingCount++;
  }
  return { ...summary, amount: cents / 100 };
}

type RatedTask = DriverTask & { income: TaskIncome };

const tripBase = "94587";
const defaultR002R003Amount = 960;
export function fixedRoundTripCode(task: DriverTask): "R001" | "R002" | "R003" | null {
  const reference = normalizeIncomeText(task.reference);
  if (task.payopsLeg) {
    if (reference === "R001" || reference === "R002" || reference === "R003") return reference;
    return null;
  }
  const driver = vehicleSubjectKey(task.driverName);
  if (reference === "R002" && (driver === "davidgao" || driver === "david高")) return "R002";
  if (driver !== "李屈" || task.workDate < "2026-10-14") return null;
  const from = normalizeIncomeText(task.fromLocation), to = normalizeIncomeText(task.toLocation);
  if (!from || !to || from === "SFO" || to === "SFO") return null;
  const label = normalizeIncomeText(incomeWorkLabel(task));
  if (reference === "R003" || (!reference && label === "R003")) return "R003";
  // Li's original sheets omit the route code. Only infer unlabeled ZIP-to-ZIP legs.
  return !reference && !label && /^\d{5}$/.test(from) && /^\d{5}$/.test(to) ? "R003" : null;
}

function priceFixedRoundTrips(tasks: RatedTask[], reviews: IncomeReview[], rules: IncomeRule[]) {
  const sheets = new Map<string, RatedTask[]>();
  const dayBatches = new Map<string, Set<number>>();
  const reviewedAnchors = new Set(reviews.filter(review => review.mode === "included").map(review => review.includedTaskId));
  for (const task of tasks) {
    const code = fixedRoundTripCode(task);
    // PayOps often omits the reference on the empty return. Keep it in source order
    // so it can close an open trip without becoming a billable departure on its own.
    const unmarked = task.payopsLeg && !normalizeIncomeText(task.reference) &&
      (task.payopsLeg.operation === "DEL" || task.payopsLeg.operation === "EMPTY" || task.payopsLeg.operation === "BOBTAIL");
    if (!task.id || task.importId == null || (!code && !unmarked)) continue;
    const key = JSON.stringify([task.importId, task.sheetName, task.section, task.driverName]);
    const sheet = sheets.get(key) || [];
    sheet.push(task);
    sheets.set(key, sheet);
    if (!code) continue;
    const dayKey = code + ":" + task.workDate;
    const batches = dayBatches.get(dayKey) || new Set<number>();
    batches.add(task.importId);
    dayBatches.set(dayKey, batches);
  }
  for (const sheet of sheets.values()) {
    let trip: RatedTask[] = [];
    for (const leg of sheet.sort((a, b) => a.sourceRow - b.sourceRow)) {
      const from = normalizeIncomeText(leg.fromLocation), to = normalizeIncomeText(leg.toLocation);
      const marker = fixedRoundTripCode(leg);
      const previous = trip.at(-1);
      const openCode = previous && fixedRoundTripCode(trip[0]);
      // A separately entered empty return may have no truck snapshot.
      const blankReturn = openCode === "R001" && !marker &&
        leg.payopsLeg?.operation === "EMPTY" && !leg.payopsLeg.truck && !!previous?.payopsLeg?.truck &&
        to === tripBase;
      if (previous && (leg.sourceRow !== previous.sourceRow + 1 || leg.workDate < previous.workDate ||
        (openCode === "R001" && leg.workDate !== previous.workDate) ||
        (leg.payopsLeg && leg.payopsLeg.truck !== previous.payopsLeg?.truck && !blankReturn) ||
        (marker && marker !== openCode) ||
        from !== normalizeIncomeText(previous.toLocation))) trip = [];
      if (!from || !to || (marker && dayBatches.get(marker + ":" + leg.workDate)!.size > 1)) { trip = []; continue; }
      if (leg.payopsLeg && leg.payopsLeg.operation !== "DEL" &&
        (to !== tripBase || !["EMPTY","BOBTAIL"].includes(leg.payopsLeg.operation))) { trip = []; continue; }
      if (!trip.length && (!marker || from !== tripBase || to === tripBase)) continue;
      trip.push(leg);
      if (to !== tripBase) continue;
      const [anchor, ...rest] = trip;
      const code = fixedRoundTripCode(anchor)!;
      trip = [];
      if (anchor.income.review && anchor.income.review.mode !== "manual") continue;
      if (rest.some(task => reviewedAnchors.has(task.id!) || (task.income.review &&
        (task.income.review.mode !== "included" || task.income.review.includedTaskId !== anchor.id)))) continue;
      if (!anchor.income.review) {
        const standards = rules.filter(rule => normalizeIncomeWork(rule.workLabel) === code);
        const applicable = standards.filter(rule => rule.billingBasis === "trip" && matchesIncomeRule(rule, anchor, code));
        if ((code === "R001" || standards.length) && applicable.length !== 1) {
          anchor.income.basis = applicable.length ? `${code} 整趟标准冲突` : `${code} 未找到生效的整趟标准`;
          continue;
        }
        const rule = applicable[0];
        const amount = rule?.amount ?? defaultR002R003Amount;
        Object.assign(anchor.income, {
          status: "priced", workLabel: anchor.payopsLeg ? anchor.nature : code, amount,
          source: "rule", ruleId: rule?.id ?? null, billingBasis: "trip",
          basis: `大华 ${code} · $${amount.toFixed(2)} / 趟（${tripBase} 往返，${rest.length + 1} 段）`,
        } satisfies Partial<TaskIncome>);
      }
      for (const leg of rest) if (!leg.income.review) Object.assign(leg.income, {
        status: "included", workLabel: leg.payopsLeg ? leg.nature : code, amount: 0, source: "included", includedTaskId: anchor.id!,
        ruleId: null, billingBasis: null,
        basis: `已含在 ${anchor.workDate} ${code} 整趟收入中 · ${leg.payopsLeg ? "工单第" : "原表第"} ${anchor.sourceRow} 行`,
      } satisfies Partial<TaskIncome>);
    }
  }
}

function separatedWarehouseReturns(candidates: RatedTask[], tasks: RatedTask[], rule: IncomeRule) {
  const warehouse = normalizeIncomeWork(rule.workLabel);
  if (warehouse !== "SCK8" && warehouse !== "MCC1") return null;
  const departures = candidates.filter(task => task.income.review?.mode !== "included").sort((a, b) => a.sourceRow - b.sourceRow);
  if (departures.length < 2) return null;
  const first = departures[0];
  const sameSheet = (task: RatedTask) => task.importId === first.importId && task.sheetName === first.sheetName
    && task.section === first.section && task.driverName === first.driverName && task.workDate === first.workDate;
  const payops = Boolean(first.payopsLeg);
  if (!payops && warehouse !== "SCK8") return null;
  const isDeparture = (task: RatedTask) => {
    const from = normalizeIncomeText(task.fromLocation), to = normalizeIncomeText(task.toLocation);
    if (!payops) return !task.payopsLeg && from === "SFO" && to === "94561";
    return task.payopsLeg?.operation === "DEL" && !!task.payopsLeg.truck &&
      task.payopsLeg.truck === first.payopsLeg?.truck && (from === "SHIPPER" || from === "HW") && to === warehouse;
  };
  const references = new Set(departures.map(task => normalizeIncomeText(task.reference)));
  if (first.importId == null || references.has("") || references.size !== departures.length || departures.some(task =>
    !task.id || !sameSheet(task) || normalizeIncomeWork(incomeWorkLabel(task)) !== warehouse
    || !isDeparture(task)
    || (task.income.source !== "manual" && (task.income.ruleId !== rule.id || task.income.billingBasis !== "trip")))) return null;

  const byRow = new Map(tasks.filter(sameSheet).map(task => [task.sourceRow, task]));
  const isReturnDestination = (leg: RatedTask, to: string) => {
    if (to === "HW" || to === "SHIPPER") return true;
    // An empty move to the next documented pickup closes the delivery, not the pickup.
    if (leg.payopsLeg?.operation !== "EMPTY" || !/^\d{5}$/.test(to)) return false;
    const pickup = byRow.get(leg.sourceRow + 1);
    const ref = normalizeIncomeText(pickup?.reference);
    return pickup?.payopsLeg?.operation === "PU" && pickup.payopsLeg.truck === leg.payopsLeg.truck &&
      !!ref && !references.has(ref) && normalizeIncomeText(pickup.fromLocation) === to &&
      ["HW", "SHIPPER"].includes(normalizeIncomeText(pickup.toLocation));
  };
  const returns = new Map<RatedTask, RatedTask>();
  for (const [index, departure] of departures.entries()) {
    const leg = byRow.get(departure.sourceRow + 1);
    const review = leg?.income.review;
    if (leg?.id) {
      const from = normalizeIncomeText(leg.fromLocation), to = normalizeIncomeText(leg.toLocation);
      if (payops && leg.payopsLeg && leg.payopsLeg.truck === departure.payopsLeg?.truck &&
          ["EMPTY", "BOBTAIL"].includes(leg.payopsLeg.operation) && from === warehouse && isReturnDestination(leg, to)) {
        // A separately rated zero-dollar return already closes the trip. Keep its activity and price.
        if (leg.income.status === "priced" && leg.income.amount === 0) continue;
        if (!review && leg.income.status === "pending" && leg.income.ruleId === null) {
          returns.set(leg, departure);
          continue;
        }
      } else if (!payops && from === "94561" && to === "SFO" &&
          (review ? review.mode === "included" && review.includedTaskId === departure.id : !leg.income.workLabel)) {
        if (!review) returns.set(leg, departure);
        continue;
      }
    }
    // Only the intervening returns are needed to separate multiple departures.
    if (index < departures.length - 1) return null;
  }
  return returns;
}

// Legacy Excel sheets use the vehicle alias and allow SFO departures. PayOps
// has explicit truck numbers and uses the same 94587 loop for all Dahua codes.
function priceExcelR001Trips(tasks: RatedTask[], rules: IncomeRule[], vehicles: OakVehicle[]) {
  if (!vehicles.some(vehicle => vehicle.vehicleNumber === "0527")) return;
  const standards = rules.filter(rule => rule.active && rule.billingBasis === "trip" && !rule.fromLocation && !rule.toLocation
    && normalizeIncomeWork(rule.workLabel) === "R001");
  if (!standards.length) return;

  const sourcesByDay = new Map<string, Map<string, RatedTask[]>>();
  const subjects = new Map<string, boolean>();
  for (const task of tasks) {
    if (task.payopsLeg || !task.id || task.importId == null || normalizeIncomeText(task.reference) !== "R001") continue;
    if (!subjects.has(task.driverName)) subjects.set(task.driverName, vehicleForSubject(vehicles, task.driverName)?.vehicleNumber === "0527");
    if (!subjects.get(task.driverName)) continue;
    const sources = sourcesByDay.get(task.workDate) || new Map<string, RatedTask[]>();
    const key = JSON.stringify([task.importId, task.sheetName, task.section, task.driverName]);
    const legs = sources.get(key) || [];
    legs.push(task);
    sources.set(key, legs);
    sourcesByDay.set(task.workDate, sources);
  }
  for (const [date, sources] of sourcesByDay) {
    // Separate workbooks may be copies of the same day's trips; don't price them twice.
    if (sources.size !== 1) continue;
    const applicable = standards.filter(rule => (!rule.validFrom || date >= rule.validFrom) && (!rule.validTo || date <= rule.validTo));
    if (applicable.length !== 1) continue;
    const rule = applicable[0];
    const [legs] = sources.values();
    let trip: RatedTask[] = [];
    for (const leg of legs.sort((a, b) => a.sourceRow - b.sourceRow)) {
      const from = normalizeIncomeText(leg.fromLocation), to = normalizeIncomeText(leg.toLocation);
      const previous = trip.at(-1);
      if (previous && (leg.sourceRow !== previous.sourceRow + 1 || from !== normalizeIncomeText(previous.toLocation))) trip = [];
      if (!from || !to || from === to) { trip = []; continue; }
      if (!trip.length && from !== "94587" && from !== "SFO") continue;
      trip.push(leg);
      if (to !== "94587") continue;
      if (trip.length > 1) priceR001Trip(trip, rule);
      trip = [];
    }
  }
}

function priceR001Trip([anchor, ...legs]: RatedTask[], rule: IncomeRule) {
  const income = anchor.income;
  const canAnchor = income.review
    ? income.status === "priced" && (income.source === "manual" || income.ruleId === rule.id)
    : !income.workLabel;
  if (!canAnchor || legs.some(({ income }) => income.review
    ? income.review.mode !== "included" || income.review.includedTaskId !== anchor.id
    : Boolean(income.workLabel))) return;
  if (!income.review) Object.assign(income, {
    status: "priced", workLabel: "R001", amount: rule.amount, source: "rule", ruleId: rule.id, billingBasis: "trip",
    basis: `${rule.name} · $${rule.amount.toFixed(2)} / 趟（${legs.length + 1} 段，回到 94587）`,
  } satisfies Partial<TaskIncome>);
  for (const leg of legs) if (!leg.income.review) Object.assign(leg.income, {
    status: "included", workLabel: "R001", amount: 0, source: "included", includedTaskId: anchor.id!,
    basis: `已含在 ${anchor.workDate} R001 整趟收入中 · 原表第 ${anchor.sourceRow} 行`,
  } satisfies Partial<TaskIncome>);
}

export function matchesIncomeRule(rule: IncomeRule, task: DriverTask, workLabel: string) {
  const label = normalizeIncomeWork(rule.workLabel);
  const matchesWork = label === destinationWorkLabel
    ? Boolean(rule.toLocation) && rule.billingBasis === "segment"
    : label === normalizeIncomeWork(workLabel);
  return rule.active && matchesWork
    && (!rule.fromLocation || normalizeIncomeText(rule.fromLocation) === normalizeIncomeText(task.fromLocation))
    && (!rule.toLocation || normalizeIncomeText(rule.toLocation) === normalizeIncomeText(task.toLocation))
    && (!rule.validFrom || task.workDate >= rule.validFrom) && (!rule.validTo || task.workDate <= rule.validTo);
}

export function priceDriverDays(days: DriverDay[], rules: IncomeRule[], reviews: IncomeReview[], vehicles: OakVehicle[] = [], site: "OAK" | "SAV" = "OAK"): DriverDay[] {
  const byReview = new Map(reviews.map(review => [review.taskId, review]));
  const tasks = days.flatMap(day => day.tasks).map(task => {
    const review = task.id ? byReview.get(task.id) || null : null;
    const workLabel = review?.workLabel || incomeWorkLabel(task);
    const income: TaskIncome = { status: "pending", workLabel, amount: null, basis: "未找到适用的收入标准", source: null,
      ruleId: null, billingBasis: null, includedTaskId: review?.includedTaskId || null, review };
    if (review?.mode === "manual") {
      income.status = "priced"; income.amount = review.amount; income.source = "manual"; income.basis = `人工核定${review.note ? `：${review.note}` : ""}`;
    } else if (review?.mode === "included") {
      income.basis = "等待主作业收入确认";
    } else if (site === "OAK" && !review && fixedRoundTripCode(task)) {
      income.basis = "尚未确认完整的 94587 往返，或有路段需人工核对";
    } else if (!workLabel) {
      income.basis = "原表未注明作业类型，需核对作业";
    } else {
      const matches = rules.filter(rule => matchesIncomeRule(rule, task, workLabel));
      const specificity = (rule: IncomeRule) => 2 * (Number(Boolean(rule.fromLocation)) + Number(Boolean(rule.toLocation)))
        + Number(normalizeIncomeWork(rule.workLabel) !== destinationWorkLabel);
      const bestScore = Math.max(-1, ...matches.map(specificity));
      const best = matches.filter(rule => specificity(rule) === bestScore);
      if (best.length > 1) { income.status = "conflict"; income.basis = "多条同优先级收入标准匹配，需核对"; }
      else if (best.length === 1) {
        const rule = best[0];
        income.status = "priced"; income.amount = rule.amount; income.source = "rule"; income.ruleId = rule.id; income.billingBasis = rule.billingBasis;
        income.basis = `${rule.name} · $${rule.amount.toFixed(2)} / ${rule.billingBasis === "trip" ? "趟（含回程）" : "段"}`;
      }
    }
    return { ...task, income };
  });
  const byId = new Map(tasks.filter(task => task.id).map(task => [task.id!, task]));
  const warehouseReturns = new Map<RatedTask, RatedTask>();
  // A repeated trip label may describe several legs, not several billable trips.
  for (const task of tasks) {
    const income = task.income;
    if (income.source !== "rule" || income.billingBasis !== "trip") continue;
    const rule = rules.find(candidate => candidate.id === income.ruleId)!;
    const sameTripCandidates = tasks.filter(candidate => candidate.driverName === task.driverName && candidate.workDate === task.workDate && candidate.importId === task.importId
      && !(candidate.income.review?.mode === "included" && candidate.income.includedTaskId === task.id)
      && normalizeIncomeWork(candidate.income.workLabel) === normalizeIncomeWork(rule.workLabel)
      && (!rule.fromLocation || normalizeIncomeText(candidate.fromLocation) === normalizeIncomeText(rule.fromLocation))
      && (!rule.toLocation || normalizeIncomeText(candidate.toLocation) === normalizeIncomeText(rule.toLocation)));
    if (sameTripCandidates.length > 1) {
      const separated = site === "OAK" && separatedWarehouseReturns(sameTripCandidates, tasks, rule);
      if (separated) {
        for (const [leg, departure] of separated) warehouseReturns.set(leg, departure);
        continue;
      }
      income.status = "pending"; income.amount = null;
      income.basis = `${rule.name} · 同日多段匹配整趟标准，需核定主作业及回程归属`;
    }
  }
  for (const [leg, departure] of warehouseReturns) if (departure.income.status === "priced") Object.assign(leg.income, {
    status: "included", workLabel: leg.payopsLeg ? leg.nature : "SCK8", amount: 0, source: "included", includedTaskId: departure.id!,
    basis: `已含在 ${departure.workDate} ${normalizeIncomeWork(departure.income.workLabel)} 整趟收入中 · ${leg.payopsLeg ? "工单" : "原表"}第 ${departure.sourceRow} 行`,
  } satisfies Partial<TaskIncome>);
  if (site === "OAK") {
    priceExcelR001Trips(tasks, rules, vehicles);
    priceFixedRoundTrips(tasks, reviews, rules);
  }
  for (const task of tasks) {
    if (task.income.review?.mode !== "included") continue;
    const anchor = byId.get(task.income.includedTaskId || "");
    if (!anchor || anchor === task || anchor.driverName !== task.driverName || anchor.importId !== task.importId
      || anchor.income.review?.mode === "included" || anchor.income.status !== "priced" || (anchor.income.source === "rule" && anchor.income.billingBasis !== "trip")) continue;
    task.income.status = "included"; task.income.amount = 0; task.income.source = "included";
    task.income.basis = `已含在 ${anchor.workDate} ${anchor.income.workLabel || "主作业"} 收入中 · ${anchor.reference || `原表第 ${anchor.sourceRow} 行`}`;
  }
  let offset = 0;
  return days.map(day => {
    const ratedTasks = tasks.slice(offset, offset + day.tasks.length); offset += day.tasks.length;
    return { ...day, tasks: ratedTasks, revenue: summarizeIncome(ratedTasks) };
  });
}
