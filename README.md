# Kimchi Gap

Sell this Solana token in Korea or on Solana, and does a $10,000 gap survive the fees? Kimchi Gap answers with the live Upbit order books against Jupiter quotes, for every Solana token with a KRW market on Upbit or Bithumb (the KRW tickers Coingecko lists), on two dollars, with the source and time of every number on screen, a flag for each reason the data can show that a gap may be fake or undeliverable, and a checker that recomputes every premium and walks the stored $10k Upbit book levels again.

Live board: https://0xjuno.github.io/kimchi-gap/ | Demo video (under 3 min): [VIDEO_URL] | Alerts feed: https://0xjuno.github.io/kimchi-gap/data/alerts.xml

Run it in one minute, no key and no account, on the committed snapshot (2026-12-15 16:34 KST, the numbers in this README and in the video):

```
npm ci
npm run snapshot:check      # recomputes every premium and walks the stored $10k Upbit book levels again; exits non-zero on any mismatch
npm run dev                 # http://localhost:5173
```

## Screenshots

Captured from the built site with a headless browser, from the committed snapshot. Sell where? reads the Upbit books and a Jupiter quote live at capture time, so its numbers differ from the video's.

![Board: the dollar premium with the FX and Upbit USDT rates, the median premium on both dollars, the counts beyond 1% and positive at $10k, the alert line, and the table led by the same-moment premium, with old last trades greyed and flags per token](docs/screens/board.png)

![Detail: the $10,000 walk as three priced steps and the gates it passed, then every conversion with its divisor](docs/screens/detail.png)

![Sell where?: 1,000 JUP sold into the live Upbit books against a live Jupiter quote, and the Jupiter swap button](docs/screens/sellwhere.png)

![Listing-day replay: premium on the USDT basis around a 2026 Upbit listing, with the onchain credit beside it](docs/screens/replay.png)


Built for the Long Tail hackathon (Coingecko API x Superteam), Trading & Financial Markets track. Read-only. Paper numbers. Not advice.

Who it is for:

- **A holder of a Solana token that also trades in Korea** (JUP, RAY, PENGU, WIF and every other token on the board): *Sell where?* takes your exact amount and compares, live from the page, selling it into the Upbit KRW books against a Jupiter quote on Solana, then opens the Jupiter swap in your own wallet.
- **A trader who sees "kimchi premium" headlines**: the board says whether a Korean gap is real at the same moment, whether it survives $10,000 of size and fees in either direction, and why it may be fake or undeliverable. The alert feed (RSS, JSON) fills only when one does.

Selling on Upbit and Bithumb needs a Korean-resident account; the board, the alerts and the Solana side are open to everyone.

## The one idea

Coingecko marks most Upbit and Bithumb KRW tickers `is_anomaly` (61 of the 88 KRW tickers of these tokens in the committed snapshot), most likely because they sit a few percent above the global price; the API does not say which comparison tripped the flag. That anomaly is, in effect, the Korean premium, and most of it is the dollar. In the committed snapshot (2026-12-15 16:34 KST) USDT traded at 1,359 KRW on Upbit against an FX rate of 1,340.51, a 1.38% dollar premium. Convert KRW prices with the Upbit USDT rate instead of FX and the median Upbit premium over the Solana onchain price of the 31 tokens on Upbit with a chosen pool of at least $100k whose price is within 5% of Coingecko's global price goes from 1.31% to -0.07% (all 61 non-stablecoin tokens: 1.23% to -0.15%). What is left are the tails, and the tails are what a trader wants to see, together with the reasons they may be fake (thin pool, a pool price off Coingecko's global price, symbol collision), undeliverable (deposits off, native to another chain) or too small to trade (order book depth).

And at size the tails mostly close. In the same snapshot a $10,000 paper trade (buy on Solana via Jupiter, sell into the Upbit bids, buy USDT at the asks, after fees) counted for 22 of those 31: none came out positive, and the median was -1.42%. For 8 of the rest Coingecko lists a native chain other than Solana, so Upbit most likely credits their deposits there; 1 more was not counted (no usable quote, or a book too thin or too far apart in time). The reverse trade (USDT to KRW, the token at the Upbit asks, sold on Solana via Jupiter) counted for 21, none positive, median -1.50%. The same-moment premium (Upbit book mid against the Solana mid, read seconds apart) has a median of 0.03% across 31 tokens; of the 26 whose Solana round trip is within 2%, 0 are beyond ±1%. The board shows when that changes.

