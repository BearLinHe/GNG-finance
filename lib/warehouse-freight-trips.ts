import {allocateFreightCents,appointmentWeights,buildFreightPlan,matchesPoint,resolveFreightStop,truck,
  type Allocation,type Appointment,type Order,type Charge} from "./warehouse-freight-plan";

// A unique enabled ISA can locate a trip even when its stop has no pallet lines.
// Validate the method, destination and all weights before assigning any money.
function sourceTrip(c:Charge,appointments:Appointment[]){
  const matches=appointments.filter(a=>a.ref===c.ref&&a.enabled);
  if(matches.length===1)return matches[0].tripId;
  const match=resolveFreightStop(c,appointments);
  return "appointment" in match?match.appointment.tripId:null;
}

function sameStop(c:Charge,a:Appointment,size:number){
  if(a.method!==(c.method??"卡派"))return false;
  if(matchesPoint(a,c.point))return true;
  // Some private stops have only a state; require corroborating sequence and state.
  return a.method==="私仓" && !a.point && !!a.zip && /^[A-Z]{2}$/.test(a.zip)
    && c.point?.split(/\s+/).includes(a.zip) && c.trip?.sequence===a.stop+"/"+size;
}

function validSequence(stops:Charge[],merged:boolean,omitFirst:boolean){
  const seq=stops.map(c=>c.trip!.sequence.match(/^([1-9]\d*)\/([1-9]\d*)$/));
  const count=Number(seq[0]?.[2]);
  if(seq.some(m=>!m||Number(m[2])!==count||Number(m[1])>count))return false;
  const indexes=new Set(seq.map(m=>Number(m![1])));
  if(indexes.size+(omitFirst?1:0)!==count||omitFirst&&indexes.has(1))return false;
  for(const index of indexes){
    const rows=stops.filter((_,i)=>Number(seq[i]![1])===index);
    if(rows.length>1&&(!merged||new Set(rows.map(c=>c.point)).size!==1||rows.filter(c=>c.cents!==0).length!==1))return false;
  }
  return true;
}

const normal=(v:string)=>v.normalize("NFKC").trim().toUpperCase();
const hasTripField=(v:string)=>Boolean(v&&!/^(?:-|—|无|未知|N\/A)$/i.test(v));
const money=(c:number)=>"$"+(c/100).toFixed(2);

// Two verified trailer discrepancies in the old merged-cell register.
// They cannot be generalized to other dates, trailers or appointments.
function reviewedTrailer(c:Charge,a:Appointment){
  const t=c.trip;
  if(!t?.block||!c.legacyTruck||a.day!==t.day||a.tripId||a.ref!==c.ref)return false;
  return (t.day==="2026-08-07"&&t.trailer==="631"&&t.sequence==="1/4"&&c.ref==="61895175"&&a.trailer==="637"&&c.cents===20000)||
    (t.day==="2026-08-21"&&t.trailer==="503"&&t.sequence==="1/3"&&c.ref==="20260821001"&&a.trailer==="503-3"&&c.cents===20000);
}

