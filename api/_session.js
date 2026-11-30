// Delad auth-logik. Filer som börjar med _ blir inte egna API-routes på Vercel.
import crypto from 'node:crypto';

const COOKIE = 'rm_s';
const MAX_AGE = 60 * 60 * 24 * 14; // 14 dagar

function accounts() {
  const list = [];
  const { ADMIN_USERNAME, ADMIN_PASSWORD, TESTER_USERNAME, TESTER_PASSWORD } = process.env;
  if (ADMIN_USERNAME && ADMIN_PASSWORD) list.push({ user: ADMIN_USERNAME, pass: ADMIN_PASSWORD, role: 'admin' });
  if (TESTER_USERNAME && TESTER_PASSWORD) list.push({ user: TESTER_USERNAME, pass: TESTER_PASSWORD, role: 'tester' });
  return list;
}

// Nyckeln härleds från lösenorden: byter du ett lösenord loggas alla ut automatiskt.
function key() {
  const { ADMIN_PASSWORD = '', TESTER_PASSWORD = '' } = process.env;
  if (!ADMIN_PASSWORD) throw new Error('ADMIN_PASSWORD saknas');
  return crypto.createHash('sha256').update('rm-session-v1\0' + ADMIN_PASSWORD + '\0' + TESTER_PASSWORD).digest();
}

const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(h(a), h(b));
const b64 = (buf) => Buffer.from(buf).toString('base64url');

export function checkLogin(user, pass) {
  let hit = null;
  // Gå igenom alla konton oavsett träff så att svarstiden inte avslöjar något.
  for (const a of accounts()) {
    const ok = same(String(user || '').toLowerCase(), a.user.toLowerCase()) & same(pass || '', a.pass);
    if (ok && !hit) hit = a;
  }
  return hit ? { user: hit.user, role: hit.role } : null;
}

function sign(who, maxAge, kind) {
  const payload = b64(JSON.stringify({ u: who.user, r: who.role, k: kind, exp: Math.floor(Date.now() / 1000) + maxAge }));
  return payload + '.' + b64(crypto.createHmac('sha256', key()).update(payload).digest());
}

export function makeCookie(who) {
  return `${COOKIE}=${sign(who, MAX_AGE, 'web')}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE}`;
}

// Token för värdappen (skickas som Authorization: Bearer). Gäller 90 dagar.
export function makeHostToken(who) {
  return sign(who, 60 * 60 * 24 * 90, 'host');
}

export const clearCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

export function readSession(req) {
  const auth = req.headers?.authorization || '';
  const raw = auth.startsWith('Bearer ') ? auth.slice(7) : req.cookies?.[COOKIE];
  if (!raw || !raw.includes('.')) return null;
  const [payload, sig] = raw.split('.');
  const want = b64(crypto.createHmac('sha256', key()).update(payload).digest());
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!s.exp || s.exp < Date.now() / 1000) return null;
    return { user: s.u, role: s.r, kind: s.k || 'web', exp: s.exp };
  } catch { return null; }
}
