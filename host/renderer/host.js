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
  let sess = null, sessionAttempt = 0;

  // ---- Uppdateringsbanner ----
  let update = { state: 'idle' };
  function paintUpdate(s) {
    update = s;
    $('bManual').hidden = s.state !== 'manual';
    $('bReady').hidden = s.state !== 'ready';
    if (s.state === 'manual') {
      $('bManualTxt').textContent = s.reason === 'broken'
        ? `Version ${s.version} finns. Automatisk uppdatering fungerar inte – uppdatera nu via länken.`
        : `Version ${s.version} finns – uppdatera nu via länken.`;
      $('bManualLink').href = s.url || cfg.releases;
    }
    if (s.state === 'ready') $('bReadyTxt').textContent = `Version ${s.version} är nedladdad.`;
    $('settingsInstallBtn').hidden = s.state !== 'ready';
    $('settingsManualLink').hidden = s.state !== 'manual';
    $('settingsManualLink').href = cfg.releases;
    $('checkUpdateBtn').disabled = ['checking', 'downloading', 'ready', 'installing'].includes(s.state);
    $('settingsUpdate').textContent = {
      checking: 'Söker efter uppdateringar…',
      downloading: `Laddar ner version ${s.version}…` + (Number.isFinite(s.percent) ? ` ${s.percent} %` : '') +
        (Number.isFinite(s.total) ? ` av ${(s.total / 1048576).toFixed(1)} MB` : ''),
      installing: 'Installerar och startar om…',
      ready: `Version ${s.version} installeras automatiskt när ingen är ansluten.`,
      manual: `Version ${s.version} finns att ladda ner.`,
      error: 'Kunde inte söka efter uppdateringar. Försök igen.'
    }[s.state] ?? `Installerad version ${cfg.version}.`;
    sendUpdateStatus();
  }
  function sendControl(channel, message) {
    if (channel?.readyState !== 'open') return;
    try { channel.send(JSON.stringify(message)); } catch {}
  }
  function sendUpdateStatus() {
    if (sess?.pc.connectionState === 'connected') {
      sendControl(sess.control, ['update', update.state, update.version]);
    }
  }
  host.onUpdate(paintUpdate);
  paintUpdate(await host.getUpdate());
  $('checkUpdateBtn').addEventListener('click', async () => {
    const result = await host.checkUpdate();
    if (result.state === 'idle') $('settingsUpdate').textContent = 'Du har den senaste versionen.';
  });
  async function installUpdate() {
    if (sess && !confirm('Någon är ansluten. Starta om ändå?')) return;
    if (await host.installUpdate(update.version)) $('settings').close();
  }
  $('bReadyBtn').addEventListener('click', installUpdate);
  $('settingsInstallBtn').addEventListener('click', installUpdate);

  // ---- Server ----
  async function sget(keys, wait) {
    const r = await fetch(`${SERVER}/api/signal?keys=${keys.join(',')}&wait=${wait}`, {
      cache: 'no-store', signal: AbortSignal.timeout((wait + 10) * 1000)
    });
    if (r.status === 503) throw new Error('Servern saknar databas för signalering');
    if (!r.ok) throw new Error('Servern svarade ' + r.status);
    const j = await r.json();
    return j.key ? j : null;
  }
  async function spost(to, msg) {
    const r = await fetch(`${SERVER}/api/signal`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, msg }),
      signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) throw new Error('Servern svarade ' + r.status);
  }
  async function iceServers() {
    if (cfg.mode !== 'account') return STUN;
    try {
      const r = await fetch(`${SERVER}/api/turn`, { headers: authHeaders(), cache: 'no-store', signal: AbortSignal.timeout(8000) });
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
      if (r.status === 429) throw new Error('För många försök. Vänta 15 minuter.');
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
  $('toLogin').addEventListener('click', async () => { endSession(); cfg = await host.logout(); pair = null; showView(); });
  $('logout').addEventListener('click', async () => {
    const headers = authHeaders();
    const id = cfg.hostId;
    stopHeartbeat();
    cfg = await host.logout();
    endSession();
    showView();
    try { await fetch(`${SERVER}/api/hosts?hostId=${id}`, { method: 'DELETE', headers }); } catch {}
  });

  // ---- Kontot: pulsslag så webben vet att datorn är online ----
  let hbTimer, hbRequest;
  function stopHeartbeat() {
    clearTimeout(hbTimer);
    hbRequest?.abort();
    hbRequest = null;
  }
  async function heartbeat() {
    stopHeartbeat();
    if (cfg.mode !== 'account') return;
    const req = hbRequest = new AbortController();
    const token = cfg.account.token;
    try {
      const r = await fetch(`${SERVER}/api/hosts`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ hostId: cfg.hostId, name: cfg.hostName, version: cfg.version, busy: !!sess }),
        signal: AbortSignal.any([req.signal, AbortSignal.timeout(10000)])
      });
      if (hbRequest !== req || cfg.account?.token !== token) return;
      if (r.status === 401) {
        cfg = await host.logout();
        endSession();
        $('lErr').textContent = 'Inloggningen har gått ut. Logga in igen.';
        showView();
        return;
      }
      // Servern skickar en ny token när den gamla närmar sig utgång.
      const j = await r.json().catch(() => ({}));
      if (typeof j.token === 'string' && cfg.account) {
        const next = await host.login({ user: cfg.account.user, token: j.token, key: cfg.account.key });
        if (next) cfg = next;
      }
    } catch {}
    if (hbRequest !== req || cfg.account?.token !== token) return;
    hbRequest = null;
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

  function setBitrate() {
    if (!sess) return;
    const session = sess;
    session.bitrateUpdate = (session.bitrateUpdate ?? Promise.resolve()).then(async () => {
      if (sess !== session) return;
      const sender = session.pc.getSenders().find((x) => x.track?.kind === 'video');
      if (!sender) return;
      const p = sender.getParameters();
      if (!p.encodings?.length) return;
      const kbps = session.requestedBitrate;
      p.encodings[0].maxBitrate = Math.max(1000, Math.min(cfg.bitrate, kbps)) * 1000;
      p.encodings[0].maxFramerate = cfg.fps;
      p.degradationPreference = kbps >= 45000 ? 'maintain-resolution' : 'maintain-framerate';
      await sender.setParameters(p);
    }).catch((e) => console.warn('bitrate', e));
    return session.bitrateUpdate;
  }

  // Ett IPC-anrop som aldrig svarar får inte låsa sessionen för evigt.
  const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise((res, rej) => setTimeout(
    () => (fallback === undefined ? rej(new Error('Värden svarade inte i tid')) : res(fallback)), ms))]);

  async function capture() {
    const src = await withTimeout(host.screenSource(), 10000);
    const desktop = { chromeMediaSource: 'desktop', chromeMediaSourceId: src.id };
    const limits = { ...desktop, maxWidth: src.width, maxHeight: src.height, maxFrameRate: cfg.fps };
    const native = { mandatory: { ...limits, minWidth: src.width, minHeight: src.height } };
    const audio = { mandatory: { chromeMediaSource: 'desktop' } };
    try {
      return await navigator.mediaDevices.getUserMedia({ audio, video: native });
    } catch {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio, video: { mandatory: limits } });
      } catch {
        return navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: limits } });
      }
    }
  }

  function watchGame(session, enabled = false) {
    clearInterval(session.gameTimer);
    const revision = session.gameRevision = (session.gameRevision ?? 0) + 1;
    if (!enabled) return;
    let previous, busy = false;
    const publish = async () => {
      if (busy || sess !== session || session.pc.connectionState !== 'connected') return;
      busy = true;
      const game = await withTimeout(host.gameForeground().catch(() => false), 1500, false);
      busy = false;
      if (sess !== session || session.gameRevision !== revision || game === previous) return;
      previous = game;
      sendControl(session.control, ['ctx', game]);
    };
    publish();
    session.gameTimer = setInterval(publish, 350);
  }

  async function startSession(who, name, k, m) {
    endSession();
    const attempt = sessionAttempt;
    let stream;
    try {
      const [captured, ICE] = await Promise.all([capture(), iceServers()]);
      stream = captured;
      if (attempt !== sessionAttempt) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const v = stream.getVideoTracks()[0];
      const a = stream.getAudioTracks()[0];
      v.contentHint = 'motion';
      let motionEpoch = null, motionSeq = 0, motionX = 0, motionY = 0;
      const pc = new RTCPeerConnection({ iceServers: ICE, bundlePolicy: 'max-bundle' });
      const s = sess = { pc, stream, who, name, started: Date.now(), state: 'connecting', requestedBitrate: 20000 };
      const current = () => sess === s;
      const live = () => current() && pc.connectionState === 'connected';
      v.addEventListener('ended', () => { if (current()) endSession(); });
      s.connectTimer = setTimeout(() => { if (current()) endSession(); }, 30000);

      // Starta om skärmfångsten (t.ex. när ett helskärmsspel minimeras och bilden fryser).
      s.lastRecapture = 0;
      s.recapture = async () => {
        if (!current() || Date.now() - s.lastRecapture < 5000) return false;
        s.lastRecapture = Date.now();
        let fresh;
        try { fresh = await capture(); } catch (e) { console.warn('recapture', e); return false; }
        if (!current()) { fresh.getTracks().forEach((t) => t.stop()); return false; }
        const nv = fresh.getVideoTracks()[0], na = fresh.getAudioTracks()[0];
        nv.contentHint = 'motion';
        nv.addEventListener('ended', () => { if (current() && s.stream === fresh) endSession(); });
        for (const sender of pc.getSenders()) {
          if (sender.track?.kind === 'video') await sender.replaceTrack(nv).catch(() => {});
          else if (sender.track?.kind === 'audio' && na) await sender.replaceTrack(na).catch(() => {});
        }
        const old = s.stream;
        s.stream = fresh;
        old.getTracks().forEach((t) => t.stop());
        await setBitrate();
        return true;
      };
      // Vakthund: kodaren får alltid nya bildrutor (även när skärmen står still),
      // så står räknaren still i 3 sekunder har fångsten fryst.
      let lastFrames = -1, stalled = 0;
      s.watchdog = setInterval(async () => {
        if (!live()) { stalled = 0; return; }
        let frames = -1;
        try {
          (await pc.getStats()).forEach((r) => { if (r.type === 'outbound-rtp' && r.kind === 'video') frames = r.framesEncoded ?? -1; });
        } catch { return; }
        if (frames >= 0 && frames === lastFrames) stalled++; else stalled = 0;
        lastFrames = frames;
        if (stalled >= 3) { stalled = 0; s.recapture(); }
      }, 1000);

      // Program som svarar inte (t.ex. ett hängt FL Studio): berätta för webbläsaren så
      // man kan avsluta det på distans. Aktivitetshanteraren går inte att styra (kör som admin).
      let lastHung = '[]';
      s.hungTimer = setInterval(async () => {
        if (!live()) return;
        const list = await withTimeout(host.hungApps().catch(() => []), 1500, []);
        const json = JSON.stringify(list);
        if (json !== lastHung) { lastHung = json; sendControl(s.control, ['hung', list]); }
      }, 2000);
      heartbeat();
      renderSession();

      pc.ondatachannel = (e) => {
        const channel = e.channel;
        if (!['ctl', 'mv'].includes(channel.label)) return;
        if (channel.label === 'ctl') {
          s.control = channel;
          channel.onopen = sendUpdateStatus;
          channel.onclose = () => { if (current()) endSession(); };
        }
        channel.onmessage = (ev) => {
          if (!live()) return;
          const raw = String(ev.data);
          let packet;
          try { packet = JSON.parse(raw); } catch { return; }
          if (!Array.isArray(packet)) return;
          const [type, a, b, x, y] = packet;
          if (channel.label === 'ctl') {
            if (type === 'ctx') {
              watchGame(s, a === true);
              return;
            }
            if (type === 'launch') {
              if (!['roblox', 'prism', 'steam'].includes(a) || s.launching) return;
              s.launching = true;
              host.launchGame(a).catch(() => false).then((ok) => {
                if (live()) sendControl(channel, ['launch', a, ok]);
                s.launching = false;
              });
              return;
            }
            if (type === 'kill') {
              if (!Number.isInteger(a)) return;
              host.killApp(a).catch(() => false).then((ok) => { if (live()) sendControl(channel, ['kill', a, ok]); });
              return;
            }
            if (type === 'panic') {
              motionEpoch = null;
              host.input(raw); // släpper alla tangenter, modifierare och musknappar
              s.lastRecapture = 0;
              s.recapture().then((ok) => { if (live()) sendControl(channel, ['panic', ok]); });
              return;
            }
            if (type === 'update-check') {
              host.checkUpdate(true).then(() => { if (live()) sendUpdateStatus(); }).catch(() => {});
              return;
            }
            if (type === 'update-install') {
              host.installUpdate(a, true).catch(() => false).then((ok) => {
                if (live()) sendControl(channel, ['update-install', a, ok]);
              });
              return;
            }
            if (type === 'q') {
              if (Number.isFinite(a)) {
                s.requestedBitrate = a;
                setBitrate();
              }
              return;
            }
            if (type === 'p' && Number.isSafeInteger(a)) {
              motionEpoch = a;
              motionSeq = motionX = motionY = 0;
              return;
            }
            if (type === 'r') motionEpoch = null;
            host.input(raw);
          } else if (type === 'm2') {
            if (a !== motionEpoch || motionEpoch === null || ![b, x, y].every(Number.isSafeInteger) || b <= motionSeq) return;
            host.input(JSON.stringify(['m', x - motionX, y - motionY]));
            motionSeq = b; motionX = x; motionY = y;
          } else if (type === 'm' || type === 'a') {
            host.input(raw);
          }
        };
      };
      pc.onconnectionstatechange = () => {
        if (!current()) return;
        const state = s.state = pc.connectionState;
        clearTimeout(s.disconnectTimer);
        if (state === 'failed' || state === 'closed') { endSession(); return; }
        if (state !== 'connected') {
          motionEpoch = null;
          watchGame(s);
        }
        host.streaming(state === 'connected');
        if (state === 'connected') {
          clearTimeout(s.connectTimer);
          sendUpdateStatus();
        }
        if (state === 'disconnected') {
          s.disconnectTimer = setTimeout(() => { if (current()) endSession(); }, 8000);
        }
        renderSession();
      };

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
      await pc.setLocalDescription(await pc.createAnswer());
      await waitIce(pc, 2500);
      if (!current()) return;
      await setBitrate();
      const to = 's:' + m.sid;
      const answer = await C.seal(k, { t: 'answer', sdp: pc.localDescription.sdp, motion: 1, controls: 1, version: cfg.version }, to);
      if (current()) await spost(to, answer);
    } catch (e) {
      if (attempt !== sessionAttempt) return;
      if (sess) endSession();
      else stream?.getTracks().forEach((t) => t.stop());
      throw e;
    }
  }

  function endSession() {
    sessionAttempt++;
    if (!sess) return;
    const s = sess;
    sess = null;
    clearTimeout(s.connectTimer);
    clearTimeout(s.disconnectTimer);
    clearInterval(s.watchdog);
    clearInterval(s.hungTimer);
    watchGame(s);
    host.streaming(false);
    s.stream.getTracks().forEach((t) => t.stop());
    s.pc.close();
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
  $('settingsBtn').addEventListener('click', () => $('settings').showModal());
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
    setBitrate();
  });
  const paintAuto = (on) => $('auto').setAttribute('aria-checked', String(on));
  paintAuto(await host.getAutostart());
  $('auto').addEventListener('click', async () => paintAuto(await host.setAutostart($('auto').getAttribute('aria-checked') !== 'true')));
  $('foot').textContent = `Version ${cfg.version} · ${SERVER.replace(/^https?:\/\//, '')}`;

  showView();
  renderSession();
  loop();
})();
