import assert from "node:assert/strict";
import test from "node:test";
import {directQuoteCents,matchDirectQuote,quoteBasis,type DirectQuote} from "../lib/oak-direct-quote";

const mcc:DirectQuote={version:"v1",source:"仓点报价",startsOn:"2026-12-09",destination:"MCC1",
  tripCents:61200,gateCents:6000,drayCents:12000,chassisCents:12000,storageCents:6000,markupPercent:30};
const sck:DirectQuote={...mcc,destination:"SCK8",tripCents:44000};
const target={orderId:1,container:"BOX",day:"2026-12-09"};

test("warehouse quote applies markup to all five components once, in cents",()=>{
  assert.equal(directQuoteCents(mcc),126360);
  assert.equal(directQuoteCents(sck),104000);
  assert.match(quoteBasis(mcc),/MCC1.*612\.00.*1\.3/);
});
test("automatic pricing needs one known point and an effective sheet",()=>{
  const match=(points:(string|null)[],day=target.day)=>matchDirectQuote({...target,day,points},[mcc,sck]);
  assert.equal(match([" sck8 ","SCK8"]),sck);
  for(const points of [[],[null],["SCK8",null],["SCK8","MCC1"],["SCK8A"]])assert.equal(match(points),undefined);
  assert.equal(match(["MCC1"],"2026-12-08"),undefined);
});
test("future rate sheets do not reprice old orders or restore removed destinations",()=>{
  const next={...sck,version:"v2",startsOn:"2027-01-01",tripCents:45000};
  const rates=[next,mcc,sck];
  assert.equal(matchDirectQuote({...target,points:["SCK8"]},rates),sck);
  assert.equal(matchDirectQuote({...target,day:next.startsOn,points:["SCK8"]},rates),next);
  assert.equal(matchDirectQuote({...target,day:next.startsOn,points:["MCC1"]},rates),undefined);
});
