// Värdens logik: parning, signalering och WebRTC-strömmen.
(async () => {
  const $ = (id) => document.getElementById(id);
  const C = globalThis.RMCrypto;
  let cfg = await host.getConfig();
  const SERVER = cfg.server;
  const ICE = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hostInbox = () => 'h:' + cfg.hostId;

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

  function setStatus(ok, err) {
    $('status').className = 'pill ' + (ok ? 'on' : 'off');
    $('statusTxt').textContent = ok ? 'Redo för anslutning' : 'Ingen kontakt med servern';
    $('statusSub').textContent = ok ? (sess ? '' : 'Ingen ansluten just nu') : (err || '');
  }

  // ---- Parningskod (byts var 5:e minut och efter varje parning) ----
  let pair = null;
  async function newCode() {
    $('code').textContent = '…';
    const code = C.newPairCode();
    const k = await C.pairKeys(code);
    pair = { code, k, expires: Date.now() + 5 * 60e3 };
    $('code').textContent = code;
  }
  setInterval(() => {
    if (!pair) return;
    const left = pair.expires - Date.now();
    if (left <= 0) { newCode(); return; }
    const s = Math.floor(left / 1000);
    $('codeExp').textContent = `Gäller i ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} · används en gång`;
  }, 1000);
  $('newCode').addEventListener('click', newCode);

  // ---- Parade webbläsare ----
  const keyCache = new Map();
  async function devKey(d) {
    if (!keyCache.has(d.id)) keyCache.set(d.id, await C.deviceKeys(d.secret));
    return keyCache.get(d.id);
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
        if (sess && sess.d.id === d.id) endSession();
        cfg = await host.getConfig();
        renderDevices();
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

  async function startSession(d, k, m) {
    endSession();
    const stream = await capture();
    const v = stream.getVideoTracks()[0];
    const a = stream.getAudioTracks()[0];
    v.contentHint = 'motion';
    const pc = new RTCPeerConnection({ iceServers: ICE, bundlePolicy: 'max-bundle' });
    sess = { pc, stream, d, started: Date.now(), state: 'connecting' };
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
  }
  $('kick').addEventListener('click', endSession);

  function renderSession() {
    const live = !!sess;
    $('session').classList.toggle('live', live);
    $('kick').hidden = !live;
    if (!live) {
      $('sessTitle').textContent = 'Ingen ansluten';
      $('sessSub').textContent = 'Öppna remotemaster.vercel.app och tryck Anslut.';
      return;
    }
    const secs = Math.floor((Date.now() - sess.started) / 1000);
    $('sessTitle').textContent = (sess.state === 'connected' ? 'Ansluten: ' : 'Ansluter: ') + sess.d.name;
    $('sessSub').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} · krypterad`;
  }
  setInterval(() => { if (sess) renderSession(); }, 1000);

  // ---- Meddelanden ----
  async function handle(hit) {
    if (pair && hit.key === pair.k.pairInbox) {
      const p = pair;
      const m = await C.open(p.k, hit.msg, p.k.pairInbox);
      if (m.t !== 'pair') return;
      await host.addDevice({ id: m.deviceId, secret: m.secret, name: m.name });
      cfg = await host.getConfig();
      renderDevices();
      await spost(p.k.replyInbox, await C.seal(p.k, { t: 'paired', hostId: cfg.hostId, hostName: cfg.hostName }, p.k.replyInbox));
      newCode();
      return;
    }
    if (hit.key === hostInbox()) {
      let env;
      try { env = JSON.parse(hit.msg); } catch { return; }
      const d = cfg.devices.find((x) => x.id === env.d);
      if (!d) return;
      const k = await devKey(d);
      const m = await C.open(k, env.c, hostInbox());
      if (m.t !== 'offer' || !/^[0-9a-f]{32}$/.test(m.sid) || seen.has(m.sid)) return;
      seen.add(m.sid);
      await startSession(d, k, m);
    }
  }

  async function loop() {
    let first = true;
    for (;;) {
      try {
        const keys = [hostInbox()];
        if (pair) keys.push(pair.k.pairInbox);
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
    await host.setConfig({ hostName: e.target.value.trim() });
    cfg = await host.getConfig();
    e.target.value = cfg.hostName;
  });
  const paintFps = () => $('fps').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.v === cfg.fps)));
  $('fps').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    await host.setConfig({ fps: +b.dataset.v });
    cfg = await host.getConfig();
    paintFps();
  });
  paintFps();
  $('br').value = Math.round(cfg.bitrate / 1000);
  $('brV').textContent = $('br').value + ' Mbit/s';
  $('br').addEventListener('input', (e) => { $('brV').textContent = e.target.value + ' Mbit/s'; });
  $('br').addEventListener('change', async (e) => {
    await host.setConfig({ bitrate: +e.target.value * 1000 });
    cfg = await host.getConfig();
    setBitrate(cfg.bitrate);
  });
  const paintAuto = (on) => $('auto').setAttribute('aria-checked', String(on));
  paintAuto(await host.getAutostart());
  $('auto').addEventListener('click', async () => paintAuto(await host.setAutostart($('auto').getAttribute('aria-checked') !== 'true')));
  $('foot').textContent = `Version ${cfg.version} · ${SERVER.replace(/^https?:\/\//, '')}`;

  renderDevices();
  renderSession();
  await newCode();
  loop();
})();
