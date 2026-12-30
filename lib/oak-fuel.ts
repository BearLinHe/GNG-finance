import type {VehicleRange} from './oak-vehicle-accounting';
import type {VehicleAmount} from './oak-vehicle-amounts';
import {vehicleForSubject,type OakVehicle} from './oak-vehicles';
import {matchesPayrollActivityLink,type PayrollActivityTarget} from './oak-payroll-activity';

export type FuelMileageDay={workDate:string;miles:number|null;matchedMiles?:number};
export type FuelTruckReview={workDate:string;name:string;legs:number;miles:number|null;reason:string};
export type FuelMileageContext={days:FuelMileageDay[];coverage:VehicleRange[];gaps:Array<VehicleRange&{reason:string}>;mileageFrom?:string};
export type FuelMileageSource={driverName:string;sheetName:string;fileHash:string;fileName:string;dateFrom:string|null;dateTo:string|null;taskIds?:string[]};
export type FuelAllocation={
 allocatedAmount:number;overlapDays:number;totalDays:number;basis:'mileage'|'estimated-days'|'mixed'|'full';
 periodMiles:number|null;rangeMiles:number|null;unitPrice:number|null;estimateReason?:string;
 estimatedDays?:number;estimatedAmount?:number;mileageBudget?:number;matchedMiles?:number;
};
export type FuelWorkMileage=VehicleRange&{miles:number|null;pendingReason?:string};
export type FuelLedgerSummary={amount:number;miles:number;rate:number|null;estimated?:boolean;incomplete?:boolean};
const day=(date:string)=>Date.parse(`${date}T00:00:00Z`)/86400000;
const overlaps=(a:VehicleRange,b:VehicleRange)=>a.dateFrom<=b.dateTo&&a.dateTo>=b.dateFrom;
const validMiles=(miles:number|null):miles is number=>miles!=null&&Number.isFinite(miles)&&miles>=0;
const units=(item:FuelMileageDay)=>Math.round(item.miles!*100);

function mileageCoverageIssue(context:FuelMileageContext,range:VehicleRange){
 const gap=context.gaps.find(item=>overlaps(item,range));if(gap)return gap.reason;
 let cursor=day(range.dateFrom);
 for(const source of context.coverage.filter(item=>overlaps(item,range)).sort((a,b)=>a.dateFrom.localeCompare(b.dateFrom))){
  if(day(source.dateFrom)>cursor)break;cursor=Math.max(cursor,day(source.dateTo)+1);
 }
 if(cursor<=day(range.dateTo))return 'PayOps 工单里程未覆盖完整账期';
}

export function summarizeFuelWorkMileage(record:VehicleRange,filter?:VehicleRange|null,context?:FuelMileageContext):FuelWorkMileage|null{
 const dateFrom=filter&&filter.dateFrom>record.dateFrom?filter.dateFrom:record.dateFrom;
 const dateTo=filter&&filter.dateTo<record.dateTo?filter.dateTo:record.dateTo;
 if(dateFrom>dateTo)return null;
 const range={dateFrom,dateTo};
 if(!context)return {...range,miles:null,pendingReason:'未找到该车的工单里程'};
 const days=context.days.filter(item=>item.workDate>=dateFrom&&item.workDate<=dateTo);
 if(days.some(item=>!validMiles(item.miles)))return {...range,miles:null,pendingReason:'统计区间内有工单缺少有效里程'};
 const total=days.reduce((sum,item)=>sum+units(item),0);
 if(!Number.isSafeInteger(total))return {...range,miles:null,pendingReason:'统计区间里程数值异常，请核对'};
 const pendingReason=mileageCoverageIssue(context,range);
 return {...range,miles:pendingReason&&!days.length?null:total/100,pendingReason};
}

