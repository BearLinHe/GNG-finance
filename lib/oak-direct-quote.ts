export type DirectQuote = {
  version:string; source:string; startsOn:string; destination:string; tripCents:number;
  gateCents:number; drayCents:number; chassisCents:number; storageCents:number; markupPercent:number;
};
export type DirectQuoteTarget = {
  orderId:number; container:string; day:string; points:(string|null)[];
};

export function directQuoteCents(q:DirectQuote) {
  const parts=[q.tripCents,q.gateCents,q.drayCents,q.chassisCents,q.storageCents];
  if(!parts.every(n=>Number.isSafeInteger(n)&&n>=0)||!Number.isInteger(q.markupPercent)||q.markupPercent<0)
    throw new Error("直送报价金额无效");
  return Math.round(parts.reduce((sum,n)=>sum+n,0)*(100+q.markupPercent)/100);
}

// The effective version is a complete rate sheet: do not fall back to a retired point.
export function matchDirectQuote(target:DirectQuoteTarget,quotes:DirectQuote[]) {
  const points=new Set(target.points.map(p=>p?.trim().toUpperCase()||""));
  if(points.size!==1||points.has("")||!target.day)return undefined;
  const latest=quotes.reduce((v,q)=>q.startsOn<=target.day&&q.startsOn>v?q.startsOn:v,"");
  return quotes.find(q=>q.startsOn===latest&&points.has(q.destination));
}

export function quoteBasis(q:DirectQuote) {
  const usd=(c:number)=>"$"+(c/100).toFixed(2);
  return `${q.source} · HW → ${q.destination} ·（送货 ${usd(q.tripCents)} + 门费 ${usd(q.gateCents)} + 提还柜 ${usd(q.drayCents)} + 车架 ${usd(q.chassisCents)} + 仓储 ${usd(q.storageCents)}）× ${(100+q.markupPercent)/100}`;
}
