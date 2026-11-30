const fs = require('node:fs');
const path = require('node:path');
const { shell } = require('electron');

const shortcuts = new Map([
  ['roblox', 'roblox://navigation/home'],
  ['steam', 'steam://open/main']
]);

async function launchGame(id) {
  if (shortcuts.has(id)) {
    await shell.openExternal(shortcuts.get(id));
    return true;
  }
  if (id !== 'prism') return false;
  const installs = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
    process.env.ProgramFiles, process.env['ProgramFiles(x86)']
  ];
  const exe = installs.filter(Boolean)
    .map((dir) => path.join(dir, 'PrismLauncher', 'prismlauncher.exe'))
    .find((file) => fs.existsSync(file));
  return !!exe && !(await shell.openPath(exe));
}

let api, lastPid, lastImage;
const imageBuffer = Buffer.alloc(32768 * 2);
const titleBuffer = Buffer.alloc(512 * 2);

function windowApi() {
  if (api) return api;
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel = koffi.load('kernel32.dll');
  api = {
    foreground: user32.func('void * __stdcall GetForegroundWindow()'),
    pid: user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *window, _Out_ uint32_t *pid)'),
    // InternalGetWindowText läser titeln direkt utan att skicka WM_GETTEXT till fönstret.
    // GetWindowTextW väntar på fönstret, och om t.ex. Minecraft hänger sig en stund fryser
    // då hela värdens huvudtråd (ingen input, inga nya sessioner).
    title: user32.func('int __stdcall InternalGetWindowText(void *window, _Out_ uint16_t *text, int size)'),
    open: kernel.func('void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
    image: kernel.func('int __stdcall QueryFullProcessImageNameW(void *process, uint32_t flags, _Out_ uint16_t *text, _Inout_ uint32_t *size)'),
    close: kernel.func('int __stdcall CloseHandle(void *handle)'),
    top: user32.func('void * __stdcall GetTopWindow(void *window)'),
    next: user32.func('void * __stdcall GetWindow(void *window, uint32_t cmd)'),
    visible: user32.func('int __stdcall IsWindowVisible(void *window)'),
    hung: user32.func('int __stdcall IsHungAppWindow(void *window)'),
    cls: user32.func('int __stdcall GetClassNameW(void *window, _Out_ uint16_t *text, int size)')
  };
  return api;
}

// Program som Windows själv markerat som "svarar inte" (samma koll som ger
// "(Svarar inte)" i titelraden). Utan callbacks: vi går igenom fönstren i Z-ordning.
// Systemprocesser som aldrig får föreslås (Windows "spökfönster" för hängda program ägs av dwm.exe).
const NEVER = new Set(['dwm.exe', 'csrss.exe', 'winlogon.exe', 'explorer.exe', 'svchost.exe', 'lsass.exe',
  'services.exe', 'smss.exe', 'wininit.exe', 'fontdrvhost.exe', 'sihost.exe', 'remotemaster.exe']);
const classBuffer = Buffer.alloc(256 * 2);

function hungApps() {
  const win = windowApi();
  const out = new Map();
  let h = win.top(null);
  for (let i = 0; h && i < 4000; i++, h = win.next(h, 2 /* GW_HWNDNEXT */)) {
    // Bara synliga huvudfönster (inte IME-, popup- eller verktygsfönster).
    if (!win.visible(h) || win.next(h, 4 /* GW_OWNER */) || !win.hung(h)) continue;
    const c = win.cls(h, classBuffer, classBuffer.length / 2);
    if (c > 0 && classBuffer.toString('utf16le', 0, c * 2) === 'Ghost') continue;
    const pid = [0];
    if (!win.pid(h, pid) || !pid[0] || pid[0] === process.pid) continue;
    const exe = path.basename(processImage(win, pid[0]));
    if (!exe || NEVER.has(exe)) continue; // kan vi inte läsa processen rör vi den inte
    const n = win.title(h, titleBuffer, titleBuffer.length / 2);
    const title = n > 0 ? titleBuffer.toString('utf16le', 0, n * 2) : '';
    const prev = out.get(pid[0]);
    if (!prev || (!prev.title && title)) out.set(pid[0], { pid: pid[0], exe, title: title.slice(0, 80) });
  }
  return [...out.values()];
}

// Avsluta ett program, men bara om det fortfarande är markerat som hängt.
function killHung(pid) {
  if (!Number.isInteger(pid) || pid === process.pid) return false;
  if (!hungApps().some((a) => a.pid === pid)) return false;
  try { process.kill(pid); return true; } catch { return false; }
}

function processImage(win, pid) {
  const handle = win.open(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!handle) return '';
  try {
    const size = [imageBuffer.length / 2];
    return win.image(handle, 0, imageBuffer, size)
      ? imageBuffer.toString('utf16le', 0, size[0] * 2).toLowerCase()
      : '';
  } finally {
    win.close(handle);
  }
}

function foregroundIsGame() {
  const win = windowApi();
  const hwnd = win.foreground();
  const pid = [0];
  if (!hwnd || !win.pid(hwnd, pid) || !pid[0]) return false;
  if (pid[0] !== lastPid) {
    lastImage = processImage(win, pid[0]);
    lastPid = pid[0];
  }
  const exe = path.basename(lastImage);
  if (exe === 'robloxplayerbeta.exe' || exe === 'minecraft.windows.exe') return true;
  if (exe === 'javaw.exe' || exe === 'java.exe') {
    const size = win.title(hwnd, titleBuffer, titleBuffer.length / 2);
    return size > 0 && /\bminecraft\b/i.test(titleBuffer.toString('utf16le', 0, size * 2));
  }
  return lastImage.includes('\\steamapps\\common\\') && !/launcher|updat|setup|crash/.test(exe);
}

module.exports = { launchGame, foregroundIsGame, hungApps, killHung };
