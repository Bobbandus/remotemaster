const { app, BrowserWindow, ipcMain, desktopCapturer, safeStorage, powerSaveBlocker, screen, shell, Tray, Menu, nativeImage, net } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const input = require('./input');
const windowsApps = require('./windows-apps');

const SERVER = process.env.RM_SERVER || 'https://remotemaster.vercel.app';
const RELEASES = 'https://github.com/Bobbandus/remotemaster/releases/latest';

// Egen profil för tester så de inte blandas med den riktiga installationen.
if (process.env.RM_USERDATA) app.setPath('userData', process.env.RM_USERDATA);

// Låt aldrig Chromium strypa värden när fönstret är minimerat, dolt eller täckt.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

if (!app.requestSingleInstanceLock()) { app.quit(); return; }

// Windows 11 stryper processer vars fönster är minimerade (EcoQoS / "effektivitetsläge").
// Då levererades input först när fönstret återställdes. Stäng av det för värden.
function disablePowerThrottling(pid) {
  if (process.platform !== 'win32') return;
  try {
    const koffi = require('koffi');
    const k32 = koffi.load('kernel32.dll');
    const State = koffi.struct('PROCESS_POWER_THROTTLING_STATE', { Version: 'uint32', ControlMask: 'uint32', StateMask: 'uint32' });
    const OpenProcess = k32.func('void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)');
    const SetInfo = k32.func('int __stdcall SetProcessInformation(void *h, int cls, _In_ PROCESS_POWER_THROTTLING_STATE *info, uint32_t size)');
    const Close = k32.func('int __stdcall CloseHandle(void *h)');
    const h = OpenProcess(0x0200 /* PROCESS_SET_INFORMATION */, 0, pid);
    if (!h) return;
    // ControlMask = EXECUTION_SPEED | IGNORE_TIMER_RESOLUTION, StateMask = 0 => aldrig strypt
    SetInfo(h, 4 /* ProcessPowerThrottling */, { Version: 1, ControlMask: 0x1 | 0x4, StateMask: 0 }, 12);
    Close(h);
  } catch {}
}
disablePowerThrottling(process.pid);
app.on('web-contents-created', (_e, wc) => {
  // Även renderaren (där WebRTC och input-kanalen körs) ska slippa strypning.
  const apply = () => { try { disablePowerThrottling(wc.getOSProcessId()); } catch {} };
  wc.on('did-finish-load', apply);
  wc.on('render-process-gone', () => setTimeout(apply, 2000));
});

// Diagnoslogg (host.log): skriver om huvudtråden har stått still, så vi ser frysningar i efterhand.
function hostLog(...a) {
  try {
    const p = path.join(app.getPath('userData'), 'host.log');
    if (fs.existsSync(p) && fs.statSync(p).size > 512 * 1024) fs.renameSync(p, p + '.old');
    fs.appendFileSync(p, `${new Date().toISOString()} ${a.join(' ')}\n`);
  } catch {}
}
let lastBeat = Date.now();
setInterval(() => {
  const gap = Date.now() - lastBeat;
  if (gap > 15000) hostLog('VARNING huvudtråden stod still i', Math.round(gap / 1000), 's');
  lastBeat = Date.now();
}, 5000);

// ---- Konfiguration (hemligheter krypteras med Windows DPAPI via safeStorage) ----
const cfgPath = () => path.join(app.getPath('userData'), 'config.json');
let cfg;

function enc(s) {
  return safeStorage.isEncryptionAvailable() ? { e: safeStorage.encryptString(s).toString('base64') } : { p: s };
}
function dec(o) {
  if (!o) return null;
  if (o.e) return safeStorage.decryptString(Buffer.from(o.e, 'base64'));
  return o.p;
}
function loadCfg() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(cfgPath(), 'utf8')); } catch {}
  let account = null;
  try { if (raw.account) account = { user: raw.account.user, token: dec(raw.account.token), key: dec(raw.account.key) }; } catch {}
  cfg = {
    hostId: raw.hostId || crypto.randomBytes(16).toString('hex'),
    hostName: raw.hostName || os.hostname(),
    bitrate: raw.bitrate || 20000,
    fps: raw.fps || 60,
    // 'account' = inloggad, 'incognito' = bara parningskod, null = inte valt än
    mode: raw.mode || (raw.devices && raw.devices.length ? 'incognito' : null),
    account: account && account.token && account.key ? account : null,
    devices: (raw.devices || []).map((d) => {
      try { return { id: d.id, name: d.name, added: d.added, secret: dec(d.secret) }; } catch { return null; }
    }).filter((d) => d && d.secret)
  };
  if (cfg.mode === 'account' && !cfg.account) cfg.mode = null;
  saveCfg();
}
function saveCfg() {
  const out = {
    ...cfg,
    account: cfg.account ? { user: cfg.account.user, token: enc(cfg.account.token), key: enc(cfg.account.key) } : null,
    devices: cfg.devices.map((d) => ({ id: d.id, name: d.name, added: d.added, secret: enc(d.secret) }))
  };
  fs.mkdirSync(path.dirname(cfgPath()), { recursive: true });
  fs.writeFileSync(cfgPath(), JSON.stringify(out, null, 2));
}
const publicCfg = () => ({ ...cfg, server: SERVER, version: app.getVersion(), releases: RELEASES });

