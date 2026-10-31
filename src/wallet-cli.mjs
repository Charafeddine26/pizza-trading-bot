import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWallet, unlockWallet } from './wallet.mjs';
const root = fileURLToPath(new URL('../',import.meta.url));
const dir = process.env.PIZZA_DATA_DIR||path.join(root,'.local');
try {
  if (process.argv[2] === 'create') {
    const info = await createWallet(dir);
    console.log(`Wallet created and encrypted. Public address: ${info.address}\nBackup file: ${info.file}\nNo funds moved. No transactions signed.`);
  } else if (process.argv[2] === 'check') {
    const wallet = await unlockWallet(dir);
    console.log(`Backup decrypts correctly. Public address: ${wallet.address}\nNo transactions signed.`);
  } else throw Error('Use wallet:create or wallet:check.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
