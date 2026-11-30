// Kontots datorer.
//   POST  (värdapp, Bearer)  { hostId, name, version }  -> registrerar/pulsslag
//   GET   (webb eller värd)                             -> lista med online-status
//   DELETE ?hostId=                                     -> ta bort
import { readSession, makeHostToken } from './_session.js';
import { hset, hgetall, hdel, storeReady } from './_store.js';

const ID = /^[0-9a-f]{32}$/;
const ONLINE_MS = 100 * 1000;

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (!storeReady()) return res.status(503).json({ error: 'storage' });
  let s = null;
  try { s = readSession(req); } catch {}
  if (!s) return res.status(401).json({ error: 'login' });
  const key = 'hosts:' + s.user.toLowerCase();

  if (req.method === 'POST') {
    const { hostId, name, version, busy } = req.body || {};
    if (!ID.test(hostId || '')) return res.status(400).json({ error: 'bad' });
    await hset(key, hostId, JSON.stringify({
      name: String(name || 'Dator').slice(0, 40), version: String(version || '').slice(0, 20), busy: !!busy, seen: Date.now()
    }));
    // Förnya värdens token i god tid, så den aldrig går ut medan du sitter någon annanstans.
    if (s.kind === 'host' && s.exp - Date.now() / 1000 < 30 * 24 * 3600) {
      return res.status(200).json({ ok: true, token: makeHostToken({ user: s.user, role: s.role }) });
    }
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'GET') {
    const all = await hgetall(key);
    const hosts = Object.entries(all).map(([hostId, v]) => {
      let o = {};
      try { o = JSON.parse(v); } catch {}
      return { hostId, name: o.name, version: o.version, busy: !!o.busy, online: Date.now() - (o.seen || 0) < ONLINE_MS, seen: o.seen };
    }).sort((a, b) => (b.seen || 0) - (a.seen || 0));
    return res.status(200).json({ hosts });
  }
  if (req.method === 'DELETE') {
    const hostId = String(req.query.hostId || '');
    if (!ID.test(hostId)) return res.status(400).json({ error: 'bad' });
    await hdel(key, hostId);
    return res.status(200).json({ ok: true });
  }
  return res.status(405).json({ error: 'method' });
}