export function buildFuelMileageContexts(vehicles:OakVehicle[],days:Array<FuelMileageDay&{driverName:string}>,sources:FuelMileageSource[],wages:Pick<VehicleAmount,'vehicleId'|'dateFrom'|'dateTo'|'payroll'>[]):Record<string,FuelMileageContext>{
 const contexts:Record<string,FuelMileageContext>={};
 const get=(id:string)=>contexts[id]??={days:[],coverage:[],gaps:[]};
 const loaded=new Set<string>();
 const targets:PayrollActivityTarget[]=[];
 for(const source of sources){
  const vehicle=vehicleForSubject(vehicles,source.driverName);if(!vehicle)continue;
  loaded.add(JSON.stringify([vehicle.id,source.fileHash,source.sheetName]));
  if(source.taskIds)targets.push({...source,taskIds:source.taskIds,vehicleId:vehicle.id});
  if(source.dateFrom&&source.dateTo)get(vehicle.id).coverage.push({dateFrom:source.dateFrom,dateTo:source.dateTo});
 }
 for(const row of days){const vehicle=vehicleForSubject(vehicles,row.driverName);if(vehicle)get(vehicle.id).days.push({workDate:row.workDate,miles:row.miles});}
 for(const wage of wages){
  if(!wage.payroll||loaded.has(JSON.stringify([wage.vehicleId,wage.payroll.fileHash,wage.payroll.sheetName]))||targets.some(target=>matchesPayrollActivityLink(wage,target)))continue;
  get(wage.vehicleId).gaps.push({dateFrom:wage.dateFrom,dateTo:wage.dateTo,reason:`尚未同步作业：${wage.payroll.fileName}`});
 }
 for(const context of Object.values(contexts)){
  context.days.sort((a,b)=>a.workDate.localeCompare(b.workDate)||(a.miles??-1)-(b.miles??-1));
  context.coverage.sort((a,b)=>a.dateFrom.localeCompare(b.dateFrom)||a.dateTo.localeCompare(b.dateTo));
  context.gaps.sort((a,b)=>a.dateFrom.localeCompare(b.dateFrom)||a.reason.localeCompare(b.reason));
 }
 return contexts;
}

// Each covered PayOps week includes its idle days. An unmatched trip or an
// invalid distance makes only that week ineligible for the mileage pool.
function eligibleMileageDays(record: VehicleRange, context: FuelMileageContext, start: string) {
 const eligible = new Set<number>();
 const invalid = context.days.filter(d => !validMiles(d.miles) && d.workDate >= start &&
   d.workDate >= record.dateFrom && d.workDate <= record.dateTo);
 for (const week of context.coverage) {
  if (!overlaps(week, record) || week.dateTo < start) continue;
  if (context.gaps.some(gap => overlaps(gap, week)) ||
      invalid.some(d => d.workDate >= week.dateFrom && d.workDate <= week.dateTo)) continue;
  const first = Math.max(day(week.dateFrom), day(record.dateFrom), day(start));
  const last = Math.min(day(week.dateTo), day(record.dateTo));
  for (let date = first; date <= last; date++) eligible.add(date);
 }
 return eligible;
}

export function allocateFuelAmount(record:VehicleRange&{amount:number},range:VehicleRange,context?:FuelMileageContext):FuelAllocation{
 const from=record.dateFrom>range.dateFrom?record.dateFrom:range.dateFrom,to=record.dateTo<range.dateTo?record.dateTo:range.dateTo;
 const totalDays=day(record.dateTo)-day(record.dateFrom)+1,overlapDays=Math.max(0,day(to)-day(from)+1);
 const result:FuelAllocation={allocatedAmount:0,overlapDays,totalDays,basis:'full',periodMiles:null,rangeMiles:null,unitPrice:null};
 if(!overlapDays)return result;
 if(from===record.dateFrom&&to===record.dateTo)return {...result,allocatedAmount:record.amount};
 if(record.amount===0)return result;
 const cents=Math.round(record.amount*100);
 const offset=day(from)-day(record.dateFrom);
 const dayPrefix=(days:number)=>Number(BigInt(cents)*BigInt(days)/BigInt(totalDays));
 const estimate=(estimateReason:string):FuelAllocation=>({
  ...result,basis:'estimated-days',estimateReason,allocatedAmount:(dayPrefix(offset+overlapDays)-dayPrefix(offset))/100
 });
 if(!context)return estimate('缺少该车的 PayOps 工单里程');

 const start = context.mileageFrom;
 const eligible = start ? eligibleMileageDays(record, context, start) : null;
 const issue = mileageCoverageIssue(context, record);
 if (!eligible && issue) return estimate(issue);
 const days = context.days.filter(d => d.workDate >= record.dateFrom && d.workDate <= record.dateTo &&
   (!eligible || eligible.has(day(d.workDate))));
 if(days.some(item=>!validMiles(item.miles)))return estimate('费用周期内有作业缺少有效里程');
 const total=days.reduce((sum,item)=>sum+units(item),0);
 if(!Number.isSafeInteger(total))return estimate('费用周期里程数值异常');
 const reason = start && from < start ? start + ' 之前无 PayOps 工单里程' :
   mileageCoverageIssue(context, {dateFrom:from,dateTo:to}) || '工作周有工单缺少有效里程';
 if (!total) return estimate(eligible?.size === 0 ? reason : '费用周期总里程为 0');

 // Reserve the estimated days at the original bill's daily rate. Allocate
 // the remaining cents by actual miles, using cumulative shares in both pools.
 const estimatedDays = eligible ? totalDays - eligible.size : 0;
 const mileageBudget = cents - dayPrefix(estimatedDays);
 let beforeDays = offset, withinDays = overlapDays;
 if (eligible) {
  const first = day(from), last = day(to);
  for (const date of eligible) {
   if (date < first) beforeDays--;
   else if (date <= last) withinDays--;
  }
 } else {
  beforeDays = withinDays = 0;
 }
 const dayCost = dayPrefix(beforeDays + withinDays) - dayPrefix(beforeDays);
 if (withinDays === overlapDays) return {...result,basis:'estimated-days',estimateReason:reason,allocatedAmount:dayCost/100};
 const before=days.filter(item=>item.workDate<from).reduce((sum,item)=>sum+units(item),0);
 const within=days.filter(item=>item.workDate>=from&&item.workDate<=to).reduce((sum,item)=>sum+units(item),0);
 const matchedMiles = days.reduce((sum, d) => sum + Math.round((d.matchedMiles ?? 0) * 100), 0) / 100;
 const prefix=(miles:number)=>Number((BigInt(mileageBudget)*BigInt(miles)*2n+BigInt(total))/(BigInt(total)*2n));
 return {...result,basis:withinDays?'mixed':'mileage',allocatedAmount:(dayCost+prefix(before+within)-prefix(before))/100,
  periodMiles:total/100,rangeMiles:within/100,unitPrice:(mileageBudget/100)/(total/100),
  ...(estimatedDays ? {mileageBudget:mileageBudget/100} : {}),
  ...(matchedMiles ? {matchedMiles} : {}),
  ...(withinDays ? {estimatedDays:withinDays,estimatedAmount:dayCost/100,estimateReason:reason} : {})};
}

