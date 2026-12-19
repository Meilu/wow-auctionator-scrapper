// node tests/run.js
'use strict';
const assert = require('assert');
const path = require('path');

for (const f of ['lua', 'cbor', 'data', 'analysis', 'demo']) require(path.join(__dirname, '..', 'app', 'js', f + '.js'));
const WAS = globalThis.WAS;

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n       ' + (e.stack || e)); process.exitCode = 1; }
}

// Serialize a JS value as WoW writes SavedVariables. `style` controls how bytes are escaped.
function luaString(bin, style) {
  let out = '"';
  for (let i = 0; i < bin.length; i++) {
    const c = bin.charCodeAt(i);
    if (c === 34) out += '\\"';
    else if (c === 92) out += '\\\\';
    else if (c === 10) out += style === 'q' ? '\\\n' : '\\n';
    else if (c === 13) out += '\\r';
    else if (c < 32 || c === 127 || (style === 'ddd' && c > 127)) {
      // like Lua's %q: zero-pad when the next character is a digit
      const next = bin.charCodeAt(i + 1);
      out += '\\' + (next >= 48 && next <= 57 ? String(c).padStart(3, '0') : String(c));
    }
    else out += String.fromCharCode(c);
  }
  return out + '"';
}
function luaValue(v, style, indent = '') {
  if (v === null) return 'nil';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (typeof v === 'string') return luaString(v, style);
  const inner = indent + '\t';
  const lines = Object.keys(v).map((k) => {
    const key = /^\d+$/.test(k) ? '[' + k + ']' : '[' + luaString(k, style) + ']';
    return inner + key + ' = ' + luaValue(v[k], style, inner) + ',';
  });
  return '{\n' + lines.join('\n') + '\n' + indent + '}';
}
function luaFile(globals, style) {
  const text = Object.keys(globals).map((k) => '\n' + k + ' = ' + luaValue(globals[k], style)).join('\n');
  return Buffer.from(text, 'latin1');
}

console.log('lua parser');
test('basic values, comments, positional arrays', () => {
  const src = Buffer.from([
    '-- comment',
    'A = {',
    '\t["x"] = 1.5, -- trailing comment',
    '\ty = -3,',
    '\t[12] = "a\\"b\\\\c\\n\\065\\z   d",',
    '\t{ nested = true }, -- [1]',
    '\t"pos2", -- [2]',
    '\tbig = 1e+15, hex = 0x1F, neg = -1.25e-3, nan = nil;',
    '\t[ [[long]] ] = [==[raw ]] here]==],',
    '}',
    'B = false',
  ].join('\n'), 'latin1');
  const g = WAS.parseSavedVariables(src);
  assert.strictEqual(g.A.x, 1.5);
  assert.strictEqual(g.A.y, -3);
  assert.strictEqual(g.A['12'], 'a"b\\c\nAd');
  assert.strictEqual(g.A['1'].nested, true);
  assert.strictEqual(g.A['2'], 'pos2');
  assert.strictEqual(g.A.big, 1e15);
  assert.strictEqual(g.A.hex, 31);
  assert.strictEqual(g.A.neg, -0.00125);
  assert.strictEqual(g.A.long, 'raw ]] here');
  assert.strictEqual(g.B, false);
});
test('utf-8 names stay decodable', () => {
  const g = WAS.parseSavedVariables(Buffer.from('N = "Kael\'thas Érable"', 'utf8'));
  assert.strictEqual(WAS.text(g.N), "Kael'thas Érable");
});

console.log('cbor');
test('round trip of an Auctionator entry', () => {
  const e = { m: 123456, h: { 2190: 130000, 2191: 5000000000 }, l: { 2190: 120000 }, a: {} };
  const s = WAS.cbor.encode({ m: e.m, h: { '2190': 130000, '2191': 5000000000 }, l: { '2190': 120000 }, a: [] });
  const d = WAS.cbor.decode(s);
  assert.strictEqual(d.m, e.m);
  assert.strictEqual(d.h['2191'], 5000000000);
  assert.deepStrictEqual(d.a, []);
});
test('half/single/double floats', () => {
  assert.strictEqual(WAS.cbor.decode('\xf9\x3c\x00'), 1);
  assert.strictEqual(WAS.cbor.decode('\xfa\x47\xc3\x50\x00'), 100000);
  assert.strictEqual(WAS.cbor.decode(WAS.cbor.encode(0.25)), 0.25);
});

