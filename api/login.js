import { checkLogin, makeCookie, makeHostToken } from './_session.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const { user, pass, client } = req.body || {};
  // Fast fördröjning gör gissning långsam och döljer tidsskillnader.
  await wait(700 + Math.random() * 300);
  let who;
  try { who = checkLogin(user, pass); } catch { return res.status(500).json({ error: 'config' }); }
  if (!who) return res.status(401).json({ error: 'fel' });
  if (client === 'host') return res.status(200).json({ user: who.user, role: who.role, token: makeHostToken(who) });
  res.setHeader('Set-Cookie', makeCookie(who));
  return res.status(200).json({ user: who.user, role: who.role });
}
