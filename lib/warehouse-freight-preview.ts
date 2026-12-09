import type { AccountAmount, WarehousePeriod } from "./warehouse-accounts";
import type { Allocation } from "./warehouse-freight-plan";

export type FreightDraft = {
  period:WarehousePeriod; source:string; expires:number; rows:AccountAmount[];
  previous:Record<string,number>; groups:Record<string,Allocation & {revision:string}>;
};
export type FreightReview = {draft:FreightDraft; signature:string; conflict:string[]; booked:boolean};
