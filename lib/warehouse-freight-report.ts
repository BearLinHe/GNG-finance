import { freightAccounts } from "./warehouse-freight";
import { dray,truck,pickup,type FreightPlan,type Held } from "./warehouse-freight-plan";

export function freightReport(plan:FreightPlan){
  type Row={orderId:number;container:string;amounts:Record<string,number>;total:number;lines:{code:string;ref:string;basis:string;cents:number}[]};
  const byOrder=new Map<number,Row>(),pending:(Held & {code:string})[]=[],periodOnly:(Held & {code:string})[]=[];
  for(const [code,g] of Object.entries(plan)){
    pending.push(...g.pending.map(p=>({...p,code})));
    periodOnly.push(...(g.periodOnly??[]).map(p=>({...p,code})));
    for(const [id,lines] of Object.entries(g.byOrder))for(const line of lines){
      const r:Row=byOrder.get(+id)??{orderId:+id,container:line.container,amounts:{},total:0,lines:[]};
      r.total+=line.cents;r.amounts[code]=(r.amounts[code]??0)+line.cents;r.lines.push({...line,code});byOrder.set(+id,r);
    }
  }
  const containers=[...byOrder.values()].sort((a,b)=>a.container.localeCompare(b.container)||a.orderId-b.orderId);
  return {containers,pending,periodOnly,periodOnlyCents:periodOnly.reduce((s,r)=>s+r.cents,0),
    assigned:containers.reduce((s,r)=>s+r.total,0),held:pending.reduce((s,r)=>s+r.cents,0)};
}

export function freightCsv(report:ReturnType<typeof freightReport>,view:"containers"|"pending"){
  const usd=(n:number)=>(n/100).toFixed(2);
  const rows=view==="containers"?[["柜号","源订单","提还柜 USD","卡派 USD","自提 USD","合计 USD"],
    ...report.containers.map(r=>[r.container,r.orderId,...[dray,truck,pickup].map(c=>usd(r.amounts[c]??0)),usd(r.total)])]:
    [["科目","财务原行","预约号 / 提还柜","目的仓","柜号","待核金额 USD","原因"],...report.pending.map(p=>[
      freightAccounts[p.code],p.row,p.ref,p.point??"",p.container??"",usd(p.cents),p.reason])];
  return "\uFEFF"+rows.map(row=>row.map(cell=>'"'+String(cell).replace(/^[=+@\-\t\r]/,m=>"'"+m).replaceAll('"','""')+'"').join(",")).join("\r\n");
}
