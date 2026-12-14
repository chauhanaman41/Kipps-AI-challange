import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {handleRequest, areSecretsReady} from '../src/router.mjs';
import {StoreCore} from '../src/store.mjs';
import {createNodeSqlAdapter} from '../test/support/helpers.mjs';
import {SCENARIO_PROFILES} from '../test/fixtures/journeys.mjs';

export function createLab(config) {
  if (config.LOCAL_ONLY !== '1' || !areSecretsReady(config)) throw Error('Local desk secrets required');
  const db = new DatabaseSync(':memory:');
  const store = new StoreCore(createNodeSqlAdapter(db));
  store.init();
  const env = {...config, STORE:{getByName:()=>store}, ASSETS:{fetch(req){
    const file = new URL(req.url).pathname;
    const name = file === '/' ? '/index.html' : file;
    const mime = name.endsWith('.css') ? 'text/css' : name.endsWith('.mjs') ? 'text/javascript' : 'text/html';
    return new Response(readFileSync(new URL('../public'+name,import.meta.url)),{headers:{'content-type':mime+'; charset=utf-8'}});
  }}, async runScenario(id) {
    const profile = SCENARIO_PROFILES.find(p=>p.id===id);
    return profile ? profile.run() : null;
  }};
  const server = createServer(async (req,res)=>{
    try {
      const host = '127.0.0.1:'+server.address().port;
      if (req.headers.host!==host || (req.headers.origin && req.headers.origin!=='http://'+host)) {
        res.writeHead(403).end(); return;
      }
      const options = {method:req.method,headers:req.headers};
      if (!['GET','HEAD'].includes(req.method)) Object.assign(options,{body:req,duplex:'half'});
      const response = await handleRequest(new Request('http://'+host+req.url,options),env);
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  server.on('close',()=>db.close());
  return server;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  createLab(parseEnv(readFileSync('.dev.vars','utf8'))).listen(8790,'127.0.0.1',()=>{
    console.log('Local simulation desk http://127.0.0.1:8790 (in-memory only)');
  });
}
