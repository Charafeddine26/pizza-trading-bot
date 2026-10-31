import { keccak256, toUtf8Bytes, parseUnits } from 'ethers';
import { validateConfig } from './config.mjs';
export const settingsHash = c => keccak256(toUtf8Bytes(JSON.stringify(validateConfig(c))));
export function checkReview(review, config, address, now=Date.now()) {
  if (!review || review.settingsHash !== settingsHash(config)) throw Error('Save a fresh live review in the dashboard after changing settings.');
  if (now-review.at>3600000 || review.at>now+1000) throw Error('Live review expired (one hour). Review it again.');
  if (config.source!=='chain') throw Error('Live runner refuses synthetic demo data.');
  if (!config.walletAddress || config.walletAddress.toLowerCase()!==address.toLowerCase()) throw Error('Configured address differs from local wallet.');
  if(config.walletKind!=='dedicated') throw Error('Live mode supports the dedicated local EOA only. Existing/Fomo wallets remain watch-only.');
  if (!config.ethUsdg || (!config.buyBelow && !config.sellAbove)) throw Error('Set triggers and the ETH/USDG planning valuation first.');
}
export function checkFingerprints(expected, actual) {
  for (const [name,info] of Object.entries(expected.contracts)) {
    if (actual.contracts[name]?.codeHash!==info.codeHash || actual.contracts[name]?.address!==info.address) throw Error(`Contract bytecode/address changed: ${name}. Stop and review.`);
  }
}
export function checkGas(config,ledger,gasWei) {
  if(gasWei>parseUnits(config.maxGasEth,18)) throw Error('Transaction gas budget exceeds per-transaction cap.');
  if(BigInt(ledger.gasSpent||'0')+gasWei>parseUnits(config.maxGasSpendEth,18)) throw Error('Cumulative live gas budget reached.');
}
