import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {AbiCoder,keccak256,solidityPacked,zeroPadValue,toBeHex,parseUnits,toQuantity} from 'ethers';
import {ChainMarket} from './market.mjs';
import {CHAIN,ABI} from './constants.mjs';
import {DEFAULT_CONFIG} from './config.mjs';
import {swapTransaction,PERMIT2,approvalTransactions} from './transactions.mjs';
const coder=AbiCoder.defaultAbiCoder(),account='0x0000000000000000000000000000000000000b07';
const slot=(address,key)=>keccak256(coder.encode(['address','uint256'],[address,key]));
const word=n=>zeroPadValue(toBeHex(n),32);
const usdgBal=slot(account,1),usdgAllowance=slot(CHAIN.permit2,BigInt(slot(account,3)));
const pizzaBal=keccak256(solidityPacked(['address','uint64','uint32'],[account,0,'0x87a211a2']));
const pizzaAllowance=keccak256(solidityPacked(['address','uint64','uint32','address'],[account,0,'0x7f5e9f20',CHAIN.permit2]));
const expiration=2000000000n;
const override={
 [account]:{balance:toQuantity(parseUnits('1',18))},
 [CHAIN.usdg]:{stateDiff:{[usdgBal]:word(1000000000n),[usdgAllowance]:word(1000000000n)}},
 [CHAIN.pizza]:{stateDiff:{[pizzaBal]:word(parseUnits('100000',18)),[pizzaAllowance]:word(parseUnits('100000',18))}},
 [CHAIN.permit2]:{stateDiff:{}},
};
for(const token of [CHAIN.pizza,CHAIN.usdg]){const key=slot(CHAIN.router,BigInt(slot(token,BigInt(slot(account,1)))));override[CHAIN.permit2].stateDiff[key]=word(parseUnits('100000',18)+(expiration<<160n));}
const market=new ChainMarket();const snapshot=await market.snapshot(DEFAULT_CONFIG);const results=[];
for(const k of ['pizza','usdg']){
 const d=await market.rpc.request('eth_call',[{to:CHAIN[k],data:ABI.token.encodeFunctionData('balanceOf',[account])},snapshot.blockTag,override]);
 console.log(k,'simulated balance',ABI.token.decodeFunctionResult('balanceOf',d)[0].toString());
}
for(const side of ['buy','sell']){
 try{
  const q=await market.quote(side,parseUnits(side==='buy'?'10':'1000',side==='buy'?6:18),snapshot,DEFAULT_CONFIG);
  const tx=swapTransaction(side,BigInt(q.amountIn),BigInt(q.minOut),Math.floor(Date.now()/1000)+600);
  const req={from:account,to:tx.to,data:tx.data,value:'0x0'};
  const result=await market.rpc.request('eth_call',[req,snapshot.blockTag,override]);
  const estimate=await market.rpc.request('eth_estimateGas',[req,snapshot.blockTag,override]);
  console.log(side,'PASS',result,parseInt(estimate,16));results.push({side,result,estimateGas:parseInt(estimate,16),quote:q});
 }catch(e){console.log(side,'FAIL',e.message);results.push({side,error:e.message});}
}
const approvalChecks=[];
for(const tx of approvalTransactions({...DEFAULT_CONFIG,buyBelow:'0.001',sellAbove:'0.003',maxSpendRaw:'50000000',maxPositionRaw:parseUnits('100000',18).toString()},Number(expiration))){
  const result=await market.rpc.request('eth_call',[{from:account,to:tx.to,data:tx.data,value:'0x0'},snapshot.blockTag,override]);
  approvalChecks.push({target:tx.to,label:tx.label,result});
}
console.log('Allowance calldata simulations PASS (read-only; no approvals requested).');
fs.writeFileSync(path.join(fileURLToPath(new URL('../',import.meta.url)),'docs/router-simulation.json'),JSON.stringify({at:new Date().toISOString(),block:snapshot.block,account,method:'eth_call and eth_estimateGas with ephemeral balances and allowances. No transactions signed, approvals requested, or state persisted on chain.',results,approvalChecks},null,2));

if(results.some(r=>r.error))process.exitCode=1;
