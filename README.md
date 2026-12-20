# Auctionator Scout

Turn your Auctionator scans into money-making suggestions for WoW Forever (or any
Classic-style client): what to craft, what to flip, what to vendor, what to post now.

```
addon/AuctionatorScout/   companion addon: exports recipes, vendor prices, item names
app/index.html            the analyser: open in any browser, no install, works offline
tests/run.js              node tests/run.js
```

## One-time setup (on the PC you play on)

1. Clone this repo, then double-click **`install-addon.bat`** in it. It finds your WoW install, asks
   which game version (`_classic_era_`, …) to use, and links `addon\AuctionatorScout` into that
   version's `Interface\AddOns` with a directory junction. From then on **`git pull` updates the addon**;
   just `/reload` in-game. (If WoW is somewhere unusual: `install-addon.bat -WowPath "D:\Games\World of Warcraft"`.
   If it fails with access denied, right-click → Run as administrator.)
   If the addon list says it is out of date, tick **Load out of date AddOns**, or type
   `/dump select(4, GetBuildInfo())` in-game and put that number in the `## Interface:` line of
   `AuctionatorScout.toc`.
2. The analyser is `app\index.html` in the same clone. Open it in your browser (bookmark it).
3. In-game, on each character with professions:
   * open every profession window once (Enchanting too). Chat confirms `saved N <profession> recipes`.
   * visit the vendors that sell your reagents (thread, vials, flux, dyes…) so their prices get recorded.

## Routine

1. At the auction house, run Auctionator's **full scan** (Auctionator tab → Full Scan; it can only run
   every 15 minutes). Do this daily: the history is what makes "market price", "trend" and
   "usually listed" meaningful.
2. Type `/scout scan` at the auction house: the addon downloads the full auction list (every auction,
   seller and time left). Do it **again a few hours later** (at least 15 minutes, at most 12 hours apart),
   e.g. when you log in and before you log out: auctions that disappeared in between, while they still
   had time left, were bought. That's where *Sold/day* comes from.
3. Type `/scout items` (looks up names and vendor values for newly seen items), then `/reload`.
4. Open `app/index.html` and drop in both files from
   `WTF\Account\<ACCOUNT>\SavedVariables\`:
   * `Auctionator.lua`: price history
   * `AuctionatorScout.lua`: recipes, names, vendor prices, auction lists and sales

The app remembers the last files you loaded (stored in the browser only). Nothing is uploaded.
Use **Demo data** to look around first.

## Use it from anywhere (phone, laptop)

The app can run on GitHub Pages and load your latest data on its own:

1. On GitHub: the repository must be public. Settings → Pages → *Deploy from a branch*, branch `main`,
   folder `/ (root)`. The app is then at `https://<you>.github.io/wow-auctionator-scrapper/`.
2. On the PC you play on, double-click **`setup-online.bat`**. It finds your SavedVariables, uploads
   them, and adds a Windows scheduled task that uploads them again whenever WoW saves them (checked
   every 10 minutes; WoW saves on logout and `/reload`).

On your phone, use the browser's *Add to Home Screen* to open it like an app. Star (☆) items in their
detail panel to keep them in the **Watchlist** on the overview.

The data goes to a separate `data` branch that holds only the latest upload, so the repository doesn't
grow and `main` is untouched. Anyone with the link can see it (prices, recipes, character names).
To stop: `powershell -File sync-data.ps1 -Uninstall`. Log: `sync-data.log`.

## What it finds

| Tab | Idea |
|---|---|
| **Crafting profit** | Every recipe you know, cost vs. sell price after the 5% cut. Reagents use the cheapest source: vendor, AH, or crafting them yourself (bars, bolts, …). *Sold/day* (from `/scout scan` lists) shows whether it actually sells, how many are listed and by how many sellers, and warns when nothing sold or the current stock lasts over a week. *Listed* shows how often it's on the AH, whether it's new there and how supply moved. |
| **Flips** | Cheapest listing at the last scan is ≥30% under its median price. Check the *falling* tag: a dropping price is not a bargain. |
| **Vendor flips** | AH price below what a merchant pays. Free money with no AH cut. |
| **Post now** | Items normally on the AH with no or very low supply right now: post or craft them before competitors restock. |
| **Trends** | Last 3 days vs. the window: craft into rising prices, sell out of falling ones. |
| **Skill-ups** | Cheapest (or most profitable) recipes for levelling a profession, net of resale value. |
| **Enchant costs** | Material cost per enchant, to quote prices in trade chat. |
| **All items** | Market overview of everything scanned; click any row for price and supply charts. |

Settings: history window, sell basis (conservative = lower of current and median), buy basis, AH cut
(use 15% on a neutral AH), minimum value.

## How Auctionator stores data (what this is based on)

`AUCTIONATOR_PRICE_DATABASE["<Realm> <Faction>"][itemKey]` is a CBOR-encoded blob with
`m` (latest minimum buyout), and per day since 2020-01-01: `l`/`h` (lowest/highest of the
day's minimum buyouts) and `a` (max quantity listed). Realms you're not logged into are
CBOR-encoded as a whole. Item keys: `"<itemID>"`, `"gr:<itemID>:<suffix>"` (random-suffix gear),
`"p:<species>"` (pets). Prices are copper.

## Limitations

* Auctionator keeps only the **cheapest listing** and total quantity per item per day, not the full
  order book. Before you buy out a "flip", check in-game how many are at that price.
* *Sold/day* is an estimate. An auction that vanished could also have been cancelled without being
  relisted, and auctions with little time left can't be judged (they may have expired), so slow
  items are slightly over- and busy ones slightly under-counted. It only covers the hours between
  your scans.
* Deposits aren't counted (they're refunded on sale, lost on expiry).
* Crafting only covers recipes your characters know. Skill-up chances are approximations.
* WoW Forever's AH rules (cut, faction split) weren't published at the time of writing. Adjust the
  AH cut setting if needed.

## Ideas for later

* Use the full auction list for "buy everything below X" flips and undercut alerts.
* Add a recipe database so the app can suggest recipes worth *learning*.
* Track your own sales (mailbox) to measure real sell-through per item.
