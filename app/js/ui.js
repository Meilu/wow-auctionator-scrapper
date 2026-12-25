(function (WAS) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const A = WAS.analysis;

  const state = {
    files: {},           // kind -> {name, bytes}
    auc: null, scout: null, model: null, isDemo: false,
    realmKey: localStorage.getItem('was.realm') || null,
    opts: { ...WAS.defaultOptions, ...JSON.parse(localStorage.getItem('was.opts') || '{}') },
    tab: 'overview', search: '', sort: {}, showAll: false,
    cache: {},
    showSettings: false,
    filters: { prof: '', char: '', sellsOnly: false, watchOnly: false, ...readJSON('was.filters', {}) },
    watch: new Set(readJSON('was.watch', [])),
  };
  function readJSON(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch (e) { return fallback; }
  }
  function writeJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private mode */ } }

  // ---------- formatting ----------
  // Amounts of 1 gold or more as "26.7g" (exact amount on hover); smaller ones as silver and copper.
  function money(c, opts = {}) {
    if (c == null || !Number.isFinite(c)) return '<span class="muted">-</span>';
    const neg = c < 0;
    c = Math.round(Math.abs(c));
    const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), cc = c % 100;
    let h = '';
    if (g && !opts.exact) {
      const gold = c / 10000;
      const txt = gold >= 100 ? Math.round(gold).toLocaleString() : (Math.round(gold * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });
      h = `<span class="g">${txt}</span>`;
    } else {
      if (g) h += `<span class="g">${g.toLocaleString()}</span>`;
      if (s || (g && cc)) h += `<span class="s">${s}</span>`;
      if (cc || (!g && !s)) h += `<span class="c">${cc}</span>`;
    }
    const cls = opts.signed ? (neg ? ' neg' : ' pos') : '';
    const title = g && !opts.exact ? ` title="${neg ? '−' : ''}${exactText(c)}"` : '';
    return `<span class="money${cls}"${title}>${neg ? '−' : opts.signed ? '+' : ''}${h}</span>`;
  }
  function exactText(c) {
    const g = Math.floor(c / 10000), s = Math.floor((c % 10000) / 100), cc = c % 100;
    return [g ? g.toLocaleString() + 'g' : '', s ? s + 's' : '', cc ? cc + 'c' : ''].filter(Boolean).join(' ') || '0c';
  }
  const moneyText = (c) => {
    if (c == null) return '-';
    c = Math.round(c);
    const a = Math.abs(c), g = a / 10000;
    if (g >= 1) return (c < 0 ? '−' : '') + (g >= 100 ? Math.round(g) : Math.round(g * 10) / 10) + 'g';
    const s = Math.floor(a / 100), cc = a % 100;
    return (c < 0 ? '−' : '') + (s ? s + 's' + (cc ? ' ' : '') : '') + (cc || !s ? cc + 'c' : '');
  };
  // "5 min ago", "2 h ago", "3 days ago"
  function ago(ms) {
    const min = Math.round((Date.now() - ms) / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return min + ' min ago';
    const h = Math.round(min / 60);
    if (h < 48) return h + ' h ago';
    return Math.round(h / 24) + ' days ago';
  }
  const pct = (v, signed) => {
    if (v == null || !Number.isFinite(v)) return '<span class="muted">-</span>';
    const r = Math.round(v * 100) || 0; // no red "-0%"
    return `<span class="${signed && r ? (r < 0 ? 'neg' : 'pos') : ''}">${signed && r > 0 ? '+' : ''}${r}%</span>`;
  };
  // A cost that can turn into a profit (negative cost)
  const costOrProfit = (c) => c != null && c < 0 ? `${money(-c, { signed: true })} <span class="muted small">profit</span>` : money(c);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const qty = (v) => v == null ? '<span class="muted">-</span>' : Math.round(v).toLocaleString();
  // Item names link to Wowhead's WoW Forever database; its tooltip script
  // (index.html) shows the in-game tooltip on hover.
  const wowheadUrl = (id) => `https://www.wowhead.com/forever/item=${id}`;
  function itemName(name, quality, id) {
    const span = `<span class="q${quality ?? 1}">${esc(name)}</span>`;
    return id != null && id !== '' ? `<a class="wh" href="${wowheadUrl(id)}" target="_blank" rel="noopener">${span}</a>` : span;
  }
  // Wowhead adds icons to links it hasn't seen yet; ask it to look again after each render
  let whTimer = null;
  function refreshWowhead() {
    clearTimeout(whTimer);
    whTimer = setTimeout(() => { try { if (window.$WowheadPower) window.$WowheadPower.refreshLinks(); } catch (e) { /* offline */ } }, 50);
  }
  function presenceBar(p) {
    return `<span class="bar" style="width:${Math.round(p * 40)}px"></span>${Math.round(p * 100)}%`;
  }
  const rate = (v) => v == null ? '<span class="muted">-</span>' : v >= 10 ? Math.round(v).toLocaleString() : v >= 1 ? v.toFixed(1) : v > 0 ? v.toFixed(2) : '0';
  const pctText = (v) => (v > 0 ? '+' : '') + Math.round(v * 100) + '%';
  const shortDate = (day) => WAS.dayToDate(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const BAND_TEXT = { 0: '< 30 min', 1: '30 min – 2 h', 2: '2 – 12 h', 3: '12 – 48 h' };
  const dateOf = (day) => WAS.dayToDate(day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  // ---------- persistence (IndexedDB keeps the last files between visits) ----------
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('auctionator-scout', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function saveFile(kind, file) {
    try { const db = await idb(); db.transaction('files', 'readwrite').objectStore('files').put(file, kind); } catch (e) { /* private mode etc. */ }
  }
  async function loadSaved() {
    try {
      const db = await idb();
      const store = db.transaction('files').objectStore('files');
      const get = (k) => new Promise((res) => { const r = store.get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
      return { auctionator: await get('auctionator'), scout: await get('scout') };
    } catch (e) { return {}; }
  }
  async function clearSaved() {
    try { const db = await idb(); db.transaction('files', 'readwrite').objectStore('files').clear(); } catch (e) { /* ignore */ }
  }

  // ---------- online data ----------
  // On GitHub Pages (<owner>.github.io/<repo>/app/) the app loads the newest SavedVariables that
  // sync-data.ps1 uploads to the repository's "data" branch. ?data=<url/> points it elsewhere.
  function remoteBase() {
    const q = new URLSearchParams(location.search);
    if (q.get('data')) return q.get('data').replace(/\/?$/, '/');
    const owner = /^([^.]+)\.github\.io$/i.exec(location.hostname);
    const repo = location.pathname.split('/').filter(Boolean)[0];
    return owner && repo ? `https://raw.githubusercontent.com/${owner[1]}/${repo}/data/` : null;
  }
  async function loadRemote(base) {
    const bust = '?t=' + Date.now(); // skip caches: always the latest upload
    const get = async (name) => {
      const r = await fetch(base + name + bust, { cache: 'no-store' });
      if (!r.ok) throw new Error(`${name}: ${r.status === 404 ? 'not uploaded yet (run setup-online.bat on your PC)' : 'HTTP ' + r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    };
    const meta = await fetch(base + 'meta.json' + bust, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [auc, scout] = await Promise.all([get('Auctionator.lua'), get('AuctionatorScout.lua').catch(() => null)]);
    ingest('Auctionator.lua', auc);
    if (scout) ingest('AuctionatorScout.lua', scout);
    state.isDemo = false;
    state.remote = { base, meta };
  }

  // ---------- loading ----------
  function ingest(name, bytes) {
    const globals = WAS.parseSavedVariables(bytes);
    if (globals.AUCTIONATOR_PRICE_DATABASE) {
      state.auc = WAS.loadAuctionator(globals);
      state.files.auctionator = { name, bytes };
      return 'auctionator';
    }
    if (globals.AuctionatorScoutDB) {
      state.scout = WAS.loadScout(globals);
      state.files.scout = { name, bytes };
      return 'scout';
    }
    throw new Error(`${name} is neither Auctionator.lua nor AuctionatorScout.lua.`);
  }

  async function handleFiles(fileList) {
    const errors = [];
    setStatus('<span class="chip">Reading files…</span>');
    await new Promise((r) => setTimeout(r, 20));
    for (const f of fileList) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const kind = ingest(f.name, bytes);
        state.files[kind].modified = f.lastModified;
        state.isDemo = false;
        saveFile(kind, { name: f.name, bytes, at: Date.now(), modified: f.lastModified });
      } catch (e) {
        errors.push(e.message);
      }
    }
    if (errors.length) alert(errors.join('\n\n'));
    state.remote = null;
    rebuild();
  }

  function loadDemo() {
    const d = WAS.demoData();
    state.auc = WAS.loadAuctionator(d.auctionator);
    state.scout = WAS.loadScout(d.scout);
    state.files = { auctionator: { name: 'demo' }, scout: { name: 'demo' } };
    state.isDemo = true;
    state.realmKey = 'Demo Realm Alliance';
    rebuild();
  }

  function rebuild() {
    if (!state.auc) { renderShell(); return; }
    if (state.scout && state.isDemo === false && state.files.scout && !state.files.scout.bytes) state.scout = null;
    const realms = state.auc.realms;
    if (!realms.find((r) => r.key === state.realmKey)) {
      // Prefer the realm your scanned characters play on, else the biggest one
      const fromScout = state.scout && state.scout.chars.map((c) => c.auctionatorRealm).find((n) => realms.some((r) => r.name === n));
      const biggest = realms.slice().sort((a, b) => (b.serialized ? b.raw.length : JSON.stringify(Object.keys(b.raw || {})).length) - (a.serialized ? a.raw.length : JSON.stringify(Object.keys(a.raw || {})).length))[0];
      state.realmKey = (realms.find((r) => r.name === fromScout) || biggest || {}).key || null;
    }
    try {
      state.model = WAS.buildModel(state.auc, state.scout, state.realmKey, state.opts);
    } catch (e) {
      alert(e.message);
      state.model = null;
    }
    state.cache = {};
    renderShell();
  }

  function compute(name) {
    if (!state.cache[name]) state.cache[name] = A[name](state.model, state.opts);
    return state.cache[name];
  }

  // ---------- tabs ----------
  const nameCol = { key: 'name', label: 'Item', fmt: (r) => (state.watch.has(r.id) ? '<span class="star-on" title="On your watchlist">★</span> ' : '') + itemName(r.name, r.quality, r.kind === 'pet' ? null : r.id), sort: (r) => r.name };
  // Sold per day (from /scout scan lists) with current competition
  const soldCol = {
    key: 'soldPerDay', label: 'Sold/day', num: true,
    fmt: (r) => {
      if (r.soldPerDay == null) {
        const why = state.model && state.model.salesSummary && state.model.salesSummary.watched
          ? 'Not on the AH while watched' : 'Needs two auction lists: /scout scan at the AH, a few hours apart';
        return `<span class="muted" title="${why}">-</span>`;
      }
      const d = r.daysOfSupply;
      const supply = r.listedNow != null ? `${qty(r.listedNow)} listed` + (r.sellers ? ` · ${r.sellers} seller${r.sellers === 1 ? '' : 's'}` : '') : '';
      const slow = r.soldPerDay === 0 ? ' <span class="tag warn" title="None of the watched auctions were bought">none sold</span>'
        : d != null && d > 7 ? ` <span class="tag warn" title="At this rate the current listings take ${Math.round(d)} days to sell">${Math.round(d)}d of stock</span>` : '';
      return `${rate(r.soldPerDay)}${slow}<div class="muted small">${supply}</div>`;
    },
  };
  // First seen after your first three full scans: genuinely new on the AH
  const isNew = (day) => {
    const full = state.model ? state.model.scan.full : [];
    return day != null && full.length > 3 && day > full[2];
  };
  // How often listed, since when, and how supply moved
  const listedCol = {
    key: 'presence', label: 'Listed', num: true,
    fmt: (r) => {
      const notes = [];
      if (isNew(r.firstSeenDay)) notes.push(`<span class="tag warn" title="First seen on the AH on this day; it wasn't listed in your earlier scans">new since ${shortDate(r.firstSeenDay)}</span>`);
      if (r.supplyChange != null && Math.abs(r.supplyChange) >= 0.3) notes.push(`<span class="muted small" title="Quantity listed on the last 3 scan days vs. earlier">supply ${pctText(r.supplyChange)}</span>`);
      return presenceBar(r.presence) + (notes.length ? `<div>${notes.join(' ')}</div>` : '');
    },
  };
  const TABS = [
    { id: 'overview', label: 'Overview' },
    {
      id: 'craft', label: 'Crafting profit', source: 'crafting', needsScout: true,
      explain: 'Every recipe your characters know, priced against the auction house. <b>Cost</b> uses the cheapest of vendor, AH or crafting the reagent yourself. <b>Sell</b> follows your sell-price setting. Profit is after the AH cut; deposits are not included. <b>Sold/day</b> counts auctions bought between two full auction lists (<code>/scout scan</code> at the AH, a few hours apart), with how many are listed now and how many days that would take to sell. <b>Listed</b> is how many scan days the item was on the AH, when it first appeared and how its supply changed.',
      filter: (r) => true,
      defaultSort: ['profit', -1],
      columns: [
        nameCol,
        { key: 'prof', label: 'Profession', fmt: (r) => `${esc(r.prof)}<div class="muted small">${esc(r.chars.join(', '))}</div>` },
        { key: 'cost', label: 'Cost', num: true, fmt: (r) => r.complete ? money(r.cost) : `<span class="tag warn" title="Some reagents have no price">incomplete</span>` },
        { key: 'unitSell', label: 'Sell (each)', num: true, fmt: (r) => money(r.unitSell) + (r.made !== 1 ? `<div class="muted small">× ${r.made}</div>` : '') },
        { key: 'profit', label: 'Profit', num: true, fmt: (r) => r.profit != null ? money(r.profit, { signed: true }) : r.vendorProfit != null && r.unitSell == null ? `<span class="muted small">vendor ${money(r.vendorProfit, { signed: true })}</span>` : '<span class="muted">-</span>' },
        { key: 'margin', label: 'Margin', num: true, fmt: (r) => pct(r.margin, true) },
        soldCol,
        listedCol,
        { key: 'trend', label: 'Trend', num: true, fmt: (r) => pct(r.trend, true) },
      ],
    },
    {
      id: 'flips', label: 'Flips', source: 'flips',
      explain: 'Listings well below what the item <b>really sells for</b>: the lowest of its median price, its price over the last 3 days and (with <code>/scout scan</code> data) the average price it actually sold at. Items with falling prices or no sales are left out. With a fresh auction list, <b>Buy</b> shows how many units are cheap enough (at most about 3 days of sales) and the total profit after the AH cut.',
      defaultSort: ['totalProfit', -1],
      columns: [
        nameCol,
        { key: 'current', label: 'Buy at', num: true, fmt: (r) => money(r.current) },
        { key: 'target', label: 'Sells for', num: true, fmt: (r) => money(r.target) },
        { key: 'discount', label: 'Under', num: true, fmt: (r) => pct(r.discount) },
        { key: 'profit', label: 'Profit each', num: true, fmt: (r) => money(r.profit, { signed: true }) },
        { key: 'buyUnits', label: 'Buy', num: true, fmt: (r) => r.buyUnits != null ? `${r.buyUnits.toLocaleString()}<div class="muted small">for ${moneyText(r.buyCost)}</div>` : '<span class="muted small">check in-game</span>' },
        { key: 'totalProfit', label: 'Total profit', num: true, sort: (r) => r.totalProfit ?? r.profit, fmt: (r) => r.totalProfit != null ? money(r.totalProfit, { signed: true }) : '<span class="muted">-</span>' },
        { key: 'soldPerDay', label: 'Sold / day', num: true, fmt: (r) => r.soldPerDay != null ? (Math.round(r.soldPerDay * 10) / 10).toLocaleString() : '<span class="muted">-</span>' },
        { key: 'trend', label: 'Trend', num: true, fmt: (r) => pct(r.trend, true) },
      ],
    },
    {
      id: 'vendor', label: 'Vendor flips', source: 'vendorFlips', needsScout: true,
      explain: 'Listed on the AH <b>below what a vendor pays</b> for them. Buy and sell to any merchant for a risk-free profit, with no AH cut. These are usually gone fast.',
      defaultSort: ['profit', -1],
      columns: [
        nameCol,
        { key: 'current', label: 'AH price', num: true, fmt: (r) => money(r.current) },
        { key: 'vendor', label: 'Vendor pays', num: true, fmt: (r) => money(r.vendor) },
        { key: 'profit', label: 'Profit each', num: true, fmt: (r) => money(r.profit, { signed: true }) },
        { key: 'roi', label: 'ROI', num: true, fmt: (r) => pct(r.roi, true) },
        { key: 'lastAvail', label: 'Listed qty', num: true, fmt: (r) => qty(r.lastAvail) },
      ],
    },
    {
      id: 'scarce', label: 'Post now', source: 'scarcity',
      explain: 'Items that are normally on the AH but had <b>no or very low supply at the last scan</b>. If you have them, or can craft them (marked), post at or above market before competitors restock.',
      defaultSort: ['market', -1],
      columns: [
        nameCol,
        { key: 'status', label: 'Status', fmt: (r) => `<span class="tag warn">${r.status}</span>${r.craftable ? '<span class="tag good">you can craft</span>' : ''}` },
        { key: 'market', label: 'Market', num: true, fmt: (r) => money(r.market) },
        { key: 'now', label: 'Listed now', num: true, fmt: (r) => qty(r.now) },
        { key: 'usual', label: 'Usually', num: true, fmt: (r) => qty(r.usual) },
        { key: 'presence', label: 'Listed', num: true, fmt: (r) => presenceBar(r.presence) },
        { key: 'lastSeenDay', label: 'Last seen', num: true, fmt: (r) => r.lastSeenDay != null ? dateOf(r.lastSeenDay) : '-' },
      ],
    },
    {
      id: 'trends', label: 'Trends', source: 'trends',
      explain: 'Prices of the last 3 scan days compared with the rest of the window (at least 20% change). Rising items are worth crafting or holding. For falling ones, sell what you have, or buy in if you expect a rebound.',
      defaultSort: ['trend', -1],
      columns: [
        nameCol,
        { key: 'trend', label: 'Change', num: true, fmt: (r) => pct(r.trend, true) },
        { key: 'market', label: 'Market', num: true, fmt: (r) => money(r.market) },
        { key: 'current', label: 'Now', num: true, fmt: (r) => money(r.current) },
        { key: 'avgAvail', label: 'Usual supply', num: true, fmt: (r) => qty(r.avgAvail) },
        { key: 'presence', label: 'Listed', num: true, fmt: (r) => presenceBar(r.presence) },
      ],
    },
    {
      id: 'skill', label: 'Skill-ups', source: 'skillUps', needsScout: true,
      explain: 'The cheapest way to level each profession with recipes you know. <b>Net cost</b> is materials minus what the result sells for (AH or vendor). <b>Per point</b> divides by an <i>approximate</i> skill-up chance: orange 100%, yellow ~60%, green ~25%.',
      defaultSort: ['perPoint', 1],
      columns: [
        { key: 'name', label: 'Recipe', fmt: (r) => `<span class="diff-${r.difficulty}">${esc(r.name)}</span>` },
        { key: 'prof', label: 'Profession', fmt: (r) => `${esc(r.prof)} <span class="muted small">${r.rank}/${r.max} · ${esc(r.char)}</span>` },
        { key: 'cost', label: 'Materials', num: true, fmt: (r) => money(r.cost) },
        { key: 'resale', label: 'Resale', num: true, fmt: (r) => r.resale ? money(r.resale) + ` <span class="muted small">${r.resaleHow}</span>` : '<span class="muted">-</span>' },
        { key: 'net', label: 'Net cost', num: true, fmt: (r) => costOrProfit(r.net) },
        { key: 'perPoint', label: 'Per point', num: true, fmt: (r) => costOrProfit(r.perPoint) },
      ],
    },
    {
      id: 'enchant', label: 'Enchant costs', source: 'services', needsScout: true,
      explain: 'Recipes that do not produce an item, mostly enchants. This is the material cost to quote when selling enchants in trade chat: charge materials plus a tip.',
      defaultSort: ['cost', -1],
      columns: [
        { key: 'name', label: 'Enchant', fmt: (r) => esc(r.name) },
        { key: 'prof', label: 'Profession', fmt: (r) => `${esc(r.prof)} <span class="muted small">${esc(r.chars.join(', '))}</span>` },
        { key: 'reagents', label: 'Materials', fmt: (r) => r.lines.map((l) => `${l.count}× ${esc(l.name || state.model.name(l.id))}`).join(', '), sort: (r) => r.lines.length },
        { key: 'cost', label: 'Material cost', num: true, fmt: (r) => r.complete ? money(r.cost) : '<span class="tag warn">incomplete</span>' },
      ],
    },
    {
      id: 'items', label: 'All items', source: 'allItems',
      explain: 'Everything in your Auctionator database for this realm. Click a row for its price history.',
      defaultSort: ['market', -1],
      columns: [
        nameCol,
        { key: 'current', label: 'Now', num: true, fmt: (r) => r.fresh ? money(r.current) : '<span class="muted small">not listed</span>' },
        { key: 'market', label: 'Market', num: true, fmt: (r) => money(r.market) },
        { key: 'low', label: 'Low', num: true, fmt: (r) => money(r.low) },
        { key: 'high', label: 'High', num: true, fmt: (r) => money(r.high) },
        { key: 'presence', label: 'Listed', num: true, fmt: (r) => presenceBar(r.presence) },
        { key: 'avgAvail', label: 'Usual supply', num: true, fmt: (r) => qty(r.avgAvail) },
        soldCol,
        { key: 'trend', label: 'Trend', num: true, fmt: (r) => pct(r.trend, true) },
      ],
    },
  ];

  A.allItems = (model) => [...model.stats.values()].map((st) => ({
    ...st, ...(st.kind === 'item' ? A.marketFacts(model, st.itemId, st) : {}), id: st.itemId, name: A.displayName(model, st),
    quality: st.itemId != null && model.info(st.itemId) ? model.info(st.itemId).quality : null,
  }));

  // ---------- rendering ----------
  function setStatus(html) { $('status').innerHTML = html; }

  function renderShell() {
    const has = !!state.model;
    $('welcome').hidden = has || state.online;
    $('online').hidden = has || !state.online;
    $('app').hidden = !has;
    $('clearBtn').hidden = !state.auc || state.isDemo || !!state.remote;
    $('realmWrap').hidden = !state.auc || state.auc.realms.length < 2;
    if (state.auc) {
      $('realm').innerHTML = state.auc.realms.map((r) => `<option value="${esc(r.key)}" ${r.key === state.realmKey ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
    }
    const chips = [];
    if (state.isDemo) chips.push('<span class="chip missing">DEMO DATA (fake prices)</span>');
    else if (!state.remote && !state.online) {
      if (!state.auc) chips.push('<span class="chip missing">Auctionator.lua missing</span>');
      if (state.auc && !state.scout) chips.push('<span class="chip missing">AuctionatorScout.lua missing</span>');
    }
    if (has && !state.isDemo) {
      const files = state.remote && state.remote.meta && state.remote.meta.files;
      const t = files && files['Auctionator.lua'] ? files['Auctionator.lua'].written * 1000
        : state.remote && state.remote.meta ? state.remote.meta.synced * 1000
        : state.files.auctionator && state.files.auctionator.modified;
      if (t) {
        const stale = Date.now() - t > 24 * 3600 * 1000;
        const exact = new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        const up = state.remote && state.remote.meta && state.remote.meta.synced ? ` · uploaded ${ago(state.remote.meta.synced * 1000)}` : '';
        chips.push(`<span class="chip ${stale ? 'missing' : 'ok'}" title="When WoW saved this data (your last /reload or logout): ${exact}${stale ? '. Over a day old: log in, scan and /reload' : ''}">saved in WoW ${ago(t)}${up}</span>`);
      }
    }
    if (has) chips.push(`<span class="chip" title="Newest Auctionator scan in the data">scanned ${shortDate(state.model.latestDay)}</span>`);
    setStatus(chips.join(''));
    if (!has) return;
    renderBanner();
    renderTabs();
    renderControls();
    renderView();
  }

  function renderBanner() {
    const m = state.model;
    const out = [];
    if (state.isDemo) out.push(['info', 'You are looking at <b>synthetic demo data</b>. Prices are made up. Load your own <code>Auctionator.lua</code> and <code>AuctionatorScout.lua</code> to get real suggestions.']);
    if (!state.scout) out.push(['', 'Without <b>AuctionatorScout.lua</b> there are no item names, recipes or vendor prices, so crafting, vendor flips and skill-ups are unavailable. Install the addon from <code>addon/AuctionatorScout</code>, open each profession window once, type <code>/scout items</code>, then <code>/reload</code>.']);
    const age = WAS.todayDay() - m.latestDay;
    if (!state.isDemo && age >= 2) out.push(['', `Your newest scan is <b>${age} days old</b>. Do a full scan in Auctionator before acting on flips.`]);
    if (state.scout && m.recipes.length === 0) out.push(['', 'No recipes found for this realm. Open your profession windows in-game with the addon installed.']);
    for (const w of m.warnings) out.push(['', esc(w)]);
    $('banner').innerHTML = out.map(([cls, h]) => `<div class="banner ${cls}">${h}</div>`).join('');
  }

  function renderTabs() {
    $('tabs').innerHTML = TABS.map((t) => {
      let count = '';
      if (t.source && (!t.needsScout || state.scout)) count = `<span class="count">${tabRows(t).length}</span>`;
      return `<button class="tab ${t.id === state.tab ? 'active' : ''}" data-tab="${t.id}">${t.label}${count}</button>`;
    }).join('');
  }

  function tabRows(t) {
    let rows = compute(t.source);
    if (t.id === 'craft') rows = rows.filter((r) => r.complete || r.unitSell != null);
    return rows;
  }

  function control(label, html, title) {
    return `<label title="${esc(title || '')}">${label} ${html}</label>`;
  }
  function renderControls() {
    const o = state.opts;
    const sel = (key, options) => `<select data-opt="${key}">${options.map(([v, l]) => `<option value="${v}" ${String(o[key]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    const num = (key, scale, step, min, max) => `<input type="number" data-opt="${key}" data-scale="${scale}" step="${step}" min="${min}" max="${max}" value="${+(o[key] / scale).toFixed(2)}">`;
    const parts = [
      control('History', sel('windowDays', [[7, '7 days'], [14, '14 days'], [30, '30 days'], [60, '60 days']]), 'Window used for the market price (median of daily lowest prices)'),
      control('Sell at', sel('sellBasis', [['conservative', 'lower of now / market'], ['market', 'market (median)'], ['current', 'current lowest']])),
      control('Buy at', sel('buyBasis', [['current', 'current lowest'], ['market', 'market (median)']])),
      control('AH cut %', num('cut', 0.01, 1, 0, 50)),
      control('Min value (g)', num('minValue', 10000, 0.1, 0, 100000), 'Hide items worth less than this in flips, trends and Post now'),
    ];
    if (state.tab === 'flips') {
      parts.push(control('Under market %', num('flipDiscount', 0.01, 5, 5, 95)));
      parts.push(control('Min listed %', num('minPresence', 0.01, 5, 0, 100), 'Minimum share of scan days the item was listed'));
      parts.push(control('Min sold / day', num('minSoldPerDay', 1, 0.1, 0, 1000), 'Only with /scout scan data: units the AH sells per day'));
    }
    if (state.scout && ['craft', 'skill', 'enchant', 'overview'].includes(state.tab)) {
      parts.push(control('', `<input type="checkbox" data-opt="craftReagents" ${o.craftReagents ? 'checked' : ''}> craft reagents when cheaper`));
      parts.push(control('Recipes of', sel('recipesFrom', [['all', 'all characters'], ['realm', 'characters on this realm']])));
    }
    const summary = `${o.windowDays}d · ${Math.round(o.cut * 100)}% cut`;
    const bar = [`<button class="btn small ${state.showSettings ? 'on' : ''}" id="settingsBtn" aria-expanded="${state.showSettings}">⚙ Settings <span class="muted small">${summary}</span></button>`];
    bar.push(...renderFilters());
    if (state.tab !== 'overview') {
      const t = TABS.find((x) => x.id === state.tab);
      const [sk, sd] = state.sort[t.id] || t.defaultSort;
      // On phones the table header is hidden, so sorting gets its own menu
      bar.push(`<label class="mobile-only">Sort <select id="sortSel">${t.columns.map((c) => [[c.key, -1], [c.key, 1]].map(([k, d]) => `<option value="${k}|${d}" ${k === sk && d === sd ? 'selected' : ''}>${esc(c.label)} ${d < 0 ? (c.num ? '↓ high first' : '↓ Z–A') : (c.num ? '↑ low first' : '↑ A–Z')}</option>`).join('')).join('')}</select></label>`);
      bar.push(`<label class="search"><input type="search" id="search" placeholder="Filter by name…" value="${esc(state.search)}"></label>`);
    }
    // The settings panel opens right under the ⚙ button
    bar.splice(1, 0, `<div class="settings" id="settings" ${state.showSettings ? '' : 'hidden'}>${parts.join('')}</div>`);
    $('controls').innerHTML = bar.join('');
  }

  // Tab-specific filters that stay visible (profession, character, sells only, watchlist)
  function renderFilters() {
    const f = state.filters;
    const out = [];
    const m = state.model;
    if (state.scout && ['craft', 'skill', 'enchant'].includes(state.tab)) {
      const profs = [...new Set(m.recipes.map((r) => r.prof))].sort();
      const chars = [...new Set(m.recipes.map((r) => r.char))].sort();
      const sel = (key, label, list) => `<label>${label} <select data-filter="${key}"><option value="">all</option>${list.map((v) => `<option ${f[key] === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`;
      if (profs.length > 1) out.push(sel('prof', 'Profession', profs));
      if (chars.length > 1) out.push(sel('char', 'Character', chars));
    }
    if (state.tab === 'craft') {
      out.push(`<label title="Hide recipes that are rarely listed (under 30% of scan days) or where none of the watched auctions sold"><input type="checkbox" data-filter="sellsOnly" ${f.sellsOnly ? 'checked' : ''}> only what sells</label>`);
    }
    if (state.tab === 'items') {
      out.push(`<label><input type="checkbox" data-filter="watchOnly" ${f.watchOnly ? 'checked' : ''}> ★ watchlist only</label>`);
    }
    return out;
  }
  function applyFilters(t, rows) {
    const f = state.filters;
    if (['craft', 'skill', 'enchant'].includes(t.id)) {
      if (f.prof) rows = rows.filter((r) => r.prof === f.prof);
      if (f.char) rows = rows.filter((r) => (r.chars ? r.chars.includes(f.char) : r.char === f.char));
    }
    if (t.id === 'craft' && f.sellsOnly) rows = rows.filter((r) => r.presence >= 0.3 && r.soldPerDay !== 0);
    if (t.id === 'items' && f.watchOnly) rows = rows.filter((r) => state.watch.has(r.id));
    return rows;
  }

  function explainBox(html) {
    return `<details class="explain"><summary>ⓘ How to read this</summary><p>${html}</p></details>`;
  }

  function renderView() {
    const t = TABS.find((x) => x.id === state.tab);
    if (t.id === 'overview') return renderOverview();
    if (t.needsScout && !state.scout) {
      $('view').innerHTML = explainBox(t.explain) + `<div class="empty">This view needs <b>AuctionatorScout.lua</b> (recipes, names and vendor prices). See the banner above.</div>`;
      return;
    }
    let rows = applyFilters(t, tabRows(t));
    const q = state.search.trim().toLowerCase();
    if (q) rows = rows.filter((r) => String(r.name).toLowerCase().includes(q) || (r.prof && r.prof.toLowerCase().includes(q)));
    const [sortKey, dir] = state.sort[t.id] || t.defaultSort;
    const col = t.columns.find((c) => c.key === sortKey) || t.columns[0];
    const val = col.sort || ((r) => r[col.key]);
    rows = rows.slice().sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
    });
    const limit = state.showAll ? rows.length : 200;
    const head = t.columns.map((c) => `<th class="${c.num ? 'num' : ''} ${c.key === sortKey ? 'sorted' + (dir > 0 ? ' asc' : '') : ''}" data-sort="${c.key}">${c.label}</th>`).join('');
    const body = rows.slice(0, limit).map((r, i) => `<tr data-row="${i}">${t.columns.map((c, ci) => `<td class="${c.num ? 'num' : ''}${ci === 0 ? ' first' : ''}${c.key === sortKey ? ' sorted' : ''}" data-label="${esc(c.label)}">${c.fmt(r)}</td>`).join('')}</tr>`).join('');
    $('view').innerHTML = explainBox(t.explain) + (rows.length
      ? `<div class="tablewrap"><table class="data"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>` + (rows.length > limit ? `<div class="more"><button class="btn" id="showAll">Show all ${rows.length.toLocaleString()} rows</button></div>` : '')
      : '<div class="empty">Nothing matches right now.</div>');
    state.visibleRows = rows;
  }

  function renderOverview() {
    const m = state.model;
    const crafts = state.scout ? compute('crafting').filter((r) => r.profit > 0 && r.presence >= 0.3 && r.soldPerDay !== 0).sort((a, b) => b.profit - a.profit) : [];
    const flips = compute('flips').slice().sort((a, b) => (b.totalProfit ?? b.profit) - (a.totalProfit ?? a.profit));
    const vflips = state.scout ? compute('vendorFlips').slice().sort((a, b) => b.profit - a.profit) : [];
    const scarce = compute('scarcity').slice().sort((a, b) => b.market - a.market);
    const rising = compute('trends').filter((r) => r.trend > 0).sort((a, b) => b.trend - a.trend);

    const kpi = (v, l) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    const list = (rows, fmt) => rows.length ? `<ol>${rows.slice(0, 6).map((r) => `<li data-item="${r.id ?? ''}"><span class="name">${itemName(r.name, r.quality, r.id)}</span> ${fmt(r)}</li>`).join('')}</ol>` : '<div class="muted small">Nothing right now.</div>';
    const card = (title, sub, body, tab) => `<div class="card"><h3>${title}</h3><div class="sub">${sub}</div>${body}<div class="link"><a href="#" data-goto="${tab}">See all →</a></div></div>`;

    // "What to do today": the few actions worth doing right now, from every analysis
    const isRecipe = (r) => { const i = r.id != null ? m.info(r.id) : null; return !!i && /^recipe$/i.test(i.cls || ''); };
    const craftById = new Map(crafts.map((r) => [r.id, r]));
    const todo = [];
    for (const r of crafts.slice(0, 3)) {
      todo.push({ r, act: 'Craft', cls: 'craft', amount: r.profit, detail: `${esc(r.prof)}${r.soldPerDay != null ? ` · sells ${rate(r.soldPerDay)}/day` : ` · listed ${Math.round(r.presence * 100)}% of days`}` });
    }
    for (const r of scarce.filter((x) => x.craftable && craftById.has(x.id) && !crafts.slice(0, 3).includes(craftById.get(x.id))).slice(0, 2)) {
      todo.push({ r, act: 'Craft & post', cls: 'post', amount: craftById.get(r.id).profit, detail: `${r.status}, usually ${qty(r.usual)} listed` });
    }
    for (const r of flips.filter((x) => x.presence >= 0.7 && !(x.trend != null && x.trend < -0.15) && !isRecipe(x)).slice(0, 2)) {
      todo.push({ r, act: 'Buy & resell', cls: 'flip', amount: r.profit, detail: `buy at ${money(r.current)}, usually ${money(r.market)}` });
    }
    for (const r of vflips.filter((x) => x.profit >= 100).slice(0, 2)) {
      todo.push({ r, act: 'Buy & vendor', cls: 'vendor', amount: r.profit, detail: `buy at ${money(r.current, { exact: true })}, merchant pays ${money(r.vendor, { exact: true })}` });
    }
    const todoHtml = todo.length
      ? `<ul class="todo">${todo.map((x) => `<li data-item="${x.r.id ?? ''}"><span class="act ${x.cls}">${x.act}</span><span class="what">${itemName(x.r.name, x.r.quality, x.r.id)}<span class="muted small">${x.detail}</span></span><span class="amt">${money(x.amount, { signed: true })}<span class="muted small">each</span></span></li>`).join('')}</ul>`
      : '<div class="muted small">Nothing stands out right now. Scan again later.</div>';

    // Watchlist: items you starred in the item panel
    const watched = [...state.watch].map((id) => ({ id, st: m.stat(id), info: m.info(id) })).filter((x) => x.st || x.info);
    const watchHtml = watched.length
      ? `<ul class="watch">${watched.map(({ id, st, info }) => {
        const sales = m.sales ? m.sales(id) : null;
        return `<li data-item="${id}"><span class="what">${itemName(m.name(id), info && info.quality, id)}</span><span class="num">${st && st.fresh ? money(st.current) : '<span class="muted small">not listed</span>'}</span><span class="num muted small">usually ${st ? money(st.market) : '-'}</span><span class="num">${st ? pct(st.trend, true) : ''}</span><span class="num muted small">${sales ? rate(sales.perDay) + '/day' : ''}</span></li>`;
      }).join('')}</ul>`
      : '';

    $('view').innerHTML = `
      <div class="card today"><h3>What to do today</h3><div class="sub">The best few actions from all tabs. Tap one for details.</div>${todoHtml}</div>
      ${watchHtml ? `<div class="card watchcard"><h3>★ Watchlist</h3><div class="sub">Star items in their detail panel to keep an eye on them here</div>${watchHtml}</div>` : ''}
      <div class="kpis">
        ${kpi(m.stats.size.toLocaleString(), 'items tracked')}
        ${kpi(m.scan.full.length, 'full-scan days on record')}
        ${kpi(dateOf(m.latestDay), 'latest scan')}
        ${kpi(state.scout ? m.recipes.length.toLocaleString() : '-', 'recipes known')}
        ${kpi(m.salesSummary && m.salesSummary.watched ? (m.salesSummary.watched < 3600 ? Math.round(m.salesSummary.watched / 60) + ' min' : Math.round(m.salesSummary.watched / 3600) + ' h') : '-', m.salesSummary && m.salesSummary.watched ? 'of sales watched' : 'sales: <code>/scout scan</code> twice')}
      </div>
      <div class="cards">
        ${state.scout ? card('Most profitable crafts', 'after AH cut, listed on at least 30% of scan days' + (m.salesSummary && m.salesSummary.watched ? ', some sales seen' : ''), list(crafts, (r) => `<span class="muted small">${esc(r.prof)}${r.soldPerDay != null ? ' · ' + rate(r.soldPerDay) + '/day' : ''}</span> ${money(r.profit, { signed: true, short: true })}`), 'craft') : ''}
        ${card('Flips', 'listings far below what the item sells for', list(flips, (r) => `${money(r.current, { short: true })} <span class="muted small">→</span> ${money(r.target, { short: true })}`), 'flips')}
        ${state.scout ? card('Vendor flips', 'buy on the AH, sell to a merchant', list(vflips, (r) => money(r.profit, { signed: true })), 'vendor') : ''}
        ${card('Post now', 'normally listed, little or no supply at last scan', list(scarce, (r) => `<span class="tag warn">${r.status}</span>${r.craftable ? '<span class="tag good">craftable</span>' : ''} ${money(r.market, { short: true })}`), 'scarce')}
        ${card('Rising prices', 'last 3 days vs. the rest of the window', list(rising, (r) => pct(r.trend, true)), 'trends')}
      </div>`;
  }

  // ---------- item drawer ----------
  function openItem(id) {
    if (id == null || id === '') return;
    const m = state.model;
    id = Number(id);
    const st = m.stat(id);
    const info = m.info(id);
    const entry = m.entries.get(String(id));
    const engine = A.createCostEngine(m, state.opts);
    const makes = m.recipes.filter((r) => r.out === id);
    const uses = m.recipes.filter((r) => r.reagents.some((x) => x.id === id));
    const posts = m.posts.get(String(id)) || [];
    const vendorBuy = m.vendorBuy.get(id);
    const stat = (l, v) => `<div><div class="l">${l}</div><div class="v">${v}</div></div>`;

    const watched = state.watch.has(id);
    let html = `<h2><button class="star ${watched ? 'on' : ''}" data-watch="${id}" title="${watched ? 'Remove from watchlist' : 'Add to watchlist'}">${watched ? '★' : '☆'}</button> ${itemName(m.name(id), info && info.quality, id)}</h2>
      <div class="muted small">#${id}${info && info.subcls ? ' · ' + esc(info.subcls) : ''} · <a href="${wowheadUrl(id)}" target="_blank" rel="noopener">Wowhead</a></div>`;
    if (st) {
      html += `<div class="statgrid">
        ${stat('Now (last scan)', st.fresh ? money(st.current) : '<span class="muted">not listed</span>')}
        ${stat(`Market (${state.opts.windowDays}d median)`, money(st.market))}
        ${stat('Range', money(st.low, { short: true }) + ' – ' + money(st.high, { short: true }))}
        ${stat('Listed on', Math.round(st.presence * 100) + '% of scan days')}
        ${stat('Usual supply', qty(st.avgAvail))}
        ${stat('Merchant pays you', info ? money(info.sell) : '-')}${vendorBuy != null ? stat('Merchant sells it for', money(vendorBuy)) : ''}
      </div>
      <div id="chartPrice"></div><div id="chartQty"></div>`;
    } else {
      html += '<p class="muted">No auction data for this item on this realm.</p>';
    }
    const sales = m.sales ? m.sales(id) : null;
    const lst = m.listing ? m.listing(id) : null;
    if (sales || lst) {
      html += '<h4>Sales and competition</h4><div class="statgrid">';
      if (sales) {
        html += stat('Sold per day', `${rate(sales.perDay)} <span class="muted small">(${sales.sold} auction${sales.sold === 1 ? '' : 's'} in ${Math.round(sales.hours)} h watched)</span>`)
          + stat('Average sale price', sales.avgUnitPrice != null ? money(sales.avgUnitPrice) + ' <span class="muted small">each</span>' : '-')
          + stat('Cancelled / maybe expired', `${sales.cancelled} / ${sales.ended}`)
          + (sales.daysOfSupply != null ? stat('Current stock lasts', `${sales.daysOfSupply < 1 ? '< 1' : Math.round(sales.daysOfSupply)} day${sales.daysOfSupply >= 1.5 ? 's' : ''}`) : '');
      } else {
        html += stat('Sold per day', '<span class="muted">needs two auction lists (<code>/scout scan</code>)</span>');
      }
      if (lst) {
        html += stat('Listed now', `${qty(lst.units)} in ${lst.auctions} auction${lst.auctions === 1 ? '' : 's'}${lst.mine ? ` <span class="muted small">(${qty(lst.mine)} of them yours)</span>` : ''}`)
          + stat('Sellers', lst.sellers ? String(lst.sellers) : '<span class="muted">unknown</span>');
      }
      html += '</div>';
      if (lst && lst.list.length) {
        html += `<div class="muted small">Cheapest auctions in the list of ${new Date(lst.scanned * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
          <table class="mini"><tbody>${lst.list.slice(0, 10).map((a) => `<tr><td class="num">${a.count}×</td><td class="num">${a.unit != null ? money(a.unit) : '<span class="muted">bid only</span>'}</td><td>${a.mine ? '<b>you</b>' : esc(a.owner || '?')}</td><td class="muted">${BAND_TEXT[a.band] || ''}</td></tr>`).join('')}</tbody></table>`;
      }
    }
    if (makes.length) {
      html += '<h4>How to make it</h4>';
      for (const r of makes) {
        const c = engine.recipeCost(r, 0);
        html += `<div class="small" style="margin:6px 0"><b>${esc(r.name)}</b> <span class="muted">${esc(r.prof)} · ${esc(r.char)}${r.min !== 1 || r.max !== 1 ? ' · makes ' + r.min + (r.max !== r.min ? '-' + r.max : '') : ''}</span></div>
          <table class="mini"><tbody>${c.lines.map((l) => `<tr><td>${l.count}×</td><td>${itemName(l.name || m.name(l.id), m.info(l.id) && m.info(l.id).quality, l.id)}</td><td class="muted">${l.source === 'craft' ? 'craft: ' + esc(l.via) : l.source || 'no price'}</td><td class="num">${money(l.unit)}</td><td class="num">${money(l.total)}</td></tr>`).join('')}
          <tr><td></td><td><b>Total</b></td><td></td><td></td><td class="num"><b>${c.complete ? money(c.total) : 'incomplete'}</b></td></tr></tbody></table>`;
      }
    }
    if (uses.length) {
      html += `<h4>Used in (${uses.length})</h4><div class="small">${[...new Set(uses.map((r) => r.name))].slice(0, 30).map(esc).join(', ')}</div>`;
    }
    if (posts.length) {
      html += `<h4>Your recent postings</h4><table class="mini"><tbody>${posts.slice(-10).reverse().map((p) => `<tr><td>${new Date(p.time * 1000).toLocaleDateString()}</td><td class="num">${p.quantity}×</td><td class="num">${money(p.price)}</td></tr>`).join('')}</tbody></table>`;
    }
    $('drawerBody').innerHTML = html;
    $('drawer').hidden = false;

    if (st && entry) {
      const days = entry.days.filter((d) => d.day >= m.latestDay - Math.max(30, state.opts.windowDays) + 1);
      const xMin = m.latestDay - Math.max(30, state.opts.windowDays) + 1, xMax = m.latestDay;
      const salePts = m.salesHistory ? m.salesHistory(id).filter((s) => s.day >= xMin && s.avg != null) : [];
      WAS.chart.render($('chartPrice'), days.map((d) => ({ x: d.day, y: d.low, d })), {
        title: 'Lowest price per day' + (st.market != null ? ' · dashed: market' : '') + (salePts.length ? ' · dots: sales' : ''), color: 'var(--series-1)', xMin, xMax,
        refLine: st.market != null ? { y: st.market, label: 'market ' + moneyText(st.market) } : null,
        marks: salePts.map((s) => ({ x: s.day, y: s.avg, tip: `${s.units} sold at ~${moneyText(s.avg)} each` })),
        fmtAxis: moneyText,
        fmt: (p) => `lowest ${money(p.d.low)}${p.d.high !== p.d.low ? `<br><span class="muted">highest min ${moneyText(p.d.high)}</span>` : ''}`,
      });
      const q = days.filter((d) => d.avail != null);
      WAS.chart.render($('chartQty'), q.map((d) => ({ x: d.day, y: d.avail })), {
        title: 'Quantity listed (max per day)', kind: 'bar', color: 'var(--series-2)', xMin, xMax, height: 110,
        fmtAxis: (v) => Math.round(v).toLocaleString(), fmt: (p) => `${p.y.toLocaleString()} listed`,
      });
    }
  }

  // ---------- events ----------
  function bind() {
    const pick = () => $('fileInput').click();
    $('loadBtn').onclick = pick;
    $('loadBtn2').onclick = pick;
    $('demoBtn').onclick = loadDemo;
    $('demoBtn2').onclick = loadDemo;
    $('fileInput').onchange = (e) => { handleFiles([...e.target.files]); e.target.value = ''; };
    $('clearBtn').onclick = async () => {
      await clearSaved();
      Object.assign(state, { files: {}, auc: null, scout: null, model: null });
      renderShell();
    };
    $('realm').onchange = (e) => { state.realmKey = e.target.value; localStorage.setItem('was.realm', state.realmKey); rebuild(); };
    $('drawerClose').onclick = () => { $('drawer').hidden = true; };
    // On touch screens a tap on an item name in the panel shows Wowhead's tooltip instead of leaving the app
    $('drawerBody').addEventListener('click', (e) => {
      if (e.target.closest('a.wh') && window.matchMedia('(hover: none)').matches) e.preventDefault();
      const star = e.target.closest('[data-watch]');
      if (star) {
        const id = Number(star.dataset.watch);
        if (state.watch.has(id)) state.watch.delete(id); else state.watch.add(id);
        writeJSON('was.watch', [...state.watch]);
        star.textContent = state.watch.has(id) ? '★' : '☆';
        star.classList.toggle('on', state.watch.has(id));
        star.title = state.watch.has(id) ? 'Remove from watchlist' : 'Add to watchlist';
        if (state.tab === 'overview') renderOverview(); else renderView();
      }
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('drawer').hidden = true; });

    const drop = $('drop');
    ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    document.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) handleFiles([...e.dataTransfer.files]); });

    $('tabs').onclick = (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b) return;
      state.tab = b.dataset.tab; state.search = ''; state.showAll = false;
      renderTabs(); renderControls(); renderView();
    };
    $('controls').addEventListener('click', (e) => {
      if (!e.target.closest('#settingsBtn')) return;
      state.showSettings = !state.showSettings;
      renderControls();
    });
    $('controls').addEventListener('change', (e) => {
      if (e.target.id === 'sortSel') {
        const [k, d] = e.target.value.split('|');
        state.sort[state.tab] = [k, Number(d)];
        renderView();
        return;
      }
      const fkey = e.target.dataset.filter;
      if (fkey) {
        state.filters[fkey] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        writeJSON('was.filters', state.filters);
        state.showAll = false;
        renderView();
        return;
      }
      const key = e.target.dataset.opt;
      if (!key) return;
      let v;
      if (e.target.type === 'checkbox') v = e.target.checked;
      else if (e.target.type === 'number') v = Number(e.target.value) * Number(e.target.dataset.scale);
      else v = /^\d+$/.test(e.target.value) ? Number(e.target.value) : e.target.value;
      state.opts[key] = v;
      localStorage.setItem('was.opts', JSON.stringify(state.opts));
      if (key === 'windowDays' || key === 'recipesFrom') rebuild();
      else { state.cache = {}; renderTabs(); renderView(); }
      renderControls(); // update the settings summary
    });
    $('controls').addEventListener('input', (e) => {
      if (e.target.id !== 'search') return;
      state.search = e.target.value;
      renderView();
    });
    $('view').onclick = viewClick;
    // Phones: a tap on an item name in a list only opens the item panel. Wowhead never sees it,
    // otherwise its popup opens behind the panel and dims the screen. (Its tooltip still works
    // on the name inside the panel.) Capture phase on window runs before any Wowhead listener.
    const touch = () => window.matchMedia('(hover: none)').matches;
    for (const type of ['touchstart', 'touchend', 'pointerover', 'pointerenter', 'pointerdown', 'pointerup', 'mouseover', 'mouseout', 'mousemove', 'mousedown', 'mouseup', 'click']) {
      window.addEventListener(type, (e) => {
        if (!touch() || !e.target.closest || !e.target.closest('#view a.wh')) return;
        e.stopPropagation();
        if (type === 'click') { e.preventDefault(); viewClick(e); }
      }, true);
    }
  }

  function viewClick(e) {
    {
      // In lists an item link opens the item panel; hovering it shows the Wowhead tooltip
      if (e.target.closest('a.wh')) e.preventDefault();
      const th = e.target.closest('th[data-sort]');
      if (th) {
        const t = TABS.find((x) => x.id === state.tab);
        const [k, d] = state.sort[t.id] || t.defaultSort;
        state.sort[t.id] = [th.dataset.sort, k === th.dataset.sort ? -d : -1];
        renderView();
        return;
      }
      if (e.target.id === 'showAll') { state.showAll = true; renderView(); return; }
      const go = e.target.closest('[data-goto]');
      if (go) { e.preventDefault(); state.tab = go.dataset.goto; renderTabs(); renderControls(); renderView(); return; }
      const li = e.target.closest('[data-item]');
      if (li) { openItem(li.dataset.item); return; }
      const tr = e.target.closest('tr[data-row]');
      if (tr && state.visibleRows) {
        const r = state.visibleRows[Number(tr.dataset.row)];
        const id = r.id ?? (r.recipe && r.recipe.out);
        if (id != null) openItem(id);
        else if (r.lines) openItem(r.lines[0] && r.lines[0].id);
      }
    }
  }

  async function start() {
    // Refresh Wowhead links whenever the list or the item panel is redrawn
    const obs = new MutationObserver(refreshWowhead);
    obs.observe($('view'), { childList: true });
    obs.observe($('drawerBody'), { childList: true });
    bind();
    renderShell();
    // URL hash shortcuts, e.g. index.html#demo&tab=craft&item=14046
    const hash = new URLSearchParams(location.hash.slice(1));
    const base = remoteBase();
    let online = false;
    if (hash.has('demo')) {
      loadDemo();
    } else if (base) {
      // Online version: no file picking, just the latest upload
      state.online = true;
      document.body.classList.add('online');
      renderShell();
      try { await loadRemote(base); online = true; rebuild(); } catch (e) {
        $('onlineMsg').textContent = "Couldn't load your data";
        $('onlineDetail').textContent = e.message;
        return;
      }
    }
    if (!hash.has('demo') && !online) {
      const timeout = new Promise((res) => setTimeout(() => res({}), 2000));
      const saved = await Promise.race([loadSaved(), timeout]);
      let any = false;
      for (const kind of ['auctionator', 'scout']) {
        const f = saved[kind];
        if (!f || !f.bytes) continue;
        try { const k = ingest(f.name, f.bytes); state.files[k].modified = f.modified || f.at; any = true; } catch (e) { /* stale/corrupt: ignore */ }
      }
      if (any) rebuild();
    }
    if (state.model && hash.get('tab') && TABS.some((t) => t.id === hash.get('tab'))) {
      state.tab = hash.get('tab');
      renderTabs(); renderControls(); renderView();
    }
    if (state.model && hash.get('item')) openItem(hash.get('item'));
  }

  start();
})(globalThis.WAS = globalThis.WAS || {});
