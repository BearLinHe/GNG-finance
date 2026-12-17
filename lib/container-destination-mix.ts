export type MixSite="sav"|"oak";
export const nonAmazonShareLabel=(site:MixSite)=>site==="sav"?"非 Amazon/Walmart 占比":"非 Amazon 占比";
export type MixMetric="pallets"|"volume"|"points";
export type MixKind="amazon"|"other"|"unknown";
export type DestinationRow={
  detail:boolean;header:boolean;locationId:string|null;label:string|null;locationType:string|null;
  received:number|null;estimated:number|null;volume:number|null;
};
const totals=()=>({pallets:0,volume:0,points:0});
function detailPallets(r:DestinationRow) {
  if (r.received !== null && r.received >= 0) return r.received;
  return r.estimated !== null && r.estimated > 0 ? r.estimated : null;
}
type Point=ReturnType<typeof totals>&{kind:MixKind;label:string;key:string;missing:ReturnType<typeof totals>};
function classify(type:string|null,site:MixSite):MixKind{
  switch(type?.trim().toLowerCase()){
    case "amazon":return "amazon";
    case "walmart":return site==="sav"?"amazon":"other";
    case "warehouse":case "composite":case "port":return "other";
    default:return "unknown";
  }
}
export function summarizeDestinations(rows:DestinationRow[],site:MixSite){
  const groups={amazon:totals(),other:totals(),unknown:totals()},all=totals(),missing=totals(),points=new Map<string,Point>();
  let estimatedLines=0,details=0,header=false;
  for(const r of rows){
    if(!r.detail&&!r.header)continue;
    if(r.detail)details++;
    header||=r.header;
    const label=r.label?.trim()||"",knownPoint=Boolean(r.locationId||label);
    const key=r.locationId?"id:"+r.locationId:label?"text:"+label.toUpperCase():"unknown";
    const kind=classify(r.locationType,site),existing=points.get(key);
    const point=existing??{key,label:label||(r.locationId?"仓点 #"+r.locationId:"未填写仓点"),kind,...totals(),missing:totals()};
    if(!existing&&knownPoint){point.points=1;groups[kind].points++;all.points++;}
    if(!knownPoint){missing.points++;point.missing.points++;}
    if(r.detail){
      const pallets=detailPallets(r);
      if(pallets!==null&&(r.received===null||r.received<0))estimatedLines++;
      const values={pallets,volume:r.volume!==null&&r.volume>0?r.volume:null};
      for(const metric of ["pallets","volume"] as const){
        const n=values[metric];
        if(n===null){missing[metric]++;point.missing[metric]++;}
        else{groups[kind][metric]+=n;all[metric]+=n;point[metric]+=n;}
      }
    }
    points.set(key,point);
  }
  return {all,groups,missing,estimatedLines,details,header,points:[...points.values()].sort((a,b)=>a.label.localeCompare(b.label))};
}
export type DestinationMix=ReturnType<typeof summarizeDestinations>;

// Match the pallet tab, including its handling of partially known non-Amazon quantities.
export function nonAmazonPalletPercent(mix: DestinationMix): number | null {
  const total = mix.all.pallets, other = mix.groups.other.pallets;
  if (!total || (!other && mix.points.some(p => p.kind === "other" && p.missing.pallets > 0))) return null;
  return Number((100 * other / total).toFixed(1));
}

export type DispatchDetail = DestinationRow & { completed: boolean; dispatched: number };
export type DestinationMetrics = {
  nonAmazonPct: number | null;
  completionPct: number | null;
  totalPallets: number | null;
  dispatchedPallets: number | null;
};
export const emptyDestinationMetrics: DestinationMetrics = {
  nonAmazonPct:null, completionPct:null, totalPallets:null, dispatchedPallets:null
};

export function destinationMetrics(rows: DispatchDetail[], site: MixSite): DestinationMetrics {
  const mix = summarizeDestinations(rows, site);
  const nonAmazonPct = nonAmazonPalletPercent(mix);
  const totalPallets = mix.all.pallets;
  if (!totalPallets || mix.missing.pallets) return { ...emptyDestinationMetrics, nonAmazonPct };
  // A re-delivery for one detail cannot cover undelivered pallets on another.
  let dispatchedPallets = 0;
  for (const row of rows) {
    if (!row.detail) continue;
    const count = detailPallets(row)!;
    dispatchedPallets += row.completed ? count : Math.min(count, Math.max(0, row.dispatched));
  }
  const completionPct = dispatchedPallets ? Number((100 * totalPallets / dispatchedPallets).toFixed(1)) : null;
  return { nonAmazonPct, completionPct, totalPallets, dispatchedPallets };
}
