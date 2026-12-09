import { loadPeriodAllocations } from './container-period-expenses';
import { applyDomesticEntries,calculatePeriodLedgerExpenses } from './profit-calculation';
import {loadDomesticEntries} from './domestic-profit-db';
import {loadDirectCosts} from './direct-cost-db';
import { getSourceContainerExpenseFacts, type SourceInitialBill } from './source-db';
import { loadOrderFreight, type ExpenseStandard } from './system-db';

// Both the grid and period analysis must price each source order against the same ledger.
export async function priceContainerRows(sourceRows: SourceInitialBill[], standards: ExpenseStandard[], refresh = false) {
  const ids = sourceRows.map(row => row.sourceOrderId);
  const [factsByOrder, allocationsFor, freight, domestic, directCosts] = await Promise.all([
    getSourceContainerExpenseFacts(ids, refresh), loadPeriodAllocations(standards, refresh), loadOrderFreight(standards, ids),loadDomesticEntries(ids),
    loadDirectCosts(ids,sourceRows.filter(r=>r.operationMode==="direct_delivery").map(r=>r.sourceOrderId))
  ]);
  const directByOrder=new Map(directCosts.map(r=>[r.orderId,r]));
  return sourceRows.map(row => {
    const facts = factsByOrder.get(row.sourceOrderId) ?? {
      sourceOrderId: row.sourceOrderId, directRejectionUnload: false, pickupOut: false, returnEmpty: false,
      warehouseAllocations: [], methodAllocations: [], rejectionTrips: [], deliveryTrips: []
    };
    const expense = applyDomesticEntries(calculatePeriodLedgerExpenses({
      ...facts, freight: freight.get(row.sourceOrderId), operationMode: row.operationMode,
      directQuoteIncludesDray:row.operationMode==="direct_delivery"&&directByOrder.get(row.sourceOrderId)?.quote!==undefined
        &&directByOrder.get(row.sourceOrderId)?.container===row.containerNumber.trim().toUpperCase(),
      pickupDate: row.pickupDate, unloadDate: row.unloadDate,
      monthlyAllocationContainerCount: 0, monthlyAllocationPosition: 0, periodAllocations: allocationsFor(row.sourceOrderId)
    }, standards),row,domestic.filter(e=>e.orderId===row.sourceOrderId),directByOrder.get(row.sourceOrderId));
    const incomeAmount = Number(row.sourceInvoiceTotalAmount || 0);
    return {
      ...row, directRejectionUnload: facts.directRejectionUnload, incomeAmount: Number(incomeAmount.toFixed(2)),
      expenses: expense.expenses, expenseLines: expense.expenseLines, expenseAmount: expense.totalExpense,
      netProfit: expense.hasAllocatedCosts ? Number((incomeAmount - expense.totalExpense).toFixed(2)) : null,
      unmatchedExpenseCount: expense.expenseLines.filter(line => !line.matched).length
    };
  });
}
