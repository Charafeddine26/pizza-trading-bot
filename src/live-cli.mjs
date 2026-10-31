// This file is never imported by the simulation server. Only an explicit user
// action launches it. Development checks must not execute its enabled paths.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseUnits,formatUnits,toQuantity,keccak256 } from 'ethers';
import { CHAIN,ABI } from './constants.mjs';
import { validateConfig } from './config.mjs';
import { ChainMarket,finishQuote } from './market.mjs';
import { atomicJson,readJson,privateDirectory } from './store.mjs';
import { walletInfo,unlockWallet } from './wallet.mjs';
import { checkOrder,rearm } from './engine.mjs';
import { checkReview,settingsHash,checkFingerprints,checkGas } from './live-policy.mjs';
import { swapTransaction,approvalTransactions,PERMIT2,TOKEN_WRITE } from './transactions.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),dir=process.env.PIZZA_DATA_DIR||path.join(root,'.local');
const flag=process.argv[2],prepare=flag==='--prepare-allowances';
if(!['--enable-live','--prepare-allowances'].includes(flag)){console.error('Live mode is disabled. Launch it explicitly from the local dashboard.');process.exit(1);}
privateDirectory(dir);
const lockFile=path.join(dir,'live.lock'),stopFile=path.join(dir,'STOP'),ledgerFile=path.join(dir,'live-ledger.json');
let runtime={status:'Starting separate live process',at:Date.now(),pid:process.pid},lockOwned=false,heartbeat;
const update=status=>{runtime={...runtime,status,at:Date.now()};atomicJson(path.join(dir,'live-runtime.json'),runtime);console.log(`${new Date().toISOString()} ${status}`);};
const save=ledger=>atomicJson(ledgerFile,ledger);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function acquire(){
  try {const fd=fs.openSync(lockFile,'wx',0o600);fs.writeFileSync(fd,String(process.pid));fs.closeSync(fd);lockOwned=true;}
  catch(error){
    if(error.code!=='EEXIST')throw error;
    const pid=Number(fs.readFileSync(lockFile,'utf8'));
    if(!Number.isInteger(pid)||pid<1)throw Error('Live lock is invalid; inspect it before continuing.');
    let stale=false;try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')stale=true;}
    if(!stale)throw Error('A live process is already running.');
    fs.unlinkSync(lockFile);acquire();
  }
}
function stopped(){if(fs.existsSync(stopFile))throw Error('Stopped by user.');}
function sameSettings(hash){if(settingsHash(validateConfig(readJson(path.join(dir,'config.json'),{})))!==hash)throw Error('Settings changed. Runner stopped; save a fresh review.');}
async function nativeConfirm(message){
  const script=`display dialog ${JSON.stringify(message)} buttons {"Cancel", "Continue"} default button "Cancel" with title "PIZZA — Real funds" with icon caution`;
  try{await promisify(execFile)('/usr/bin/osascript',['-e',script],{timeout:300000});}catch{throw Error('Cancelled before wallet unlock.');}
}
function requestTx(tx,address){return {from:address,to:tx.to,value:toQuantity(tx.value||0n),data:tx.data};}
async function allowances(market,address,token,amount){
  const [erc,p2]=await Promise.all([
    market.rpc.call(token,ABI.token,'allowance',[address,CHAIN.permit2],'latest'),
    market.rpc.call(CHAIN.permit2,PERMIT2,'allowance',[address,token,CHAIN.router],'latest'),
  ]);
  if(erc[0]<amount||p2[0]<amount||Number(p2[1])*1000<Date.now()+120000)throw Error('Bounded allowances missing or expiring. Run the separate allowance setup.');
}
async function fullGas(market,tx,address){
  const req=requestTx(tx,address);
  await market.rpc.request('eth_call',[req,'latest']);
  const estimate=BigInt(await market.rpc.request('eth_estimateGas',[req]));
  const gasLimit=estimate*125n/100n+10000n;
  const gasPrice=BigInt(await market.rpc.request('eth_gasPrice'))*125n/100n;
  if(!gasPrice)throw Error('Invalid gas price.');
  return {gasLimit,gasPrice,budget:gasLimit*gasPrice};
}
async function broadcast(market,wallet,tx,gas,ledger,kind,quote,config,hash){
  stopped();sameSettings(hash);
  if(ledger.pending)throw Error('Pending transaction blocks new sends.');
  if(Number(BigInt(await market.rpc.request('eth_chainId')))!==CHAIN.id)throw Error('Wrong chain before send.');
  if(await market.rpc.request('eth_getCode',[wallet.address,'latest'])!=='0x')throw Error('Live signer requires a plain EOA; delegation or smart account detected.');
  const [latest,pending]=await Promise.all(['latest','pending'].map(tag=>market.rpc.request('eth_getTransactionCount',[wallet.address,tag])));
  if(BigInt(latest)!==BigInt(pending))throw Error('An external pending transaction exists. Stop and reconcile the wallet.');
  checkGas(config,ledger,gas.budget);
  const baseline=readJson(path.join(root,'docs/chain-baseline.json'),null)?.verification;
  if(!baseline)throw Error('Deployment verification baseline missing.');
  checkFingerprints(baseline,await market.verify());
  if(BigInt(await market.rpc.request('eth_getBalance',[wallet.address,'latest']))<gas.budget)throw Error('Insufficient ETH for bounded gas cost.');
  if(quote){
    const balance=await market.wallet(wallet.address);
    const check={...ledger,eth:parseUnits(balance.eth,18).toString(),usdg:parseUnits(balance.usdg,6).toString(),pizza:parseUnits(balance.pizza,18).toString()};
    const reason=checkOrder(config,check,quote);if(reason)throw Error(reason);
  }
  stopped();sameSettings(hash);
  const nonce=Number(BigInt(pending));
  const raw=await wallet.signTransaction({to:tx.to,data:tx.data,value:tx.value||0n,chainId:CHAIN.id,type:0,nonce,gasLimit:gas.gasLimit,gasPrice:gas.gasPrice});
  stopped();sameSettings(hash);
  const txHash=keccak256(raw);
  // Persist the hash/nonce before broadcast. Ambiguous RPC failures remain
  // pending, and are never automatically retried or replaced.
  ledger.pending={hash:txHash,nonce,kind,quote,at:Date.now(),gasBudget:gas.budget.toString()};save(ledger);
  update(`Broadcasting ${kind}: ${txHash}`);
  let result;
  try{
    const response=await fetch(market.rpc.url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_sendRawTransaction',params:[raw]}),signal:AbortSignal.timeout(15000)});
    const data=await response.json();
    if(!response.ok||data.error)throw Error('Broadcast response was not successful.');
    result=data.result;
  }catch{throw Error('Broadcast outcome uncertain. Pending journal retained; reconcile before further sends.');}
  if(result?.toLowerCase()!==txHash.toLowerCase())throw Error('RPC transaction hash mismatch. Pending journal retained.');
  update(`Pending ${kind}: ${txHash}`);
}
async function reconcile(market,ledger,address){
  const p=ledger.pending;if(!p)return true;
  const receipt=await market.rpc.request('eth_getTransactionReceipt',[p.hash]);
  if(!receipt){update(`Waiting for pending transaction ${p.hash}. No other order can be sent.`);return false;}
  const head=BigInt(await market.rpc.request('eth_blockNumber'));
  if(head-BigInt(receipt.blockNumber)<20n){update(`Transaction mined; waiting for 20 L2 blocks: ${p.hash}`);return false;}
  const block=await market.rpc.request('eth_getBlockByNumber',[receipt.blockNumber,false]);
  if(block?.hash!==receipt.blockHash)throw Error('Receipt block changed. Stop for reorg reconciliation.');
  const gas=BigInt(receipt.gasUsed)*BigInt(receipt.effectiveGasPrice);
  ledger.gasSpent=(BigInt(ledger.gasSpent||'0')+gas).toString();
  const ok=BigInt(receipt.status)===1n;
  const record={hash:p.hash,kind:p.kind,at:Date.now(),status:ok?'confirmed':'reverted',gasEth:formatUnits(gas,18),block:Number(BigInt(receipt.blockNumber))};
  ledger.transactions.push(record);
  if(ok&&p.kind==='swap'){
    let usdgNet=0n,pizzaNet=0n;
    for(const log of receipt.logs){
      const token=log.address.toLowerCase();if(![CHAIN.usdg,CHAIN.pizza].includes(token))continue;
      try{const parsed=TOKEN_WRITE.parseLog(log);if(parsed?.name!=='Transfer')continue;const a=parsed.args;let delta=0n;if(a.to.toLowerCase()===address.toLowerCase())delta+=a.value;if(a.from.toLowerCase()===address.toLowerCase())delta-=a.value;if(token===CHAIN.usdg)usdgNet+=delta;else pizzaNet+=delta;}catch{}
    }
    const side=p.quote.side;
    if(side==='buy'&&usdgNet<0n)ledger.spent=(BigInt(ledger.spent)-usdgNet).toString();
    ledger.orders.push({...record,id:p.hash,side,quote:p.quote,actualUsdgDelta:usdgNet.toString(),actualPizzaDelta:pizzaNet.toString()});
    ledger.latched[side]=true;ledger.lastFill=Date.now();ledger.lastBlock=p.quote.block;
    const expected=side==='buy'?usdgNet<0n&&pizzaNet>=BigInt(p.quote.minOut):pizzaNet<0n&&usdgNet>=BigInt(p.quote.minOut);
    if(!expected){ledger.pending=null;ledger.halted='Unexpected wallet token deltas. Inspect receipt before continuing.';save(ledger);throw Error(ledger.halted);}
  }
  ledger.pending=null;
  if(!ok)ledger.halted='Transaction reverted. Inspect the receipt before continuing.';
  save(ledger);update(`${record.status}: ${p.hash}`);
  if(!ok)throw Error(ledger.halted);
  return true;
}
try{
  acquire();if(fs.existsSync(stopFile))fs.unlinkSync(stopFile);
  update(prepare?'Allowance setup awaiting local confirmation':'Live trading awaiting local confirmation');
  heartbeat=setInterval(()=>atomicJson(path.join(dir,'live-runtime.json'),{...runtime,at:Date.now()}),3000);
  const config=validateConfig(readJson(path.join(dir,'config.json'),{})),info=walletInfo(dir),review=readJson(path.join(dir,'live-review.json'),null);
  checkReview(review,config,info.address);const hash=settingsHash(config);
  const market=new ChainMarket();const verified=await market.verify();
  const baseline=readJson(path.join(root,'docs/chain-baseline.json'),null)?.verification;
  if(!baseline)throw Error('Deployment verification baseline missing.');
  checkFingerprints(baseline,verified);checkFingerprints(review.verification,verified);
  if(await market.rpc.request('eth_getCode',[info.address,'latest'])!=='0x')throw Error('Delegated and smart wallets are watch-only.');
  let ledger=readJson(ledgerFile,{version:1,address:info.address,spent:'0',gasSpent:'0',lastFill:0,lastBlock:0,latched:{buy:false,sell:false},orders:[],transactions:[],pending:null,halted:null});
  if(ledger.address!==info.address||ledger.version!==1)throw Error('Live journal address/version mismatch.');
  if(ledger.pending){while(!(await reconcile(market,ledger,info.address))){stopped();await sleep(3000);}}
  if(ledger.halted)throw Error(ledger.halted);
  const summary=`Wallet: ${info.address}\nRobinhood Chain 4663\nBuy: ${config.buyBelow||'disabled'} USDG/PIZZA; ${config.buyUsdg} USDG each\nSell: ${config.sellAbove||'disabled'} USDG/PIZZA; ${config.sellPizza} PIZZA each\nCumulative buys: ${config.maxSpendUsdg} USDG\nGas: ${config.maxGasEth} ETH/tx; ${config.maxGasSpendEth} ETH total\nSlippage: ${config.slippageBps} bps; max ${config.maxTrades} swaps\n\n`;
  await nativeConfirm(summary+(prepare?'This will sign and send bounded USDG and Permit2 router approvals (up to four transactions including a zero-first USDG reset). Router allowances expire after 24 hours. USDG ERC20 approval has no expiry. PIZZA already has an unchangeable, token-built-in infinite allowance to Permit2; this app grants only its capped router permission. Continue only if you want these authorizations now.':'This enables real automatic swaps while this process runs. It keeps checking prices until you stop it, the session expires, or a limit blocks it. Continue only if you want to trade real funds now.'));
  stopped();sameSettings(hash);
  const startedAt=Date.now();
  const wallet=await unlockWallet(dir);checkReview(review,config,wallet.address);stopped();
  if(prepare){
    const txs=approvalTransactions({...config,maxSpendRaw:parseUnits(config.maxSpendUsdg,6).toString(),maxPositionRaw:parseUnits(config.maxPositionPizza,18).toString()},Math.floor(Date.now()/1000)+86400);
    for(const tx of txs){
      stopped();sameSettings(hash);
      // Use zero-first approval when replacing a nonzero ERC20 allowance.
      if(tx.to!==CHAIN.permit2){
        const [current]=await market.rpc.call(tx.to,ABI.token,'allowance',[wallet.address,CHAIN.permit2],'latest');
        if(current>0n&&current!==BigInt(tx.amount)){
          const reset={...tx,data:TOKEN_WRITE.encodeFunctionData('approve',[CHAIN.permit2,0n])};
          await broadcast(market,wallet,reset,await fullGas(market,reset,wallet.address),ledger,'approval-reset',null,config,hash);
          while(!(await reconcile(market,ledger,wallet.address))){stopped();await sleep(3000);}
        }
      }
      await broadcast(market,wallet,tx,await fullGas(market,tx,wallet.address),ledger,'approval',null,config,hash);
      while(!(await reconcile(market,ledger,wallet.address))){stopped();await sleep(3000);}
    }
    update('Allowances prepared. Live trading is still off.');
  }else{
    update('Live runner active · waiting for a trigger');
    let failures=0,lastLoop=Date.now();
    while(true){
      stopped();sameSettings(hash);
      if(Date.now()-startedAt>config.maxRuntimeMinutes*60000){update('Maximum live runtime reached');break;}
      if(Date.now()-lastLoop>Math.max(90000,config.pollSeconds*3000))throw Error('Long interruption or Mac sleep detected. Restart after reviewing the market.');
      lastLoop=Date.now();
      try{
        if(ledger.pending){if(!(await reconcile(market,ledger,wallet.address))){await sleep(3000);continue;}}
        if(ledger.halted)throw Error(ledger.halted);
        if(ledger.orders.length>=config.maxTrades||BigInt(ledger.gasSpent)>=parseUnits(config.maxGasSpendEth,18))break;
        const snap=await market.snapshot(config);checkFingerprints(baseline,market.verified);
        const quotes={};
        for(const side of ['buy','sell'])if(config[side==='buy'?'buyBelow':'sellAbove'])quotes[side]=await market.quote(side,parseUnits(config[side==='buy'?'buyUsdg':'sellPizza'],side==='buy'?6:18),snap,config);
        rearm(ledger,quotes,config);save(ledger);
        const balances=await market.wallet(wallet.address);
        const check={...ledger,eth:parseUnits(balances.eth,18).toString(),usdg:parseUnits(balances.usdg,6).toString(),pizza:parseUnits(balances.pizza,18).toString()};
        if(BigInt(check.pizza)>parseUnits(config.maxPositionPizza,18)&&!config.sellAbove)throw Error('Position exceeds cap and selling is disabled.');
        let reason='Waiting for trigger';
        for(const side of ['buy','sell']){
          const q=quotes[side];if(!q)continue;reason=checkOrder(config,check,q);if(reason)continue;
          const amount=BigInt(q.amountIn),out=BigInt(q.amountOut);
          await allowances(market,wallet.address,side==='buy'?CHAIN.usdg:CHAIN.pizza,amount);
          const tx=swapTransaction(side,amount,BigInt(q.minOut),Math.floor(Date.now()/1000)+60);
          const gas=await fullGas(market,tx,wallet.address);checkGas(config,ledger,gas.budget);
          const final=finishQuote(side,amount,out,q.impactBps,gas.gasLimit,gas.gasPrice,snap,config,'full-transaction-estimate');
          final.at=q.at;
          reason=checkOrder(config,check,final);if(reason)continue;
          await broadcast(market,wallet,tx,gas,ledger,'swap',final,config,hash);reason='Transaction pending';break;
        }
        update(reason||'Waiting for trigger');failures=0;
      }catch(error){
        if(ledger.pending||ledger.halted||fs.existsSync(stopFile))throw error;
        failures++;update(`Orders blocked: ${error.message}`);if(failures>=3)throw Error('Three consecutive errors. Runner stopped; inspect status before restarting.');
      }
      await sleep(config.pollSeconds*1000);
    }
    update('Live limit reached · runner stopped');
  }
}catch(error){if(lockOwned)update(`Stopped: ${error.message}`);else console.error(error.message);process.exitCode=1;}
finally{clearInterval(heartbeat);if(lockOwned){if(fs.existsSync(lockFile))fs.unlinkSync(lockFile);atomicJson(path.join(dir,'live-runtime.json'),{...runtime,running:false,at:Date.now()});}}
process.on('uncaughtException',()=>process.exit(1));