Every number in these paragraphs comes from `npm run summary` on the committed `web/public/data/latest.json`.

## How it works

```mermaid
flowchart LR
  subgraph CG[Coingecko API]
    L[coins/list platforms] --> J
    T[exchanges/upbit and bithumb tickers<br/>is_anomaly, depth, KRW-USDT] --> J
    X[exchange_rates] --> J
    S[simple/price] --> J
    O[onchain tokens and pools<br/>GeckoTerminal when keyless] --> J
  end
  J[snapshot builder<br/>src/snapshot.ts] --> Q[Jupiter quotes<br/>$1k, $10k, $50k buys, $10k sell]
  Q --> B[Upbit order books<br/>token and KRW-USDT, both sides]
  B --> D[(latest.json, history.json<br/>alerts.json, alerts.xml)]
  J --> D
  D --> C[snapshot:check<br/>recomputes premiums, walks stored books again]
  D --> W[static board<br/>GitHub Pages]
```

GitHub Actions runs the builder on every push and on a 10-minute schedule once the site is live (repository variable `LIVE_SITE`); GitHub runs cron schedules irregularly, so the top bar shows the time of the snapshot on screen. Each run runs the checker before it deploys the static board. The browser only reads JSON files; no key reaches it.

## What is on the board

- Dollar basis A: FX, KRW per USD from Coingecko `/exchange_rates` (krw / usd). On weekends this is the last close.
- Dollar basis B: Upbit KRW-USDT last price from Coingecko `/exchanges/upbit/tickers`.
- Dollar premium: B over A, the part of the Korean premium that is the dollar itself.
- Per token, sorted by the same-moment premium: Korean price, Solana pool price (or Coingecko global), **premium now** (Upbit book mid against a Jupiter round trip, seconds apart), the last-trade premium on either dollar with the trade's age (greyed when older than 10 minutes), the paper result at $10k in both directions, pool reserve, risk flags.
- Flags: `cg_anomaly`, `cg_stale`, `thin_liquidity` (chosen pool under $100k), `no_onchain`, `mismatch_suspect` (beyond 30% on FX basis, usually a symbol collision or a dead bridged pool), `price_disagrees` (the chosen pool's price is more than 5% from Coingecko's global price for the coin, so it is not a fair reference; out of the ranking, headline and alerts), `native_elsewhere` (the coin is also issued on other chains and Coingecko lists its native chain, `asset_platform_id`, as something other than Solana; Upbit most likely credits deposits there, though the actual Upbit network is not checked), `upbit_warning`, `upbit_caution`, `bithumb_deposit_off`, `bithumb_withdraw_off`, `stablecoin`.
- Detail panel per token: both conversions written out with the divisor, Coingecko's own USD conversion, Coingecko's depth to move the price 2%, ticker and fetch times, pool and mint links, every premium variant, and the sized paper result.
- Footer: every source used in the snapshot with its URL, time and ok status.

## Same-moment premium

The premium columns use the Upbit ticker as Coingecko reports it, and its time is often several minutes older than the Solana price it is compared with, even on liquid markets. For every token with a pool of at least $100k the board also shows a same-moment premium: the Upbit order-book mid (token, and KRW-USDT for the dollar) against the Solana mid, which is the average of a $1k Jupiter buy and the sale of the same tokens back to USDC, so DEX fees and impact roughly cancel out. Both are read seconds apart. When that round trip is wider than 2% (a thin Solana market), the mid is too loose for a 1% call and the token raises no premium alert. Alerts use this figure when it exists, and fall back to the ticker only when its time is under 10 minutes old.

## The paper result

For each token with a pool of at least $100k, the builder asks Jupiter for $1k, $10k and $50k USDC buys. Seconds later it reads the Upbit order books and walks them:

1. Sell exactly the tokens Jupiter returned into the KRW bids of the token's Upbit market.
2. Buy USDT with that KRW at the Upbit KRW-USDT asks.
3. Compare USDT back with USDC in, after the 0.05% taker fee on both Upbit trades.

