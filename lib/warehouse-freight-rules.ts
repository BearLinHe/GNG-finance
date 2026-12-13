import {dray,truck,pickup,matchesPoint,resolveFreightStop,type Charge,type Appointment,type Order,type FreightPlan} from "./warehouse-freight-plan";
import type {SavDirectTransfer} from "./sav-direct-price";

function baseNumber(c:Charge){
  const raw=c.container??"";
  // Old OAK unload registers also use "-1" and insert spaces in loose-pallet order names.
  if(c.leg==="提还柜"&&c.orderMode==="unload")
    return raw.replace(/\s+/g,"").replace(/^([A-Z]{4}\d{7})-[12]$/,"$1");
  return raw.replace(/^([A-Z]{4}\d{7})-2$/,"$1");
}
export const drayLookupNumbers=(charges:Charge[])=>[...new Set(charges.flatMap(c=>c.container?[c.container,baseNumber(c)]:[]))];
export const freightReferences=(charges:Charge[])=>[...new Set(charges.flatMap(c=>c.code===dray?[]:[c.ref,c.alternate??""]).filter(Boolean))];

// Only an absent legacy single or a verified empty stop can be set aside. A missing pallet value
// or a stop belonging to a multi-stop trip is not evidence of an empty run.
export function classifyEmptyOakStops(plan:FreightPlan,charges:Charge[],appointments:Appointment[]){
  const group=plan[truck];
  if(!group)return;
  group.pending=group.pending.filter(p=>{
    const rows=charges.filter(c=>c.code===truck&&c.ref===p.ref);
    const matches=appointments.filter(a=>a.ref===p.ref);
    if(rows.length===1&&!matches.length){
      const c=rows[0];
      if(c.legacyTruck&&c.method==="卡派"&&c.day&&!c.issue&&!c.rejected&&c.cents>0&&
        /^\d{7,15}$/.test(c.ref)&&c.point&&!c.trip?.block&&!c.trip?.sequence){
        (group.periodOnly??=[]).push({...p,reason:"原表单卸预约在源系统无记录，仅计周期支出，不分柜"});
        return false;
      }
    }
    if(rows.length!==1||matches.length!==1)return true;
    const c=rows[0],a=matches[0];
    if(c.issue||c.rejected||c.reportedPallets!==0||c.cents<=0||!["","-","1/1"].includes(c.trip?.sequence??"")||
      a.method!==(c.method??"卡派")||!matchesPoint(a,c.point)||!a.enabled||!a.completed||a.noLoad||a.cancelled||a.rejected||
      a.conflict||a.tripId||a.lines.length||a.headerPallets!==0)return true;
    (group.periodOnly??=[]).push({...p,reason:"单卸已完成，财务及源排车均为 0 板，无分柜明细，仅计周期支出"});
    return false;
  });
}

// Reviewed exceptions are charge-specific, not a postcode alias or an ISA alias.
const reviewedStops=[
  {day:"2026-08-07",trailer:"179",ref:"20260807001",point:"FL 33677",cents:145000,sourceRef:"20260807001",sourcePoint:"FL 34677",method:"私仓",pallets:4},
  {day:"2026-08-21",trailer:"631",ref:"20260821010",point:"XPB2",cents:120000,sourceRef:"72221058970",sourcePoint:"XPB2",method:"卡派",pallets:30},
];

function identify(c:Charge,appointments:Appointment[],notes:string[]) {
  if(c.legacyTruck&&c.trip?.day&&c.trip.trailer&&!appointments.some(a=>a.ref===c.ref&&matchesPoint(a,c.point))){
    const {day,trailer}=c.trip;
    // Six significant digits survived a scientific-notation export. Never use a
    // prefix alone, and do not replace a primary reference with a different stop.
    const rounded=/^\d{6}000000$/.test(c.ref)&&!appointments.some(a=>a.ref===c.ref);
    const corrected=reviewedStops.find(r=>r.day===day&&r.trailer===trailer&&r.ref===c.ref&&r.point===c.point&&r.cents===c.cents);
    if(rounded||corrected){
      const candidates=appointments.filter(a=>a.enabled&&a.lines.length&&a.day===day&&a.trailer===trailer&&!a.conflict&&
        matchesPoint(a,corrected?.sourcePoint??c.point)&&a.method===(corrected?.method??c.method)&&(corrected?
          a.ref===corrected.sourceRef&&a.lines.reduce((s,l)=>s+(l.pallets??0),0)===corrected.pallets:
          /^\d{12}$/.test(a.ref)&&Math.round(Number(a.ref)/1e6)*1e6===Number(c.ref)));
      if(candidates.length===1){
        const point=corrected?.sourcePoint??c.point;
        notes.push("送仓第 "+c.row+" 行 "+c.ref+" "+c.point+" 对应源预约 "+candidates[0].ref+" "+point);
        return {...c,ref:candidates[0].ref,point,method:candidates[0].method};
      }
    }
  }
  const self=c.code===pickup;
  const matches=appointments.filter(a=>(a.ref===c.ref||Boolean(c.alternate&&a.ref===c.alternate))&&matchesPoint(a,c.point));
  const methods=new Set(matches.map(a=>a.method));
  if(self && new Set(matches.map(a=>a.ref)).size>1)
    return {...c,issue:"Shipment ID 和 Shipment Ref ID 对应不同预约"};
  if(c.legacyTruck && methods.size>1)return {...c,issue:"同一预约号和目的地有多种派送方式"};
  if(self&&matches.length){
    const ref=matches[0].ref;
    if(methods.has("自提"))return {...c,ref,method:"自提"};
    // Only an exact reference, destination and completed outbound can bridge
    // Amazon's self-pickup invoice and the source's LTL method.
    if(methods.size===1&&methods.has("LTL")&&c.invoiceId?.trim()&&c.paidAt&&
      Number.isFinite(Date.parse(c.paidAt.replace(/\[.*\]$/,"")))){
      const active=matches.filter(a=>a.enabled&&a.lines.length);
      if(active.length===1&&active[0].shipped)return {...c,ref,method:"LTL"};
    }
  }
  if(c.legacyTruck&&methods.has("私仓"))return {...c,method:"私仓"};
  return c;
}

