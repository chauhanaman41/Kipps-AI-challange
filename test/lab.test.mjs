import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {createLab} from "../scripts/lab.mjs";

test("Local lab requires desk auth and isolates database runs",async t=>{
  const key=()=>randomBytes(32).toString("hex");
  const cfg={TOOL_SECRET:key(),DESK_SECRET:key(),TICK_SECRET:key()};
  assert.throws(()=>createLab(cfg));
  const lab=createLab({...cfg,LOCAL_ONLY:"1"}).listen(0,"127.0.0.1");
  await once(lab,"listening");
  t.after(()=>lab.close());
  const origin="http://127.0.0.1:"+lab.address().port;
  function call(id,secret=cfg.DESK_SECRET){
    return fetch(origin+(id?"/local/scenario":"/ops/queue"),{
      method:id?"POST":"GET",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
      body:id?JSON.stringify({id}):undefined});
  }
  assert.equal((await call("shop",cfg.TOOL_SECRET)).status,403);
  assert.equal((await call("missing")).status,400);
  const before=await (await call()).json();
  const shop=await (await call("shop")).json();
  assert.equal(shop.evidence[0].review,"UNREVIEWED");
  assert.equal(shop.cases[0].owner,"HUMAN");
  assert.deepEqual(await (await call("shop")).json(),shop);
  const after=await (await call()).json();
  assert.ok(Array.isArray(before.cases));
  assert.deepEqual(after.cases,before.cases);
});
