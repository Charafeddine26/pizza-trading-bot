import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWallet,walletInfo,unlockWallet } from '../src/wallet.mjs';
test('disposable test wallet encrypts, decrypts, protects permissions and refuses overwrite',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pizza-wallet-test-'));
  // Test-only credential for a disposable empty account. No transaction is signed.
  const password='Test fixture passphrase 48! only';
  try{
    await assert.rejects(createWallet(dir,async()=> 'short'),/14/);
    let n=0;await assert.rejects(createWallet(dir,async()=>++n===1?password:'different passphrase'),/match/);
    const info=await createWallet(dir,async()=>password);
    assert.equal(walletInfo(dir).address,info.address);
    assert.equal(fs.statSync(path.join(dir,'wallet.json')).mode&0o777,0o600);
    assert.equal(fs.statSync(dir).mode&0o777,0o700);
    const json=JSON.parse(fs.readFileSync(path.join(dir,'wallet.json'),'utf8'));assert.ok((json.crypto||json.Crypto).ciphertext);assert.equal(json.mnemonic,undefined);assert.equal(json.privateKey,undefined);
    const wallet=await unlockWallet(dir,async()=>password);assert.equal(wallet.address,info.address);
    await assert.rejects(unlockWallet(dir,async()=> 'wrong password'),/Unable to unlock/);
    await assert.rejects(createWallet(dir,async()=>password),/already exists/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
