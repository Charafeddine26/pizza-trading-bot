const ALLOWED = new Set(['eth_chainId','eth_blockNumber','eth_getBlockByNumber','eth_getCode','eth_getStorageAt','eth_getBalance','eth_call','eth_estimateGas','eth_gasPrice','eth_getLogs','eth_getTransactionReceipt','eth_getTransactionByHash','eth_getTransactionCount']);
export class ReadOnlyRpc {
  constructor(url) {
    const u = new URL(url);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname))) throw Error('RPC must use HTTPS (or localhost for tests).');
    this.url = url; this.id = 0;
  }
  async request(method, params = []) {
    if (!ALLOWED.has(method)) throw Error(`Read-only RPC forbids ${method}`);
    const response = await fetch(this.url, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:++this.id,method,params}),signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw Error(`RPC HTTP ${response.status}`);
    const result = await response.json();
    if (result.error) throw Error(`RPC ${result.error.code}: ${String(result.error.message).slice(0,200)}`);
    if (!Object.hasOwn(result,'result')) throw Error('Malformed RPC response');
    return result.result;
  }
  async call(address, abi, name, args, block) {
    const result = await this.request('eth_call',[{to:address,data:abi.encodeFunctionData(name,args)},block]);
    return abi.decodeFunctionResult(name,result);
  }
}
