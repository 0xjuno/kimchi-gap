# Kimchi Gap

Korean premium of Solana tokens, measured properly. Every Solana token with a KRW market on Upbit or Bithumb, its KRW price converted on two different dollars, compared with its Solana onchain price, with the source and timestamp of every number on screen and a flag for every reason the gap might not be real or not deliverable.

Built for the Long Tail hackathon (Coingecko API x Superteam), Trading & Financial Markets track. Read-only. Paper numbers. Not advice.

## The one idea

Coingecko marks most Upbit and Bithumb KRW tickers `is_anomaly` because they sit a few percent above the global price. That "anomaly" is the Korean premium, and most of it is the dollar: in the 2026-12-12 17:39 KST snapshot USDT traded at 1,353 KRW on Upbit against an FX rate of 1,325.31, a 2.09% dollar premium that every KRW market carries (the committed `latest.json` is whatever snapshot ran last, so its numbers differ). Convert KRW prices with the Upbit USDT rate instead of FX and the median Upbit premium of the 62 non-stablecoin Solana tokens drops from 2.0% to -0.09% (the 32 with deep pools: 1.96% to -0.13%). What is left are the tails, and the tails are what a trader wants to see, together with the reasons they may be fake (thin pool, symbol collision) or undeliverable (deposits off, market warning).

## What is on the board

- Dollar basis A: FX, KRW per USD from Coingecko `/exchange_rates` (krw / usd).
- Dollar basis B: Upbit KRW-USDT last price from Coingecko `/exchanges/upbit/tickers`.
- Dollar premium: B over A. The number every KRW market carries.
- Per token: Upbit KRW, Bithumb KRW (with ticker time and Coingecko `is_anomaly` and `is_stale`), Solana onchain price and top pool, Coingecko global price, premium on either basis against either comparison, Solana reserve and 24h volume, risk flags.
- Flags: `cg_anomaly`, `cg_stale`, `thin_liquidity` (reserve under $100k), `no_onchain`, `mismatch_suspect` (beyond 30% on FX basis, usually a symbol collision or a dead bridged pool), `upbit_warning`, `upbit_caution`, `bithumb_deposit_off`, `bithumb_withdraw_off`, `stablecoin`.
- Detail panel per token: both conversions written out with the divisor, Coingecko's own USD conversion for comparison, ticker and fetch times, pool and mint links, every premium variant.
- Footer: every source used in the snapshot with its URL, time and ok status.

## How Coingecko API is used

The product is the data. Every price on the board comes from Coingecko API; the snapshot builder (`src/snapshot.ts`) calls:

| Endpoint | Used for |
|---|---|
| `/coins/list?include_platform=true` | the Solana mint address of every listed coin; this is how a KRW ticker is joined to an onchain token without symbol collisions |
| `/exchanges/upbit/tickers`, `/exchanges/bithumb/tickers` | KRW prices, 24h volume, `is_anomaly`, `is_stale`, trust score, ticker timestamps, plus the KRW-USDT price that is dollar basis B |
| `/exchange_rates` | dollar basis A (KRW per USD) |
| `/simple/price` | the global aggregate price in USD and KRW as the second comparison |
| `/onchain/networks/solana/tokens/multi/{addresses}` with `include=top_pools` | Solana onchain price, total reserve, 24h volume, top pool |
| `/onchain/networks/solana/tokens/{mint}/pools?sort=h24_volume_usd_desc` | the reference pool per token: first pool by 24h volume that is paired with USDC, USDT or SOL; its price for the token is the onchain reference and its reserve is what the thin-liquidity flag looks at (the aggregate token price can follow a pool with a fake reserve) |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | listing-day replay panel (hourly series around each 2026 Upbit listing) |

Keyless mode exists so a judge can run the snapshot without an account: the public host is used with a slow call gap, and the onchain quotes come from the GeckoTerminal public API (same data, same JSON shape). The source is recorded on every quote and shown in the footer. With a key (`COINGECKO_API_KEY`, `COINGECKO_API_TIER=demo|pro`) everything goes through Coingecko API.

Attribution follows the Coingecko attribution guide: "Powered by Coingecko API" with a link in the headline, next to the board and in the footer, and "On-chain data provided by GeckoTerminal" when the keyless stand-in is in use.

## How Solana is used