export function prepareFreight(charges:Charge[],totals:Record<string,number>,orders:Order[],appointments:Appointment[],
  savPoints?:Map<number,(string|null)[]>) {
  const adjusted={...totals},notes:string[]=[],directTransfers:SavDirectTransfer[]=[],kept:Charge[]=[];
  const normalized=charges.map(c=>{
    if(c.issue)return c;
    if(c.code!==dray)return identify(c,appointments,notes);
    if(!c.container||orders.some(o=>o.container===c.container))return c;
    const base=baseNumber(c);
    if(base===c.container||!orders.some(o=>o.container===base))return c;
    notes.push(c.ref+"第 "+c.row+" 行 "+c.container+" 对应源柜号 "+base);
    return {...c,container:base};
  });
  const invoices=new Map<string,number>();
  for(const c of normalized){
    const invoice=c.invoiceId?.trim().toUpperCase();
    if(c.code===pickup&&invoice)invoices.set(invoice,(invoices.get(invoice)??0)+1);
  }
  for(const c of normalized){
    if(c.issue||c.code===dray){kept.push(c);continue}
    const same=appointments.filter(a=>a.ref===c.ref&&matchesPoint(a,c.point)&&a.method===(c.method??(c.code===truck?"卡派":"自提")));
    const invoice=c.invoiceId?.trim().toUpperCase();
    if(c.code===pickup&&invoice&&invoices.get(invoice)!>1){
      kept.push({...c,issue:"财务自提发票号重复，不能重复分摊"});continue;
    }
    if(same.length===1&&same[0].noLoad&&!same[0].conflict&&c.cents>=0){
      adjusted[c.code]-=c.cents;
      notes.push((c.code===truck?"送仓":"自提")+"第 "+c.row+" 行 "+c.ref+" 取消未装，扣除 $"+(c.cents/100).toFixed(2));
      continue;
    }
    if(same.some(a=>a.noLoad)){
      kept.push({...c,issue:"取消记录与其他预约或收费信息冲突"});continue;
    }
    if(savPoints&&c.code===truck){
      const stop=resolveFreightStop(c,appointments);
      if("weights" in stop&&stop.appointment.lines.some(l=>l.mode==="direct_delivery")){
        const a=stop.appointment,w=stop.weights[0],pickupDate=a.lines[0].pickup;
        const destinations=savPoints.get(w.id);
        if(stop.weights.length!==1||a.tripId||a.rejected||c.rejected||!a.enabled||!pickupDate||c.cents<=0||
          (c.trip?.sequence&&!["-","1/1"].includes(c.trip.sequence))||w.container!==c.ref||!c.point||
          !destinations?.length||destinations.some(p=>p!==c.point)||normalized.filter(x=>x.code===truck&&x.ref===c.ref).length!==1){
          kept.push({...c,issue:"直送与拆柜混合、重复或目的仓不明，未转单柜送货价"});continue;
        }
        directTransfers.push({orderId:w.id,container:w.container,pickup:pickupDate,point:c.point,deliveryCents:c.cents,sourceRow:c.row});
        adjusted[truck]-=c.cents;
        notes.push("送仓第 "+c.row+" 行 "+c.ref+" 直送，仓库扣除 $"+(c.cents/100).toFixed(2)+"，转作该柜送货价");
        continue;
      }
    }
    kept.push(c);
  }
  for(const [code,total] of Object.entries(totals)){
    const detail=charges.filter(c=>c.code===code).reduce((n,c)=>n+c.cents,0);
    if(detail!==total)throw new Error(code+" 财务明细与科目金额不符：明细 $"+(detail/100).toFixed(2)+"，科目 $"+(total/100).toFixed(2));
    if(adjusted[code]<0)throw new Error(code+" 扣减后金额为负，未调整");
  }
  return {charges:kept,totals:adjusted,notes,directTransfers};
}
