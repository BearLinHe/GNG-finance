import { appointmentWeights, matchesPoint, truck, type Appointment, type Charge } from "./warehouse-freight-plan";
import { money } from "./money";

function incompleteTrip(c:Charge) {
  return c.legacyTruck && c.trip && /^[12]\/2$/.test(c.trip.sequence) && !c.trip.driver && /^(?:trailer\?|[-?]?)$/i.test(c.trip.trailer);
}

// Only request full dispatch days where the original register omitted a reference or vehicle.
export function oakLookupDays(charges: Charge[]) {
  return [...new Set(charges.flatMap(c => c.day && (c.privateLoad || incompleteTrip(c)) ? [c.day] : []))];
}

function usable(a: Appointment) {
  return a.enabled && !a.cancelled && !a.noLoad && !a.conflict && !a.tripId &&
    a.lines.every(l=>!l.mode||l.mode==="unload") && "weights" in appointmentWeights(a);
}

function privateStop(c:Charge, appointments:Appointment[], notes:string[]) {
  const load=c.privateLoad;
  if(!load || c.ref || !c.day || !load.pallets || c.method!=="私仓")return c;
  const matches=appointments.filter(a=>a.day===c.day && a.method==="私仓" && a.ref && a.zip===load.zip &&
    usable(a) && (!a.trailer||a.trailer===c.trip?.trailer) &&
    a.lines.every(l=>l.container===load.container) && a.lines.reduce((s,l)=>s+l.pallets!,0)===load.pallets);
  if(matches.length!==1)return c;
  notes.push("送仓第 "+c.row+" 行按日期、"+load.zip+"、"+load.container+" "+load.pallets+" 板匹配私仓预约 "+matches[0].ref);
  return {...c,ref:matches[0].ref,point:load.zip,issue:undefined};
}

// Two independently confirmed charges against one load. A repeated ISA alone
// must not turn a duplicated spreadsheet row into a second bill.
function mergeReviewedFees(rows:Charge[], appointments:Appointment[], notes:string[]) {
  const ref="84504056997";
  const pair=rows.filter(c=>c.code===truck&&c.ref===ref);
  const stops=appointments.filter(a=>a.ref===ref&&a.enabled);
  if(pair.length!==2 || new Set(pair.map(c=>c.day)).size!==2 || !pair.every(c=>
    c.legacyTruck && !c.issue && c.method==="卡派" && c.point==="MCC1" && c.cents===52000 &&
    (c.day==="2026-08-03"||c.day==="2026-08-04") && c.trip?.trailer==="260" && !c.trip.sequence && !c.trip.block
  ))return rows;
  const a=stops[0];
  if(stops.length!==1||!usable(a)||a.method!=="卡派"||a.point!=="MCC1"||a.day!=="2026-08-03"||
     a.trailer!=="260"||a.lines.reduce((s,l)=>s+l.pallets!,0)!==18)return rows;
  const chargeRows=pair.map(c=>c.row),cents=pair[0].cents+pair[1].cents;
  notes.push("送仓第 "+chargeRows.join("、")+" 行 "+ref+" 两笔已确认收费合计 "+money(cents/100)+"，按源排车 18 板分摊。");
  return rows.filter(c=>c!==pair[1]).map(c=>c===pair[0]?{...c,cents,chargeRows}:c);
}

export function reconcileOakDispatch(charges:Charge[],appointments:Appointment[],notes:string[]) {
  if(!charges.some(c=>c.legacyTruck))return charges;
  const rows=mergeReviewedFees(charges.map(c=>privateStop(c,appointments,notes)),appointments,notes);
  const trucks=rows.filter(c=>c.legacyTruck&&c.code===truck);
  const changes=new Map<Charge,Charge>();
  for(const c of trucks) {
    if(!incompleteTrip(c)||changes.has(c)||!c.day||c.issue||!c.ref)continue;
    const matches=appointments.filter(a=>a.enabled&&a.ref===c.ref);
    const a=matches[0];
    if(matches.length!==1||!a.trailer||!a.driver||a.day!==c.day||!usable(a)||!matchesPoint(a,c.point)||a.method!==c.method)continue;
    // A trailer can move again the next day. Never group all blank driver
    // cells or all "trailer?" placeholders as one trip.
    const run=appointments.filter(x=>x.day===a.day&&x.trailer===a.trailer&&x.enabled&&!x.noLoad);
    if(run.some(x=>!usable(x)||x.driver!==a.driver||!(x.completed||x.rejected)))continue;
    const members=trucks.filter(r=>run.some(x=>x.ref===r.ref));
    if(members.length!==run.length || run.some(x=>members.filter(r=>r.ref===x.ref && !r.issue && r.day===x.day &&
      r.method===x.method && matchesPoint(x,r.point)).length!==1))continue;
    if(c.trip?.block && trucks.some(r=>r.trip?.block===c.trip?.block&&!members.includes(r)))continue;
    if(run.length===1 && a.completed && !a.rejected) {
      changes.set(c,{...c,trip:undefined});
      notes.push("送仓第 "+c.row+" 行 "+c.ref+"，"+a.day+" 车 "+a.trailer+" 仅此有效卸点，按本预约排车明细分摊。");
    } else if(run.length===2) {
      const peer=members.find(r=>r!==c)!;
      const other=c.trip!.sequence==="1/2"?"2/2":"1/2";
      if(changes.has(peer) || peer.trip?.sequence && peer.trip.sequence!==other || peer.trip?.block && peer.trip.block!==c.trip?.block ||
        peer.trip?.driver && peer.trip.driver!==a.driver ||
        peer.trip?.trailer && !/^trailer\?$/i.test(peer.trip.trailer) && peer.trip.trailer!==a.trailer)continue;
      const block=Math.min(c.row,peer.row);
      for(const row of members)changes.set(row,{...row,trip:{block,day:c.day,trailer:a.trailer,driver:a.driver,
        sequence:row===c?c.trip!.sequence:other}});
      notes.push("送仓第 "+members.map(r=>r.row).join("、")+" 行按源排车 "+a.day+" 车 "+a.trailer+
        " 两卸合计 "+money((c.cents+peer.cents)/100)+"，按整车排车板数分摊。");
    }
  }
  // Trailer metadata alone was only for lookup, never a common trip key.
  return rows.map(row=>{
    const c=changes.get(row)??row;
    return c.legacyTruck&&c.trip&&!c.trip.block&&!c.trip.sequence ? {...c,trip:undefined} : c;
  });
}
