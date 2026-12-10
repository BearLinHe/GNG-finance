import assert from "node:assert/strict";
import test from "node:test";
import {buildSavFreightPlan} from "../lib/sav-multistop";
import type {SavCharge} from "../lib/sav-warehouse-book";
import {truck,pickup,type Appointment} from "../lib/warehouse-freight-plan";

const stop=(i:number,n:number,cents:number):SavCharge=>({row:i+1,code:truck,ref:"r"+i,point:"P"+i,method:"私仓",cents,
  trip:{day:"2026-10-16",trailer:"236",driver:i===1?"Driver":"driver",sequence:i+"/"+n}});
const appt=(c:SavCharge,weights:[number,number][]):Appointment=>({id:c.ref,ref:c.ref,method:c.method!,point:c.point!,enabled:true,completed:false,rejected:false,
  lines:weights.map(([id,pallets])=>({id,container:"C"+id,pallets}))});
const plan=(cs:SavCharge[],as:Appointment[])=>buildSavFreightPlan(cs,{[truck]:cs.filter(c=>c.code===truck).reduce((s,c)=>s+c.cents,0),
  [pickup]:cs.filter(c=>c.code===pickup).reduce((s,c)=>s+c.cents,0)},[],as);

test("five stops pool all prices and weigh each container's pallets across appointments, never equal by stop",()=>{
  const cs=[110000,20000,20000,20000,20000].map((v,i)=>stop(i+1,5,v));
  const as=[appt(cs[0],[[1,1],[2,2]]),appt(cs[1],[[1,3]]),appt(cs[2],[[3,1]]),appt(cs[3],[[2,2]]),appt(cs[4],[[1,1]])];
  const g=plan(cs,as)[truck];
  assert.equal(g.totalCents,190000);assert.deepEqual(g.pending,[]);
  assert.deepEqual(Object.values(g.byOrder).map(v=>v.map(l=>l.cents)),[[95000],[76000],[19000]]);
  assert.equal(g.byOrder[1][0].ref,"r1、r2、r5");assert.match(g.byOrder[1][0].basis,/5 卸整趟 \$1900.00.*本柜排车板数 5\/10/);
});
test("trip remainder cents are deterministic; pickups and other trucks stay separate",()=>{
  const cs=[stop(1,2,2),stop(2,2,2)];
  const single={...stop(3,1,10),trip:{...cs[0].trip!,trailer:"237",sequence:""}};
  const self={...stop(4,1,9),code:pickup,method:"自提"};
  const as=[appt(cs[0],[[3,1],[1,1]]),appt(cs[1],[[2,1]]),appt(single,[[8,1]]),appt(self,[[9,1]])];
  const g=plan([...cs,single,self],as);
  assert.deepEqual(Object.values(g[truck].byOrder).map(v=>v[0].cents),[2,1,1,10]);assert.equal(g[pickup].byOrder[9][0].cents,9);
});
test("a missing stop, ambiguous trip or unusable appointment holds the whole trip at its original charges",()=>{
  const cs=[stop(1,2,120000),stop(2,2,20000)],as=cs.map(c=>appt(c,[[1,3]]));
  for(const [rows,trips] of [
    [[cs[0]],as],[cs,[as[0]]],[cs,[...as,{...as[1],id:"extra"}]],[cs,[as[0],appt(cs[1],[[1,0]])]],
    [[cs[0],{...cs[1],ref:cs[0].ref}],as],[[cs[0],{...cs[1],trip:{...cs[1].trip!,sequence:"1/2"}}],as],
    [[cs[0],{...cs[1],trip:{...cs[1].trip!,driver:"other"}}],as]
  ] as [SavCharge[],Appointment[]][]){
    const g=plan(rows,trips)[truck];assert.deepEqual(g.byOrder,{});assert.deepEqual(g.pending.map(v=>v.cents),rows.map(c=>c.cents));
    assert.ok(g.pending.every(v=>v.reason.includes("多卸整车待核")));
  }
});
