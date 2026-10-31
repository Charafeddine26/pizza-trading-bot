import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseUnits,AbiCoder } from 'ethers';
import { DEFAULT_CONFIG,validateConfig } from '../src/config.mjs';
import { PaperEngine,newLedger,checkOrder,rearm } from '../src/engine.mjs';
import { finishQuote } from '../src/market.mjs';
import { CHAIN,POOL_KEY,poolHash,KEY_TYPE } from '../src/constants.mjs';
import { ReadOnlyRpc } from '../src/rpc.mjs';
import { swapTransaction,ROUTER,approvalTransactions,TOKEN_WRITE,PERMIT2 } from '../src/transactions.mjs';
import { settingsHash,checkReview,checkFingerprints,checkGas } from '../src/live-policy.mjs';
const c=validateConfig({...DEFAULT_CONFIG,buyBelow:'0.003',sellAbove:'0.004',ethUsdg:'2500',source:'demo'});
const snap=(block=1)=>({source:'demo',at:Date.now(),blockTime:Date.now(),block,blockHash:`fixture-${block}`,spotPrice:parseUnits('0.002',18).toString(),spot:.002});
const quote=(side='buy',block=1)=>finishQuote(side,side==='buy'?10000000n:parseUnits('1000',18),side==='buy'?parseUnits('4900',18):5000000n,10,100000n,1n,snap(block),c,'synthetic');
test('pins the exact pool key and all decimals use integer arithmetic',()=>{
  assert.equal(poolHash(POOL_KEY),CHAIN.poolId);
  const q=quote();assert.equal(q.minOut,parseUnits('4851',18).toString());
  assert.equal(BigInt(q.effectivePrice),(10000000n+BigInt(q.gasUsdg))*10n**30n/BigInt(q.minOut));
});
test('settings reject ambiguous financial inputs and invalid limits',()=>{
  for(const change of [{buyBelow:'1e-3'},{buyUsdg:'0'},{buyUsdg:'1.1234567'},{sellAbove:'0.002'},{slippageBps:1001},{cooldownSeconds:0},{pollSeconds:0},{walletAddress:'0x123'},{unexpected:true}])assert.throws(()=>validateConfig({...c,...change}));
  assert.doesNotThrow(()=>validateConfig({...c,buyBelow:'',sellAbove:''}));
});
test('read-only RPC cannot request signing or broadcast methods',async()=>{
  const rpc=new ReadOnlyRpc('http://127.0.0.1:9');
  for(const method of ['eth_sendTransaction','eth_sendRawTransaction','eth_sign','personal_sign','wallet_requestPermissions'])await assert.rejects(rpc.request(method),/forbids/);
});
test('order guards fail closed for stale quotes, gas, balances, impact and duplicate signals',()=>{
  const q=quote(),l=newLedger(c);assert.equal(checkOrder(c,l,q),null);
  const scenarios=[
    [{...c,ethUsdg:''},l,q,/valuation/],
    [c,l,{...q,at:Date.now()-61000},/expired/],
    [c,l,{...q,blockTime:Date.now()-61000},/expired/],
    [c,l,{...q,source:'chain'},/mismatch/],
    [c,l,{...q,impactBps:101},/impact/],
    [c,l,{...q,gasWei:parseUnits('1',18).toString()},/Gas budget/],
    [c,{...l,usdg:'0'},q,/Insufficient USDG/],
    [c,{...l,eth:'0'},q,/Insufficient ETH/],
    [c,{...l,spent:parseUnits('50',6).toString()},q,/spend/],
    [c,{...l,pizza:parseUnits('99999',18).toString()},q,/position/],
    [c,{...l,lastFill:Date.now()},q,/Cooldown/],
    [c,{...l,latched:{buy:true,sell:false}},q,/already filled/],
    [c,{...l,lastBlock:5},q,/backwards/],
    [c,l,{...q,amountIn:'1'},/differs/],
    [c,{...l,orders:Array(20).fill({})},q,/trade count/],
    [c,{...l,gasSpent:parseUnits('0.001',18).toString()},q,/Cumulative gas/],
  ];
  for(const [config,ledger,q2,pattern]of scenarios)assert.match(checkOrder(config,ledger,q2),pattern);
  const sell=quote('sell');assert.match(checkOrder(c,l,sell),/Insufficient PIZZA/);
});
test('hysteresis rearms only beyond configured distance',()=>{
  const l=newLedger(c);l.latched.buy=true;
  rearm(l,{buy:{effectivePrice:parseUnits('0.00301',18).toString()}},c);assert.equal(l.latched.buy,true);
  rearm(l,{buy:{effectivePrice:parseUnits('0.0031',18).toString()}},c);assert.equal(l.latched.buy,false);
});
test('paper fills persist, use minimum output, and survive restart without duplicate order',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pizza-paper-test-'));
  try{
    const file=path.join(dir,'ledger.json');const engine=new PaperEngine(file,c);
    let calls=0;const market={snapshot:async()=>snap(1),quote:async side=>{calls++;return quote(side);},wallet:async()=>null};
    engine.running=true;await engine.tick(market);assert.equal(engine.ledger.orders.length,1);
    assert.equal(engine.ledger.usdg,parseUnits('90',6).toString());assert.equal(engine.ledger.pizza,quote().minOut);
    await engine.tick(market);assert.equal(engine.ledger.orders.length,1);
    const restarted=new PaperEngine(file,c);assert.equal(restarted.running,false);restarted.running=true;
    await restarted.tick(market);assert.equal(restarted.ledger.orders.length,1);
    const chainConfig={...c,source:'chain'};restarted.configure(chainConfig);assert.equal(restarted.ledger.orders.length,0);
    restarted.configure(c);assert.equal(restarted.ledger.orders.length,1);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('concurrent ticks serialize and RPC errors never simulate fills',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pizza-serial-test-'));
  try{
    const engine=new PaperEngine(path.join(dir,'ledger.json'),c);engine.running=true;
    let release;const held=new Promise(r=>release=r);
    const market={snapshot:async()=>{await held;throw Error('RPC unavailable');}};
    const a=engine.tick(market);await engine.tick(market);assert.equal(engine.busy,true);release();await a;
    assert.equal(engine.ledger.orders.length,0);assert.equal(engine.market,null);assert.match(engine.lastError,/unavailable/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('swap encoding matches deployed router and caps settlement and minimum receipt',()=>{
  const tx=swapTransaction('buy',10000000n,parseUnits('4000',18),2000000000);
  assert.equal(tx.to,CHAIN.router);assert.equal(tx.value,0n);assert.equal(tx.chainId,4663);
  const decoded=ROUTER.decodeFunctionData('execute',tx.data);assert.equal(decoded.commands,'0x10');
  const coder=AbiCoder.defaultAbiCoder();const [actions,params]=coder.decode(['bytes','bytes[]'],decoded.inputs[0]);assert.equal(actions,'0x060c0f');
  const [swap]=coder.decode([`tuple(${KEY_TYPE},bool,uint128,uint128,uint256,bytes)`],params[0]);assert.equal(swap[1],true);assert.equal(swap[4],0n);
  const [token,max]=coder.decode(['address','uint256'],params[1]);assert.equal(token.toLowerCase(),CHAIN.usdg);assert.equal(max,10000000n);
  const [output,min]=coder.decode(['address','uint256'],params[2]);assert.equal(output.toLowerCase(),CHAIN.pizza);assert.equal(min,parseUnits('4000',18));
});
test('approval builder uses bounded amounts and explicit Permit2 expiration',()=>{
  const txs=approvalTransactions({...c,maxSpendRaw:'50000000',maxPositionRaw:parseUnits('100000',18).toString()},2000000000);
  assert.equal(txs.length,3);assert.ok(!txs.some(tx=>tx.to===CHAIN.pizza));const a=TOKEN_WRITE.decodeFunctionData('approve',txs[0].data);assert.equal(a[0].toLowerCase(),CHAIN.permit2);assert.equal(a[1],50000000n);
  const p=PERMIT2.decodeFunctionData('approve',txs[1].data);assert.equal(p[1].toLowerCase(),CHAIN.router);assert.equal(p[2],50000000n);assert.equal(p[3],2000000000n);
});
test('live review binds source, account, settings, expiry and contract fingerprints',()=>{
  const address='0x1111111111111111111111111111111111111111';
  const config={...c,source:'chain',walletAddress:address};const review={at:Date.now(),settingsHash:settingsHash(config)};
  assert.doesNotThrow(()=>checkReview(review,config,address));
  assert.throws(()=>checkReview(review,{...config,buyUsdg:'11'},address),/fresh live review/);
  assert.throws(()=>checkReview({...review,at:Date.now()-3601000},config,address),/expired/);
  assert.throws(()=>checkReview(review,config,'0x2222222222222222222222222222222222222222'),/differs/);
  assert.throws(()=>checkFingerprints({contracts:{router:{codeHash:'a'}}},{contracts:{router:{codeHash:'b'}}}),/changed/);
  assert.throws(()=>checkGas(config,{gasSpent:parseUnits('0.001',18).toString()},1n),/Cumulative/);
});
