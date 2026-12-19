// Turns parsed SavedVariables into a queryable market model.
//
// Auctionator price database (v8, "key serialized"):
//   AUCTIONATOR_PRICE_DATABASE = {
//     __dbversion = 8,
//     ["<Realm> <Faction>"] = {            -- or a CBOR string for inactive realms
//       ["<itemID>" | "gr:<id>:<suffix>" | "g:<id>:<ilvl>" | "p:<species>"] = <CBOR string>
//     }
//   }
//   each entry decodes to { m = last seen min buyout (copper),
//                           l = {[day] = lowest min price that day},   (only when < h)
//                           h = {[day] = highest min price that day},
//                           a = {[day] = max quantity available that day} }
//   day = whole days since 2020-01-01 00:00 local time.
(function (WAS) {
  'use strict';

  const KNOWN_DB_VERSION = 8;

  WAS.dayToDate = function (day) { return new Date(2020, 0, 1 + Number(day)); };
  WAS.todayDay = function () {
    const now = new Date();
    return Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(2020, 0, 1)) / 86400000);
  };

  function parseKey(key) {
    let m;
    if (/^\d+$/.test(key)) return { itemId: Number(key), kind: 'item' };
    if ((m = /^gr?:(\d+):(.*)$/.exec(key))) return { itemId: Number(m[1]), kind: 'gear', variant: WAS.text(m[2]) };
    if ((m = /^p:(\d+)/.exec(key))) return { itemId: null, petId: Number(m[1]), kind: 'pet' };
    return { itemId: null, kind: 'other' };
  }
  WAS.parseKey = parseKey;

  function decodeEntry(raw) {
    if (raw == null) return null;
    if (typeof raw === 'string') return WAS.cbor.decode(raw);
    if (typeof raw === 'object' && raw.pending) {
      // Price written mid-session but not yet merged by Auctionator
      const old = decodeEntry(raw.old) || { l: {}, h: {}, a: {} };
      if (raw.buyoutPrice != null) old.m = raw.buyoutPrice;
      return old;
    }
    return raw;
  }

  function entryDays(e) {
    const days = [];
    const h = e.h || {}, l = e.l || {}, a = e.a || {};
    for (const d of Object.keys(h)) {
      const high = Number(h[d]);
      if (!Number.isFinite(high)) continue;
      const low = l[d] != null ? Number(l[d]) : high;
      days.push({ day: Number(d), low, high, avail: a[d] != null ? Number(a[d]) : null });
    }
    days.sort((x, y) => x.day - y.day);
    return days;
  }

  // ---- Auctionator -------------------------------------------------------
  function loadAuctionator(globals) {
    const pdb = globals.AUCTIONATOR_PRICE_DATABASE;
    if (!pdb) throw new Error('This file has no AUCTIONATOR_PRICE_DATABASE. Pick Auctionator.lua from WTF/Account/<ACCOUNT>/SavedVariables.');
    const warnings = [];
    const dbVersion = pdb.__dbversion;
    if (dbVersion !== KNOWN_DB_VERSION) {
      warnings.push('Auctionator database version is ' + dbVersion + ' (this app was written for ' + KNOWN_DB_VERSION + '). Results may be off.');
    }
    const realms = [];
    for (const key of Object.keys(pdb)) {
      if (key === '__dbversion') continue;
      realms.push({ key, name: WAS.text(key), raw: pdb[key], serialized: typeof pdb[key] === 'string' });
    }

    const vendor = new Map();
    const vc = globals.AUCTIONATOR_VENDOR_PRICE_CACHE || {};
    for (const k of Object.keys(vc)) {
      if (k === '__dbversion') continue;
      const id = parseKey(k).itemId;
      if (id && Number(vc[k]) > 0) vendor.set(id, Number(vc[k]));
    }

    const posts = new Map();
    const ph = globals.AUCTIONATOR_POSTING_HISTORY || {};
    for (const k of Object.keys(ph)) {
      if (k === '__dbversion') continue;
      const list = WAS.toArray(ph[k]).filter(Boolean).map((p) => ({
        price: Number(p.price), quantity: Number(p.quantity), time: Number(p.time),
      }));
      if (list.length) posts.set(k, list);
    }

    return { dbVersion, realms, vendor, posts, warnings };
  }

  function realmEntries(realm) {
    if (realm._entries) return realm._entries;
    let data = realm.raw;
    if (typeof data === 'string') data = WAS.cbor.decode(data);
    const entries = new Map();
    let bad = 0;
    for (const key of Object.keys(data || {})) {
      try {
        const e = decodeEntry(data[key]);
        if (!e) continue;
        const info = parseKey(key);
        entries.set(key, { key, ...info, m: e.m != null ? Number(e.m) : null, days: entryDays(e) });
      } catch (err) {
        bad++;
      }
    }
    realm._entries = entries;
    realm._bad = bad;
    return entries;
  }

  // ---- Auctionator Scout ---------------------------------------------------
  function loadScout(globals) {
    const db = globals.AuctionatorScoutDB;
    if (!db) throw new Error('This file has no AuctionatorScoutDB. Pick AuctionatorScout.lua from WTF/Account/<ACCOUNT>/SavedVariables.');
    const items = new Map();
    const byName = new Map();
    for (const k of Object.keys(db.items || {})) {
      const it = db.items[k];
      const info = {
        id: Number(k), name: WAS.text(it.n), quality: it.q, ilvl: it.il, reqLevel: it.rl,
        cls: WAS.text(it.c), subcls: WAS.text(it.sc), stack: it.st, equip: WAS.text(it.eq), sell: Number(it.s) || 0,
      };
      items.set(info.id, info);
      byName.set(info.name.toLowerCase(), info.id);
    }
    const vendor = new Map();
    for (const k of Object.keys(db.vendor || {})) vendor.set(Number(k), Number(db.vendor[k]));

    const chars = [];
    const recipes = [];
    for (const ck of Object.keys(db.chars || {})) {
      const c = db.chars[ck];
      const char = {
        key: WAS.text(ck), name: WAS.text(c.name || ck), realm: WAS.text(c.realm), faction: WAS.text(c.faction),
        auctionatorRealm: WAS.text(c.auctionatorRealm), professions: [],
      };
      chars.push(char);
      for (const pk of Object.keys(c.professions || {})) {
        const p = c.professions[pk];
        const prof = { name: WAS.text(pk), rank: Number(p.rank) || 0, max: Number(p.max) || 0, scanned: Number(p.scanned) || 0 };
        char.professions.push(prof);
        for (const r of WAS.toArray(p.recipes)) {
          const reagents = WAS.toArray(r.reagents).map((x) => {
            const name = WAS.text(x.name);
            let id = x.id != null ? Number(x.id) : null;
            if (!id && name) id = byName.get(name.toLowerCase()) || null;
            return { id, count: Number(x.n) || 1, name };
          });
          recipes.push({
            char: char.name, charKey: char.key, prof: prof.name, profRank: prof.rank, profMax: prof.max,
            name: WAS.text(r.name), difficulty: WAS.text(r.d), out: r.out != null ? Number(r.out) : null,
            spell: r.spell != null ? Number(r.spell) : null,
            min: Number(r.min) || 1, max: Number(r.max) || Number(r.min) || 1, reagents,
          });
        }
      }
    }
    return { items, vendor, chars, recipes, client: db.client || null };
  }

  // ---- Stats --------------------------------------------------------------
  function median(arr) {
    if (!arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
  }
  function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null; }
  WAS.median = median;

  // Days where a (near) full scan happened: at least 30% of the busiest day's item count.
  function findScanDays(entries) {
    const counts = new Map();
    for (const e of entries.values()) for (const d of e.days) counts.set(d.day, (counts.get(d.day) || 0) + 1);
    const max = Math.max(0, ...counts.values());
    const all = [...counts.keys()].sort((a, b) => a - b);
    const full = all.filter((d) => counts.get(d) >= max * 0.3);
    return { all, full, counts };
  }

  function computeStats(e, ctx) {
    const win = e.days.filter((d) => d.day >= ctx.windowStart);
    const lows = win.map((d) => d.low);
    const last = e.days[e.days.length - 1];
    const fresh = !!last && last.day === ctx.latestDay;
    const present = new Set(win.map((d) => d.day));
    const fullInWindow = ctx.fullScanDays;
    const presence = fullInWindow.length ? fullInWindow.filter((d) => present.has(d)).length / fullInWindow.length : (win.length ? 1 : 0);
    const avails = win.map((d) => d.avail).filter((v) => v != null);
    const mu = mean(lows);
    let sd = null;
    if (lows.length > 1) sd = Math.sqrt(lows.reduce((a, v) => a + (v - mu) * (v - mu), 0) / (lows.length - 1));
    const recent = win.filter((d) => d.day > ctx.latestDay - 3).map((d) => d.low);
    const older = win.filter((d) => d.day <= ctx.latestDay - 3).map((d) => d.low);
    const trend = recent.length && older.length ? median(recent) / median(older) - 1 : null;
    return {
      key: e.key,
      itemId: e.itemId,
      kind: e.kind,
      variant: e.variant || null,
      fresh,
      current: fresh ? e.m : null,
      lastKnown: e.m,
      lastSeenDay: last ? last.day : null,
      market: median(lows),
      low: lows.length ? Math.min(...lows) : null,
      high: lows.length ? Math.max(...lows) : null,
      daysSeen: win.length,
      presence,
      avgAvail: avails.length ? mean(avails) : null,
      lastAvail: fresh ? last.avail : 0,
      volatility: mu && sd != null ? sd / mu : null,
      trend,
    };
  }

  // Build everything the analysis needs for one realm.
  function buildModel(auc, scout, realmKey, opts) {
    const realm = auc.realms.find((r) => r.key === realmKey) || auc.realms[0];
    if (!realm) throw new Error('The Auctionator file contains no realm data yet. Do a full scan in-game, /reload and export again.');
    const entries = realmEntries(realm);
    const scan = findScanDays(entries);
    const latestDay = scan.all.length ? scan.all[scan.all.length - 1] : WAS.todayDay();
    const windowStart = latestDay - (opts.windowDays || 14) + 1;
    const ctx = { latestDay, windowStart, fullScanDays: scan.full.filter((d) => d >= windowStart) };

    const stats = new Map();
    for (const e of entries.values()) stats.set(e.key, computeStats(e, ctx));

    const vendorBuy = new Map(auc.vendor);
    if (scout) for (const [id, p] of scout.vendor) vendorBuy.set(id, p);

    const items = scout ? scout.items : new Map();
    let recipes = scout ? scout.recipes : [];
    const realmName = realm.name;
    const charsHere = scout ? scout.chars.filter((c) => c.auctionatorRealm === realmName) : [];
    if (opts.recipesFrom === 'realm' && charsHere.length) {
      const keys = new Set(charsHere.map((c) => c.key));
      recipes = recipes.filter((r) => keys.has(r.charKey));
    }

    return {
      realm, realmName, entries, stats, scan, latestDay, windowStart, ctx,
      vendorBuy, items, recipes, posts: auc.posts, scout, auc,
      warnings: [...auc.warnings, ...(realm._bad ? [realm._bad + ' price entries could not be decoded and were skipped.'] : [])],
      stat(id) { return stats.get(String(id)) || null; },
      info(id) { return items.get(Number(id)) || null; },
      name(id) {
        const it = items.get(Number(id));
        return it ? it.name : 'Item #' + id;
      },
    };
  }

  WAS.loadAuctionator = loadAuctionator;
  WAS.loadScout = loadScout;
  WAS.buildModel = buildModel;
  WAS.realmEntries = realmEntries;
})(globalThis.WAS = globalThis.WAS || {});