console.log('end to end');
const demo = WAS.demoData();
for (const style of ['raw', 'ddd', 'q']) {
  test('Auctionator.lua written with ' + style + ' escaping parses identically', () => {
    const buf = luaFile(demo.auctionator, style);
    const g = WAS.parseSavedVariables(buf);
    const auc = WAS.loadAuctionator(g);
    assert.strictEqual(auc.dbVersion, 8);
    assert.deepStrictEqual(auc.warnings, []);
    const entries = WAS.realmEntries(auc.realms[0]);
    assert.strictEqual(entries.size, 30);
    const orig = WAS.cbor.decode(demo.auctionator.AUCTIONATOR_PRICE_DATABASE['Demo Realm Alliance']['14047']);
    const e = entries.get('14047');
    assert.strictEqual(e.m, orig.m);
    assert.strictEqual(e.days.length, Object.keys(orig.h).length);
  });
}
test('serialized (inactive) realm decodes', () => {
  const pdb = demo.auctionator.AUCTIONATOR_PRICE_DATABASE;
  const g = WAS.parseSavedVariables(luaFile({
    AUCTIONATOR_PRICE_DATABASE: { __dbversion: 8, 'Other Horde': WAS.cbor.encode(pdb['Demo Realm Alliance']) },
  }, 'raw'));
  const auc = WAS.loadAuctionator(g);
  assert.ok(auc.realms[0].serialized);
  assert.strictEqual(WAS.realmEntries(auc.realms[0]).size, 30);
});
test('pending entries and plain-table entries are accepted', () => {
  const g = {
    AUCTIONATOR_PRICE_DATABASE: { __dbversion: 8, R: {
      '1': { m: 50, h: { '100': 60 }, l: { '100': 50 }, a: { '100': 3 } },
      '2': { pending: true, old: WAS.cbor.encode({ m: 10, h: { '100': 10 }, l: [], a: [] }), buyoutPrice: 7, available: 1 },
      'gr:15000:of the Bear': WAS.cbor.encode({ m: 999, h: { '100': 999 }, l: [], a: [] }),
    } },
  };
  const entries = WAS.realmEntries(WAS.loadAuctionator(g).realms[0]);
  assert.strictEqual(entries.get('1').days[0].low, 50);
  assert.strictEqual(entries.get('2').m, 7);
  assert.strictEqual(entries.get('gr:15000:of the Bear').itemId, 15000);
  assert.strictEqual(entries.get('gr:15000:of the Bear').variant, 'of the Bear');
});

const auc = WAS.loadAuctionator(WAS.parseSavedVariables(luaFile(demo.auctionator, 'raw')));
const scout = WAS.loadScout(WAS.parseSavedVariables(luaFile(demo.scout.AuctionatorScoutDB ? demo.scout : {}, 'raw')));
const opts = { ...WAS.defaultOptions };
const model = WAS.buildModel(auc, scout, 'Demo Realm Alliance', opts);

console.log('analysis');
test('scout file: recipes, names, vendor prices', () => {
  assert.strictEqual(scout.recipes.length, 15);
  assert.strictEqual(model.name(14046), 'Runecloth Bag');
  assert.strictEqual(model.vendorBuy.get(14341), 5000);
});
test('crafting profit is revenue after cut minus reagent cost', () => {
  const rows = WAS.analysis.crafting(model, opts);
  const bag = rows.find((r) => r.id === 14046);
  assert.ok(bag.complete);
  const expectCost = bag.lines.reduce((a, l) => a + l.total, 0);
  assert.strictEqual(bag.cost, expectCost);
  assert.ok(Math.abs(bag.profit - (bag.unitSell * 0.95 - bag.cost)) < 1e-6);
  const thread = bag.lines.find((l) => l.id === 14341);
  assert.strictEqual(thread.source, 'vendor');
});
test('reagents are crafted when that is cheaper', () => {
  const rows = WAS.analysis.crafting(model, opts);
  const bag = rows.find((r) => r.id === 14046);
  const bolt = bag.lines.find((l) => l.id === 14048);
  const boltAh = WAS.analysis.sellPrice(model, 14048, { ...opts, sellBasis: 'current' });
  const viaCloth = 5 * (model.stat(14047).current ?? model.stat(14047).market);
  assert.strictEqual(bolt.unit, Math.min(boltAh, viaCloth));
  assert.strictEqual(bolt.source, viaCloth < boltAh ? 'craft' : 'ah');
});
test('flip, vendor flip, scarcity and trend scenarios are detected', () => {
  const flips = WAS.analysis.flips(model, opts).map((r) => r.id);
  assert.ok(flips.includes(14047), 'runecloth flip');
  assert.ok(flips.includes(12804), 'mojo flip');
  const vf = WAS.analysis.vendorFlips(model).map((r) => r.id);
  assert.deepStrictEqual(vf, [7909]);
  const sc = WAS.analysis.scarcity(model, opts).map((r) => r.id);
  assert.ok(sc.includes(4305), 'bolt of silk scarce');
  const tr = WAS.analysis.trends(model, opts);
  assert.ok(tr.find((r) => r.id === 14046 && r.trend > 0), 'bag rising');
  assert.ok(tr.find((r) => r.id === 10620 && r.trend < 0), 'thorium falling');
});
test('skill-ups and enchant costs', () => {
  const su = WAS.analysis.skillUps(model, opts);
  assert.ok(su.every((r) => r.difficulty !== 'trivial'));
  assert.ok(su.find((r) => r.name === 'Smelt Thorium'));
  const sv = WAS.analysis.services(model, opts);
  assert.strictEqual(sv.length, 3);
  assert.ok(sv.every((r) => r.complete));
});

console.log('\n' + passed + ' passed' + (process.exitCode ? ', some FAILED' : ''));
