# Auctionator Scout

Tools to make gold on the WoW Forever **RP-PvP** ruleset (launched 2026-11-04, realmless: one
auction house per ruleset; original 2004 game, level 60, own profession changes). The user plays on
a Windows PC; the repo is cloned there and the addon is linked into WoW with `install-addon.bat`
(a directory junction, so `git pull` updates the addon).

## Layout
- `addon/AuctionatorScout/`: companion addon (classic API: TradeSkill + Craft/Enchanting, merchant,
  GetItemInfo). Writes `AuctionatorScoutDB` (recipes per character, item info, vendor buy prices).
- `app/`: static web app, no build step, plain scripts on `globalThis.WAS`, works from `file://`.
  `lua.js` SavedVariables parser (strings are *binary* strings, use `WAS.text()` for display),
  `cbor.js`, `data.js` (model + per-item stats), `analysis.js` (crafting, flips, vendor flips,
  scarcity, trends, skill-ups, enchant costs), `ui.js`, `chart.js`, `demo.js` (synthetic data).
  `index.html#demo&tab=craft&item=14046` opens the demo straight on a tab/item.
- Item names link to `wowhead.com/forever/item=<id>`; Wowhead's tooltips.js (loaded in index.html, optional,
  needs internet) shows tooltips on hover. In lists a click opens the item panel instead.
- `tests/run.js`: `node tests/run.js`. Fixtures are written the way WoW/Lua escape bytes.

## WoW Forever client (seen in-game, Dec 2026)
Interface 16001, version 1.60.1. It is a modern client: no `GetNumTradeSkills`/`GetNumCrafts`/`CRAFT_*`
events (all professions incl. Enchanting via `C_TradeSkillUI`; `GetRecipeSchematic` style handled, older
per-reagent style too), and the AH is `C_AuctionHouse` (no `GetAuctionItemInfo`). `GetRealmName()` is
empty, Auctionator's key is `"RPPvP Horde"`. Auctionator's full scan runs in "summary mode" (per item
only); `/scout scan` calls `C_AuctionHouse.ReplicateItems()` for the full list. Professions are changed
(e.g. Fishing has a Fish Bowl recipe, First Aid makes healing potions).

## Auctionator data format (verified against Auctionator 11.0.22 source)
`AUCTIONATOR_PRICE_DATABASE` (`__dbversion` 8) → `["<Realm> <Faction>"]` → item key → CBOR string
`{m, h={[day]=..}, l={[day]=..}, a={[day]=..}}`. Day = days since 2020-01-01 local; day keys are strings.
`h` = highest of the day's min buyouts, `l` only stored when lower than `h`, `a` = max quantity.
Inactive realms are one CBOR blob. The active realm can be **chunked** (seen on Forever):
`{serialized=true, [0]=CBOR null, [1..n]=CBOR map of itemKey → entry}` (`unchunk` in data.js). Keys: `"<id>"`, `"gr:<id>:<suffix>"`, `"g:<id>:<ilvl>"`, `"p:<species>"`.
Also `AUCTIONATOR_VENDOR_PRICE_CACHE`, `AUCTIONATOR_POSTING_HISTORY`. Copper everywhere.
Official GitHub repo is not public; source mirror: github.com/austinrr/auctionator-mirror (release zips).

## Addon market data (`AuctionatorScoutDB.market[realmKey]`)
After a replicate scan (ours or another addon's, hooked via `hooksecurefunc`) the addon saves
`listings = {scanned, count, owners={names}, items={[id]="count,buyout,ownerIdx,band;..."}}` (ownerIdx 0 =
unknown, band = `Enum.AuctionHouseTimeLeftBand`, 9 = unknown) and compares it with the previous list:
`sales[] = {t, dt, items={[id]="sold,units,value,cancelled,ended"}}`. Gone before the band's minimum time
left = sold, unless the same seller has a new auction of that item (= cancelled/relisted); otherwise
"ended" (could have expired). Kept 30 days / 200 records. App: `model.sales(id)`, `model.listing(id)`,
`analysis.marketFacts`. Lua logic was tested in a mocked client with lupa, not in node tests.
Outliers: a vanished auction priced > 3× the item's per-auction median (both scans) counts as "ended",
not sold (addon, since Dec 25). Older records are aggregated, so the app drops whole item records whose
average price is > 3× `model.refPrice(id)` (`WAS.OUTLIER_FACTOR`).

## Flips
Target = min(window median, last-3-days median, average real sale price). Skipped: falling trend
(< -15%), fewer than `minSoldPerDay` sold (when sales data exists), and items whose cheap auctions are
gone from a same-day auction list. With a fresh list: `buyUnits`/`buyCost`/`totalProfit` (capped at
~3 days of sales).

## Online (GitHub Pages)
Pages serves `main` from the root (`index.html` redirects to `app/`). On `*.github.io` the app fetches
`raw.githubusercontent.com/<owner>/<repo>/data/{Auctionator.lua,AuctionatorScout.lua,meta.json}`
(`?data=<url/>` overrides). `sync-data.ps1` (scheduled task from `setup-online.bat`, every 10 min via a
hidden wscript launcher) writes the files with `hash-object`/`mktree`/`commit-tree` and force-pushes a
single parentless commit to `data`; no checkout. Tested with pwsh 7 on Linux against a local remote;
the scheduled-task part only runs on Windows.

## Open items
- Tested against real files (Dec 2026). `/scout scan` (listing capture) not yet tried in-game; AH cut on
  Forever unconfirmed (setting, default 5%).
- Ideas: undercut alerts / "buy below X" from the full list, recipe DB for "worth learning",
  sales tracking from mail.
