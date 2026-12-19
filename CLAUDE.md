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
- `tests/run.js`: `node tests/run.js`. Fixtures are written the way WoW/Lua escape bytes.

## Auctionator data format (verified against Auctionator 11.0.22 source)
`AUCTIONATOR_PRICE_DATABASE` (`__dbversion` 8) → `["<Realm> <Faction>"]` → item key → CBOR string
`{m, h={[day]=..}, l={[day]=..}, a={[day]=..}}`. Day = days since 2020-01-01 local; day keys are strings.
`h` = highest of the day's min buyouts, `l` only stored when lower than `h`, `a` = max quantity.
Inactive realms are one CBOR blob. Keys: `"<id>"`, `"gr:<id>:<suffix>"`, `"g:<id>:<ilvl>"`, `"p:<species>"`.
Also `AUCTIONATOR_VENDOR_PRICE_CACHE`, `AUCTIONATOR_POSTING_HISTORY`. Copper everywhere.
Official GitHub repo is not public; source mirror: github.com/austinrr/auctionator-mirror (release zips).

## Open items
- Not yet tested against a real `Auctionator.lua` or in-game; Forever's interface number and AH cut
  are unconfirmed (toc lists several interface versions; cut is a setting, default 5%).
- Ideas: full AH listing capture in the addon (depth of market), recipe DB for "worth learning",
  sales tracking from mail.
