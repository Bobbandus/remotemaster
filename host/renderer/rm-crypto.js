// RemoteMaster end-to-end-kryptering. Samma fil används av webbläsaren och värdappen
// (host/renderer/rm-crypto.js är en kopia — ändra båda).
// Servern ser bara krypterade, autentiserade meddelanden. Den kan inte läsa eller ändra
// SDP:n, så den kan inte heller ställa sig mitt i WebRTC-anslutningen.
(function (g) {
  const subtle = g.crypto.subtle;
  const te = new TextEncoder();
  const td = new TextDecoder();
  const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 tecken, inga I/O/0/1

  const rand = (n) => g.crypto.getRandomValues(new Uint8Array(n));
  const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
  const unhex = (s) => new Uint8Array(String(s).match(/../g).map((h) => parseInt(h, 16)));
  const b64 = (u8) => { let s = ''; for (const x of u8) s += String.fromCharCode(x); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  // 12 tecken * 5 bitar = 60 bitar slump. Visas som XXXX-XXXX-XXXX.
  function newPairCode() {
    const r = rand(12);
    let s = '';
    for (const x of r) s += ALPH[x & 31];
    return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8);
  }
  function normCode(s) {
    return String(s || '').toUpperCase().split('').filter((c) => ALPH.includes(c)).join('');
  }

  const hkdfBase = (bytes) => subtle.importKey('raw', bytes, 'HKDF', false, ['deriveBits']);
  async function hkdf(baseKey, info, len = 32) {
    const bits = await subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode(info) }, baseKey, len * 8);
    return new Uint8Array(bits);
  }
  async function keysFrom(baseKey) {
    const raw = await hkdf(baseKey, 'rm-enc-v1');
    return { key: await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']) };
  }

  // Parningskod -> nyckel + inkorgar. PBKDF2 gör det dyrt att gissa koden offline.
  async function pairKeys(code) {
    const norm = normCode(code);
    if (norm.length !== 12) throw new Error('Koden ska vara 12 tecken');
    const pb = await subtle.importKey('raw', te.encode(norm), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('remotemaster-pair-v1'), iterations: 250000 }, pb, 256));
    const base = await hkdfBase(bits);
    const k = await keysFrom(base);
    k.pairInbox = 'p:' + hex(await hkdf(base, 'rm-pair-inbox')).slice(0, 32);
    k.replyInbox = 'r:' + hex(await hkdf(base, 'rm-pair-reply')).slice(0, 32);
    return k;
  }

  // Långlivad hemlighet (32 byte hex) som delas vid parning.
  async function deviceKeys(secretHex) {
    return keysFrom(await hkdfBase(unhex(secretHex)));
  }

  // aad = inkorgen meddelandet skickas till, så det inte kan flyttas till en annan inkorg.
  async function seal(k, obj, aad) {
    const iv = rand(12);
    const pt = te.encode(JSON.stringify(Object.assign({}, obj, { ts: Date.now() })));
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, k.key, pt));
    const out = new Uint8Array(12 + ct.length);
    out.set(iv);
    out.set(ct, 12);
    return b64(out);
  }
  async function open(k, s, aad, maxAgeMs = 120000) {
    const u = unb64(s);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12), additionalData: te.encode(aad) }, k.key, u.slice(12));
    const o = JSON.parse(td.decode(pt));
    if (!o.ts || Math.abs(Date.now() - o.ts) > maxAgeMs) throw new Error('För gammalt meddelande');
    return o;
  }

  // Kontonyckel: härleds från lösenordet i webbläsaren/värden. Servern får aldrig nyckeln,
  // så bara den som kan lösenordet kan läsa eller skapa anslutningar till kontots datorer.
  async function accountKeyHex(user, pass) {
    const pb = await subtle.importKey('raw', te.encode(String(pass)), 'PBKDF2', false, ['deriveBits']);
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('rm-acct-v1:' + String(user).toLowerCase()), iterations: 250000 }, pb, 256);
    return hex(bits);
  }

  g.RMCrypto = { newPairCode, normCode, pairKeys, deviceKeys, accountKeyHex, seal, open, hex, randHex: (n) => hex(rand(n)) };
})(globalThis);