// ---- Fönster och ikon vid klockan ----
let win, tray, quitting = false;
const iconPath = path.join(__dirname, 'build', 'icon.png');

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 720, minWidth: 760, minHeight: 560,
    backgroundColor: '#0C0C0E', autoHideMenuBar: true, title: 'RemoteMaster', icon: iconPath,
    show: !process.argv.includes('--hidden'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      backgroundThrottling: false // annars tappar strömmen fart när fönstret är dolt
    }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Tappar renderaren livet (krasch, minnesbrist) laddas den om, så värden aldrig blir kvar död.
  win.webContents.on('render-process-gone', (_e, d) => {
    hostLog('Renderaren dog:', d.reason, '- laddar om');
    setTimeout(() => { if (!win.isDestroyed()) win.reload(); }, 1500);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', () => setStreaming(false));
  win.webContents.on('destroyed', () => setStreaming(false));
  // Minimeras fönstret under en session lägger vi det längst bak i stället. Ett minimerat
  // fönster "sövs" av Windows, och då fryser bilden tills någon rör musen vid datorn.
  win.on('minimize', () => {
    if (blocker == null || process.platform !== 'win32') return;
    hostLog('Fönstret minimerades under session: läggs bakom andra fönster i stället');
    try {
      const koffi = require('koffi');
      const u32 = koffi.load('user32.dll');
      const ShowWindow = u32.func('int __stdcall ShowWindow(intptr_t h, int cmd)');
      const SetWindowPos = u32.func('int __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)');
      const buf = win.getNativeWindowHandle();
      const hwnd = Number(buf.length >= 8 ? buf.readBigUInt64LE() : buf.readUInt32LE());
      ShowWindow(hwnd, 4); // SW_SHOWNOACTIVATE: återställ utan att ta fokus
      SetWindowPos(hwnd, 1 /* HWND_BOTTOM */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // NOSIZE|NOMOVE|NOACTIVATE
    } catch (e) { hostLog('Kunde inte lägga fönstret bakåt:', e.message); }
  });

  // Stäng = göm vid klockan. Värden fortsätter så du inte blir utkastad.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });

  if (process.env.RM_SHOT_DIR) {
    setInterval(async () => {
      if (win.isDestroyed()) return;
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.RM_SHOT_DIR, 'host.png'), img.toPNG());
    }, 2000);
  }
}

function show() { if (!win) return; win.show(); if (win.isMinimized()) win.restore(); win.focus(); }

function createTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }));
  tray.setToolTip('RemoteMaster');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Öppna RemoteMaster', click: show },
    { type: 'separator' },
    { label: 'Avsluta', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', show);
}

app.on('second-instance', show);

