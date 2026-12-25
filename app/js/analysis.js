// Money-making analyses on top of the market model (all prices in copper).
(function (WAS) {
  'use strict';

  WAS.defaultOptions = {
    windowDays: 14,        // history window used for "market" (median of daily lows)
    cut: 0.05,             // auction house cut on sales
    buyBasis: 'current',   // reagents: 'current' (cheapest listing now, else market) | 'market'
    sellBasis: 'conservative', // 'conservative' = min(current, market) | 'market' | 'current'
    craftReagents: true,   // use your own recipes to make reagents when cheaper (bars, bolts, ...)
    recipesFrom: 'all',    // 'all' characters | 'realm' only characters on the selected realm
    minPresence: 0.5,      // flips: item must be listed on at least this share of scan days
    flipDiscount: 0.3,     // flips: listing at least this much under market
    minSoldPerDay: 0.3,    // flips: units sold per day (when the addon watched the AH)
    minValue: 2000,        // ignore items worth less than this (20s)
  };

  // Approximate chance of a skill point by recipe colour.
  const SKILL_CHANCE = { optimal: 1, medium: 0.6, easy: 0.25, trivial: 0 };

  function ahBuyPrice(model, id, opts) {
    const st = model.stat(id);
    if (!st) return null;
    if (opts.buyBasis === 'current') return st.current ?? st.market ?? null;
    return st.market ?? st.current ?? null;
  }

  function sellPrice(model, id, opts) {
    const st = model.stat(id);
    if (!st) return null;
    const c = st.current, m = st.market;
    if (opts.sellBasis === 'current') return c ?? m ?? null;
    if (opts.sellBasis === 'market') return m ?? c ?? null;
    if (c != null && m != null) return Math.min(c, m);
    return c ?? m ?? null;
  }

  function createCostEngine(model, opts) {
    const byOutput = new Map();
    for (const r of model.recipes) {
      if (r.out == null) continue;
      if (!byOutput.has(r.out)) byOutput.set(r.out, []);
      byOutput.get(r.out).push(r);
    }
    const memo = new Map();
    const visiting = new Set();

    function recipeCost(r, depth) {
      let total = 0, complete = true;
      const lines = r.reagents.map((x) => {
        const unit = x.id != null ? unitCost(x.id, depth + 1) : { price: null, source: null };
        if (unit.price == null) complete = false;
        else total += unit.price * x.count;
        return { ...x, unit: unit.price, source: unit.source, via: unit.via || null, total: unit.price != null ? unit.price * x.count : null };
      });
      return { total, complete, lines };
    }

    // Cheapest way to obtain one unit of an item: vendor, auction house, or crafting it.
    function unitCost(id, depth = 0) {
      if (memo.has(id)) return memo.get(id);
      const options = [];
      const vendor = model.vendorBuy.get(id);
      if (vendor != null) options.push({ price: vendor, source: 'vendor' });
      const ah = ahBuyPrice(model, id, opts);
      if (ah != null) options.push({ price: ah, source: 'ah' });
      if (opts.craftReagents && depth < 4 && byOutput.has(id) && !visiting.has(id)) {
        visiting.add(id);
        for (const r of byOutput.get(id)) {
          const c = recipeCost(r, depth);
          if (c.complete) options.push({ price: c.total / ((r.min + r.max) / 2), source: 'craft', via: r.name });
        }
        visiting.delete(id);
      }
      options.sort((a, b) => a.price - b.price);
      const best = options[0] || { price: null, source: null };
      if (depth === 0 || !visiting.size) memo.set(id, best);
      return best;
    }

    return { unitCost, recipeCost, byOutput };
  }

  // Merge identical recipes known by several characters.
  function uniqueRecipes(recipes) {
    const map = new Map();
    for (const r of recipes) {
      const k = (r.out ?? 's' + r.spell ?? r.name) + '|' + r.name;
      if (!map.has(k)) map.set(k, { ...r, chars: [r.char] });
      else {
        const m = map.get(k);
        if (!m.chars.includes(r.char)) m.chars.push(r.char);
      }
    }
    return [...map.values()];
  }

  function crafting(model, opts) {
    const engine = createCostEngine(model, opts);
    const rows = [];
    for (const r of uniqueRecipes(model.recipes)) {
      if (r.out == null) continue;
      const made = (r.min + r.max) / 2;
      // Reagent costs are always bought/crafted at depth 1 so the item itself isn't "crafted from itself".
      const cost = engine.recipeCost(r, 0);
      const st = model.stat(r.out);
      const unitSell = sellPrice(model, r.out, opts);
      const info = model.info(r.out);
      const vendorValue = info ? info.sell * made : null;
      const revenue = unitSell != null ? unitSell * made * (1 - opts.cut) : null;
      const profit = revenue != null && cost.complete ? revenue - cost.total : null;
      rows.push({
        recipe: r, id: r.out, name: model.name(r.out), quality: info ? info.quality : null,
        made, cost: cost.complete ? cost.total : null, costPartial: cost.total, lines: cost.lines, complete: cost.complete,
        unitSell, revenue, profit,
        margin: profit != null && cost.total > 0 ? profit / cost.total : null,
        vendorValue, vendorProfit: vendorValue != null && cost.complete ? vendorValue - cost.total : null,
        presence: st ? st.presence : 0, avgAvail: st ? st.avgAvail : null, fresh: st ? st.fresh : false,
        market: st ? st.market : null, current: st ? st.current : null, trend: st ? st.trend : null,
        chars: r.chars, prof: r.prof, difficulty: r.difficulty,
        ...marketFacts(model, r.out, st),
      });
    }
    return rows;
  }

  // Buy listings well below what the item actually sells for, repost at that price.
  // The sell target is the lowest of the window median, the last 3 days' median
  // and (when the addon watched the AH) the average price it really sold at, so a
  // falling price or a few one-off expensive listings don't create fake deals.
  function flips(model, opts) {
    const rows = [];
    const listingFresh = model.market && model.market.listings &&
      dayOf(model.market.listings.scanned) >= model.latestDay;
    for (const st of model.stats.values()) {
      if (!st.fresh || st.current == null || st.market == null) continue;
      if (st.presence < opts.minPresence || st.daysSeen < 3) continue;
      if (st.market < opts.minValue) continue;
      if (st.trend != null && st.trend < -0.15) continue; // falling: cheap is the new normal

      let target = Math.min(st.market, st.recentMarket ?? st.market);
      const sales = model.sales ? model.sales(st.itemId) : null;
      if (sales) {
        if (!(sales.perDay >= opts.minSoldPerDay)) continue; // doesn't actually sell
        if (sales.avgUnitPrice) target = Math.min(target, sales.avgUnitPrice);
      }
      const discount = 1 - st.current / target;
      if (discount < opts.flipDiscount) continue;
      const profit = target * (1 - opts.cut) - st.current;
      if (profit <= 0) continue;

      // With a full auction list: how many units are cheap enough, capped at ~3 days of sales
      let buyUnits = null, buyCost = null, totalProfit = null;
      const lst = listingFresh && model.listing ? model.listing(st.itemId) : null;
      if (lst && lst.list.length) {
        const limit = target * (1 - opts.flipDiscount);
        const cap = sales && sales.perDay > 0 ? Math.max(1, Math.round(sales.perDay * 3)) : Infinity;
        buyUnits = 0; buyCost = 0; totalProfit = 0;
        for (const a of lst.list) {
          if (a.unit == null || a.unit > limit || buyUnits >= cap) break;
          if (a.mine) continue;
          buyUnits += a.count; buyCost += a.buyout;
          totalProfit += (target * (1 - opts.cut) - a.unit) * a.count;
        }
        if (!buyUnits) continue; // the cheap listing is gone by now
      }
      rows.push({
        ...st, id: st.itemId, name: displayName(model, st), quality: q(model, st),
        target, discount, profit, roi: profit / st.current,
        soldPerDay: sales ? sales.perDay : null, buyUnits, buyCost, totalProfit,
      });
    }
    return rows;
  }

  function dayOf(unixSeconds) {
    const d = new Date(unixSeconds * 1000);
    return Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(2020, 0, 1)) / 86400000);
  }

  function vendorFlips(model) {
    const rows = [];
    for (const st of model.stats.values()) {
      if (!st.fresh || st.current == null || st.itemId == null) continue;
      const info = model.info(st.itemId);
      if (!info || !info.sell) continue;
      if (st.current >= info.sell) continue;
      rows.push({ ...st, id: st.itemId, name: displayName(model, st), quality: info.quality, vendor: info.sell, profit: info.sell - st.current, roi: (info.sell - st.current) / st.current });
    }
    return rows;
  }

  // Items that normally sell but have little or no supply right now.
  function scarcity(model, opts) {
    const rows = [];
    for (const st of model.stats.values()) {
      if (st.presence < 0.6 || st.daysSeen < 4 || st.market == null || st.market < opts.minValue) continue;
      const usual = st.avgAvail || 0;
      const now = st.fresh ? (st.lastAvail || 0) : 0;
      if (st.fresh && !(usual > 0 && now <= usual * 0.35)) continue;
      rows.push({
        ...st, id: st.itemId, name: displayName(model, st), quality: q(model, st),
        usual, now, status: st.fresh ? 'low supply' : 'none listed',
        craftable: model.recipes.some((r) => r.out === st.itemId),
      });
    }
    return rows;
  }

  function trends(model, opts) {
    const rows = [];
    for (const st of model.stats.values()) {
      if (st.trend == null || st.market == null || st.market < opts.minValue || st.daysSeen < 5) continue;
      if (Math.abs(st.trend) < 0.2) continue;
      rows.push({ ...st, id: st.itemId, name: displayName(model, st), quality: q(model, st) });
    }
    return rows;
  }

  // Cheapest skill points per profession (approximate chances per recipe colour).
  function skillUps(model, opts) {
    const engine = createCostEngine(model, opts);
    const rows = [];
    for (const r of model.recipes) {
      const chance = SKILL_CHANCE[r.difficulty];
      if (!chance || r.profRank >= r.profMax) continue;
      const cost = engine.recipeCost(r, 0);
      if (!cost.complete) continue;
      const made = (r.min + r.max) / 2;
      let resale = 0, resaleHow = null;
      if (r.out != null) {
        const sp = sellPrice(model, r.out, opts);
        const st = model.stat(r.out);
        const ah = sp != null && st && st.presence >= 0.3 ? sp * made * (1 - opts.cut) : 0;
        const info = model.info(r.out);
        const vend = info ? info.sell * made : 0;
        if (ah > vend) { resale = ah; resaleHow = 'AH'; } else if (vend > 0) { resale = vend; resaleHow = 'vendor'; }
      }
      const net = cost.total - resale;
      rows.push({
        recipe: r, id: r.out, name: r.name, quality: r.out != null && model.info(r.out) ? model.info(r.out).quality : null,
        char: r.char, prof: r.prof, rank: r.profRank, max: r.profMax, difficulty: r.difficulty, chance,
        cost: cost.total, resale, resaleHow, net, perPoint: net / chance, lines: cost.lines,
      });
    }
    return rows;
  }

  // Enchants (and other recipes with no item output): material cost to quote customers.
  function services(model, opts) {
    const engine = createCostEngine(model, opts);
    return uniqueRecipes(model.recipes).filter((r) => r.out == null).map((r) => {
      const cost = engine.recipeCost(r, 0);
      return { recipe: r, name: r.name, prof: r.prof, chars: r.chars, cost: cost.complete ? cost.total : null, costPartial: cost.total, complete: cost.complete, lines: cost.lines };
    });
  }

  // Sales, competition and supply facts shared by several tabs.
  function marketFacts(model, id, st) {
    const sales = model.sales ? model.sales(id) : null;
    const lst = model.listing ? model.listing(id) : null;
    return {
      soldPerDay: sales ? sales.perDay : null, sales,
      listedNow: lst ? lst.units : null, sellers: lst ? lst.sellers : null, daysOfSupply: sales ? sales.daysOfSupply : null,
      firstSeenDay: st ? st.firstSeenDay : null, supplyChange: st ? st.supplyChange : null,
    };
  }

  function displayName(model, st) {
    if (st.kind === 'pet') return 'Pet #' + st.key.slice(2);
    if (st.itemId == null) return st.key;
    return model.name(st.itemId) + (st.variant ? ' ' + st.variant : '');
  }
  function q(model, st) {
    const info = st.itemId != null ? model.info(st.itemId) : null;
    return info ? info.quality : null;
  }

  WAS.analysis = { marketFacts, crafting, flips, vendorFlips, scarcity, trends, skillUps, services, createCostEngine, sellPrice, displayName };
})(globalThis.WAS = globalThis.WAS || {});
