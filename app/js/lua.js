// Parser for WoW SavedVariables files (a subset of Lua: `Name = value` statements
// whose values are tables, strings, numbers, booleans and nil).
//
// Strings are returned as *binary strings* (one JS char per byte, 0-255) because
// Auctionator stores CBOR-encoded binary data inside Lua strings. Use WAS.text()
// to turn a binary string into readable UTF-8 text.
(function (WAS) {
  'use strict';

  function bytesToBinary(b, start, end) {
    let out = '';
    const CHUNK = 0x8000;
    for (let p = start; p < end; p += CHUNK) {
      out += String.fromCharCode.apply(null, b.subarray(p, Math.min(end, p + CHUNK)));
    }
    return out;
  }

  function codePointToBinaryUtf8(cp) {
    return unescape(encodeURIComponent(String.fromCodePoint(cp)));
  }

  function isNameStart(c) {
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
  }
  function isNameChar(c) {
    return isNameStart(c) || (c >= 48 && c <= 57) || c === 46;
  }

  function parseSavedVariables(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    const n = b.length;
    let i = 0;
    if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3; // UTF-8 BOM

    function fail(msg) {
      let line = 1;
      for (let k = 0; k < i && k < n; k++) if (b[k] === 10) line++;
      throw new Error('Lua parse error: ' + msg + ' (line ' + line + ')');
    }

    function longLevel(at) {
      let k = at + 1, lvl = 0;
      while (b[k] === 61) { lvl++; k++; }
      return b[k] === 91 ? lvl : -1;
    }

    function readLong(lvl) {
      i += lvl + 2;
      if (b[i] === 13) i++;
      if (b[i] === 10) i++;
      const start = i;
      for (;;) {
        if (i >= n) fail('unfinished long string');
        if (b[i] === 93) {
          let k = i + 1, l = 0;
          while (b[k] === 61) { l++; k++; }
          if (l === lvl && b[k] === 93) {
            const s = bytesToBinary(b, start, i);
            i = k + 1;
            return s;
          }
        }
        i++;
      }
    }

    function skip() {
      for (;;) {
        const c = b[i];
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12) { i++; continue; }
        if (c === 45 && b[i + 1] === 45) {
          i += 2;
          if (b[i] === 91) {
            const lvl = longLevel(i);
            if (lvl >= 0) { readLong(lvl); continue; }
          }
          while (i < n && b[i] !== 10) i++;
          continue;
        }
        return;
      }
    }

    function expect(c) {
      if (b[i] !== c) fail("expected '" + String.fromCharCode(c) + "'");
      i++;
    }

    function readName() {
      if (!isNameStart(b[i])) return null;
      const start = i;
      while (i < n && isNameChar(b[i])) i++;
      return bytesToBinary(b, start, i);
    }

    function readString(q) {
      i++;
      let out = '';
      let start = i;
      for (;;) {
        if (i >= n) fail('unfinished string');
        const c = b[i];
        if (c === q) {
          out += bytesToBinary(b, start, i);
          i++;
          return out;
        }
        if (c !== 92) { i++; continue; }
        out += bytesToBinary(b, start, i);
        i++;
        const e = b[i];
        switch (e) {
          case 110: out += '\n'; i++; break;
          case 116: out += '\t'; i++; break;
          case 114: out += '\r'; i++; break;
          case 97: out += '\x07'; i++; break;
          case 98: out += '\b'; i++; break;
          case 102: out += '\f'; i++; break;
          case 118: out += '\v'; i++; break;
          case 92: case 34: case 39: out += String.fromCharCode(e); i++; break;
          case 10: out += '\n'; i++; if (b[i] === 13) i++; break;
          case 13: out += '\n'; i++; if (b[i] === 10) i++; break;
          case 120: // \xXX
            out += String.fromCharCode(parseInt(String.fromCharCode(b[i + 1], b[i + 2]), 16));
            i += 3;
            break;
          case 122: // \z skips following whitespace
            i++;
            while (i < n && (b[i] === 32 || (b[i] >= 9 && b[i] <= 13))) i++;
            break;
          case 117: { // \u{XXXX}
            const close = b.indexOf(125, i);
            out += codePointToBinaryUtf8(parseInt(bytesToBinary(b, i + 2, close), 16));
            i = close + 1;
            break;
          }
          default:
            if (e >= 48 && e <= 57) { // \ddd decimal byte
              let v = 0, k = 0;
              while (k < 3 && b[i] >= 48 && b[i] <= 57) { v = v * 10 + b[i] - 48; i++; k++; }
              out += String.fromCharCode(v & 255);
            } else {
              fail('invalid escape \\' + String.fromCharCode(e));
            }
        }
        start = i;
      }
    }

    function readNumber() {
      const start = i;
      if (b[i] === 45 || b[i] === 43) i++;
      const hex = b[i] === 48 && (b[i + 1] === 120 || b[i + 1] === 88);
      while (i < n) {
        const c = b[i];
        if ((c >= 48 && c <= 57) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 46) { i++; continue; }
        if (!hex && (c === 43 || c === 45) && (b[i - 1] === 101 || b[i - 1] === 69)) { i++; continue; }
        break;
      }
      const text = bytesToBinary(b, start, i);
      const lower = text.toLowerCase();
      if (/^[+-]?inf/.test(lower)) return lower[0] === '-' ? -Infinity : Infinity;
      if (/nan/.test(lower)) return NaN;
      if (hex) {
        const neg = text[0] === '-';
        const v = parseInt(text.replace(/^[+-]?0x/i, ''), 16);
        return neg ? -v : v;
      }
      const v = Number(text);
      if (Number.isNaN(v)) fail('bad number ' + text);
      return v;
    }

    function readTable() {
      i++; // {
      const t = Object.create(null);
      let idx = 1;
      for (;;) {
        skip();
        const c = b[i];
        if (c === 125) { i++; return t; }
        if (i >= n) fail('unfinished table');
        if (c === 91 && longLevel(i) < 0) {
          i++;
          const k = readValue();
          skip(); expect(93);
          skip(); expect(61);
          t[String(k)] = readValue();
        } else if (isNameStart(c)) {
          const save = i;
          const name = readName();
          skip();
          if (b[i] === 61 && b[i + 1] !== 61) {
            i++;
            t[name] = readValue();
          } else {
            i = save;
            t[String(idx++)] = readValue();
          }
        } else {
          t[String(idx++)] = readValue();
        }
        skip();
        if (b[i] === 44 || b[i] === 59) i++;
        else if (b[i] !== 125) fail("expected ',' or '}'");
      }
    }

    function readValue() {
      skip();
      const c = b[i];
      if (c === 123) return readTable();
      if (c === 34 || c === 39) return readString(c);
      if (c === 91) {
        const lvl = longLevel(i);
        if (lvl >= 0) return readLong(lvl);
      }
      if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) return readNumber();
      const name = readName();
      if (name === 'true') return true;
      if (name === 'false') return false;
      if (name === 'nil') return null;
      if (name === 'inf' || name === 'math.huge') return Infinity;
      if (name === 'nan') return NaN;
      fail('unexpected ' + (name ? "'" + name + "'" : 'character ' + JSON.stringify(String.fromCharCode(c))));
    }

    const globals = Object.create(null);
    for (;;) {
      skip();
      if (i >= n) break;
      const name = readName();
      if (!name) fail('expected a variable name');
      skip(); expect(61);
      globals[name] = readValue();
      skip();
      if (b[i] === 59) i++;
    }
    return globals;
  }

  const textCache = new Map();
  const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
  // Binary string (bytes) -> readable text (UTF-8 decoded)
  function text(bin) {
    if (typeof bin !== 'string') return bin == null ? '' : String(bin);
    if (!/[\x80-\xff]/.test(bin)) return bin;
    let t = textCache.get(bin);
    if (t === undefined) {
      const arr = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
      t = decoder ? decoder.decode(arr) : bin;
      textCache.set(bin, t);
    }
    return t;
  }

  // Lua array-like table ({"1": x, "2": y}) -> JS array
  function toArray(t) {
    if (Array.isArray(t)) return t;
    if (!t || typeof t !== 'object') return [];
    const out = [];
    for (let k = 1; t[String(k)] !== undefined; k++) out.push(t[String(k)]);
    return out;
  }

  WAS.parseSavedVariables = parseSavedVariables;
  WAS.text = text;
  WAS.toArray = toArray;
})(globalThis.WAS = globalThis.WAS || {});