export function fuelBasis(fuel:FuelAllocation,compact=false){
 if(fuel.basis==='estimated-days')return `按天暂估 · ${fuel.overlapDays} / ${fuel.totalDays} 天`;
 if(fuel.basis==='full')return '整笔周期费用';
 const mileage=`PayOps · ${fuel.rangeMiles} / ${fuel.periodMiles} mi`;
 const parts = [mileage];
 if(fuel.basis==='mixed')parts.unshift(`按天暂估 ${fuel.estimatedDays} 天 $${fuel.estimatedAmount!.toFixed(2)}`);
 if(!compact && fuel.mileageBudget!=null)parts.push(`里程分摊基数 $${fuel.mileageBudget.toFixed(2)}`);
 if(!compact && fuel.matchedMiles)parts.push(`账期含自动匹配 ${fuel.matchedMiles} mi`);
 return parts.join(' · ');
}

export function sumRecordedVehicleMiles(vehicles:OakVehicle[],rows:Array<{driverName:string;miles:number}>,vehicleId:string){
 return rows.reduce((total,row)=>{
  const vehicle=vehicleForSubject(vehicles,row.driverName);
  return vehicle&&(!vehicleId||vehicle.id===vehicleId)&&validMiles(row.miles)?total+Math.round(row.miles*100):total;
 },0)/100;
}

export function summarizeFuelLedger(records:Array<Pick<VehicleAmount,'amount'>>,miles:number):FuelLedgerSummary{
 const amount=records.reduce((sum,record)=>sum+Math.round(record.amount*100),0)/100;
 return {amount,miles,rate:records.length&&miles>0?amount/miles:null};
}

export function summarizeFuelScope(records:VehicleAmount[], mileage:Record<string,FuelMileageContext>, range?:VehicleRange):FuelLedgerSummary{
 const vehicles=new Map<string,VehicleRange[]>();
 let estimated=false,incomplete=false;
 const scoped=records.map(record=>{
  const context=mileage[record.vehicleId];
  const slice=range?allocateFuelAmount(record,range,context):null;
  if(slice?.estimateReason)estimated=true;
  const work=summarizeFuelWorkMileage(record,range,context);
  if(work){
   if(work.pendingReason)incomplete=true;
   const spans=vehicles.get(record.vehicleId)??[];
   spans.push(work);
   vehicles.set(record.vehicleId,spans);
  }
  return {amount:slice?.allocatedAmount??record.amount};
 });
 // Multiple charges for a truck may cover the same trip. Count those miles only once.
 let unitsTotal=0;
 for(const [id,spans] of vehicles){
  for(const item of mileage[id]?.days??[]){
   if(validMiles(item.miles)&&spans.some(span=>item.workDate>=span.dateFrom&&item.workDate<=span.dateTo))unitsTotal+=units(item);
  }
 }
 const summary=summarizeFuelLedger(scoped,unitsTotal/100);
 return {...summary,estimated,incomplete,rate:estimated||incomplete?null:summary.rate};
}
