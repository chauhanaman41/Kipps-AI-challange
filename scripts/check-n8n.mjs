// One-shot test against a disposable loopback store. No real project credentials.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createLab } from './lab.mjs';
const home=mkdtempSync(resolve('.local','n8n-check-'));
const key=()=>randomBytes(32).toString('hex');
const config={LOCAL_ONLY:'1',TOOL_SECRET:key(),TICK_SECRET:key(),DESK_SECRET:key()};
const server=createLab(config).listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
let ticks=0;
server.on('request',(req,res)=>{
  if(req.url==='/v1/tick' && req.method==='POST') res.on('finish',()=>{if(res.statusCode===200) ticks++;});
});
const env={...process.env, N8N_USER_FOLDER:home,N8N_LISTEN_ADDRESS:'127.0.0.1',
  N8N_DIAGNOSTICS_ENABLED:'false',N8N_VERSION_NOTIFICATIONS_ENABLED:'false',
  N8N_TEMPLATES_ENABLED:'false',N8N_PERSONALIZATION_ENABLED:'false',N8N_COMMUNITY_PACKAGES_ENABLED:'false',
  N8N_BLOCK_ENV_ACCESS_IN_NODE:'false',RQ_TEST_TICK:config.TICK_SECRET,GENERIC_TIMEZONE:'Asia/Kolkata'};
async function cli(...args){
  const child=spawn(process.execPath,['.local/tools/node_modules/n8n/bin/n8n',...args],{env,windowsHide:true,timeout:120000});
  let output='';
  for(const stream of [child.stdout,child.stderr]) stream.on('data',buf=>output=(output+buf).slice(-5000));
  const [code]=await once(child,'close');
  if(code!==0) throw Error(output.replaceAll(config.TICK_SECRET,'[redacted]').slice(-1300));
  console.log(args[0],'passed');
}
try {
  const wf=JSON.parse(readFileSync('workflows/deadlines.json','utf8'));
  const target=wf.nodes.find(n=>n.type==='n8n-nodes-base.httpRequest').parameters;
  assert.equal(target.url,'http://127.0.0.1:8787/v1/tick');
  wf.id='ResolveIQTest001';
  // CLI execution needs a manual entry. Keep the schedule and the same HTTP node.
  wf.nodes.push({id:'test-start',name:'Manual check',type:'n8n-nodes-base.manualTrigger',typeVersion:1,parameters:{},position:[0,0]});
  wf.connections['Manual check']=wf.connections['Schedule Trigger'];
  target.url=origin+'/v1/tick';
  // Supply an ephemeral header instead of creating or exporting a stored n8n credential.
  target.authentication='none';
  target.sendHeaders=true;
  target.headerParameters={parameters:[{name:'Authorization',value:'=Bearer {{$env.RQ_TEST_TICK}}'}]};
  const file=resolve(home,'fixture.json');
  writeFileSync(file,JSON.stringify([wf]));
  await cli('import:workflow','--input='+file);
  await cli('execute','--id='+wf.id);
  assert.equal(ticks,1);
  console.log('Verified exactly one authenticated local deadline check');
} finally { server.close(); }
