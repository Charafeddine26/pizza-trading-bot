import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { DEFAULT_CONFIG,validateConfig } from './config.mjs';
import { CHAIN } from './constants.mjs';
import { ChainMarket,DemoMarket } from './market.mjs';
import { PaperEngine } from './engine.mjs';
import { atomicJson,readJson,privateDirectory } from './store.mjs';
import { walletInfo,createWallet,unlockWallet } from './wallet.mjs';
import { settingsHash,checkFingerprints } from './live-policy.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)), dir=process.env.PIZZA_DATA_DIR||path.join(root,'.local');
privateDirectory(dir);
const configFile=path.join(dir,'config.json');
let config=validateConfig(readJson(configFile,DEFAULT_CONFIG));
const local=walletInfo(dir);
if(local.exists && !config.walletAddress){config.walletAddress=local.address;atomicJson(configFile,config);}
const engine=new PaperEngine(path.join(dir,'paper-ledger.json'),config);
const markets={chain:new ChainMarket(),demo:new DemoMarket()};
const csrf=randomBytes(32).toString('hex');
const port=Number(process.env.PIZZA_PORT||4317);
if(!Number.isInteger(port)||port<1024||port>65535) throw Error('Invalid local port.');
const hosts=new Set([`127.0.0.1:${port}`,`localhost:${port}`]);
let walletJob={running:false,message:''},liveChild=null,refreshTimer;
function liveActive(){
  if(liveChild)return true;
  const f=path.join(dir,'live.lock');
  if(!fs.existsSync(f))return false;
  try{const pid=Number(fs.readFileSync(f,'utf8'));if(!Number.isInteger(pid)||pid<1)return true;process.kill(pid,0);return true;}catch{return false;}
}
function locked(){if(liveActive())throw Error('Stop the live runner before changing settings.');if(walletJob.running)throw Error('Finish the wallet dialog first.');}
async function idle(){const deadline=Date.now()+30000;while(engine.busy){if(Date.now()>deadline)throw Error('Price refresh is taking too long. Retry when it finishes.');await new Promise(resolve=>setTimeout(resolve,100));}locked();}
const send=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
async function body(req){let data='';for await(const chunk of req){data+=chunk;if(Buffer.byteLength(data)>16000)throw Error('Request too large.');}return data?JSON.parse(data):{};}
async function refresh(){await engine.tick(markets[config.source]);refreshTimer=setTimeout(refresh,config.pollSeconds*1000);}
async function walletTask(kind){
  walletJob={running:true,message:kind==='create'?'Follow the password dialogs on your Mac…':'Enter your password in the Mac dialog…'};
  try{
    if(kind==='create'){
      const info=await createWallet(dir);
      while(engine.busy)await new Promise(resolve=>setTimeout(resolve,100));
      config=validateConfig({...config,walletAddress:info.address,walletKind:'dedicated'});engine.configure(config);atomicJson(configFile,config);
      walletJob={running:false,message:'Wallet created. Back up the encrypted file and test the password before funding.'};
    }else{const w=await unlockWallet(dir);atomicJson(path.join(dir,'backup-checked.json'),{address:w.address,at:Date.now()});walletJob={running:false,message:'Password checked successfully. No signature was requested.'};}
  }catch(error){walletJob={running:false,message:error.message};}
}
function startLive(flag){
  if(liveActive())throw Error('A live process is already running.');
  if(walletJob.running)throw Error('Finish the wallet dialog first.');
  engine.running=false;
  const fd=fs.openSync(path.join(dir,'live.log'),'a',0o600);
  liveChild=spawn(process.execPath,[path.join(root,'src/live-cli.mjs'),flag],{cwd:root,stdio:['ignore',fd,fd],env:{...process.env,PIZZA_DATA_DIR:dir}});
  fs.closeSync(fd);
  liveChild.on('error',()=>{liveChild=null;});liveChild.on('exit',()=>{liveChild=null;});
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'");
  try{
    if(!hosts.has(req.headers.host)){send(res,403,{error:'Local host only.'});return;}
    const url=new URL(req.url,`http://${req.headers.host}`);
    if(req.method==='GET'&&url.pathname==='/api/state'){
      const info=walletInfo(dir);delete info.file;
      const review=readJson(path.join(dir,'live-review.json'),null);
      send(res,200,{csrf,config,chain:CHAIN,localWallet:info,walletJob,backupChecked:readJson(path.join(dir,'backup-checked.json'),null),liveActive:liveActive(),live:readJson(path.join(dir,'live-runtime.json'),{status:'Live runner off'}),liveLedger:readJson(path.join(dir,'live-ledger.json'),null),review:review?{at:review.at,matches:review.settingsHash===settingsHash(config)}:null,...engine.view()});return;
    }
    if(req.method==='POST'&&url.pathname.startsWith('/api/')){
      const origin=req.headers.origin;
      if(![`http://127.0.0.1:${port}`,`http://localhost:${port}`].includes(origin)||req.headers['x-csrf-token']!==csrf){send(res,403,{error:'Invalid local session.'});return;}
      const data=await body(req);
      switch(url.pathname){
        case '/api/config': locked();{const next=validateConfig(data);engine.running=false;await idle();engine.configure(next);atomicJson(configFile,next);config=next;}break;
        case '/api/simulation/start':locked();engine.running=true;break;
        case '/api/simulation/pause':engine.running=false;break;
        case '/api/simulation/reset':locked();await idle();engine.reset();break;
        case '/api/wallet/create':locked();engine.running=false;void walletTask('create');break;
        case '/api/wallet/check':locked();engine.running=false;void walletTask('check');break;
        case '/api/wallet/backup':{const info=walletInfo(dir);if(!info.exists)throw Error('Create your wallet first.');spawn('/usr/bin/open',['-R',info.file],{stdio:'ignore'}).on('error',()=>{});break;}
        case '/api/live/review':{
          locked();if(!data.confirm)throw Error('Confirm the live settings review first.');
          const info=walletInfo(dir);
          if(!info.exists||config.walletKind!=='dedicated'||config.walletAddress.toLowerCase()!==info.address.toLowerCase())throw Error('Select your dedicated local wallet first.');
          if(config.source!=='chain'||!config.ethUsdg||(!config.buyBelow&&!config.sellAbove))throw Error('Select chain data, set at least one trigger, and enter the ETH/USDG gas valuation.');
          const checked=readJson(path.join(dir,'backup-checked.json'),null);
          if(checked?.address!==info.address)throw Error('Check your wallet password before preparing live mode.');
          const hashBefore=settingsHash(config);
          const verification=await markets.chain.verify();
          checkFingerprints(readJson(path.join(root,'docs/chain-baseline.json'),{}).verification,verification);
          if(hashBefore!==settingsHash(config))throw Error('Settings changed during verification. Review again.');
          atomicJson(path.join(dir,'live-review.json'),{at:Date.now(),settingsHash:settingsHash(config),verification});break;
        }
        case '/api/live/prepare':if(data.phrase!=='APPROVE ALLOWANCES')throw Error('Type APPROVE ALLOWANCES to proceed.');startLive('--prepare-allowances');break;
        case '/api/live/start':if(data.phrase!=='START LIVE')throw Error('Type START LIVE to proceed.');startLive('--enable-live');break;
        case '/api/live/stop':fs.writeFileSync(path.join(dir,'STOP'),'User requested stop',{mode:0o600});break;
        default:send(res,404,{error:'Unknown action.'});return;
      }
      send(res,200,{ok:true});return;
    }
    const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css'};
    if(req.method==='GET'&&files[url.pathname]){
      const file=files[url.pathname];res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'text/javascript','Cache-Control':'no-store'});res.end(fs.readFileSync(path.join(root,'public',file)));return;
    }
    send(res,404,{error:'Not found'});
  }catch(error){send(res,400,{error:error.message});}
});
server.listen(port,'127.0.0.1',()=>{console.log(`PIZZA desk: http://127.0.0.1:${port}\nSimulation only. Live runner requires a separate explicit launch.`);void refresh();});
server.on('error',error=>{console.error(error.code==='EADDRINUSE'?`The desk is already running on port ${port}.`:error.message);process.exit(1);});
process.on('SIGINT',()=>{clearTimeout(refreshTimer);server.close();process.exit(0);});