- Solana onchain data is one side of every premium: DEX prices, reserves, volumes and the top pool per token, keyed by mint address.
- Size impact: a Jupiter quote per token for $1k, $10k and $50k USDC buys (effective price, route, Jupiter's impact estimate) feeds the capturability panel. Quotes only; nothing is swapped.
- Holdings: paste any Solana address or connect an injected wallet (public key only) and see which of your tokens have a KRW market and how they price in Korea. Balances come from the Jupiter balances endpoint with Solana JSON-RPC as fallback; SOL, SPL and Token-2022 balances are read.
- Pool and mint links go to Solscan so each onchain number can be checked.

## Alerts

Every snapshot also writes `data/alerts.json` and an RSS feed `data/alerts.xml` with two kinds of alert for liquid tokens (pool reserve at least $100k, no mismatch, not a stablecoin):

- premium: Upbit vs Solana onchain on the USDT basis beyond 1% either way;
- paper result: a $10,000 buy on Solana sold on Upbit that stays positive after the assumed costs (two exchange trades at 0.05% plus a 0.10% KRW/USDT spread, see `src/costs.ts`).

Subscribe to the feed on the live site to see gaps as they appear; each item links to the token's detail on the board. Paper numbers under stated assumptions, not advice. `npm run alerts` rebuilds both files from an existing `latest.json`.

## Run it

Node 20 or newer (tested on 24), npm, any OS. Keyless works out of the box.

```
npm ci
copy .env.example .env      # optional: add a Coingecko key (cp on Linux and macOS)
npm run snapshot            # writes web/public/data/latest.json and appends history.json (about 8 minutes keyless, under a minute with a key)
npm run snapshot:check      # recomputes every premium from the raw fields, exits non-zero on any mismatch
npm run crosscheck          # compares the snapshot's Upbit prices and the USDT basis with Upbit's own ticker right now
npm run replay              # listing-day replay from Upbit notices and pool hourly OHLCV, writes replay.json
npm test                    # unit tests for the premium arithmetic
npm run dev                 # http://localhost:5173
```

`history.json` is a rolling record (default 288 points, two days at ten-minute snapshots) of the two dollars, the dollar premium and each token's premium on the USDT basis; the board draws it as sparklines. In Actions the previous history is fetched from the live site before appending, because each deploy replaces the files.

`npm run build` produces a static site in `web/dist`. The GitHub Actions workflow runs the snapshot every 10 minutes with the key in a repository secret, checks the numbers, and deploys to GitHub Pages. The schedule and the deploy run only when the repository variable `LIVE_SITE` is `true`, so a fork does not start a ten-minute job by itself. The key never enters the repository or the browser.

## Screenshots

Captured from the built site with a headless browser, data from a live keyless snapshot.

![Board: two dollar bases, premiums on the USDT basis, sparklines, flags](docs/screens/board.png)

![Detail: both conversions with their divisors, the chosen pool, size quotes and the paper result after costs](docs/screens/detail.png)

![Holdings: a pasted address, its tokens with a KRW market, priced in Korea](docs/screens/holdings.png)

![Listing-day replay: premium on the USDT basis around a 2026 Upbit listing](docs/screens/replay.png)

## Built from 1 December

Everything in this repository was written from 11 December 2026 for this hackathon. The author previously built a private, read-only arbitrage watcher for Korean exchanges in November 2026; none of its code is used here. Two design lessons from it are: convert KRW on an explicit dollar basis and show which one, and treat deposit and withdrawal state as part of the price.

## Limits, honestly

- Keyless Coingecko access is rate limited; a snapshot takes about five minutes (most of it Jupiter quotes at one call per second). With the Analyst key the Coingecko part takes seconds.
- Keyless, the onchain OHLCV history reaches back only a few months, so the listing-day replay covers the most recent 2026 listings; with a key the earlier ones (IO, SOON, KMNO) are added.
- The Upbit announcements API refuses GitHub runner IPs (403), so in Actions the replay step keeps the committed `replay.json`; refresh it with `npm run replay` from a normal connection.
- The listing notice time is when Upbit announced the market, not when trading opened; KRW candles start when the market opened, so the premium series starts there.
- Bithumb deposit and withdrawal state comes from Bithumb's public asset status endpoint. Upbit publishes market warnings and cautions on its public market list but wallet state needs an authenticated call, so an Upbit deposit halt shows only if it is also a market caution.
- Multi-chain tokens whose Solana presence is a tiny bridged pool show as `thin_liquidity` or `mismatch_suspect`. The board hides them by default; the toggle shows them.
- Nothing here executes anything. There is no order, swap or signature in the code.

## License

MIT.
