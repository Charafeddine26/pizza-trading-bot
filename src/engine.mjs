import { parseUnits, formatUnits } from 'ethers';
import { randomUUID } from 'node:crypto';
import { atomicJson, readJson } from './store.mjs';
const units = (c,k,d) => parseUnits(c[k],d);
export function newLedger(c) {
  return {id:randomUUID(),usdg:units(c,'paperUsdg',6).toString(),pizza:units(c,'paperPizza',18).toString(),eth:units(c,'paperEth',18).toString(),spent:'0',gasSpent:'0',lastFill:0,lastBlock:0,latched:{buy:false,sell:false},orders:[]};
}
export function rearm(ledger, quotes, c) {
  if (c.buyBelow && quotes.buy && BigInt(quotes.buy.effectivePrice) > units(c,'buyBelow',18)*BigInt(10000+c.rearmBps)/10000n) ledger.latched.buy = false;
  if (c.sellAbove && quotes.sell && BigInt(quotes.sell.effectivePrice) < units(c,'sellAbove',18)*BigInt(10000-c.rearmBps)/10000n) ledger.latched.sell = false;
}
export function checkOrder(c, ledger, q, now = Date.now()) {
  if (!q) return 'Quote unavailable';
  if (q.source !== c.source) return 'Market source mismatch';
  if (!c.ethUsdg || q.gasUsdg === null) return 'Enter an ETH/USDG gas valuation for all-in triggers';
  if (now-q.at > c.maxQuoteAgeSeconds*1000 || q.at > now+1000) return 'Quote expired';
  if (now-q.blockTime > c.maxBlockAgeSeconds*1000 || q.blockTime > now+10000) return 'Block expired';
  if (q.block < ledger.lastBlock) return 'Block moved backwards';
  if (q.impactBps > c.maxImpactBps) return 'Price impact exceeds limit';
  if (BigInt(q.gasWei) > units(c,'maxGasEth',18)) return 'Gas budget exceeds limit';
  if (BigInt(ledger.gasSpent||'0')+BigInt(q.gasWei)>units(c,'maxGasSpendEth',18)) return 'Cumulative gas budget reached';
  if (ledger.orders.length >= c.maxTrades) return 'Maximum trade count reached';
  if (now-ledger.lastFill < c.cooldownSeconds*1000) return 'Cooldown active';
  if (ledger.latched[q.side]) return 'Trigger already filled; waiting to rearm';
  if (BigInt(q.amountOut) <= 0n || BigInt(q.minOut) <= 0n) return 'No usable output';
  if (BigInt(ledger.eth) < BigInt(q.gasWei)) return 'Insufficient ETH for gas budget';
  const expectedInput = q.side === 'buy' ? units(c,'buyUsdg',6) : units(c,'sellPizza',18);
  if (BigInt(q.amountIn) !== expectedInput) return 'Quote size differs from settings';
  const price = BigInt(q.effectivePrice);
  if (q.side === 'buy') {
    if (!c.buyBelow || price > units(c,'buyBelow',18)) return 'Buy trigger not reached';
    if (BigInt(ledger.usdg) < expectedInput) return 'Insufficient USDG';
    if (BigInt(ledger.spent)+expectedInput > units(c,'maxSpendUsdg',6)) return 'Maximum cumulative buying spend reached';
    if (BigInt(ledger.pizza)+BigInt(q.amountOut) > units(c,'maxPositionPizza',18)) return 'Quoted position exceeds limit';
  } else {
    if (!c.sellAbove || price < units(c,'sellAbove',18)) return 'Sell trigger not reached';
    if (BigInt(ledger.pizza) < expectedInput) return 'Insufficient PIZZA';
  }
  return null;
}
export class PaperEngine {
  constructor(file,config) {
    this.file = file; this.config = config;
    this.state = readJson(file,{version:1,ledgers:{}});
    if (this.state.version !== 1) throw Error('Unrecognized simulation ledger version.');
    this.running = false; this.busy = false; this.market = null; this.quotes = {}; this.wallet = null;
    this.history = []; this.message = 'Simulation paused'; this.lastError = null;
    this.ensureLedger();
  }
  get ledger() { return this.state.ledgers[this.config.source]; }
  ensureLedger() { if (!this.ledger) { this.state.ledgers[this.config.source] = newLedger(this.config); this.save(); } }
  save() { atomicJson(this.file,this.state); }
  configure(config) { if (this.busy) throw Error('A quote refresh is in progress; try again shortly.'); this.running=false;this.config=config;this.ensureLedger();this.market=null;this.quotes={};this.history=[];this.message='Settings saved · simulation paused'; }
  reset() { if(this.busy || this.running) throw Error('Pause simulation and wait for the current refresh before resetting.'); this.state.ledgers[this.config.source]=newLedger(this.config);this.save();this.message='Simulation balance reset'; }
  async tick(market) {
    if (this.busy) return;
    this.busy = true;
    try {
      const c = this.config, snapshot = await market.snapshot(c);
      const entries = await Promise.allSettled([
        market.quote('buy',units(c,'buyUsdg',6),snapshot,c),
        market.quote('sell',units(c,'sellPizza',18),snapshot,c),
        c.walletAddress ? market.wallet(c.walletAddress,snapshot.blockTag) : Promise.resolve(null),
      ]);
      this.market=snapshot;this.quotes={};
      for (let i=0;i<2;i++) if(entries[i].status==='fulfilled') this.quotes[i===0?'buy':'sell']=entries[i].value;
      this.wallet=entries[2].status==='fulfilled'?entries[2].value:null;
      this.lastError = entries.filter(x=>x.status==='rejected').map(x=>x.reason.message).join('; ') || null;
      this.history.push({at:snapshot.at,spot:snapshot.spot}); this.history=this.history.slice(-240);
      if (!this.running) { this.message='Simulation paused · prices updating'; return; }
      const next = structuredClone(this.ledger);
      rearm(next,this.quotes,c);
      let filled = false;
      const reasons = [];
      for (const side of ['buy','sell']) {
        const q=this.quotes[side], reason=checkOrder(c,next,q);
        if (reason) {reasons.push(`${side}: ${reason}`); continue;}
        const id=`${next.id}:${side}:${q.blockHash}`;
        if(next.orders.some(o=>o.id===id)) {reasons.push('Duplicate quote block');continue;}
        const amount=BigInt(q.amountIn),out=BigInt(q.minOut);
        if(side==='buy') { next.usdg=(BigInt(next.usdg)-amount).toString();next.pizza=(BigInt(next.pizza)+out).toString();next.spent=(BigInt(next.spent)+amount).toString(); }
        else { next.pizza=(BigInt(next.pizza)-amount).toString();next.usdg=(BigInt(next.usdg)+out).toString(); }
        next.eth=(BigInt(next.eth)-BigInt(q.gasWei)).toString();
        next.gasSpent=(BigInt(next.gasSpent||'0')+BigInt(q.gasWei)).toString();
        next.latched[side]=true;next.lastFill=Date.now();next.lastBlock=q.block;
        next.orders.push({id,side,at:Date.now(),status:'simulated',source:c.source,quote:q,transactionHash:null});
        filled=true;break;
      }
      this.state.ledgers[c.source]=next;
      this.save();
      this.message=filled?'Simulated fill recorded at minimum output and gas budget':reasons.join(' · ');
    } catch(error) { this.lastError=error.message;this.message='Market unavailable · no simulated fills';this.market=null;this.quotes={}; }
    finally { this.busy=false; }
  }
  view() {
    const l=this.ledger;
    return {running:this.running,busy:this.busy,market:this.market,quotes:this.quotes,wallet:this.wallet,history:this.history,message:this.message,error:this.lastError,ledger:{...l,usdgFormatted:formatUnits(l.usdg,6),pizzaFormatted:formatUnits(l.pizza,18),ethFormatted:formatUnits(l.eth,18),spentFormatted:formatUnits(l.spent,6)}};
  }
}
