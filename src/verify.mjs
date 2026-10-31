import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChainMarket } from './market.mjs';
import { DEFAULT_CONFIG } from './config.mjs';
import { parseUnits } from 'ethers';
const market = new ChainMarket();
try {
  const verification=await market.verify();
  const snapshot=await market.snapshot(DEFAULT_CONFIG);
  const quotes=await Promise.all(['buy','sell'].map(side=>market.quote(side,parseUnits(side==='buy'?'10':'1000',side==='buy'?6:18),snapshot,DEFAULT_CONFIG)));
  const result={checkedAt:new Date().toISOString(),rpc:market.rpc.url,verification,snapshot,quotes,notice:'Read-only verification. Quoter gas is a planning estimate. No wallet, approvals, signatures, or transactions.'};
  const root=fileURLToPath(new URL('../',import.meta.url));
  fs.writeFileSync(path.join(root,'docs','chain-verification.json'),JSON.stringify(result,null,2));
  console.log(`Verified Robinhood Chain ${verification.chainId}, pool key and deployed contracts.\nBlock ${snapshot.block}. Both buy and sell quotes returned.\nEvidence saved to docs/chain-verification.json. No transactions sent.`);
} catch(error) {console.error(error.message);process.exitCode=1;}
