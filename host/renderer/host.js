// Värdens logik: inloggning/inkognito, signalering, WebRTC-strömmen och uppdateringsbanner.
(async () => {
  const $ = (id) => document.getElementById(id);
  const C = globalThis.RMCrypto;
  let cfg = await host.getConfig();
  const SERVER = cfg.server;
  const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hostInbox = () => 'h:' + cfg.hostId;
  const authHeaders = () => (cfg.mode === 'account' && cfg.account ? { Authorization: 'Bearer ' + cfg.account.token } : {});

  // ---- Uppdateringsbanner ----
  function paintUpdate(s) {
    $('bManual').hidden = s.state !== 'manual';
    $('bReady').hidden = s.state !== 'ready';
    if (s.state === 'manual') {
      $('bManualTxt').textContent = s.reason === 'broken'
        ? `Version ${s.version} finns. Automatisk uppdatering fungerar inte – uppdatera nu via länken.`
        : `Version ${s.version} finns – uppdatera nu via länken.`;
      $('bManualLink').href = s.url || cfg.releases;
    }
    if (s.state === 'ready') $('bReadyTxt').textContent = `Version ${s.version} är nedladdad.`;
  }
  host.onUpdate(paintUpdate);
  paintUpdate(await host.getUpdate());
  $('bReadyBtn').addEventListener('click', () => {
    if (sess && !confirm('Någon är ansluten. Starta om ändå?')) return;
    host.installUpdate();
  });

  // ---- Server ----
  async function sget(keys, wait) {
    const r = await fetch(`${SERVER}/api/signal?keys=${keys.join(',')}&wait=${wait}`, { cache: 'no-store' });
    if (r.status === 503) throw new Error('Servern saknar databas för signalering');
    if (!r.ok) throw new Error('Servern svarade ' + r.status);
    const j = await r.json();
    return j.key ? j : null;
  }
  async function spost(to, msg) {
    const r = await fetch(`${SERVER}/api/signal`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, msg })
    });
    if (!r.ok) throw new Error('Servern svarade ' + r.status);
  }
  async function iceServers() {
    if (cfg.mode !== 'account') return STUN;
    try {
      const r = await fetch(`${SERVER}/api/turn`, { headers: authHeaders(), cache: 'no-store' });
      return (await r.json()).iceServers || STUN;
    } catch { return STUN; }
  }

  let online = false;
  function setStatus(ok, err) {
    online = ok;
    $('status').className = 'pill ' + (ok ? 'on' : 'off');
    $('statusTxt').textContent = ok ? 'Redo för anslutning' : 'Ingen kontakt med servern';
    $('statusSub').textContent = ok ? (sess ? '' : 'Ingen ansluten just nu') : (err || '');
  }

  // ---- Vyer ----
  function showView() {
    const loggedOut = !cfg.mode;
    $('welcome').hidden = !loggedOut;
    $('shell').hidden = loggedOut;
    if (loggedOut) { setTimeout(() => $('lUser').focus(), 50); return; }
    const acct = cfg.mode === 'account';
    $('acctBox').hidden = !acct;
    $('pairBox').hidden = acct;
    $('devBox').hidden = acct && !cfg.devices.length;
    if (acct) $('acctUser').textContent = cfg.account.user;
    if (!acct && !pair) newCode();
    if (acct) heartbeat();
    renderDevices();
  }

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const user = $('lUser').value.trim(), pass = $('lPass').value;
    $('lErr').textContent = '';
    if (!user || !pass) { $('lErr').textContent = 'Fyll i båda fälten.'; return; }
    $('lGo').disabled = true; $('lGo').textContent = 'Kontrollerar…';
    try {
      const r = await fetch(`${SERVER}/api/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user, pass, client: 'host' })
      });
      if (r.status === 401) throw new Error('Fel användarnamn eller lösenord.');
      if (!r.ok) throw new Error('Servern svarade ' + r.status);
      const j = await r.json();
      $('lGo').textContent = 'Förbereder krypteringen…';
      const key = await C.accountKeyHex(j.user, pass);
      cfg = await host.login({ user: j.user, token: j.token, key });
      $('lPass').value = '';
      pair = null;
      showView();
    } catch (err) {
      $('lErr').textContent = err.message || 'Ingen anslutning.';
    }
    $('lGo').disabled = false; $('lGo').textContent = 'Logga in';
  });
  $('goIncognito').addEventListener('click', async () => { cfg = await host.setConfig({ mode: 'incognito' }); showView(); });
  $('toLogin').addEventListener('click', async () => { cfg = await host.logout(); pair = null; showView(); });
  $('logout').addEventListener('click', async () => {
    try { await fetch(`${SERVER}/api/hosts?hostId=${cfg.hostId}`, { method: 'DELETE', headers: authHeaders() }); } catch {}
    cfg = await host.logout();
    showView();
  });

  // ---- Kontot: pulsslag så webben vet att datorn är online ----
  let hbTimer = null;
  async function heartbeat() {
    clearTimeout(hbTimer);
    if (cfg.mode !== 'account') return;
    try {
      const r = await fetch(`${SERVER}/api/hosts`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ hostId: cfg.hostId, name: cfg.hostName, version: cfg.version, busy: !!sess })
      });
      if (r.status === 401) { cfg = await host.logout(); $('lErr').textContent = 'Inloggningen har gått ut. Logga in igen.'; showView(); return; }
    } catch {}
    hbTimer = setTimeout(heartbeat, 60000);
  }

  // ---- Parningskod (inkognito) ----
  let pair = null;
  async function newCode() {
    $('code').textContent = '…';
    const code = C.newPairCode();
    const k = await C.pairKeys(code);
    pair = { code, k, expires: Date.now() + 5 * 60e3 };
    $('code').textContent = code;
  }
  setInterval(() => {
    if (!pair || cfg.mode !== 'incognito') return;
    const left = pair.expires - Date.now();
    if (left <= 0) { newCode(); return; }
    const s = Math.floor(left / 1000);
    $('codeExp').textContent = `Gäller i ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} · används en gång`;
  }, 1000);
  $('newCode').addEventListener('click', newCode);

  // ---- Parade webbläsare ----
  const keyCache = new Map();
  async function keyFor(id, secret) {
    if (!keyCache.has(id)) keyCache.set(id, await C.deviceKeys(secret));
    return keyCache.get(id);
  }
  function renderDevices() {
    const box = $('devices');
    box.replaceChildren();
    if (!cfg.devices.length) {
      const e = document.createElement('span');
      e.className = 'sub';
      e.textContent = 'Inga ännu.';
      box.append(e);
    }
    for (const d of cfg.devices) {
      const row = document.createElement('div');
      row.className = 'dev';
      const t = document.createElement('div');
      t.textContent = d.name;
      const s = document.createElement('small');
      s.textContent = 'Parad ' + new Date(d.added).toLocaleDateString('sv-SE');
      t.append(s);
      const b = document.createElement('button');
      b.className = 'ghost';
      b.type = 'button';
      b.textContent = 'Ta bort';
      b.addEventListener('click', async () => {
        await host.removeDevice(d.id);
        keyCache.delete(d.id);
        if (sess && sess.who === d.id) endSession();
        cfg = await host.getConfig();
        showView();
      });
      row.append(t, b);
      box.append(row);
    }
  }

  // ---- Session ----
  let sess = null;
  const seen = new Set();
  const waitIce = (pc, ms) => new Promise((res) => {
    if (pc.iceGatheringState === 'complete') return res();
    const t = setTimeout(res, ms);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });

  function preferH264(t) {
    try {
      const caps = RTCRtpSender.getCapabilities('video').codecs;
      t.setCodecPreferences([...caps.filter((c) => c.mimeType === 'video/H264'), ...caps.filter((c) => c.mimeType !== 'video/H264')]);
    } catch (e) { console.warn('codec', e); }
  }

  async function setBitrate(kbps) {
    if (!sess) return;
    const s = sess.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
    if (!s) return;
    const p = s.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = Math.max(1000, Math.min(cfg.bitrate, kbps)) * 1000;
    p.encodings[0].maxFramerate = cfg.fps;
    p.degradationPreference = 'maintain-framerate';
    try { await s.setParameters(p); } catch (e) { console.warn('bitrate', e); }
  }

  async function capture() {
    const src = await host.screenSource();
    const video = { mandatory: {
      chromeMediaSource: 'desktop', chromeMediaSourceId: src.id,
      maxWidth: src.width, maxHeight: src.height, maxFrameRate: cfg.fps
    } };
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'desktop' } }, video });
    } catch {
      return navigator.mediaDevices.getUserMedia({ audio: false, video });
    }
  }

  async function startSession(who, name, k, m) {
    endSession();
    const [stream, ICE] = await Promise.all([capture(), iceServers()]);
    const v = stream.getVideoTracks()[0];
    const a = stream.getAudioTracks()[0];
    v.contentHint = 'motion';
    const pc = new RTCPeerConnection({ iceServers: ICE, bundlePolicy: 'max-bundle' });
    sess = { pc, stream, who, name, started: Date.now(), state: 'connecting' };
    heartbeat();
    await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
    for (const t of pc.getTransceivers()) {
      const kind = t.receiver.track.kind;
      const track = kind === 'video' ? v : a;
      if (track) {
        await t.sender.replaceTrack(track);
        t.direction = 'sendonly';
        if (kind === 'video') preferH264(t);
      } else t.direction = 'inactive';
    }
    pc.ondatachannel = (e) => {
      e.channel.onmessage = (ev) => {
        const s = String(ev.data);
        if (s.startsWith('["q"')) { try { setBitrate(+JSON.parse(s)[1]); } catch {} return; }
        host.input(s);
      };
    };
    pc.onconnectionstatechange = () => {
      if (!sess || sess.pc !== pc) return;
      sess.state = pc.connectionState;
      if (pc.connectionState === 'connected') host.streaming(true);
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') endSession();
      if (pc.connectionState === 'disconnected') {
        setTimeout(() => { if (sess && sess.pc === pc && pc.connectionState === 'disconnected') endSession(); }, 8000);
      }
      renderSession();
    };
    // Kom vi aldrig fram (t.ex. blockerat nät) – släpp skärmen efter en stund.
    setTimeout(() => { if (sess && sess.pc === pc && pc.connectionState !== 'connected') endSession(); }, 30000);
    await pc.setLocalDescription(await pc.createAnswer());
    await waitIce(pc, 2500);
    await setBitrate(cfg.bitrate);
    const to = 's:' + m.sid;
    await spost(to, await C.seal(k, { t: 'answer', sdp: pc.localDescription.sdp }, to));
    renderSession();
  }

  function endSession() {
    if (!sess) return;
    const s = sess;
    sess = null;
    try { s.stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { s.pc.close(); } catch {}
    host.streaming(false);
    renderSession();
    heartbeat();
  }
  $('kick').addEventListener('click', endSession);

  function renderSession() {
    const live = !!sess;
    $('session').classList.toggle('live', live);
    $('kick').hidden = !live;
    if (!live) {
      $('sessTitle').textContent = 'Ingen ansluten';
      $('sessSub').textContent = cfg.mode === 'account' ? 'Gå till remotemaster.vercel.app och tryck Anslut.' : 'Para en webbläsare med koden till vänster.';
      if (online) $('statusSub').textContent = 'Ingen ansluten just nu';
      return;
    }
    const secs = Math.floor((Date.now() - sess.started) / 1000);
    $('sessTitle').textContent = (sess.state === 'connected' ? 'Ansluten: ' : 'Ansluter: ') + sess.name;
    $('sessSub').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} · krypterad end-to-end`;
    $('statusSub').textContent = '';
  }
  setInterval(() => { if (sess) renderSession(); }, 1000);

  // ---- Meddelanden ----
  async function handle(hit) {
    if (pair && cfg.mode === 'incognito' && hit.key === pair.k.pairInbox) {
      const p = pair;
      const m = await C.open(p.k, hit.msg, p.k.pairInbox);
      if (m.t !== 'pair') return;
      await host.addDevice({ id: m.deviceId, secret: m.secret, name: m.name });
      cfg = await host.getConfig();
      renderDevices();
      $('devBox').hidden = false;
      await spost(p.k.replyInbox, await C.seal(p.k, { t: 'paired', hostId: cfg.hostId, hostName: cfg.hostName }, p.k.replyInbox));
      newCode();
      return;
    }
    if (hit.key === hostInbox()) {
      let env;
      try { env = JSON.parse(hit.msg); } catch { return; }
      let k, who, name;
      if (env.d === 'acct') {
        if (cfg.mode !== 'account') return;
        k = await keyFor('acct:' + cfg.account.user, cfg.account.key);
        who = 'acct';
      } else {
        const d = cfg.devices.find((x) => x.id === env.d);
        if (!d) return;
        k = await keyFor(d.id, d.secret);
        who = d.id;
        name = d.name;
      }
      const m = await C.open(k, env.c, hostInbox()); // fel nyckel = kastar = ignoreras
      if (m.t !== 'offer' || !/^[0-9a-f]{32}$/.test(m.sid) || seen.has(m.sid)) return;
      seen.add(m.sid);
      await startSession(who, name || String(m.from || 'Webbläsare').slice(0, 60), k, m);
    }
  }

  async function loop() {
    let first = true;
    for (;;) {
      if (!cfg.mode) { await sleep(1000); continue; }
      try {
        const keys = [hostInbox()];
        if (pair && cfg.mode === 'incognito') keys.push(pair.k.pairInbox);
        const hit = await sget(keys, first ? 0 : 20);
        first = false;
        setStatus(true);
        if (hit) handle(hit).catch((e) => console.warn('handle', e));
      } catch (e) {
        setStatus(false, e.message);
        await sleep(3000);
      }
    }
  }

  // ---- Inställningar ----
  $('hostName').value = cfg.hostName;
  $('hostName').addEventListener('change', async (e) => {
    cfg = await host.setConfig({ hostName: e.target.value.trim() });
    e.target.value = cfg.hostName;
    heartbeat();
  });
  const paintFps = () => $('fps').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.v === cfg.fps)));
  $('fps').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    cfg = await host.setConfig({ fps: +b.dataset.v });
    paintFps();
  });
  paintFps();
  $('br').value = Math.round(cfg.bitrate / 1000);
  $('brV').textContent = $('br').value + ' Mbit/s';
  $('br').addEventListener('input', (e) => { $('brV').textContent = e.target.value + ' Mbit/s'; });
  $('br').addEventListener('change', async (e) => {
    cfg = await host.setConfig({ bitrate: +e.target.value * 1000 });
    setBitrate(cfg.bitrate);
  });
  const paintAuto = (on) => $('auto').setAttribute('aria-checked', String(on));
  paintAuto(await host.getAutostart());
  $('auto').addEventListener('click', async () => paintAuto(await host.setAutostart($('auto').getAttribute('aria-checked') !== 'true')));
  $('foot').textContent = `Version ${cfg.version} · ${SERVER.replace(/^https?:\/\//, '')}`;

  showView();
  renderSession();
  loop();
})();
