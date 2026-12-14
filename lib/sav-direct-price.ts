export type SavDirectRate = {start: string; point: string; deliveryCents: number};
export type SavDirectTransfer = {orderId:number; container:string; pickup:string; point:string; deliveryCents:number; sourceRow:number};
type SavDirectCost = {start:string; point:string; deliveryCents:number|null; totalCents:number};
export type SavDirectBase = SavDirectCost & {
  orderId:number; container:string; pickup:string; basis:string; fixedCents?:number|null;
  points:string[]; postcodes:string[]; transferRow:number|null;
};
export type SavDirectEstimate = (SavDirectCost & {sourceRow?:number; bookedBasis?:string}) | {reason: string};
export const savDrayCents = 30_000;
export const savMarkupPercent = 30;

export function savDirectTotal(deliveryCents: number) {
  if (!Number.isSafeInteger(deliveryCents) || deliveryCents <= 0)
    throw new Error("SAV 送货价必须为正整数美分");
  return Math.round((deliveryCents + savDrayCents) * (100 + savMarkupPercent) / 100);
}

export function directLocationKeys(values:(string|null)[]) {
  return [...new Set(values.map(v=>v?.trim().toUpperCase()||""))].sort();
}

function validBookedCost(base:SavDirectBase) {
  if(base.fixedCents!=null) {
    return base.deliveryCents===null && base.transferRow===null && Number.isSafeInteger(base.fixedCents)
      && base.fixedCents>0 && base.totalCents===base.fixedCents;
  }
  return base.deliveryCents!==null && Number.isSafeInteger(base.deliveryCents) && base.deliveryCents>0
    && base.totalCents===savDirectTotal(base.deliveryCents);
}

export function estimateSavDirect(pickup: string | null, destinations: (string | null)[], rates: SavDirectRate[],
  order?: {id:number;container:string}, transfers: SavDirectTransfer[]=[], base?:SavDirectBase, postcodes:string[]=[]): SavDirectEstimate {
  const points = new Set(directLocationKeys(destinations));
  const specific=transfers.filter(t=>t.orderId===order?.id);
  // A posted base belongs to a single source order, even when a container number is reused.
  if(base){
    const transfer=specific[0];
    if(base.orderId!==order?.id || base.container!==order.container.trim().toUpperCase() || base.pickup!==pickup ||
      JSON.stringify(base.points)!==JSON.stringify([...points]) ||
      JSON.stringify(base.postcodes)!==JSON.stringify(directLocationKeys(postcodes)) ||
      specific.length!==(base.transferRow===null?0:1) ||
      (transfer && (transfer.sourceRow!==base.transferRow || transfer.container!==base.container || transfer.pickup!==pickup ||
        transfer.point!==base.point || transfer.deliveryCents!==base.deliveryCents)) ||
      !validBookedCost(base))
      return {reason:"已登记基础成本与源订单或送货价不符，待核对"};
    return {point:base.point,start:base.start,deliveryCents:base.deliveryCents,totalCents:base.totalCents,bookedBasis:base.basis};
  }
  if (!points.size || points.has("")) return {reason:"目的仓未明确"};
  if (points.size !== 1) return {reason:"多个目的仓，需核价"};
  if (!pickup) return {reason:"缺提柜日期"};
  const [point] = points;
  // A reviewed freight transfer belongs to one order, never to the whole destination.
  if(specific.length){
    const t=specific[0];
    if(specific.length!==1 || t.container!==order?.container.trim().toUpperCase() || t.pickup!==pickup || t.point!==point)
      return {reason:"单柜送货价重复或与源订单不符"};
    return {point,start:pickup,deliveryCents:t.deliveryCents,totalCents:savDirectTotal(t.deliveryCents),sourceRow:t.sourceRow};
  }
  const start = rates.reduce((s,r) => r.start <= pickup && r.start > s ? r.start : s, "");
  if (!start) return {reason:"该日期无可用报价"};
  const rate = rates.find(r => r.start === start && r.point === point);
  return rate ? {...rate, totalCents:savDirectTotal(rate.deliveryCents)} : {reason:point+" 未匹配固定仓点报价"};
}