// ---- Uppdateringar ----
let updateState = { state: 'idle' };
let performUpdateCheck = async () => {};
let updateCheck = null;
let installDownloadedUpdate = null;
function sendUpdate(s) {
  updateState = s;
  if (win && !win.isDestroyed()) win.webContents.send('update', s);
}
const newer = (a, b) => {
  const pa = String(a).replace(/^v/, '').split('.').map(Number), pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
};
// Reserv: fråga GitHub direkt. Om det finns en nyare version och auto-uppdateringen
// inte fungerar visas en banner med länk.
async function manualCheck(reason) {
  const r = await net.fetch('https://api.github.com/repos/Bobbandus/remotemaster/releases/latest', { headers: { 'User-Agent': 'RemoteMaster' } });
  if (!r.ok) throw new Error('GitHub ' + r.status);
  const j = await r.json();
  if (!j.tag_name || !newer(j.tag_name, app.getVersion())) return false;
  sendUpdate({ state: 'manual', version: j.tag_name.replace(/^v/, ''), url: RELEASES, reason });
  return true;
}
let updateCheckStarted = 0;
function checkUpdate() {
  // En kontroll som hängt sig i över 2 minuter får inte blockera alla framtida kontroller.
  if (updateCheck && Date.now() - updateCheckStarted < 120000) return updateCheck;
  updateCheck = null;
  updateCheckStarted = Date.now();
  if (['ready', 'downloading', 'installing'].includes(updateState.state)) return Promise.resolve(updateState);
  sendUpdate({ state: 'checking' });
  updateCheck = performUpdateCheck().catch(() => sendUpdate({ state: 'error' })).then(() => {
    if (updateState.state === 'checking') sendUpdate({ state: 'idle' });
    updateCheck = null;
    return updateState;
  });
  return updateCheck;
}
function startUpdater() {
  const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
  if (!app.isPackaged || portable) {
    performUpdateCheck = () => manualCheck(portable ? 'portable' : 'dev');
  } else {
    try {
      const { autoUpdater } = require('electron-updater');
      autoUpdater.logger = updaterLog;
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.on('update-available', (i) => sendUpdate({ state: 'downloading', version: i.version }));
      autoUpdater.on('download-progress', (p) => {
        if (updateState.state === 'downloading') sendUpdate({ ...updateState, percent: Math.round(p.percent), total: p.total });
      });
      autoUpdater.on('update-downloaded', (i) => {
        sendUpdate({ state: 'ready', version: i.version });
        scheduleIdleInstall();
      });
      const fallback = async () => {
        try { if (await manualCheck('broken')) return; } catch {}
        sendUpdate({ state: 'error' });
      };
      autoUpdater.on('error', () => {
        // Nedladdningen kan fallera efter att själva versionskontrollen avslutats.
        if (updateState.state === 'installing') {
          quitting = false;
          sendUpdate({ state: 'ready', version: updateState.version });
        } else if (!updateCheck) fallback();
      });
      performUpdateCheck = () => autoUpdater.checkForUpdates().catch(fallback);
      installDownloadedUpdate = () => autoUpdater.quitAndInstall(true, true);
    } catch {
      performUpdateCheck = () => manualCheck('broken');
    }
  }
  checkUpdate();
  setInterval(checkUpdate, 30 * 60e3); // var 30:e minut, så nya versioner kommer fram under dagen
}

