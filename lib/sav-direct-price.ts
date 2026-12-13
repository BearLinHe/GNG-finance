export type SavDirectRate = {start: string; point: string; deliveryCents: number};
export type SavDirectTransfer = {orderId:number; container:string; pickup:string; point:string; deliveryCents:number; sourceRow:number};
export type SavDirectEstimate = (SavDirectRate & {totalCents:number; sourceRow?:number}) | {reason: string};
export const savDrayCents = 30_000;
export const savMarkupPercent = 30;

export function savDirectTotal(deliveryCents: number) {
  if (!Number.isSafeInteger(deliveryCents) || deliveryCents <= 0)
    throw new Error("SAV 送货价必须为正整数美分");
  return Math.round((deliveryCents + savDrayCents) * (100 + savMarkupPercent) / 100);
}

export function estimateSavDirect(pickup: string | null, destinations: (string | null)[], rates: SavDirectRate[],
  order?: {id:number;container:string}, transfers: SavDirectTransfer[]=[]): SavDirectEstimate {
  const points = new Set(destinations.map(p => p?.trim().toUpperCase() || ""));
  if (!points.size || points.has("")) return {reason:"目的仓未明确"};
  if (points.size !== 1) return {reason:"多个目的仓，需核价"};
  if (!pickup) return {reason:"缺提柜日期"};
  const [point] = points;
  // A reviewed freight transfer belongs to one order, never to the whole destination.
  const specific=transfers.filter(t=>t.orderId===order?.id);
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
