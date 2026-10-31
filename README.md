# PIZZA trading desk

A local Mac app for wallet setup, price-trigger simulation, and an explicitly launched native trading process on Robinhood Chain (4663).

## Open it

Double-click **Start PIZZA Desk.command**, or open **http://127.0.0.1:4317** if it is already running. Node.js 22 or newer is required. Dependencies are already installed in this delivered copy; the launcher installs locked dependencies if needed.

1. **Wallet setup:** click **Create dedicated wallet**. Enter and confirm a unique password in the Mac dialogs. No private key is shown in chat or accepted by the website.
2. Click **Show backup location** and copy the encrypted `wallet.json` to your own backup location. Keep its password separately. Click **Check wallet password** to verify decryption. This checks the working file; also preserve your backup copy.
3. **Your strategy:** enter buy/sell prices in **USDG per PIZZA**, trade sizes, spending and gas limits. Empty trigger fields disable that side. Enter your current ETH/USDG valuation for gas planning.
4. **Save settings**, then **Run simulation**. No funding is needed. Use **Activity** to see fills and the reason a trade is waiting or blocked.

For a quick demonstration, choose **Load synthetic demo example**, save, reset virtual balances while paused, and run. Its prices and ETH valuation are examples, not market data. Demo and chain simulations have separate persistent ledgers.

## Wallet and funding

The dedicated account is an ordinary EVM account. It needs **ETH on Robinhood Chain** for gas, **USDG** for buys, and **PIZZA** for sells. ETH on Ethereum mainnet cannot pay Robinhood Chain gas. The app does not bridge or transfer deposits for you.

The dashboard can inspect any public EVM address, including a Fomo-managed address. It detects plain accounts, EIP-7702 delegation and contract accounts. Public balance inspection does not prove signing access. Existing and Fomo accounts are **watch-only** in this implementation. No unofficial Fomo API or embedded-wallet session is used. The live runner accepts only the dedicated local wallet and refuses accounts with deployed/delegated code.

The encrypted wallet uses ethers’ Web3 Secret Storage format with scrypt. Its directory has mode `700` and file mode `600`. Passwords enter a separate native Mac dialog, not HTTP or command-line arguments. The simulation server never decrypts the wallet for trading. A separate live process holds the unlocked key in memory only while running. Encryption does not protect a wallet from malware on an unlocked Mac. No recovery key or seed is stored elsewhere by this app.

## Explicit live setup

Development and validation did **not** request approvals, sign transactions, or send transactions. The app starts paused in simulation mode; it never restarts live trading automatically.

When you choose to use live mode:

1. Create the dedicated wallet, back it up, verify its password, and fund it on the correct chain.
2. Select **Current chain data**, save your settings, and test them in simulation.
3. Check the review box and click **Save live review**. This pins the settings, account and current deployed bytecode. Reviews expire after one hour for launching a process; changing a setting invalidates the review.
4. Type **APPROVE ALLOWANCES** and click **Prepare allowances…**. Read the native confirmation before unlocking. This separately authorizes real approval transactions; it does not start trading. It may require up to four transactions including a zero-first USDG reset.
5. Type **START LIVE** and click **Start live runner…**. Read the separate confirmation and unlock locally. This explicitly enables real automatic swaps.
6. Use **Stop live** in the header, **Stop live runner** in settings, or double-click **Stop Live Trading.command**. Closing the page does not stop the process. A transaction already broadcast may still complete.

Allowances are bounded to the configured maximum cumulative USDG buys and PIZZA position cap. USDG uses two layers: token approval to Permit2, then Permit2 approval to the pinned Universal Router. **PIZZA’s verified token code already fixes its token-level Permit2 allowance at infinity and rejects attempts to change it. The app skips that impossible approval and grants only a bounded PIZZA router allowance through Permit2. The Permit2 router allowances expire after 24 hours; the USDG ERC20 allowance has no time-based expiry.** The app does not request unlimited approvals, but PIZZA’s built-in Permit2 trust cannot be revoked by its holder. Changing budgets may require re-preparing allowances. Existing allowances are displayed in Activity. Stopping the runner does not revoke allowances.

Every swap uses a fresh exact-input quote, bounded settlement, a minimum output, a 60-second deadline, full router `eth_call` simulation, full transaction gas estimation and another account/chain/deployment check before signing. Gas estimates are padded and capped; native ETH gas spending is tracked independently. The bot checks for external pending nonces and refuses concurrent wallet use.

The runner’s default maximum session is **60 minutes** (configurable), with a default 5-second polling interval (configurable down to 1 second). It is not a low-latency trading service; public RPC latency, rate limits, sequential safety checks and block inclusion affect reaction time. A long interruption or Mac sleep stops the runner on resumption. The Mac must remain awake and the local process must keep running.

## What a price means

