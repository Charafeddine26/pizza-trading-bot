import { AbiCoder, Interface } from 'ethers';
import { CHAIN, POOL_KEY, KEY_TYPE } from './constants.mjs';
const coder=AbiCoder.defaultAbiCoder();
export const ROUTER = new Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline) payable']);
export const TOKEN_WRITE = new Interface(['function approve(address spender,uint256 amount) returns(bool)','event Transfer(address indexed from,address indexed to,uint256 value)']);
export const PERMIT2 = new Interface(['function allowance(address owner,address token,address spender) view returns(uint160 amount,uint48 expiration,uint48 nonce)','function approve(address token,address spender,uint160 amount,uint48 expiration)']);
export function swapTransaction(side,amount,minOut,deadline) {
  if (!['buy','sell'].includes(side) || amount <= 0n || minOut <= 0n || amount >= 2n**127n || minOut >= 2n**128n) throw Error('Invalid swap bounds.');
  const input=side==='buy'?CHAIN.usdg:CHAIN.pizza,output=side==='buy'?CHAIN.pizza:CHAIN.usdg;
  // Verified deployed IV4Router has minHopPriceX36 in its tuple. The total
  // minimum and TAKE_ALL minimum both enforce the same single-hop protection.
  const swap=coder.encode([`tuple(${KEY_TYPE} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,uint256 minHopPriceX36,bytes hookData)`],[[POOL_KEY,side==='buy',amount,minOut,0n,'0x']]);
  const settle=coder.encode(['address','uint256'],[input,amount]);
  const take=coder.encode(['address','uint256'],[output,minOut]);
  const actions=coder.encode(['bytes','bytes[]'],['0x060c0f',[swap,settle,take]]);
  return {to:CHAIN.router,value:0n,data:ROUTER.encodeFunctionData('execute',['0x10',[actions],deadline]),chainId:CHAIN.id};
}
export function approvalTransactions(config,expiration) {
  const targets = [
    {token:CHAIN.usdg,amount:config.buyBelow ? BigInt(config.maxSpendRaw) : 0n},
    {token:CHAIN.pizza,amount:config.sellAbove ? BigInt(config.maxPositionRaw) : 0n},
  ];
  return targets.filter(x=>x.amount>0n).flatMap(({token,amount})=>{
    const router={to:CHAIN.permit2,value:0n,data:PERMIT2.encodeFunctionData('approve',[token,CHAIN.router,amount,expiration]),chainId:CHAIN.id,label:`Permit2 allowance: ${token} → router (expires in 24 hours)`,token,amount:amount.toString()};
    // PIZZA's verified DopplerERC20V1 implementation fixes its token-level
    // Permit2 allowance at infinity. Attempts to bound it would revert. Only
    // the separate router permission is granted here, with a cap and expiry.
    if(token===CHAIN.pizza)return [router];
    return [{to:token,value:0n,data:TOKEN_WRITE.encodeFunctionData('approve',[CHAIN.permit2,amount]),chainId:CHAIN.id,label:`ERC20 allowance: ${token} → Permit2`,token,amount:amount.toString()},router];
  });
}