function allocateTrip(stops:Charge[],appointments:Appointment[],counts:Map<string,number>,group:Allocation,source?:Appointment[]){
  const trip=stops[0].trip,total=stops.reduce((s,c)=>s+c.cents,0);
  const days=new Set(stops.map(c=>c.trip?.day)),drivers=new Set(stops.map(c=>normal(c.trip?.driver??"")));
  const label=source?"源车次 "+source[0].tripId:[[...days].join("/"),trip?.trailer&&"车 "+trip.trailer,[...drivers].join("/")].filter(Boolean).join(" · ");
  group.totalCents+=total;
  function hold(reason:string){
    for(const c of stops)group.pending.push({row:c.row,ref:c.ref,point:c.point,cents:c.cents,reason:"多卸整车待核 · "+label+" · "+reason});
  }
  const charged=new Map<Charge,Appointment>();
  if(source){
    if(source.some(a=>a.conflict)||source.some(a=>a.stop!=null)&&source.some((a,i)=>a.stop!==i+1))
      return hold("源车次卸序重复或缺失");
    for(const c of stops){
      const matches=source.filter(a=>a.ref===c.ref&&sameStop(c,a,source.length));
      if(matches.length!==1)return hold(c.ref+"：源车次预约、方式或目的仓不唯一");
      charged.set(c,matches[0]);
    }
    const covered=new Set(charged.values());
    for(const a of source){
      if(covered.has(a)||a.noLoad)continue;
      if(!(a.rejected||a.completed||a.shipped)||!a.ref||!a.lines.length||!["卡派","私仓"].includes(a.method))
        return hold("源车次另有未核实卸点 "+a.ref);
      // The other stop rode on this truck, but adds no new finance charge.
      charged.set({row:stops[0].row,code:truck,ref:a.ref,cents:0,method:a.method,point:a.point||a.zip},a);
    }
  }else{
    if(!trip||stops.some(c=>!c.trip||![c.trip.day,c.trip.driver].every(hasTripField)))return hold("缺送货日期或司机");
    const merged=!!trip.block&&stops.length>1&&stops.every(c=>c.legacyTruck&&c.trip?.block===trip.block);
    for(const c of stops){
      if(merged&&c.emptyStop){
        const empty=appointments.filter(a=>a.enabled&&a.ref===c.ref&&matchesPoint(a,c.point)&&a.method===c.method);
        if(empty.length===1&&empty[0].headerPallets===0&&!empty[0].lines.length){
          charged.set(c,empty[0]);continue;
        }
      }
      const stop=resolveFreightStop(c,appointments);
      if("reason" in stop)return hold("财务第 "+c.row+" 行 "+c.ref+"："+stop.reason);
      charged.set(c,stop.appointment);
    }
    const members=[...charged.values()];
    const trailer=trip.trailer||members[0].trailer;
    // Merged trailer cells can span dates and a driver change. Check each
    // appointment against its own day; a trailer suffix must be its unload index.
    const trailerMatches=(c:Charge,a:Appointment)=>a.trailer===trailer||
      (merged&&/^\d+\//.test(c.trip!.sequence)&&a.trailer===trailer+"-"+c.trip!.sequence.split("/")[0]);
    if(merged&&[...charged].some(([c,a])=>a.trailer&&!trailerMatches(c,a)&&!reviewedTrailer(c,a)))
      return hold("合并车号与源排车不一致");
    const verified=merged&&!!trailer&&[...charged].every(([c,a])=>a.day===c.trip!.day&&!a.conflict&&
      (!c.trip!.trailer||c.trip!.trailer===trailer)&&trailerMatches(c,a));
    if(!trailer||!trip.trailer&&!verified)return hold("缺车号");
    const ids=new Set(members.map(a=>a.tripId||""));
    if((!verified&&(days.size>1||drivers.size>1||ids.size>1))||
        (ids.size>1&&members.some(a=>a.tripId&&!a.tripId.startsWith("GG"))))
      return hold("同组预约分属不同源车次");
    const noIndex=verified&&stops.every(c=>c.trip!.sequence==="卸序待核");
    const cancelledFirst=verified&&appointments.filter(a=>a.day===trip.day&&a.trailer===trailer&&a.cancelled&&!counts.has(a.ref)&&!members.includes(a)).length===1;
    if(!noIndex&&!validSequence(stops,merged,false)&&!(cancelledFirst&&validSequence(stops,merged,true)))
      return hold("卸货顺序不完整或有重复："+stops.map(c=>c.trip!.sequence||"未填写").join("、"));
  }
  const loads=new Map<number,{id:number;container:string;pallets:number;stops:Charge[]}>();
  let rejected=false;
  for(const [c,a] of charged){
    if(c.issue||(counts.get(c.ref)??0)!==(stops.includes(c)?1:0))return hold("财务第 "+c.row+" 行："+(c.issue||"预约重复，无法区分收费趟次"));
    // An explicit zero stop on the verified truck adds its fee, not weight.
    // Never infer zero from blank cells. An all-zero trip is still held below.
    const matchedStop=source&&a.enabled&&a.trailer&&a.trailer===c.trip?.trailer&&
      a.day===c.trip.day&&a.stop&&c.trip.sequence===a.stop+"/"+source.length;
    if(a.headerPallets===0&&!a.conflict&&(
      !a.lines.length&&c.emptyStop ||
      source&&c.reportedPallets===0&&(
        a.completed&&!a.lines.length ||
        matchedStop&&a.lines.every(l=>l.id&&l.container&&l.pallets===0)
      )
    ))continue;
    const stop=appointmentWeights(a);
    if("reason" in stop)return hold("财务第 "+c.row+" 行 "+c.ref+"："+stop.reason);
    rejected ||= a.rejected||!!c.rejected;
    for(const w of stop.weights){
      const load=loads.get(w.id)??{...w,pallets:0,stops:[]};
      load.pallets+=w.pallets;load.stops.push(c);loads.set(w.id,load);
    }
  }
  const weights=[...loads.values()],pallets=weights.reduce((s,w)=>s+w.pallets,0);
  if(!pallets)return hold("整车没有有效排车板数");
  const stopCount=!source&&stops.every(c=>c.trip!.sequence.includes("/"))?new Set(stops.map(c=>c.trip!.sequence)).size:charged.size;
  const basis=label+" · "+stopCount+" 卸整趟 "+money(total)+" · 财务行 "+stops.map(c=>c.row).join("、")+(rejected?" · 含拒收排车板数":"");
  for(const w of allocateFreightCents(total,weights)){
    const own=loads.get(w.id)!.stops;
    (group.byOrder[w.id]??=[]).push({row:own[0].row,ref:own.map(c=>c.ref).join("、"),point:[...new Set(own.map(c=>c.point))].join("、"),
      container:w.container,cents:w.cents,basis:basis+" · 本柜排车板数 "+w.pallets+"/"+pallets});
  }
}

export function buildTripFreightPlan(charges:Charge[],totals:Record<string,number>,orders:Order[],appointments:Appointment[]){
  const trips=new Map<string,Charge[]>(),counts=new Map<string,number>();
  const byTrip=new Map<string,Appointment[]>(),sourceCharges=new Map<string,Charge[]>();
  for(const a of appointments)if(a.tripId&&(a.enabled||a.lines.length)){
    const list=byTrip.get(a.tripId)??[];list.push(a);byTrip.set(a.tripId,list);
  }
  for(const c of charges.filter(c=>c.code===truck)){
    counts.set(c.ref,(counts.get(c.ref)??0)+1);
    // Old GG batch labels were reused across different dates and trailers.
    const tripId=sourceTrip(c,appointments);
    const id=c.legacyTruck&&c.trip?.block&&tripId?.startsWith("GG")?null:tripId;
    if(id&&(byTrip.get(id)?.length??0)>1){
      const rows=sourceCharges.get(id)??[];rows.push(c);sourceCharges.set(id,rows);continue;
    }
    if(!c.trip)continue;
    const key=JSON.stringify(c.legacyTruck&&c.trip.block?["block",c.trip.block]:
      [c.trip.day,normal(c.trip.trailer),normal(c.trip.driver),c.trip.block]);
    const stops=trips.get(key)??[];stops.push(c);trips.set(key,stops);
  }
  const grouped=new Set<Charge>(),pool:Allocation={totalCents:0,byOrder:{},pending:[]};
  for(const [id,rows] of sourceCharges){
    for(const c of rows)grouped.add(c);
    allocateTrip(rows,appointments,counts,pool,byTrip.get(id)!.sort((a,b)=>(a.stop??0)-(b.stop??0)));
  }
  for(const stops of trips.values()){
    if(stops.every(c=>["","-","1/1"].includes(c.trip!.sequence)))continue;
    for(const c of stops)grouped.add(c);
    allocateTrip(stops,appointments,counts,pool);
  }
  if(!grouped.size)return buildFreightPlan(charges,totals,orders,appointments,{combinePaidPickupInvoices:true});
  const singles=charges.filter(c=>!grouped.has(c)).map(c=>c.code===truck&&counts.get(c.ref)!==1?
    {...c,issue:c.issue||"财务清单内重复，需区分收费趟次"}:c);
  const plan=buildFreightPlan(singles,{...totals,[truck]:totals[truck]-pool.totalCents},orders,appointments,{combinePaidPickupInvoices:true});
  const g=plan[truck];g.totalCents+=pool.totalCents;g.pending.push(...pool.pending);
  for(const [id,lines] of Object.entries(pool.byOrder))(g.byOrder[id]??=[]).push(...lines);
  if([...Object.values(g.byOrder).flat(),...g.pending].reduce((s,l)=>s+l.cents,0)!==totals[truck])throw new Error("整车分摊与送仓科目不符");
  return plan;
}
