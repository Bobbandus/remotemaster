// Webbläsarens hjälpfunktioner: parade datorer (lokalt i webbläsaren) och signalering.
(function (g) {
  const LS = 'rm.devices';
  function devices() {
    try { return JSON.parse(localStorage.getItem(LS)) || []; } catch { return []; }
  }
  function saveDevices(d) {
    try { localStorage.setItem(LS, JSON.stringify(d)); } catch { /* privat läge */ }
  }

  function fail(r) {
    if (r.status === 401) throw new Error('Du är utloggad. Logga in igen.');
    if (r.status === 503) throw new Error('Servern saknar databas för signalering ännu.');
    throw new Error('Servern svarade ' + r.status);
  }
  async function post(to, msg) {
    const r = await fetch('/api/signal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, msg }),
      signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) fail(r);
  }
  async function get(keys, wait, signal) {
    const r = await fetch('/api/signal?keys=' + keys.join(',') + '&wait=' + wait, { cache: 'no-store', signal });
    if (!r.ok) fail(r);
    const j = await r.json();
    return j.key ? j : null;
  }
  async function waitFor(keys, ms) {
    const signal = AbortSignal.timeout(ms);
    const end = Date.now() + ms;
    try {
      while (Date.now() < end) {
        const left = Math.ceil((end - Date.now()) / 1000);
        const hit = await get(keys, Math.min(20, Math.max(1, left)), signal);
        if (hit) return hit;
      }
    } catch (e) {
      if (!signal.aborted) throw e;
    }
    return null;
  }

  function browserName() {
    const ua = navigator.userAgent;
    const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Webbläsare';
    const os = /CrOS/.test(ua) ? 'ChromeOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
    return os ? `${b} på ${os}` : b;
  }

  function account() {
    try { return JSON.parse(localStorage.getItem('rm.acct')); } catch { return null; }
  }
  async function hosts() {
    const r = await fetch('/api/hosts', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!r.ok) fail(r);
    return (await r.json()).hosts || [];
  }
  async function removeHost(hostId) {
    await fetch('/api/hosts?hostId=' + encodeURIComponent(hostId), { method: 'DELETE' });
  }
  async function iceServers() {
    try { return (await (await fetch('/api/turn', { cache: 'no-store', signal: AbortSignal.timeout(8000) })).json()).iceServers; }
    catch { return [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }]; }
  }
  async function logout() {
    try { localStorage.removeItem('rm.acct'); } catch {}
    await fetch('/api/logout', { method: 'POST' });
  }

  g.RM = { devices, saveDevices, post, get, waitFor, browserName, account, hosts, removeHost, iceServers, logout };
})(globalThis);