// Logg för uppdateringar (visar t.ex. hur mycket som faktiskt laddades ner med blockmap).
const updaterLogPath = () => path.join(app.getPath('userData'), 'updater.log');
function writeUpdaterLog(level, args) {
  try {
    const line = `${new Date().toISOString()} ${level} ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    const p = updaterLogPath();
    if (fs.existsSync(p) && fs.statSync(p).size > 512 * 1024) fs.renameSync(p, p + '.old');
    fs.appendFileSync(p, line);
  } catch {}
}
const updaterLog = {
  info: (...a) => writeUpdaterLog('INFO', a), warn: (...a) => writeUpdaterLog('WARN', a),
  error: (...a) => writeUpdaterLog('ERROR', a), debug: () => {}
};

// En nedladdad uppdatering installeras av sig själv när ingen är ansluten,
// så en ny version når datorn även när du sitter någon annanstans.
let idleInstallTimer = null;
function scheduleIdleInstall() {
  clearTimeout(idleInstallTimer);
  if (updateState.state !== 'ready' || !installDownloadedUpdate) return;
  idleInstallTimer = setTimeout(() => {
    if (blocker != null || updateState.state !== 'ready') return; // någon är ansluten: vänta
    updaterLog.info('Installerar', updateState.version, 'automatiskt (ingen ansluten)');
    runInstall(updateState.version);
  }, 60e3);
}
function runInstall(version) {
  sendUpdate({ state: 'installing', version });
  setTimeout(() => {
    quitting = true;
    input.releaseAll();
    try { installDownloadedUpdate(); } catch {
      quitting = false;
      sendUpdate({ state: 'ready', version });
    }
  }, 750);
}

// ---- IPC ----
ipcMain.handle('cfg:get', () => publicCfg());
ipcMain.handle('update:get', () => updateState);
ipcMain.handle('update:check', (e, remote) => {
  if (isHostRenderer(e) && (!remote || blocker != null)) return checkUpdate();
  return updateState;
});
ipcMain.handle('update:install', (e, version, remote) => {
  if (!isHostRenderer(e) || (remote && blocker == null) || !installDownloadedUpdate ||
      updateState.state !== 'ready' || version !== updateState.version) return false;
  runInstall(version);
  return true;
});
ipcMain.handle('cfg:set', (_e, patch) => {
  if (typeof patch.hostName === 'string') cfg.hostName = patch.hostName.slice(0, 40) || os.hostname();
  if (Number.isFinite(patch.bitrate)) cfg.bitrate = Math.max(2000, Math.min(150000, patch.bitrate | 0));
  if (Number.isFinite(patch.fps)) cfg.fps = [30, 60, 120, 144].includes(patch.fps) ? patch.fps : 60;
  if (patch.mode === 'incognito') { cfg.mode = 'incognito'; cfg.account = null; }
  saveCfg();
  return publicCfg();
});
ipcMain.handle('account:login', (_e, a) => {
  if (!a || typeof a.user !== 'string' || typeof a.token !== 'string' || !/^[0-9a-f]{64}$/.test(a.key || '')) return false;
  cfg.account = { user: a.user.toLowerCase(), token: a.token, key: a.key };
  cfg.mode = 'account';
  saveCfg();
  return publicCfg();
});
ipcMain.handle('account:logout', () => {
  cfg.account = null;
  cfg.mode = null;
  saveCfg();
  return publicCfg();
});
ipcMain.handle('device:add', (_e, d) => {
  if (!/^[0-9a-f]{32}$/.test(d.id) || !/^[0-9a-f]{64}$/.test(d.secret)) return false;
  cfg.devices = cfg.devices.filter((x) => x.id !== d.id);
  cfg.devices.push({ id: d.id, secret: d.secret, name: String(d.name || 'Webbläsare').slice(0, 60), added: Date.now() });
  saveCfg();
  return true;
});
ipcMain.handle('device:remove', (_e, id) => {
  cfg.devices = cfg.devices.filter((x) => x.id !== id);
  saveCfg();
  return true;
});
ipcMain.handle('autostart:get', () => app.getLoginItemSettings().openAtLogin);
ipcMain.handle('autostart:set', (_e, on) => {
  app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] });
  return !!on;
});
ipcMain.handle('screen:source', async () => {
  const d = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
  if (!src) throw new Error('Ingen skärm tillgänglig för delning.');
  return { id: src.id, width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
});
let blocker = null;
const isHostRenderer = (e) => win && !win.isDestroyed() && e.sender === win.webContents;
ipcMain.handle('game:foreground', (e) => {
  if (blocker == null || !isHostRenderer(e)) return false;
  try { return windowsApps.foregroundIsGame(); } catch { return false; }
});
ipcMain.handle('apps:hung', (e) => {
  if (blocker == null || !isHostRenderer(e)) return [];
  try { return windowsApps.hungApps(); } catch { return []; }
});
ipcMain.handle('apps:kill', (e, pid) => {
  if (blocker == null || !isHostRenderer(e)) return false;
  let ok = false;
  try { ok = windowsApps.killHung(pid); } catch {}
  hostLog('Avsluta hängt program pid', pid, ok ? 'OK' : 'NEJ');
  return ok;
});
ipcMain.handle('game:launch', async (e, id) => {
  if (blocker == null || !isHostRenderer(e)) return false;
  try { return await windowsApps.launchGame(id); } catch { return false; }
});
function setStreaming(on) {
  if (on && blocker == null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (!on) {
    input.releaseAll();
    if (blocker != null) powerSaveBlocker.stop(blocker);
    blocker = null;
    scheduleIdleInstall(); // väntande uppdatering installeras när sessionen är slut
  }
  if (tray) tray.setToolTip(on ? 'RemoteMaster · ansluten' : 'RemoteMaster');
}
ipcMain.on('input', (e, raw) => {
  if (blocker != null && isHostRenderer(e)) input.handle(raw);
});
ipcMain.on('stream:active', (e, on) => {
  if (isHostRenderer(e)) setStreaming(on);
});

app.whenReady().then(() => {
  hostLog('Start', app.getVersion());
  loadCfg();
  createWindow();
  createTray();
  startUpdater();
});
app.on('before-quit', () => { quitting = true; input.releaseAll(); });
app.on('window-all-closed', () => { /* ligger kvar vid klockan */ });
