import { checkLogin, makeCookie, makeHostToken } from './_session.js';
import { getCount, bump, storeReady } from './_store.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const WINDOW = 15 * 60;       // 15 minuter
const MAX_PER_IP = 10;        // misslyckade försök per IP
const MAX_PER_USER = 30;      // per användarnamn (högre, så ingen enkelt kan låsa ute dig)

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const { user, pass, client } = req.body || {};

  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '?').split(',')[0].trim();
  const keys = ['rl:ip:' + ip, 'rl:u:' + String(user || '').toLowerCase().slice(0, 64)];
  const limited = storeReady();
  if (limited) {
    try {
      const [byIp, byUser] = await Promise.all(keys.map(getCount));
      if (byIp >= MAX_PER_IP || byUser >= MAX_PER_USER) return res.status(429).json({ error: 'spärrad' });
    } catch { /* databasen nere: fortsätt med bara fördröjningen */ }
  }

  // Fast fördröjning gör gissning långsam och döljer tidsskillnader.
  await wait(700 + Math.random() * 300);
  let who;
  try { who = checkLogin(user, pass); } catch { return res.status(500).json({ error: 'config' }); }
  if (!who) {
    if (limited) { try { await Promise.all(keys.map((k) => bump(k, WINDOW))); } catch {} }
    return res.status(401).json({ error: 'fel' });
  }
  if (client === 'host') return res.status(200).json({ user: who.user, role: who.role, token: makeHostToken(who) });
  res.setHeader('Set-Cookie', makeCookie(who));
  return res.status(200).json({ user: who.user, role: who.role });
}
