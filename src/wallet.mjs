import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Wallet, getAddress } from 'ethers';
import { privateDirectory } from './store.mjs';
const execFileAsync = promisify(execFile);

// Passwords travel only from the operating-system dialog into this process.
// They are never accepted by HTTP, passed in arguments, persisted, or logged.
export async function passwordDialog(message) {
  if (process.platform !== 'darwin') throw Error('Native password dialogs require macOS.');
  const script = `text returned of (display dialog ${JSON.stringify(message)} default answer "" with hidden answer buttons {"Cancel", "Continue"} default button "Continue" with title "PIZZA Wallet — Local Only")`;
  try {
    const {stdout} = await execFileAsync('/usr/bin/osascript',['-e',script],{maxBuffer:4096,timeout:300000});
    return stdout.replace(/\r?\n$/,'');
  } catch { throw Error('Password dialog cancelled or unavailable.'); }
}
export function walletInfo(dir) {
  const file = path.join(dir,'wallet.json');
  if (!fs.existsSync(file)) return {exists:false, status:'No local wallet yet'};
  if (fs.lstatSync(file).isSymbolicLink()) throw Error('Wallet file cannot be a symbolic link.');
  const a = JSON.parse(fs.readFileSync(file,'utf8'));
  if (a.version !== 3 || !(a.crypto||a.Crypto)?.ciphertext) throw Error('Invalid encrypted wallet file.');
  return {exists:true,address:getAddress('0x'+a.address.replace(/^0x/,'')),status:'Encrypted · locked',file};
}
export async function createWallet(dir, prompt = passwordDialog) {
  privateDirectory(dir);
  if (walletInfo(dir).exists) throw Error('A local wallet already exists. It will not be overwritten.');
  let password = await prompt('Choose a unique wallet password of at least 14 characters. Keep it with your encrypted wallet backup.');
  if (password.length < 14 || password.length > 256) throw Error('Use a password between 14 and 256 characters.');
  let confirm = await prompt('Enter the same password again to create your dedicated wallet.');
  if (password !== confirm) throw Error('Passwords did not match. No wallet was created.');
  confirm = '';
  // Strip the HD mnemonic so the encrypted file contains one account only.
  const wallet = new Wallet(Wallet.createRandom().privateKey);
  const encrypted = await wallet.encrypt(password);
  password = '';
  const file = path.join(dir,'wallet.json');
  const fd = fs.openSync(file,'wx',0o600);
  try { fs.writeFileSync(fd,encrypted); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const parent=fs.openSync(dir,'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
  return {address:wallet.address,exists:true,status:'Encrypted · locked',file};
}
export async function unlockWallet(dir, prompt = passwordDialog) {
  const info = walletInfo(dir);
  if (!info.exists) throw Error('Create your wallet first.');
  const file = path.join(dir,'wallet.json');
  if ((fs.statSync(file).mode & 0o077) !== 0) throw Error('Wallet file permissions must be owner-only (600).');
  let password = await prompt('Unlock your local wallet. The password stays on this Mac.');
  let wallet;
  try { wallet = await Wallet.fromEncryptedJson(fs.readFileSync(file,'utf8'),password); }
  catch { throw Error('Unable to unlock wallet. Check the password and backup.'); }
  finally { password = ''; }
  if (wallet.address !== info.address) throw Error('Wallet address verification failed.');
  return wallet;
}
