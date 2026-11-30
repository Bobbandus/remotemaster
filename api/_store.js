// Kortlivade köer för signalering. Upstash Redis i produktion, minnet vid lokal utveckling.
// Vercels integration döper variablerna efter valt prefix (KV_, STORAGE_ …), så leta upp dem.
function findEnv(suffix) {
  const pref = ['KV_' + suffix, 'UPSTASH_REDIS_' + suffix];
  for (const k of pref) if (process.env[k]) return process.env[k];
  const k = Object.keys(process.env).find((n) => n.endsWith('_' + suffix) && !n.includes('READ_ONLY'));
  return k ? process.env[k] : undefined;
}
const URL_ = findEnv('REST_API_URL') || findEnv('REST_URL');
const TOKEN = findEnv('REST_API_TOKEN') || findEnv('REST_TOKEN');
const redis = !!(URL_ && TOKEN);

// På Vercel finns flera instanser, så minnet duger inte där.
export const storeReady = () => redis || !process.env.VERCEL;

async function call(path, body) {
  const r = await fetch(URL_ + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const j = await r.json();
  if (Array.isArray(j)) { for (const x of j) if (x.error) throw new Error(x.error); return j.map((x) => x.result); }
  if (j.error) throw new Error(j.error);
  return j.result;
}

const mem = globalThis.__rmMem || (globalThis.__rmMem = { lists: new Map(), waiters: new Set() });
function takeMem(keys) {
  for (const k of keys) {
    const l = mem.lists.get(k);
    while (l && l.length) {
      const it = l.shift();
      if (it.exp > Date.now()) return { key: k, msg: it.val };
    }
  }
  return null;
}

export async function push(key, val, ttlSec) {
  if (redis) { await call('/pipeline', [['RPUSH', key, val], ['EXPIRE', key, String(ttlSec)]]); return; }
  const l = mem.lists.get(key) || [];
  l.push({ val, exp: Date.now() + ttlSec * 1000 });
  mem.lists.set(key, l);
  for (const w of [...mem.waiters]) {
    if (!w.keys.includes(key)) continue;
    const hit = takeMem(w.keys);
    if (hit) { mem.waiters.delete(w); w.resolve(hit); }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Räknare med utgångstid (används för att spärra gissning av lösenord).
export async function getCount(key) {
  if (redis) return Number(await call('', ['GET', key])) || 0;
  const c = (mem.counts || (mem.counts = new Map())).get(key);
  return c && c.exp > Date.now() ? c.n : 0;
}
export async function bump(key, ttlSec) {
  // SET … NX skapar räknaren med utgångstid första gången; INCR behåller utgångstiden.
  if (redis) { await call('/pipeline', [['SET', key, '0', 'EX', String(ttlSec), 'NX'], ['INCR', key]]); return; }
  const m = mem.counts || (mem.counts = new Map());
  const c = m.get(key);
  if (c && c.exp > Date.now()) c.n++;
  else m.set(key, { n: 1, exp: Date.now() + ttlSec * 1000 });
}

// Hashar (används för kontots datorlista).
export async function hset(key, field, val) {
  if (redis) return call('', ['HSET', key, field, val]);
  const h = mem.hashes || (mem.hashes = new Map());
  const m = h.get(key) || new Map();
  m.set(field, val);
  h.set(key, m);
}
export async function hgetall(key) {
  if (redis) {
    const arr = (await call('', ['HGETALL', key])) || [];
    const out = {};
    for (let i = 0; i < arr.length; i += 2) out[arr[i]] = arr[i + 1];
    return out;
  }
  return Object.fromEntries((mem.hashes && mem.hashes.get(key)) || []);
}
export async function hdel(key, field) {
  if (redis) return call('', ['HDEL', key, field]);
  mem.hashes && mem.hashes.get(key) && mem.hashes.get(key).delete(field);
}

export async function popWait(keys, waitSec) {
  if (redis) {
    if (waitSec > 0) {
      try {
        const r = await call('', ['BLPOP', ...keys, String(waitSec)]);
        return r ? { key: r[0], msg: r[1] } : null;
      } catch { /* blockerande kommandon stöds inte: fall tillbaka till polling nedan */ }
    }
    const end = Date.now() + waitSec * 1000;
    do {
      for (const k of keys) {
        const v = await call('', ['LPOP', k]);
        if (v) return { key: k, msg: v };
      }
      if (Date.now() < end) await sleep(1500);
    } while (Date.now() < end);
    return null;
  }
  const now = takeMem(keys);
  if (now || !waitSec) return now;
  return new Promise((resolve) => {
    const w = { keys, resolve };
    mem.waiters.add(w);
    setTimeout(() => { if (mem.waiters.delete(w)) resolve(null); }, waitSec * 1000);
  });
}