The only priced assumptions are the fee and USDT = USDC at par; what is not modeled (the transfer fee and time, the price move meanwhile, travel-rule checks) is listed on the panel. The spread and depth on both Korean legs are measured from the books, and the buy side is measured by Jupiter. A result counts only when:

- both books cover the full size;
- the quote and the book are under 120 seconds apart;
- the coin is not native to another chain.

The reverse direction is priced the same way at $10k: sell USDT into the KRW-USDT bids, buy the token at the Upbit asks, and sell those tokens on Solana with a Jupiter quote. A negative premium is only interesting if this side pays.

When a result doesn't count, the board says why. Not modeled: withdrawal fees, the time a transfer takes and the price move meanwhile, and travel-rule checks on deposits.

The book levels walked for the $10k leg are stored in the snapshot, and `npm run snapshot:check` walks them again: a published result has to follow from the books it quotes. The detail panel shows the walk as three steps (buy on Solana, sell into the Upbit bids, buy USDT at the asks) with the gates it passed.

## Sell where?

For a balance you already hold, the page reads the Upbit books for the token and KRW-USDT and a Jupiter sell quote for the same amount, seconds apart, from your browser (both public endpoints allow it), and shows what each side pays after the Upbit taker fees. One click opens the Jupiter swap form (Jupiter Plugin) prefilled with that amount; you review and sign in your own wallet. Paste an address or connect a wallet to see which of your tokens have a KRW market, then press *Sell where?* on a row, or pick a token and type an amount.

## How Coingecko API is used

The snapshot builder (`src/snapshot.ts`) calls:

