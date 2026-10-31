import { isAddress, parseUnits } from 'ethers';
export const DEFAULT_CONFIG = Object.freeze({
  source:'chain', walletAddress:'', walletKind:'dedicated',
  buyBelow:'', sellAbove:'', buyUsdg:'10', sellPizza:'1000',
  maxSpendUsdg:'50', maxPositionPizza:'100000', slippageBps:100,
  maxImpactBps:100, cooldownSeconds:60, rearmBps:100,
  maxQuoteAgeSeconds:20, maxBlockAgeSeconds:30,
  maxGasEth:'0.0001', maxGasSpendEth:'0.001', ethUsdg:'',
  pollSeconds:5, maxTrades:20, maxRuntimeMinutes:60,
  paperUsdg:'100', paperPizza:'0', paperEth:'0.001',
});
export const decimal = (value, places, name, zero = false) => {
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value) || value.length > 60) throw Error(`${name} must be a plain decimal.`);
  let n; try { n = parseUnits(value, places); } catch { throw Error(`${name} has too many decimals.`); }
  if (n < 0n || (!zero && n === 0n) || n >= 2n ** 127n) throw Error(`${name} is out of range.`);
  return n;
};
export function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected settings object.');
  for (const k of Object.keys(input)) if (!(k in DEFAULT_CONFIG)) throw Error(`Unknown setting: ${k}`);
  const c = {...DEFAULT_CONFIG,...input};
  if (!['chain','demo'].includes(c.source)) throw Error('Unknown market source.');
  if (!['dedicated','evm','fomo'].includes(c.walletKind)) throw Error('Unknown wallet type.');
  if (typeof c.walletAddress !== 'string' || (c.walletAddress && (!isAddress(c.walletAddress) || /^0x0{40}$/i.test(c.walletAddress)))) throw Error('Enter a valid nonzero public EVM address.');
  for (const [k,d] of [['buyBelow',18],['sellAbove',18],['ethUsdg',6]]) if (c[k] !== '') decimal(c[k],d,k);
  for (const [k,d] of [['buyUsdg',6],['sellPizza',18],['maxSpendUsdg',6],['maxPositionPizza',18],['maxGasEth',18],['maxGasSpendEth',18]]) decimal(c[k],d,k);
  for (const [k,d] of [['paperUsdg',6],['paperPizza',18],['paperEth',18]]) decimal(c[k],d,k,true);
  for (const [k,min,max] of [['slippageBps',0,1000],['maxImpactBps',0,1000],['cooldownSeconds',1,86400],['rearmBps',1,2000],['maxQuoteAgeSeconds',1,60],['maxBlockAgeSeconds',1,120],['pollSeconds',1,60],['maxTrades',1,1000],['maxRuntimeMinutes',1,1440]]) {
    if (!Number.isInteger(c[k]) || c[k] < min || c[k] > max) throw Error(`${k} must be an integer between ${min} and ${max}.`);
  }
  if (c.buyBelow && c.sellAbove && decimal(c.buyBelow,18,'buy') >= decimal(c.sellAbove,18,'sell')) throw Error('Sell trigger must exceed buy trigger.');
  return c;
}
