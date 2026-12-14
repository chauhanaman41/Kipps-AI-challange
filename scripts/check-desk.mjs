import { createLab } from './lab.mjs';
import { chromium } from '../.local/browser/node_modules/playwright-core/index.mjs';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { once } from 'node:events';

const config={LOCAL_ONLY:"1"};
for (const key of ['DESK','TOOL','TICK','FLOW']) config[key+'_SECRET']=randomBytes(32).toString('hex');
const server=createLab(config).listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try {
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:960}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.name));
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  await page.fill('#secretInput',config.DESK_SECRET);
  await page.click('#loginForm button');
  await page.click('#issuePassBtn');
  await page.waitForFunction(()=>document.querySelector('#simPass').value.length===12);
  let frame=0;
  async function capture(title, caption, panel) {
    if (!process.argv.includes('--capture')) return;
    await page.evaluate(({title,caption,panel,number})=>{
      const node=document.createElement('section');
      node.id='capture';
      node.style.cssText='position:fixed;inset:0;z-index:999;background:#102239;color:white;display:grid;grid-template-columns:42% 58%;align-items:center;padding:65px;gap:20px';
      const intro=document.createElement('div');
      for(const [text,css] of [
        ['RESOLVEIQ     /     LOCAL DEMO     0'+number,'color:#6fe1cd;letter-spacing:3px;font-size:18px;font-weight:700'],
        [title,'font-size:52px;font-weight:700;line-height:1.12;max-width:470px;margin:28px 0'],
        [caption,'color:#dbe7f4;font-size:24px;max-width:445px'],
        ['Synthetic orders  ·  No live messages','color:#9ab1c8;font-size:18px;margin-top:42px']]){
        const line=document.createElement('div');line.textContent=text;line.style.cssText=css;intro.append(line);
      }
      const card=document.createElement('div');
      card.style.cssText='color:#16202e;background:white;border-radius:18px;padding:30px;min-width:0;overflow-wrap:anywhere';
      const items=document.querySelectorAll(panel);
      for(const item of items) card.append(item.cloneNode(true));
      card.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
      card.querySelectorAll('.sim-transcript').forEach(el=>el.style.maxHeight='none');
      node.append(intro,card);document.body.append(node);
      if(!items.length || card.offsetHeight>880 || card.querySelector('input,textarea') ||
        card.innerText.includes(document.querySelector('#simPass').value) || /[a-f0-9]{32}/i.test(card.innerText)) throw Error('Unsafe or oversized capture');
    },{title,caption,panel,number:++frame});
    await page.screenshot({path:'.local/frame'+frame+'.png'});
    await page.locator('#capture').evaluate(el=>el.remove());
  }
  const send=async(intent,text,state)=>{
    await page.selectOption('#simIntent',intent);
    await page.fill('#simText',text);
    const response=page.waitForResponse(r=>r.url().endsWith('/local/turn'));
    await page.click('#simForm button[type=submit]');
    const data=await (await response).json();
    assert.equal(data.state,state);
    await page.locator('#simTranscript').getByText('state='+state,{exact:false}).last().waitFor();
    return data;
  };
  await page.fill('#simOrder','NS-101');
  const t=await send('track','Track NS-101','VERIFY_CUSTOMER');
  await capture('Check the order first','The simulator reads the shipment record. The ticket stays open until the customer confirms the result.','#simTranscript');
  await send('fixed','FIXED '+t.ticket,'CLOSED');
  await capture('Close only with proof','The customer replies with the matching ticket. ResolveIQ checks the record again before closing.','#simTranscript');
  await page.click('#simClearBtn');
  await page.fill('#simTicket','');
  await page.fill('#simOrder','NS-102');
  const cancel=await send('cancel','Cancel NS-102','NEED_CONFIRM');
  const code=cancel.reply.match(/CONFIRM (\d{6})/)[1];
  await send('confirm','CONFIRM '+code,'VERIFY_CUSTOMER');
  await capture('Cancel once','One confirmation changes the mock order. The reversal is still pending, so no bank credit is promised.','#simTranscript');
  await page.click('#simClearBtn');
  await page.fill('#simTicket','');
  await page.fill('#simOrder','NS-104');
  await send('refund_dispute','Only ₹500 came back. I have proof.','QUEUED');
  await capture('Escalate the dispute','The billing queue receives the payment references, actions and next step. A person can review the evidence without starting over.','#detailTicket,#detailBadges,#detailReasons,#detailEvidence,#detailActions');
  await page.fill('#simTicket','');
  await page.fill('#simOrder','');

  await page.click('[data-simtab=flow]');
  await page.click('#flowStartForm button');
  await page.waitForSelector('#flowStepForm');
  await page.click('[data-simtab=scenarios]');
  const ids=await page.locator('#scenarioSelect option').evaluateAll(opts=>opts.map(o=>o.value));
  assert.equal(ids.length,15);
  for (const id of ids) {
    await page.selectOption('#scenarioSelect',id);
    await page.click('#runScenarioBtn');
    await page.locator('#scenarioOutput').getByText('Passed · '+id,{exact:false}).first().waitFor().catch(async()=>{
      assert.ok((await page.innerText('#scenarioOutput')).includes('Passed · '+id),id);
    });
    if(id==='repair') await capture('Check a service booking','This separate fixture runs an appointment request and checks the saved result in an isolated database. No invitation is sent.','#scenarioOutput .sub-box:first-child');
  }
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:900});
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    console.log('Width',width,'overflow',overflow);
    assert.equal(overflow,0);
  }
  await page.selectOption('#passCustomer','B');
  const previous=await page.inputValue('#simPass');
  await page.click('#issuePassBtn');
  await page.waitForFunction(old=>document.querySelector('#simPass').value!==old,previous);
  assert.equal(await page.inputValue('#simTicket'),'');
  assert.equal(await page.textContent('#flowLog'),'');
  assert.equal(await page.isVisible('#flowStepForm'),false);
  await page.click('#logoutBtn');
  assert.equal(await page.inputValue('#simPass'),'');
  assert.deepEqual(errors,[]);
  console.log('Passed login, pass, tracking, confirmation, guided start, 15 scenarios, logout');
} finally {await browser?.close(); server.close();}
