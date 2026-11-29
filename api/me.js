import { readSession } from './_session.js';

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  let s = null;
  try { s = readSession(req); } catch { s = null; }
  if (!s) return res.status(401).json({ error: 'ej inloggad' });
  return res.status(200).json(s);
}
