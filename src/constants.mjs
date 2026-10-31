import { AbiCoder, Interface, keccak256 } from 'ethers';
export const CHAIN = Object.freeze({
  id: 4663, name: 'Robinhood Chain', symbol: 'ETH',
  rpc: 'https://robinhood.api.pocket.network',
  explorer: 'https://robinhoodchain.blockscout.com',
  pizza: '0xd086f891229cd123aadfcae7c4b40150a80fd9d7',
  usdg: '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
  poolId: '0xdf3fbf9be296615d5ee32ccb4c2884599a93dd5dc91ad2b779dda99c7ce53bdd',
  manager: '0x8366a39cc670b4001a1121b8f6a443a643e40951',
  stateView: '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b',
  quoter: '0x8dc178efb8111bb0973dd9d722ebeff267c98f94',
  router: '0x8876789976decbfcbbbe364623c63652db8c0904',
  permit2: '0x000000000022d473030f116ddee9f6b43ac78ba3',
  hook: '0x4e3468951d49f2eea976ed0d6e75ffcb44a9a544',
  feePlugin: '0xe2aebc987592593b667ec29178d0a83929db78b6',
  createdBlock: 100319502,
});
export const KEY_TYPE = 'tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)';
export const POOL_KEY = Object.freeze([CHAIN.usdg, CHAIN.pizza, 8388608, 8, CHAIN.hook]);
export const poolHash = key => keccak256(AbiCoder.defaultAbiCoder().encode([KEY_TYPE], [key]));
export const ABI = {
  token: new Interface(['function decimals() view returns(uint8)', 'function balanceOf(address) view returns(uint256)', 'function allowance(address,address) view returns(uint256)']),
  state: new Interface(['function getSlot0(bytes32) view returns(uint160 sqrtPriceX96,int24 tick,uint24 protocolFee,uint24 lpFee)', 'function getLiquidity(bytes32) view returns(uint128)']),
  quoter: new Interface([`function quoteExactInputSingle(tuple(${KEY_TYPE} poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns(uint256 amountOut,uint256 gasEstimate)`]),
  manager: new Interface(['event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)']),
  fees: new Interface(['function getFeeSchedule(bytes32) view returns(uint256,uint256,uint256,uint256,uint256)']),
  hook: new Interface([`function getState(address) view returns(address numeraire,uint256 totalTokensOnBondingCurve,address dopplerHook,bytes graduationCalldata,uint8 status,${KEY_TYPE} poolKey,int24 farTick)`]),
};
