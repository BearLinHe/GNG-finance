import assert from "node:assert/strict";
import test from "node:test";
import {estimateSavDirect,savDirectTotal} from "../lib/sav-direct-price";

const rates=[{start:"2026-09-26",point:"JAX3",deliveryCents:65000},
  {start:"2026-10-26",point:"JAX3",deliveryCents:65000},{start:"2026-10-26",point:"MEM8",deliveryCents:255000}];
test("SAV direct charges one $300 pickup/return before markup",()=>{
  assert.equal(savDirectTotal(65000),123500);
  assert.equal(savDirectTotal(255000),370500);
  assert.equal(savDirectTotal(65005),123507);
  for(const amount of [NaN,0,-42,1.2])assert.throws(()=>savDirectTotal(amount));
});
test("requires one exact destination and uses the effective full price list",()=>{
  assert.deepEqual(estimateSavDirect("2026-10-26",[" mem8 ","MEM8"],rates),{...rates[2],totalCents:370500});
  for(const points of [[],["MEM8","JAX3"],["MEM8",null],["MEM8 extra"],["GA 31302"]])
    assert.ok("reason" in estimateSavDirect("2026-10-26",points,rates));
  assert.ok("reason" in estimateSavDirect("2026-10-25",["MEM8"],rates));
  assert.ok("reason" in estimateSavDirect(null,["JAX3"],rates));
  assert.ok("reason" in estimateSavDirect("2026-09-25",["JAX3"],rates));
});
