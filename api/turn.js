// ICE-servrar för WebRTC. STUN alltid; TURN-relä (Cloudflare) om nycklarna finns i Vercel:
//   CF_TURN_KEY_ID, CF_TURN_KEY_TOKEN
// Relä behövs när båda sidor sitter bakom strikta NAT (t.ex. mobilnät/hotspot).
import { readSession } from './_session.js';

const STUN = { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] };

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  let s = null;
  try { s = readSession(req); } catch {}
  const { CF_TURN_KEY_ID: id, CF_TURN_KEY_TOKEN: tok } = process.env;
  if (!s || !id || !tok) return res.status(200).json({ iceServers: [STUN], relay: false });
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 6 * 3600 })
    });
    const j = await r.json();
    const ice = Array.isArray(j.iceServers) ? j.iceServers : [j.iceServers];
    return res.status(200).json({ iceServers: [STUN, ...ice.filter(Boolean)], relay: true });
  } catch {
    return res.status(200).json({ iceServers: [STUN], relay: false });
  }
}
