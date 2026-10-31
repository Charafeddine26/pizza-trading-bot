import {chromium} from '@playwright/test';
import {spawn} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {DEFAULT_CONFIG} from '../src/config.mjs';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url)),dir=fs.mkdtempSync(path.join(os.tmpdir(),'pizza-ui-test-'));fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({...DEFAULT_CONFIG,source:'demo',buyBelow:'0.003',sellAbove:'0.004',ethUsdg:'2500',pollSeconds:1}));
const child=spawn(process.execPath,['src/server.mjs'],{cwd:root,env:{...process.env,PIZZA_PORT:'4318',PIZZA_DATA_DIR:dir},stdio:'ignore'});
let browser;
try{
 for(let i=0;i<50;i++){try{await fetch('http://127.0.0.1:4318/api/state');break;}catch{await new Promise(r=>setTimeout(r,100));}}
 const bad=await fetch('http://127.0.0.1:4318/api/simulation/start',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(bad.status,403);
 assert.equal((await fetch('http://127.0.0.1:4318/.local/wallet.json')).status,404);
 browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:4318');await page.locator('[data-tab=strategy]').click();
 await page.locator('[name=buyUsdg]').fill('11');await page.locator('#start-sim').click();await page.waitForTimeout(300);assert.match(await page.locator('#toast').textContent(),/Save your settings/);
 await page.locator('[type=submit]').click();await page.waitForTimeout(500);assert.match(await page.locator('#toast').textContent(),/saved/);
 await page.locator('#start-sim').click();await page.waitForTimeout(2200);
 assert.equal(await page.locator('#orders tr').count(),1);assert.match(await page.locator('#orders').textContent(),/SIMULATED/);
 await page.waitForTimeout(2200);assert.equal(await page.locator('#orders tr').count(),1);
 await page.locator('[data-tab=strategy]').click();await page.locator('#pause-sim').click();
 const api=await (await fetch('http://127.0.0.1:4318/api/state')).json();assert.equal(api.running,false);assert.equal(api.ledger.orders.length,1);assert.equal(api.localWallet.exists,false);assert.equal(api.liveActive,false);
 const invalid=await fetch('http://127.0.0.1:4318/api/live/start',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':api.csrf,Origin:'http://127.0.0.1:4318'},body:JSON.stringify({phrase:'wrong'})});assert.equal(invalid.status,400);
 await page.locator('[data-tab=activity]').click();await page.screenshot({path:path.join(dir,'activity.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 assert.deepEqual(errors,[]);console.log(JSON.stringify({ui:'PASS',simulationFill:'PASS',duplicateGuard:'PASS',unsavedSettingsGuard:'PASS',csrf:'PASS',keystoreNotServed:'PASS',liveGuard:'PASS',mobileOverflow:false,browserErrors:errors}));
}finally{if(browser)await browser.close();child.kill('SIGINT');fs.rmSync(dir,{recursive:true,force:true});}
