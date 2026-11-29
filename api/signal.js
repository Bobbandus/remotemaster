// Brevlådor för signalering mellan webbläsare och värd.
//   p:<id>  parningsförfrågan     (webbläsare skriver, värd läser)
//   h:<id>  värdens inkorg        (webbläsare skriver, värd läser)
//   r:<id>  parningssvar          (värd skriver, webbläsare läser)
//   s:<id>  sessionssvar          (värd skriver, webbläsare läser)
// Webbläsarsidan kräver inloggning. Allt innehåll är krypterat end-to-end.
import { readSession } from './_session.js';
import { push, popWait, storeReady } from './_store.js';

const KEY = /^[hpsr]:[0-9a-f]{32}$/;
const BROWSER_WRITES = new Set(['h', 'p']);

function authed(req) {
  try { return !!readSession(req); } catch { return false; }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (!storeReady()) return res.status(503).json({ error: 'storage' });

  if (req.method === 'POST') {
    const { to, msg } = req.body || {};
    if (!KEY.test(to || '') || typeof msg !== 'string' || msg.length > 32768) return res.status(400).json({ error: 'bad' });
    if (BROWSER_WRITES.has(to[0]) && !authed(req)) return res.status(401).json({ error: 'login' });
    await push(to, msg, 120);
    return res.status(200).json({ ok: true });
  }

  if (req.method === 'GET') {
    const keys = String(req.query.keys || '').split(',').filter(Boolean);
    if (!keys.length || keys.length > 8 || !keys.every((k) => KEY.test(k))) return res.status(400).json({ error: 'bad' });
    if (keys.some((k) => !BROWSER_WRITES.has(k[0])) && !authed(req)) return res.status(401).json({ error: 'login' });
    const wait = Math.min(Math.max(Number(req.query.wait) || 0, 0), 20);
    const hit = await popWait(keys, wait);
    return res.status(200).json(hit || {});
  }

  return res.status(405).json({ error: 'method' });
}
