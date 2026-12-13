import type { AccountAmount, RentOffsets, WarehousePeriod } from "./warehouse-accounts";
import type { Allocation } from "./warehouse-freight-plan";

export type FreightDraft = {
  period:WarehousePeriod; source:string; expires:number; rows:AccountAmount[]; notes?:string[];
  previous:Record<string,number>; previousRentOffsets?:RentOffsets; groups:Record<string,Allocation & {revision:string}>;
};
export type FreightReview = {draft:FreightDraft; signature:string; conflict:string[]; booked:boolean};
