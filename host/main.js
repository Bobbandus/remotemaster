const { app, BrowserWindow, ipcMain, desktopCapturer, safeStorage, powerSaveBlocker, screen, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const input = require('./input');

const SERVER = process.env.RM_SERVER || 'https://remotemaster.vercel.app';

// Egen profil för tester så de inte blandas med den riktiga installationen.
if (process.env.RM_USERDATA) app.setPath('userData', process.env.RM_USERDATA);

if (!app.requestSingleInstanceLock()) app.quit();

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
  cfg = {
    hostId: raw.hostId || crypto.randomBytes(16).toString('hex'),
    hostName: raw.hostName || os.hostname(),
    bitrate: raw.bitrate || 20000,
    fps: raw.fps || 60,
    devices: (raw.devices || []).map((d) => {
      try { return { id: d.id, name: d.name, added: d.added, secret: dec(d.secret) }; } catch { return null; }
    }).filter((d) => d && d.secret)
  };
  saveCfg();
}
function saveCfg() {
  const out = { ...cfg, devices: cfg.devices.map((d) => ({ id: d.id, name: d.name, added: d.added, secret: enc(d.secret) })) };
  fs.mkdirSync(path.dirname(cfgPath()), { recursive: true });
  fs.writeFileSync(cfgPath(), JSON.stringify(out, null, 2));
}

// ---- Fönster ----
let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 720, minWidth: 760, minHeight: 560,
    backgroundColor: '#0C0C0E', autoHideMenuBar: true, title: 'RemoteMaster',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      backgroundThrottling: false // annars tappar strömmen fart när fönstret är minimerat
    }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Bara för utveckling: spara en skärmdump av fönstret med jämna mellanrum.
  if (process.env.RM_SHOT_DIR) {
    setInterval(async () => {
      if (win.isDestroyed()) return;
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.RM_SHOT_DIR, 'host.png'), img.toPNG());
    }, 2000);
  }
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

// ---- IPC ----
ipcMain.handle('cfg:get', () => ({ ...cfg, server: SERVER, version: app.getVersion() }));
ipcMain.handle('cfg:set', (_e, patch) => {
  if (typeof patch.hostName === 'string') cfg.hostName = patch.hostName.slice(0, 40) || os.hostname();
  if (Number.isFinite(patch.bitrate)) cfg.bitrate = Math.max(2000, Math.min(150000, patch.bitrate | 0));
  if (Number.isFinite(patch.fps)) cfg.fps = [30, 60, 120, 144].includes(patch.fps) ? patch.fps : 60;
  saveCfg();
  return true;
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
ipcMain.handle('autostart:set', (_e, on) => { app.setLoginItemSettings({ openAtLogin: !!on }); return !!on; });
ipcMain.handle('screen:source', async () => {
  const d = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
  return { id: src.id, width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
});
ipcMain.on('input', (_e, raw) => input.handle(raw));

let blocker = null;
ipcMain.on('stream:active', (_e, on) => {
  if (on && blocker == null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  if (!on && blocker != null) { powerSaveBlocker.stop(blocker); blocker = null; input.releaseAll(); }
});

app.whenReady().then(() => {
  loadCfg();
  createWindow();
});
app.on('window-all-closed', () => { input.releaseAll(); app.quit(); });