- **Pool spot** comes from the pinned StateView at a recent RPC block. It is displayed for context and does not decide a fill.
- **Buy/sell quotes** come from Uniswap V4Quoter calls against the exact pool key and block. The quoter executes the pool hook in the call, capturing its net effect and the requested trade size. No hardcoded 2% fee is substituted for an executable quote.
- **Trigger prices** use minimum output after the slippage allowance and an ETH gas budget converted using **your manual ETH/USDG assumption**. A buy must cost at most its threshold; a sell must return at least its threshold. These are USDG units, not a guarantee of USD value or USDG’s peg.
- **Size impact** compares the requested trade with a small same-direction executable quote, so ordinary hook/LP fees are not mistaken entirely for size impact. Rounding and size-dependent hook behavior can affect this estimate.
- Simulation gas uses a conservative **quoter-based planning estimate**. Live mode additionally requires a full funded/approved-account router call and `eth_estimateGas`, with padding. The displayed quote is conditional on the gas valuation assumption, and simulation is not an execution guarantee.
- The position cap is a **pre-trade quote check**. Favorable execution can deliver more PIZZA than quoted. It is not a hard on-chain upper bound on received tokens. Actual token deltas are checked after confirmation.

## Safety and recovery behavior

- Integer arithmetic for token amounts and price comparisons; token decimals and pool hash are verified.
- One live process per local data directory; one transaction pending at a time; no automatic nonce replacement or blind retry.
- The signed transaction hash and nonce are durably journaled before broadcast. Uncertain broadcasts keep the pending record and block further orders, including after a restart. The app does not persist signed raw transactions.
- Twenty RPC L2 blocks are required before recording a transaction as confirmed. This is **not Ethereum/L1 finality**. Deep reorganizations are not automatically unwound.
- Failed transactions, unexpected wallet token deltas, or ambiguous pending states require inspection. No UI control silently clears those records or resets cumulative live spending. If recovery is required, inspect the receipt and wallet nonce first; retain the journal and get help reviewing it before editing anything.
- A trigger fills once, then needs to move beyond a configurable hysteresis band before rearming. Cooldown, cumulative buy spend, trade count, quote/block age, available balances, impact and per-transaction/cumulative gas limits also apply.
- No trade can be made without fresh usable quotes and an ETH/USDG planning valuation. Errors block orders; three consecutive live-loop errors stop the runner.
- Live cumulative spending and gas limits persist across restarts and setting changes. Simulation resets never clear the live journal. Selling does not replenish the cumulative buying-spend budget.
- The server listens only on loopback, checks Host and Origin, requires a session token for mutations, and never serves the local wallet directory.

## Files and commands

The private runtime directory is `.local/` beside this README (or `PIZZA_DATA_DIR`). It contains the encrypted wallet, public settings, simulation and live journals, runtime status and a stop flag. It is excluded from version control. Back up `wallet.json` separately before funding.

```sh
npm start                 # local interface; simulation paused
npm test                  # safeguards and disposable-wallet encryption tests
npm run test:ui           # isolated browser/simulation test, no user data
npm run verify            # read-only current deployment and quote checks
npm run verify:router     # full router calls with ephemeral test state overrides
npm run wallet:create     # native password dialogs, no transactions
npm run wallet:check      # decrypt/address check, no signatures
```

`PIZZA_RPC_URL` can select an HTTPS RPC; the default is the Pocket endpoint that answered for chain 4663 during development. `PIZZA_PORT` overrides port 4317. A wrong chain or stale public endpoint blocks orders. Node’s built-in HTTP server and ethers are used; no cloud account is needed. For UI tests, install Playwright’s Chromium if it is not already available (`npx playwright install chromium`).

## Verification and review

`docs/chain-baseline.json` pins the development-verified contracts, including USDG’s EIP-1967 implementation and PIZZA’s clone implementation. Live mode refuses changed fingerprints. `npm run verify` writes a separate current evidence file; it does not silently replace the baseline.

`docs/router-simulation.json` records successful **buy and sell** full-router `eth_call` and gas-estimation checks using ephemeral balances and allowances at a pinned chain block. The overrides exist only for those RPC calls. Nothing was approved, signed, or persisted on chain. Tests also cover ledger persistence, duplicate prevention, validation, gas/spending limits, live review checks and browser controls.

The live runner’s real signing/broadcast path is prepared for review and has **not been exercised with funds**. This implementation is not audited. Start any user-enabled live validation with limits you are comfortable risking, after reviewing the implementation and allowance targets.

Primary sources: [Robinhood Chain connection details](https://docs.robinhood.com/chain/connecting/), [Uniswap v4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments), [Uniswap V4Quoter source](https://github.com/Uniswap/v4-periphery/blob/main/src/lens/V4Quoter.sol), [Doppler deployment registry](https://github.com/whetstoneresearch/doppler/blob/main/Deployments.json), and the [verified router source from Sourcify](https://sourcify.dev/server/v2/contract/4663/0x8876789976decbfcbbbe364623c63652db8c0904?fields=all). Historical PIZZA research was used only to locate evidence and integrations, never as a current price feed.
