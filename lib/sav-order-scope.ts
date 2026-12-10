// These predicates are for orders aliased "o" in the dedicated SAV source only.
// The source instance establishes the site, not the historical order.warehouse_id.
const activeContainer = `nullif(trim(o.order_number),'') is not null
  and lower(trim(coalesce(o.status,''))) not in ('archived','cancelled','canceled','void','voided','作废','已取消')`;

export const savUnloadScope = `(${activeContainer} and o.operation_mode='unload')`;
export const savBillingScope = `(${activeContainer} and o.operation_mode in ('unload','direct_delivery'))`;
