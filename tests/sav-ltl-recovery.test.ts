import assert from "node:assert/strict";
import test from "node:test";
import {emptySavStops,recoverSavLtl,type LtlEvidence} from "../lib/sav-ltl-recovery";
import {truck,type Allocation,type Appointment,type Charge} from "../lib/warehouse-freight-plan";

function fixture(transfer=false){
  const day="2027-02-22",trailer=transfer?"305":"26尺";
  const charges:Charge[]=(transfer?[20000,20000,125000]:[115000,20000,20000]).map((cents,i)=>({
    code:truck,ref:"2027022200"+i,point:"GA 3000"+i,row:i+1,cents,method:"私仓",reportedPallets:0,
    trip:{day,trailer,driver:"",sequence:transfer?"":(i+1)+"/3"}
  }));
  const apps:Appointment[]=charges.map((c,i)=>({
    id:String(i),ref:c.ref,point:c.point!,day,trailer,method:"私仓",enabled:true,completed:false,rejected:false,
    headerPallets:0,lines:[],tripId:transfer?null:"SAV-run",stop:transfer?null:i+1
  }));
  const originals:LtlEvidence[]=apps.map((a,i)=>({
    id:a.id,ref:a.ref,day,location:"L"+i,notes:"",warehouseNote:transfer?"3/3 先送倒货仓":"",shipped:false,lines:[]
  }));
  const deliveries:LtlEvidence[]=originals.map((o,i)=>({
    id:"d"+i,ref:"LTL-"+i,location:o.location,day:"2027-02-25",notes:"",warehouseNote:"",shipped:true,
    lines:[{id:i+1,container:"ABCD123456"+i,pallets:[5,2,1][i],notes:""}]
  }));
  if(transfer){
    originals[0].notes="ABCD1234560 XH27021500001送倒货仓";
    deliveries[0].lines[0].notes="XH27021500001";
    deliveries[1].notes=originals[1].ref+" 送倒货仓";
    deliveries[0].location=deliveries[1].location="DEPOT";
    deliveries[1].lines[0].pallets=1;
    deliveries[2].lines=[{...deliveries[0].lines[0],notes:"XH27021500003",pallets:4}];
    deliveries[2].day="2027-02-23";
  }
  const group:Allocation={byOrder:{},totalCents:charges.reduce((n,c)=>n+c.cents,0),
    pending:charges.map(c=>({...c,reason:"无分柜明细"}))};
  function run(){
    const empty=emptySavStops(group,charges,apps);
    recoverSavLtl(group,charges,apps,empty,[...originals,...deliveries]);
    const lines=Object.values(group.byOrder).flat();
    assert.equal([...lines,...group.pending].reduce((n,l)=>n+l.cents,0),group.totalCents);
    return lines.map(l=>l.cents);
  }
  return {charges,apps,originals,deliveries,group,run};
}
test("SAV transfer notes link cargo and original appointment; same container is pooled before splitting",()=>{
  const {group,run}=fixture(true);
  assert.deepEqual(run(),[148500,16500]);
  assert.deepEqual(group.pending,[]);
  assert.match(group.byOrder[1][0].basis,/LTL-0 5 板、LTL-2 4 板.*9\/10/);
  assert.deepEqual(run(),[148500,16500]);
});
test("a complete run can be traced to unique locations on a single later LTL dispatch date",()=>{
  const {run,group}=fixture();
  assert.deepEqual(run(),[96875,38750,19375]);
  assert.equal(group.pending.length,0);
});
test("an incomplete, already charged, ambiguous or unverified LTL match never partially clears a run",()=>{
  for(const change of [
    f=>{f.deliveries[1].location="OTHER"},
    f=>{f.deliveries[0].day="2027-03-09"},
    f=>{f.deliveries[0].day="2027-02-24"},
    f=>{f.deliveries[0].shipped=false},
    f=>{f.deliveries[0].lines[0].pallets=0},
    f=>{f.deliveries[0].lines[0].id=null},
    f=>{f.deliveries.push({...f.deliveries[1],ref:"another",id:"new"})},
    f=>{f.deliveries[2].ref=f.deliveries[1].ref},
    f=>{f.deliveries.pop()},
    f=>{f.charges.push({...f.charges[2],ref:f.deliveries[0].ref})},
    f=>{f.apps[0].headerPallets=1},
    f=>{f.apps[1].cancelled=true},
    f=>{f.charges[1].reportedPallets=undefined},
    f=>{f.apps[1].stop=1},
    f=>{f.apps[1].lines=[{id:4,container:"C",pallets:1}]}
  ] as ((f:ReturnType<typeof fixture>)=>void)[]){
    const f=fixture();change(f);assert.deepEqual(f.run(),[]);assert.equal(f.group.pending.length,3);
  }
});
test("an ungrouped transfer requires full vehicle evidence and cargo anchors",()=>{
  const a=fixture(true);a.originals[0].warehouseNote="倒货仓";assert.deepEqual(a.run(),[]);
  const b=fixture(true);b.deliveries[0].lines[0].notes="XH27021500002";assert.deepEqual(b.run(),[]);
  const c=fixture(true);c.deliveries[2].lines[0].id=4;assert.deepEqual(c.run(),[]);
  const d=fixture(true);d.deliveries[2].lines[0].notes="XH27021500001";assert.deepEqual(d.run(),[]);
});
