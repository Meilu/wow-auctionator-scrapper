// Synthetic demo data (fake prices!) shaped exactly like the parsed SavedVariables,
// so the whole pipeline (CBOR decoding included) can be tried without game files.
(function (WAS) {
  'use strict';

  function rng(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // id, name, quality, vendor sell, typical AH price (copper), typical quantity, scenario
  const ITEMS = [
    [2589, 'Linen Cloth', 1, 13, 60, 400],
    [2996, 'Bolt of Linen Cloth', 1, 40, 200, 80],
    [2592, 'Wool Cloth', 1, 33, 180, 300],
    [2997, 'Bolt of Woolen Cloth', 1, 100, 450, 60],
    [4306, 'Silk Cloth', 1, 150, 500, 350],
    [4305, 'Bolt of Silk Cloth', 1, 600, 2600, 50, 'scarce'],
    [4338, 'Mageweave Cloth', 1, 250, 900, 300],
    [4339, 'Bolt of Mageweave', 1, 1000, 4000, 40],
    [14047, 'Runecloth', 1, 400, 2500, 500, 'flip'],
    [14048, 'Bolt of Runecloth', 1, 1600, 9000, 60],
    [14046, 'Runecloth Bag', 2, 6250, 120000, 8, 'rising'],
    [2770, 'Copper Ore', 1, 5, 90, 250],
    [2840, 'Copper Bar', 1, 10, 110, 200],
    [2771, 'Tin Ore', 1, 25, 250, 120],
    [3576, 'Tin Bar', 1, 25, 300, 90],
    [2841, 'Bronze Bar', 1, 50, 260, 70],
    [3858, 'Mithril Ore', 1, 250, 2200, 150],
    [3860, 'Mithril Bar', 1, 400, 2600, 120],
    [10620, 'Thorium Ore', 1, 250, 3800, 200, 'falling'],
    [12359, 'Thorium Bar', 1, 600, 4300, 160],
    [4234, 'Heavy Leather', 1, 60, 700, 150],
    [8170, 'Rugged Leather', 1, 75, 1400, 180],
    [13464, 'Golden Sansam', 1, 75, 6500, 60],
    [13465, 'Mountain Silversage', 1, 75, 7800, 45],
    [13446, 'Major Healing Potion', 1, 1000, 26000, 70],
    [10940, 'Strange Dust', 1, 0, 600, 200],
    [11083, 'Soul Dust', 1, 0, 1800, 90],
    [10938, 'Lesser Magic Essence', 2, 0, 1500, 30],
    [7909, 'Aquamarine', 2, 750, 15000, 12, 'vendorflip'],
    [12804, 'Powerful Mojo', 1, 600, 9000, 25, 'flip'],
  ];

  const VENDOR = { 8925: 400, 14341: 5000, 2320: 10, 3371: 4 };
  const VENDOR_NAMES = { 8925: ['Crystal Vial', 1, 100], 14341: ['Rune Thread', 1, 1250], 2320: ['Coarse Thread', 1, 2], 3371: ['Empty Vial', 1, 1] };

  const R = (name, d, out, min, max, reagents) => ({ name, d, out, min, max, reagents: Object.fromEntries(reagents.map((x, i) => [String(i + 1), { id: x[0], n: x[1], name: x[2] }])) });
  const arr = (list) => Object.fromEntries(list.map((x, i) => [String(i + 1), x]));

  // Auction lists and sales as the addon saves them after /scout scan.
  const SLOW = new Set([4339]); // Bolt of Mageweave: listed, but nothing sells
  function demoMarket(rand, latest) {
    const now = Math.round(new Date(2020, 0, 1 + latest).getTime() / 1000) + 20 * 3600;
    const sellers = ['Goldmonger', 'Tradeswoman', 'Undercutter', 'Bankalt', 'Demotailor', 'Farmer'];
    const stackOf = (qty) => (qty >= 100 ? 20 : qty >= 40 ? 5 : 1);
    const items = {};
    let count = 0;
    for (const [id, , , sell, price, qty, scenario] of ITEMS) {
      const stack = stackOf(qty);
      const n = Math.max(1, Math.round(qty / stack / 3));
      const parts = [];
      // the cheap auctions Auctionator saw at the last scan (same prices as in build())
      if (scenario === 'flip') parts.push(`${stack},${Math.round(price * 0.45) * stack},1,3`);
      if (scenario === 'vendorflip') parts.push(`1,${Math.round(sell * 0.6)},4,3`);
      for (let k = 0; k < n; k++) {
        const unit = Math.round(price * (0.95 + rand() * 0.3));
        parts.push(`${stack},${unit * stack},${1 + Math.floor(rand() * sellers.length)},${rand() < 0.8 ? 3 : 2}`);
      }
      items[id] = parts.join(';');
      count += n;
    }
    const sales = [];
    const dt = 2 * 3600;
    for (let p = 0; p < 6; p++) {
      const its = {};
      for (const [id, , , , price, qty] of ITEMS) {
        const stack = stackOf(qty);
        const perDay = SLOW.has(id) ? 0 : qty * 0.5;
        const sold = Math.floor(perDay * dt / 86400 / stack + rand());
        const cancelled = rand() < 0.15 ? 1 : 0;
        if (sold + cancelled) its[id] = `${sold},${sold * stack},${Math.round(sold * stack * price)},${cancelled},0`;
      }
      sales.push({ t: now - (5 - p) * dt, dt, items: its });
    }
    return { 'Demo Realm Alliance': { listings: { scanned: now, count, owners: arr(sellers), items }, sales: arr(sales) } };
  }

  function build() {
    const rand = rng(42);
    const SCAN_DAYS = 21;
    const latest = WAS.todayDay() - 1;
    const realm = Object.create(null);

    for (const [id, , , sell, price, qty, scenario] of ITEMS) {
      const e = { h: {}, l: {}, a: {}, m: 0 };
      let p = price;
      for (let k = SCAN_DAYS - 1; k >= 0; k--) {
        const day = latest - k;
        if (k % 6 === 4) continue; // a missed scan day now and then
        if (scenario === 'scarce' && k === 0) continue;
        let drift = 1 + (rand() - 0.5) * 0.16;
        if (scenario === 'rising' && k < 3) drift *= 1.12;
        if (scenario === 'falling' && k < 3) drift *= 0.86;
        p = Math.max(1, Math.round(p * drift * 0.5 + price * 0.5 * (scenario === 'rising' && k < 3 ? 1.35 : scenario === 'falling' && k < 3 ? 0.7 : 1)));
        let low = p;
        if (k === 0 && scenario === 'flip') low = Math.round(price * 0.45);
        if (k === 0 && scenario === 'vendorflip') low = Math.round(sell * 0.6);
        const high = Math.round(Math.max(low, p * (1 + rand() * 0.08)));
        e.h[String(day)] = high;
        if (low < high) e.l[String(day)] = low;
        let q = Math.round(qty * (0.6 + rand() * 0.8));
        if (scenario === 'scarce' && k === 1) q = 2;
        e.a[String(day)] = q;
        e.m = low;
      }
      realm[String(id)] = WAS.cbor.encode(e);
    }

    const items = {};
    for (const [id, name, quality, sell] of ITEMS) items[id] = { n: name, q: quality, s: sell, st: 20 };
    for (const id of Object.keys(VENDOR_NAMES)) { const [n, q, s] = VENDOR_NAMES[id]; items[id] = { n, q, s, st: 20 }; }

    const tailoring = arr([
      R('Bolt of Linen Cloth', 'trivial', 2996, 1, 1, [[2589, 2, 'Linen Cloth']]),
      R('Bolt of Woolen Cloth', 'trivial', 2997, 1, 1, [[2592, 3, 'Wool Cloth']]),
      R('Bolt of Silk Cloth', 'trivial', 4305, 1, 1, [[4306, 4, 'Silk Cloth']]),
      R('Bolt of Mageweave', 'easy', 4339, 1, 1, [[4338, 5, 'Mageweave Cloth']]),
      R('Bolt of Runecloth', 'medium', 14048, 1, 1, [[14047, 5, 'Runecloth']]),
      R('Runecloth Bag', 'optimal', 14046, 1, 1, [[14048, 5, 'Bolt of Runecloth'], [8170, 2, 'Rugged Leather'], [14341, 1, 'Rune Thread']]),
    ]);
    const mining = arr([
      R('Smelt Copper', 'trivial', 2840, 1, 1, [[2770, 1, 'Copper Ore']]),
      R('Smelt Tin', 'trivial', 3576, 1, 1, [[2771, 1, 'Tin Ore']]),
      R('Smelt Bronze', 'trivial', 2841, 2, 2, [[2840, 1, 'Copper Bar'], [3576, 1, 'Tin Bar']]),
      R('Smelt Mithril', 'easy', 3860, 1, 1, [[3858, 1, 'Mithril Ore']]),
      R('Smelt Thorium', 'optimal', 12359, 1, 1, [[10620, 1, 'Thorium Ore']]),
    ]);
    const alchemy = arr([
      R('Major Healing Potion', 'medium', 13446, 1, 1, [[13464, 2, 'Golden Sansam'], [13465, 1, 'Mountain Silversage'], [8925, 1, 'Crystal Vial']]),
    ]);
    const enchanting = arr([
      R('Enchant Bracer - Minor Health', 'trivial', null, 1, 1, [[10940, 1, 'Strange Dust']]),
      R('Enchant Chest - Greater Health', 'easy', null, 1, 1, [[11083, 3, 'Soul Dust']]),
      R('Enchant Cloak - Minor Agility', 'medium', null, 1, 1, [[10938, 1, 'Lesser Magic Essence']]),
    ]);

    return {
      auctionator: {
        AUCTIONATOR_PRICE_DATABASE: { __dbversion: 8, 'Demo Realm Alliance': realm },
        AUCTIONATOR_VENDOR_PRICE_CACHE: { __dbversion: 1 },
        AUCTIONATOR_POSTING_HISTORY: { __dbversion: 1, 14046: arr([{ price: 115000, quantity: 1, time: Date.now() / 1000 - 86400 * 3 }]) },
      },
      scout: {
        AuctionatorScoutDB: {
          version: 1, items, vendor: VENDOR, market: demoMarket(rand, latest),
          chars: {
            'Demotailor-Demo Realm': { name: 'Demotailor', realm: 'Demo Realm', faction: 'Alliance', auctionatorRealm: 'Demo Realm Alliance',
              professions: { Tailoring: { rank: 280, max: 300, recipes: tailoring }, Enchanting: { rank: 230, max: 300, recipes: enchanting, craftApi: true } } },
            'Demominer-Demo Realm': { name: 'Demominer', realm: 'Demo Realm', faction: 'Alliance', auctionatorRealm: 'Demo Realm Alliance',
              professions: { Mining: { rank: 255, max: 300, recipes: mining }, Alchemy: { rank: 270, max: 300, recipes: alchemy } } },
          },
        },
      },
    };
  }

  WAS.demoData = build;
})(globalThis.WAS = globalThis.WAS || {});
