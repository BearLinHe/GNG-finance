import {allocateFreightCents,matchesPoint,truck,type Allocation,type Appointment,type Charge,type Held} from "./warehouse-freight-plan";

export type LtlStop = {
  charge:Held; delivery:string; id:number; container:string; pallets:number;
};

export type EmptyStop = {charge:Held; source:Appointment; day:string; trailer:string};
export type LtlEvidence = {
  id:string; ref:string; location:string|null; day:string; notes:string; warehouseNote:string;
  shipped:boolean; lines:{id:number|null;container:string|null;pallets:number|null;notes:string}[];
};

export function emptySavStops(group:Allocation,charges:Charge[],appointments:Appointment[]){
  const stops:EmptyStop[]=[];
  for(const p of group.pending){
    const rows=charges.filter(c=>c.code===truck&&c.ref===p.ref);
    const sources=appointments.filter(a=>a.ref===p.ref);
    if(rows.length!==1||sources.length!==1)continue;
    const [c]=rows,[a]=sources;
    if(c.issue||c.row!==p.row||c.cents!==p.cents||c.cents<=0||c.reportedPallets!==0||c.rejected||
      c.method!=="私仓"||a.method!==c.method||!matchesPoint(a,c.point)||!a.enabled||a.conflict||a.noLoad||
      a.cancelled||a.rejected||a.shipped||a.completed||a.headerPallets!==0||a.lines.length||
      !a.day||!a.trailer||a.day!==c.trip?.day||a.trailer!==c.trip.trailer)continue;
    stops.push({charge:p,source:a,day:a.day,trailer:a.trailer});
  }
  return stops;
}

const tokens=(notes:string):string[]=>notes.toUpperCase().match(/[A-Z0-9]+/g)??[];
const dayNumber=(day:string)=>Date.parse(day)/86400000;

function linkStop(stop:EmptyStop,original:LtlEvidence,deliveries:LtlEvidence[]){
  const labels=tokens(original.notes);
  const containers=labels.filter(x=>/^[A-Z]{4}\d{7}$/.test(x));
  const cargo=labels.filter(x=>/^[A-Z]{2,6}\d{8,}$/.test(x)&&!containers.includes(x));
  const matches=deliveries.flatMap(d=>{
    const gap=dayNumber(d.day)-dayNumber(stop.day);
    if(!(gap>=1&&gap<=7))return [];
    const explicit=tokens(d.notes).includes(stop.charge.ref);
    const byCargo=d.lines.some(l=>l.container&&containers.includes(l.container)&&cargo.some(x=>tokens(l.notes).includes(x)));
    const sameLocation=!!original.location&&original.location===d.location;
    return explicit||byCargo||sameLocation?[{d,strong:explicit||byCargo}]:[];
  });
  if(matches.length!==1)return;
  const [{d,strong}]=matches;
  if(!d.shipped||!d.ref||d.lines.length!==1||deliveries.some(other=>other!==d&&other.ref===d.ref))return;
  const [{id,container,pallets}]=d.lines;
  if(!id||!container||!pallets||!Number.isSafeInteger(pallets)||pallets<1||
    (cargo.length&&!strong)||
    (containers.length&&!containers.includes(container)))return;
  return {charge:stop.charge,id,container,pallets,delivery:d.ref,strong,day:d.day,location:original.location};
}

