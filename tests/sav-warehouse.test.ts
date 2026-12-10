import assert from "node:assert/strict";
import test from "node:test";
import { planSavLedger,savExpenseLines,shareCents } from "../lib/sav-warehouse-ledger";
import { truck } from "../lib/warehouse-freight-plan";
import { readWorkspaceNavigation,workspaceNavigationUrl } from "../lib/workspace-navigation";

test("SAV freight spans unload periods; shared costs do not; every cent has a destination",()=>{
  const members=[{id:1,container:"A",unload:"2026-10-05"},{id:2,container:"B",unload:"2026-10-06"}];
  const ledger=planSavLedger({start:"2026-09-26",end:"2026-10-25",cost:1102,expense:0,
    shared:[{code:"108.2.4",label:"人工",cents:101}],totals:{[truck]:1001},
    charges:[{code:truck,ref:"r",row:2,method:"私仓",point:"GA 31326",cents:1000},{code:truck,ref:"unknown",point:"GA 31326",row:3,cents:1}]
  },"SAV.xlsx",members,[],[{id:"x",ref:"r",method:"私仓",point:"GA 31326",enabled:true,completed:false,rejected:true,
    lines:[{id:1,container:"A",pallets:1},{id:3,container:"C",pallets:2}]}]);
  const total=(id:number)=>savExpenseLines([ledger],id).reduce((s,l)=>s+l.cents,0);
  assert.equal(total(1),333+51);assert.equal(total(2),50);assert.equal(total(3),667);
  assert.deepEqual(savExpenseLines([ledger],1).map(l=>l.accountCode),["108.2.1.2","108.2.4"]);
  assert.equal(total(1)+total(2)+total(3)+ledger.freight[truck].pending[0].cents,1102);
  assert.throws(()=>shareCents(101,0,0));
});
test("SAV warehouse and direct tabs keep their navigation independent from OAK on refresh",()=>{
  for(const query of ["?module=sav&tab=container&containerKind=direct_delivery","?module=sav&tab=fees&standardCategory=warehouse","?module=sav&tab=initial&initialKind=unload"]){
    const nav=readWorkspaceNavigation(query);
    assert.equal(workspaceNavigationUrl("http://localhost",nav),"/"+query);
  }
});
