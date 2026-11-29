import { checkLogin, makeCookie } from './_session.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const { user, pass } = req.body || {};
  // Fast fördröjning gör gissning långsam och döljer tidsskillnader.
  await wait(700 + Math.random() * 300);
  let who;
  try { who = checkLogin(user, pass); } catch { return res.status(500).json({ error: 'config' }); }
  if (!who) return res.status(401).json({ error: 'fel' });
  res.setHeader('Set-Cookie', makeCookie(who));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ user: who.user, role: who.role });
}
