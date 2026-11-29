const { app, BrowserWindow, ipcMain, desktopCapturer, safeStorage, powerSaveBlocker, screen, shell, Tray, Menu, nativeImage, net } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const input = require('./input');

const SERVER = process.env.RM_SERVER || 'https://remotemaster.vercel.app';
const RELEASES = 'https://github.com/Bobbandus/remotemaster/releases/latest';

// Egen profil för tester så de inte blandas med den riktiga installationen.
if (process.env.RM_USERDATA) app.setPath('userData', process.env.RM_USERDATA);

if (!app.requestSingleInstanceLock()) { app.quit(); return; }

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
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', () => setStreaming(false));
  win.webContents.on('destroyed', () => setStreaming(false));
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
  try {
    const r = await net.fetch('https://api.github.com/repos/Bobbandus/remotemaster/releases/latest', { headers: { 'User-Agent': 'RemoteMaster' } });
    const j = await r.json();
    if (j.tag_name && newer(j.tag_name, app.getVersion())) {
      sendUpdate({ state: 'manual', version: j.tag_name.replace(/^v/, ''), url: j.html_url || RELEASES, reason });
    }
  } catch { /* offline: försök igen senare */ }
}
function startUpdater() {
  const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
  if (!app.isPackaged || portable) {
    manualCheck(portable ? 'portable' : 'dev');
    setInterval(() => manualCheck(portable ? 'portable' : 'dev'), 6 * 3600e3);
    return;
  }
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { manualCheck('broken'); return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (i) => sendUpdate({ state: 'downloading', version: i.version }));
  autoUpdater.on('update-downloaded', (i) => sendUpdate({ state: 'ready', version: i.version }));
  autoUpdater.on('error', () => manualCheck('broken'));
  const check = () => autoUpdater.checkForUpdates().catch(() => manualCheck('broken'));
  check();
  setInterval(check, 6 * 3600e3);
  ipcMain.on('update:install', () => { quitting = true; input.releaseAll(); autoUpdater.quitAndInstall(true, true); });
}

// ---- IPC ----
ipcMain.handle('cfg:get', () => publicCfg());
ipcMain.handle('update:get', () => updateState);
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
  return { id: src.id, width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
});
let blocker = null;
function setStreaming(on) {
  if (on && blocker == null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (!on) {
    input.releaseAll();
    if (blocker != null) powerSaveBlocker.stop(blocker);
    blocker = null;
  }
  if (tray) tray.setToolTip(on ? 'RemoteMaster · ansluten' : 'RemoteMaster');
}
ipcMain.on('input', (e, raw) => {
  if (blocker != null && e.sender === win?.webContents) input.handle(raw);
});
ipcMain.on('stream:active', (e, on) => {
  if (e.sender === win?.webContents) setStreaming(on);
});

app.whenReady().then(() => {
  loadCfg();
  createWindow();
  createTray();
  startUpdater();
});
app.on('before-quit', () => { quitting = true; input.releaseAll(); });
app.on('window-all-closed', () => { /* ligger kvar vid klockan */ });
