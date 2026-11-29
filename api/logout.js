import { clearCookie } from './_session.js';

export default function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  res.setHeader('Set-Cookie', clearCookie);
  return res.status(200).json({ ok: true });
}