// Resolve whole runs only. The destination is the source location ID, never a ZIP.
// A location-only link needs independent evidence from the rest of the run.
export function recoverSavLtl(group:Allocation,charges:Charge[],appointments:Appointment[],stops:EmptyStop[],evidence:LtlEvidence[]){
  const originals=new Map(evidence.filter(e=>stops.some(s=>s.source.id===e.id)).map(e=>[e.id,e]));
  const deliveries=evidence.filter(e=>!originals.has(e.id));
  const trips=new Map<string,EmptyStop[]>(),claimed=new Set<string>();
  const links=new Map<EmptyStop,NonNullable<ReturnType<typeof linkStop>>>();
  const duplicates=new Set<string>();
  for(const s of stops){
    const key=s.source.tripId||JSON.stringify([s.day,s.trailer]);
    const trip=trips.get(key)??[];trip.push(s);trips.set(key,trip);
    const original=originals.get(s.source.id);
    if(!original||original.ref!==s.charge.ref||original.day!==s.day)continue;
    const link=linkStop(s,original,deliveries);
    if(!link)continue;
    if(claimed.has(link.delivery))duplicates.add(link.delivery);
    claimed.add(link.delivery);links.set(s,link);
  }
  const billed=new Set(charges.flatMap(c=>[c.ref,c.alternate]));
  for(const trip of trips.values()){
    trip.sort((a,b)=>a.charge.row-b.charge.row);
    const [{day,trailer,source}]=trip;
    if(trip.some(s=>!links.has(s)))continue;
    if(source.tripId){
      const siblings=appointments.filter(a=>a.tripId===source.tripId);
      if(siblings.length!==trip.length||siblings.some((_,i)=>!siblings.some(a=>a.stop===i+1)))continue;
    }else{
      // Older transfer trips have no trip ID; all rows must attest to the same
      // full stop count on one vehicle, with no extra charges for that run.
      const sameTruck=charges.filter(c=>c.code===truck&&c.trip?.day===day&&c.trip.trailer===trailer);
      if(sameTruck.length!==trip.length||trip.some(s=>{
        const note=originals.get(s.source.id)!.warehouseNote;
        const count=note.match(/\b\d+\s*\/\s*(\d+)\b/);
        return !note.includes("倒货仓")||Number(count?.[1])!==trip.length;
      }))continue;
    }
    const splits=trip.map(s=>links.get(s)!);
    if(splits.some(s=>duplicates.has(s.delivery)||billed.has(s.delivery)))continue;
    const sameDispatch=source.tripId&&trip.length>1&&trip.every(s=>s.day===day&&s.trailer===trailer)&&
      new Set(splits.map(s=>s.day)).size===1&&
      new Set(splits.map(s=>s.location)).size===trip.length;
    if(splits.some(s=>!s.strong&&!sameDispatch&&!splits.some(other=>other.strong&&other.id===s.id)))continue;
    splitRecoveredTrip(group,splits);
  }
}

// A later LTL dispatch supplies weights only. The only cost is the original
// finance charge, and repeated containers are rounded once per original run.
export function splitRecoveredTrip(group:Allocation,stops:LtlStop[]) {
  const originals=new Set(stops.map(s=>s.charge));
  if(!stops.length||originals.size!==stops.length||new Set(stops.map(s=>s.delivery)).size!==stops.length||
    stops.some(s=>!group.pending.includes(s.charge)||!s.delivery||!s.id||!s.container||
      !Number.isSafeInteger(s.pallets)||s.pallets<=0||s.charge.cents<0))
    throw new Error("LTL 分摊依据不完整或原费用已处理");
  const cents=stops.reduce((sum,s)=>sum+s.charge.cents,0);
  const pallets=stops.reduce((sum,s)=>sum+s.pallets,0);
  const byOrder=new Map<number,{id:number;container:string;pallets:number}>();
  for(const {id,container,pallets} of stops){
    const w=byOrder.get(id)??{id,container,pallets:0};
    if(container!==w.container)throw new Error("LTL 排车柜号不一致");
    w.pallets+=pallets;
    byOrder.set(id,w);
  }
  const basis="原预约 0 板 · 按后续 LTL 排车分摊 · 财务行 "+stops.map(s=>s.charge.row).join("、")+
    " · 整趟 $"+(cents/100).toFixed(2);
  for(const w of allocateFreightCents(cents,[...byOrder.values()])){
    const own=stops.filter(s=>s.id===w.id);
    (group.byOrder[w.id]??=[]).push({
      row:own[0].charge.row,ref:own.map(s=>s.charge.ref).join("、"),point:own.map(s=>s.charge.point).join("、"),
      container:w.container,cents:w.cents,basis:basis+" · "+own.map(s=>s.delivery+" "+s.pallets+" 板").join("、")+
        " · 本柜排车板数 "+w.pallets+"/"+pallets
    });
  }
  group.pending=group.pending.filter(p=>!originals.has(p));
}