| Endpoint | Used for |
|---|---|
| `/coins/list?include_platform=true` | the Solana mint address of every listed coin, so a KRW ticker is joined to an onchain token by address, not symbol; the other platforms mark coins that live on several chains |
| `/coins/{id}` (`asset_platform_id`) | the native chain of those coins, for the `native_elsewhere` flag; cached in `cache/native_platforms.json` because it almost never changes |
| `/exchanges/upbit/tickers`, `/exchanges/bithumb/tickers` with `depth=true` | KRW prices, 24h volume, `is_anomaly`, `is_stale`, trust score, ticker timestamps, the cost to move the price 2% either way, and the KRW-USDT price that is dollar basis B |
| `/exchange_rates` | dollar basis A (KRW per USD) |
| `/simple/price` | the global aggregate price in USD and KRW as the second comparison |
| `/onchain/networks/solana/tokens/multi/{addresses}` with `include=top_pools` | Solana onchain price, reserve, 24h volume, candidate pools |
| `/onchain/networks/solana/tokens/{mint}/pools?sort=h24_volume_usd_desc` | the reference pool when the included pools have no healthy pair: first pool by 24h volume paired with USDC, USDT or SOL (the aggregate token price can follow a pool with a fake reserve) |
| `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | listing-day replay (hourly series around each 2026 Upbit listing) |

Keyed and keyless runs differ:

- **With a key** (`COINGECKO_API_KEY`, and `COINGECKO_API_TIER=pro` for a paid or Analyst key), the code routes every call above to Coingecko API. No keyed run was made for this submission: the committed snapshot and the live site are keyless.
- **Keyless**, so a judge can run it without an account, the Coingecko part uses the public host with a slow call gap. The onchain rows come from the GeckoTerminal public API, Coingecko's onchain data with the same JSON shape.

The source of every onchain quote is recorded in the data and shown in the footer. The committed snapshot is a keyless run.

Attribution follows the Coingecko attribution guide: "Powered by Coingecko API" with a link in the headline, next to the board and in the footer, and "On-chain data provided by GeckoTerminal" when the keyless stand-in is in use.

## How Solana is used

- Solana onchain data is one side of every premium: DEX prices, reserves, volumes and the chosen pool per token, keyed by mint address.
- Size: Jupiter quotes for $1k, $10k and $50k USDC buys (effective price, route, Jupiter's impact estimate) are the buy side of the paper result. Quotes only; nothing is swapped.
- Holdings: paste any Solana address or connect an injected wallet (public key only) and see which of your tokens have a KRW market and how they price in Korea. Balances come from the Jupiter balances endpoint with Solana JSON-RPC as fallback; SOL, SPL and Token-2022 balances are read.
- Execution in the user's wallet: the detail panel and *Sell where?* open the Jupiter swap form (Jupiter Plugin, with its own wallet connect) prefilled with the token, and in *Sell where?* with your amount; the user reviews and signs. The app never holds a key or builds a transaction itself. Pool and mint links go to Solscan.
- Sell where? reads a Jupiter sell quote for the user's exact amount, live, and compares it with the Upbit books.

## Alerts

Every snapshot also writes `data/alerts.json` and an RSS feed `data/alerts.xml` for tokens with a chosen pool of at least $100k, no mismatch, not a stablecoin. There are two kinds:

- **Premium:** Upbit vs Solana onchain on the USDT basis beyond 1% either way. The alert names the native chain when it is not Solana.
- **Paper result:** a $10,000 paper result that stays positive and counts under the rules above.

Each item links to the token's detail on the board. `npm run alerts` rebuilds both files from an existing `latest.json`. Each snapshot also records the alerts it raised in `history.json`, and the alert strip shows how many fired in the last 48 hours and the latest ones, so a reader can see how often the feed fires.

## Run it

Node 20 or newer (tested on 22 and 24), npm, any OS. No key and no account needed.

One minute, on the committed snapshot (the numbers in this README):

```
npm ci
npm test                    # unit tests: premium arithmetic, order book walks, paper-result gates, pool and flag rules, alerts, notice parsing
npm run snapshot:check      # recomputes every premium, walks the stored $10k book levels again, checks the pool, anomaly and native-chain flags against their inputs; exits non-zero on any mismatch
npm run summary             # the headline numbers quoted in this README
npm run dev                 # http://localhost:5173
```

A fresh snapshot (overwrites `web/public/data`; `git checkout web/public/data` brings the committed one back):

```
cp .env.example .env        # optional: add a Coingecko key (copy on Windows cmd). A free Demo key: TIER=demo. A paid or Analyst key: TIER=pro
npm run snapshot            # writes latest.json, history.json, alerts.json, alerts.xml
npm run crosscheck          # compares the snapshot's Upbit prices and the USDT basis with Upbit's own ticker right now
npm run replay              # listing-day replay from Upbit notices and pool hourly OHLCV, writes replay.json
```

A keyless snapshot took about 8 minutes on 13 December 2026. Most of that is waiting on public rate limits: Coingecko, GeckoTerminal, and Jupiter at one call per second.

`history.json` is a rolling record (default 288 points, two days at ten-minute snapshots) of the two dollars, the dollar premium and each token's premium on the USDT basis; the alert strip counts the alerts recorded in it over the last 48 hours. In Actions the previous history is fetched from the live site before appending, because each deploy replaces the files.

`npm run build` produces a static site in `web/dist`. The schedule and the deploy run only when the repository variable `LIVE_SITE` is `true`, so a fork does not start a ten-minute job by itself. The key lives in a repository secret and never enters the repository or the browser.

## Built from 1 December

Everything in this repository was written from 11 December 2026 for this hackathon.

## Limits

- Keyless, the onchain OHLCV history reaches back only a few months, so the listing-day replay covers the most recent 2026 listings; with a key the code requests the longer history (not exercised for this submission).
- The Upbit announcements API refuses GitHub runner IPs (403), so in Actions the replay step keeps the committed `replay.json`; refresh it with `npm run replay` from a normal connection.
- The listing notice time is when Upbit announced the market, not when trading opened; KRW candles start when the market opened, so the premium series starts there.
- Bithumb KRW prices are converted with the Upbit USDT rate (one dollar basis for the whole board); Bithumb's own USDT price is in the snapshot and is usually within a won of it.
- Bithumb deposit and withdrawal state comes from Bithumb's public asset status endpoint. Upbit's wallet state needs an authenticated call, so an Upbit deposit halt shows only if it is also a market caution, and the `native_elsewhere` flag stands in for the deposit network.
- The order books are the 30 visible levels at one moment; a real transfer takes minutes and the book moves.
- The app never signs or sends anything itself. Swaps happen only in the Jupiter swap form, signed by the user in their own wallet.

## License

MIT.
