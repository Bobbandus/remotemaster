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
    close: kernel.func('int __stdcall CloseHandle(void *handle)')
  };
  return api;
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

module.exports = { launchGame, foregroundIsGame };
