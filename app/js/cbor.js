// Minimal CBOR (RFC 7049/8949) decoder + encoder working on binary strings,
// matching what Auctionator's LibCBOR-1.0 produces for its price database.
(function (WAS) {
  'use strict';

  const BREAK = Symbol('break');

  function decode(s) {
    let p = 0;
    const scratch = new DataView(new ArrayBuffer(8));

    function u8() {
      if (p >= s.length) throw new Error('CBOR: unexpected end of data');
      return s.charCodeAt(p++) & 255;
    }

    function length(info) {
      if (info < 24) return info;
      if (info === 24) return u8();
      if (info === 25) return u8() * 256 + u8();
      if (info === 26) return ((u8() * 256 + u8()) * 256 + u8()) * 256 + u8();
      if (info === 27) {
        let v = 0;
        for (let k = 0; k < 8; k++) v = v * 256 + u8();
        return v;
      }
      if (info === 31) return -1;
      throw new Error('CBOR: invalid length info ' + info);
    }

    function float(bytes) {
      for (let k = 0; k < bytes; k++) scratch.setUint8(k, u8());
      if (bytes === 4) return scratch.getFloat32(0);
      if (bytes === 8) return scratch.getFloat64(0);
      const h = scratch.getUint16(0);
      const exp = (h >> 10) & 0x1f, frac = h & 0x3ff, sign = h & 0x8000 ? -1 : 1;
      if (exp === 0) return sign * Math.pow(2, -14) * (frac / 1024);
      if (exp === 31) return frac ? NaN : sign * Infinity;
      return sign * Math.pow(2, exp - 15) * (1 + frac / 1024);
    }

    function item() {
      const ib = u8();
      const major = ib >> 5, info = ib & 31;
      switch (major) {
        case 0: return length(info);
        case 1: return -1 - length(info);
        case 2: case 3: {
          const len = length(info);
          if (len < 0) {
            let out = '';
            for (;;) {
              const chunk = item();
              if (chunk === BREAK) return out;
              out += chunk;
            }
          }
          if (p + len > s.length) throw new Error('CBOR: string past end of data');
          const str = s.substr(p, len);
          p += len;
          return str;
        }
        case 4: {
          const len = length(info);
          const arr = [];
          if (len < 0) {
            for (;;) { const v = item(); if (v === BREAK) return arr; arr.push(v); }
          }
          for (let k = 0; k < len; k++) arr.push(item());
          return arr;
        }
        case 5: {
          const len = length(info);
          const obj = Object.create(null);
          if (len < 0) {
            for (;;) {
              const k = item();
              if (k === BREAK) return obj;
              obj[String(k)] = item();
            }
          }
          for (let k = 0; k < len; k++) {
            const key = item();
            obj[String(key)] = item();
          }
          return obj;
        }
        case 6: length(info); return item(); // tag: ignore, return content
        case 7:
          if (info === 20) return false;
          if (info === 21) return true;
          if (info === 22 || info === 23) return null;
          if (info === 25) return float(2);
          if (info === 26) return float(4);
          if (info === 27) return float(8);
          if (info === 31) return BREAK;
          if (info === 24) { u8(); return null; }
          return null;
      }
      throw new Error('CBOR: bad major type');
    }

    return item();
  }

  // Encoder (same choices as LibCBOR: definite lengths, text strings,
  // tables with keys 1..n become arrays, everything else maps).
  function encode(value) {
    const out = [];
    function head(major, n) {
      const m = major << 5;
      if (n < 24) out.push(String.fromCharCode(m + n));
      else if (n < 256) out.push(String.fromCharCode(m + 24, n));
      else if (n < 65536) out.push(String.fromCharCode(m + 25, n >> 8, n & 255));
      else if (n < 4294967296) out.push(String.fromCharCode(m + 26, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255));
      else {
        const hi = Math.floor(n / 4294967296), lo = n >>> 0;
        out.push(String.fromCharCode(m + 27, (hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
          (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255));
      }
    }
    function enc(v) {
      if (v === null || v === undefined) { out.push('\xf6'); return; }
      if (v === true) { out.push('\xf5'); return; }
      if (v === false) { out.push('\xf4'); return; }
      if (typeof v === 'number') {
        if (Number.isInteger(v)) { v < 0 ? head(1, -1 - v) : head(0, v); return; }
        const dv = new DataView(new ArrayBuffer(8));
        dv.setFloat64(0, v);
        let s = '\xfb';
        for (let k = 0; k < 8; k++) s += String.fromCharCode(dv.getUint8(k));
        out.push(s);
        return;
      }
      if (typeof v === 'string') { head(3, v.length); out.push(v); return; }
      if (Array.isArray(v)) { head(4, v.length); v.forEach(enc); return; }
      const keys = Object.keys(v);
      head(5, keys.length);
      for (const k of keys) { enc(k); enc(v[k]); }
    }
    enc(value);
    return out.join('');
  }

  WAS.cbor = { decode, encode };
})(globalThis.WAS = globalThis.WAS || {});
