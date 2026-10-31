import { formatUnits, parseUnits, keccak256 } from 'ethers';
import { CHAIN, POOL_KEY, poolHash, ABI } from './constants.mjs';
import { ReadOnlyRpc } from './rpc.mjs';
import { PERMIT2 } from './transactions.mjs';
const MAX_AGE = 30000;
export class ChainMarket {
  constructor(url = process.env.PIZZA_RPC_URL || CHAIN.rpc) { this.rpc = new ReadOnlyRpc(url); this.verified = null; }
  async verify() {
    const rpc = this.rpc;
    if (Number(BigInt(await rpc.request('eth_chainId'))) !== CHAIN.id) throw Error('Wrong chain. Expected Robinhood Chain 4663.');
    const names = ['pizza','usdg','manager','stateView','quoter','router','permit2','hook','feePlugin'];
    const contracts = Object.fromEntries(await Promise.all(names.map(async k => {
      const code = await rpc.request('eth_getCode',[CHAIN[k],'latest']);
      if (!code || code === '0x') throw Error(`No contract at ${k}`);
      return [k,{address:CHAIN[k],codeHash:keccak256(code)}];
    })));
    const decimals = await Promise.all(['pizza','usdg'].map(k => rpc.call(CHAIN[k],ABI.token,'decimals',[],'latest')));
    const usdgSlot=await rpc.request('eth_getStorageAt',[CHAIN.usdg,'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc','latest']);
    const pizzaCode=await rpc.request('eth_getCode',[CHAIN.pizza,'latest']);
    const match=pizzaCode.match(/^0x3d3d3d3d363d3d37363d73([a-fA-F0-9]{40})5af4/);
    if(!match||BigInt(usdgSlot)===0n)throw Error('Token proxy layout changed.');
    for(const [name,address]of [['usdgImplementation','0x'+usdgSlot.slice(-40)],['pizzaImplementation','0x'+match[1]]]){
      const code=await rpc.request('eth_getCode',[address,'latest']);if(code==='0x')throw Error('Token implementation unavailable.');contracts[name]={address,codeHash:keccak256(code)};
    }
    if (Number(decimals[0][0]) !== 18 || Number(decimals[1][0]) !== 6) throw Error('Unexpected token decimals.');
    const block = '0x'+CHAIN.createdBlock.toString(16);
    const logs = await rpc.request('eth_getLogs',[{address:CHAIN.manager,fromBlock:block,toBlock:block,topics:[ABI.manager.getEvent('Initialize').topicHash,CHAIN.poolId]}]);
    if (logs.length !== 1) throw Error('Pool initialization evidence missing.');
    const p = ABI.manager.parseLog(logs[0]).args;
    const key = [p.currency0,p.currency1,Number(p.fee),Number(p.tickSpacing),p.hooks];
    if (poolHash(key) !== CHAIN.poolId || poolHash(POOL_KEY) !== CHAIN.poolId) throw Error('Pool key does not match expected pool ID.');
    const hookState=await rpc.call(CHAIN.hook,ABI.hook,'getState',[CHAIN.pizza],'latest');
    if(hookState.dopplerHook.toLowerCase()!==CHAIN.feePlugin || poolHash(hookState.poolKey)!==CHAIN.poolId) throw Error('Pool hook/plugin configuration changed.');
    this.verified = {at:Date.now(),chainId:CHAIN.id,contracts,poolKey:key,initializationTx:logs[0].transactionHash};
    return this.verified;
  }
  async snapshot(config) {
    if (!this.verified || Date.now()-this.verified.at > 300000) await this.verify();
    const block = await this.rpc.request('eth_getBlockByNumber',['latest',false]);
    if (!block?.hash || !block.number) throw Error('Block unavailable.');
    const blockTime = Number(BigInt(block.timestamp))*1000;
    if (Date.now()-blockTime > config.maxBlockAgeSeconds*1000 || blockTime-Date.now() > 10000) throw Error('RPC block is stale or has an invalid timestamp.');
    const [state,liquidity,gasPrice] = await Promise.all([
      this.rpc.call(CHAIN.stateView,ABI.state,'getSlot0',[CHAIN.poolId],block.number),
      this.rpc.call(CHAIN.stateView,ABI.state,'getLiquidity',[CHAIN.poolId],block.number),
      this.rpc.request('eth_gasPrice'),
    ]);
    if (state[0] === 0n || liquidity[0] === 0n) throw Error('Pool is uninitialized or has no active liquidity.');
    // currency0=USDG(6), currency1=PIZZA(18). Keep financial arithmetic in integers.
    const spotPrice = 10n**30n * 2n**192n / (state[0]*state[0]);
    return {source:'chain',block:Number(BigInt(block.number)),blockTag:block.number,blockHash:block.hash,blockTime,at:Date.now(),spotPrice:spotPrice.toString(),spot:Number(formatUnits(spotPrice,18)),gasPriceWei:BigInt(gasPrice).toString(),liquidity:liquidity[0].toString(),lpFeePpm:Number(state[3]),verified:this.verified};
  }
  async quote(side, amount, snapshot, config) {
    if (Date.now()-snapshot.at > MAX_AGE) throw Error('Snapshot expired before quote.');
    const [out, gas] = await this.rpc.call(CHAIN.quoter,ABI.quoter,'quoteExactInputSingle',[[POOL_KEY,side === 'buy',amount,'0x']],snapshot.blockTag);
    if (out <= 0n) throw Error('Quoter returned no output.');
    // Compare with a small same-direction quote. This separates size impact from
    // hook/LP fees more usefully than comparing all fees with the raw pool price.
    const small = side === 'buy' ? 1000000n : 10n**18n;
    const [ref] = amount <= small ? [out] : await this.rpc.call(CHAIN.quoter,ABI.quoter,'quoteExactInputSingle',[[POOL_KEY,side === 'buy',small,'0x']],snapshot.blockTag);
    const impactBps = amount <= small ? 0 : Number(max(0n,(ref*amount-out*small)*10000n/(ref*amount)));
    // Includes a conservative allowance for router settlement and L2 data fees;
    // live mode must replace this with eth_estimateGas on the full transaction.
    const gasUnits = gas*2n+200000n;
    return finishQuote(side,amount,out,impactBps,gasUnits,BigInt(snapshot.gasPriceWei),snapshot,config,'quoter-planning');
  }
  async wallet(address, block = 'latest') {
    if (!address) return null;
    const [code,eth,usdg,pizza] = await Promise.all([
      this.rpc.request('eth_getCode',[address,block]),this.rpc.request('eth_getBalance',[address,block]),
      this.rpc.call(CHAIN.usdg,ABI.token,'balanceOf',[address],block),this.rpc.call(CHAIN.pizza,ABI.token,'balanceOf',[address],block),
    ]);
    const allowances=await Promise.all(['usdg','pizza'].map(async token=>{
      const [erc,p2]=await Promise.all([this.rpc.call(CHAIN[token],ABI.token,'allowance',[address,CHAIN.permit2],block),this.rpc.call(CHAIN.permit2,PERMIT2,'allowance',[address,CHAIN[token],CHAIN.router],block)]);
      return {token,erc20ToPermit2:erc[0].toString(),permit2ToRouter:p2[0].toString(),expiresAt:Number(p2[1])*1000};
    }));
    return {address,kind:code === '0x' ? 'EOA' : code.startsWith('0xef0100') ? 'Delegated EIP-7702' : 'Smart contract',eth:formatUnits(BigInt(eth),18),usdg:formatUnits(usdg[0],6),pizza:formatUnits(pizza[0],18),allowances};
  }
}
const max = (a,b) => a > b ? a : b;
export function finishQuote(side,amount,out,impactBps,gasUnits,gasPrice,snapshot,config,gasKind) {
  const minOut = out*BigInt(10000-config.slippageBps)/10000n;
  const gasWei = gasUnits*gasPrice;
  // ETH/USDG is a user-entered planning assumption, never presented as a feed.
  const ethPrice = config.ethUsdg ? parseUnits(config.ethUsdg,6) : null;
  const gasUsdg = ethPrice ? (gasWei*ethPrice+10n**18n-1n)/10n**18n : null;
  const pizza = side === 'buy' ? minOut : amount;
  const usdg = side === 'buy' ? amount+(gasUsdg || 0n) : max(0n,minOut-(gasUsdg || 0n));
  const effectivePrice = usdg*10n**30n/pizza;
  return {side,amountIn:amount.toString(),amountOut:out.toString(),minOut:minOut.toString(),impactBps,gasUnits:gasUnits.toString(),gasWei:gasWei.toString(),gasEth:formatUnits(gasWei,18),gasUsdg:gasUsdg?.toString() ?? null,gasKind,effectivePrice:effectivePrice.toString(),effective:Number(formatUnits(effectivePrice,18)),block:snapshot.block,blockHash:snapshot.blockHash,blockTime:snapshot.blockTime,at:Date.now(),source:snapshot.source};
}
export class DemoMarket {
  constructor() { this.step = 0; }
  async snapshot() {
    this.step++;
    const spot = 0.002*(1+0.18*Math.sin(this.step/5));
    return {source:'demo',block:this.step,blockHash:`synthetic-${this.step}`,blockTime:Date.now(),at:Date.now(),spot,spotPrice:BigInt(Math.round(spot*1e18)).toString(),gasPriceWei:'100000000',liquidity:'synthetic',lpFeePpm:0};
  }
  async quote(side,amount,snapshot,config) {
    const price = BigInt(snapshot.spotPrice);
    const usdgSize = side === 'buy' ? amount : amount*price/10n**30n;
    const impactBps = Number(usdgSize/10000000n);
    const gross = side === 'buy' ? amount*10n**30n/price : amount*price/10n**30n;
    const out = gross*BigInt(Math.max(1,10000-200-impactBps))/10000n;
    return finishQuote(side,amount,out,impactBps,500000n,100000000n,snapshot,config,'synthetic');
  }
  async wallet() { return null; }
}
