import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
export function privateDirectory(dir) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if (fs.lstatSync(dir).isSymbolicLink()) throw Error('Local data directory cannot be a symbolic link.');
  fs.chmodSync(dir,0o700);
}
export function atomicJson(file, data) {
  privateDirectory(path.dirname(file));
  const tmp = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp,'wx',0o600);
  try { fs.writeFileSync(fd,JSON.stringify(data,null,2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp,file);
  const dir = fs.openSync(path.dirname(file),'r'); try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
}
export const readJson = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : fallback;
