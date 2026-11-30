// Spelar upp mus och tangentbord på Windows via SendInput (user32) med koffi.
// Relativa musrörelser = samma sak som en riktig mus, vilket Minecraft (Raw Input) behöver.
const KEYMAP = require('./keymap');

const DRY = process.env.RM_DRY_INPUT === '1'; // logga i stället för att styra (för test)
let api = null;

function load() {
  if (api || DRY || process.platform !== 'win32') return api;
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
    dx: 'long', dy: 'long', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr'
  });
  const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
    wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr'
  });
  const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', { uMsg: 'uint32', wParamL: 'uint16', wParamH: 'uint16' });
  const INPUT = koffi.struct('INPUT', {
    type: 'uint32',
    u: koffi.union('INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT })
  });
  api = {
    INPUT,
    size: koffi.sizeof(INPUT),
    SendInput: user32.func('uint32 __stdcall SendInput(uint32 cInputs, _In_ INPUT *pInputs, int cbSize)'),
    SetCursorPos: user32.func('int __stdcall SetCursorPos(int X, int Y)'),
    GetSystemMetrics: user32.func('int __stdcall GetSystemMetrics(int nIndex)')
  };
  return api;
}

const MOUSE = { MOVE: 0x1, LDOWN: 0x2, LUP: 0x4, RDOWN: 0x8, RUP: 0x10, MDOWN: 0x20, MUP: 0x40, XDOWN: 0x80, XUP: 0x100, WHEEL: 0x800, HWHEEL: 0x1000 };
const KEY = { EXT: 0x1, UP: 0x2, SCAN: 0x8 };

function mouse(flags, dx = 0, dy = 0, data = 0) {
  const a = load();
  if (!a) return DRY && console.log('[input] mouse', flags, dx, dy, data);
  a.SendInput(1, { type: 0, u: { mi: { dx, dy, mouseData: data >>> 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }, a.size);
}
function keyEvent(scan, ext, up) {
  const a = load();
  if (!a) return DRY && console.log('[input] key', scan, ext, up);
  const flags = KEY.SCAN | (ext ? KEY.EXT : 0) | (up ? KEY.UP : 0);
  a.SendInput(1, { type: 1, u: { ki: { wVk: 0, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }, a.size);
}

const downKeys = new Set();
const downButtons = new Set();
const BTN = [[MOUSE.LDOWN, MOUSE.LUP, 0], [MOUSE.MDOWN, MOUSE.MUP, 0], [MOUSE.RDOWN, MOUSE.RUP, 0], [MOUSE.XDOWN, MOUSE.XUP, 1], [MOUSE.XDOWN, MOUSE.XUP, 2]];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function button(b, down) {
  const m = BTN[b];
  if (!m) return;
  if (down) downButtons.add(b); else downButtons.delete(b);
  mouse(down ? m[0] : m[1], 0, 0, m[2]);
}
function key(code, down) {
  const k = KEYMAP[code];
  if (!k) return;
  if (down) downKeys.add(code); else downKeys.delete(code);
  keyEvent(k[0], !!k[1], !down);
}
function releaseAll() {
  for (const c of [...downKeys]) key(c, false);
  for (const b of [...downButtons]) button(b, false);
}
// Panik: släpp ALLT, även modifierare och knappar vi inte vet om är nedtryckta.
// Fixar "fastnade" Shift/Ctrl/Alt/Win som annars får datorn att flippa ur.
const MODIFIERS = ['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'];
function panic() {
  releaseAll();
  for (const code of MODIFIERS) { const k = KEYMAP[code]; keyEvent(k[0], !!k[1], true); }
  for (const [, up, data] of BTN) mouse(up, 0, 0, data);
  downKeys.clear();
  downButtons.clear();
}
function absolute(nx, ny) {
  const a = load();
  if (!a) return DRY && console.log('[input] abs', nx, ny);
  const w = a.GetSystemMetrics(0), h = a.GetSystemMetrics(1); // primärskärmen i fysiska pixlar
  a.SetCursorPos(Math.round(clamp(nx, 0, 1) * (w - 1)), Math.round(clamp(ny, 0, 1) * (h - 1)));
}

// Meddelanden från webbläsaren (JSON-arrayer):
//   ['m', dx, dy]  relativ rörelse     ['a', x, y]  absolut 0..1
//   ['b', knapp, ned]                  ['w', vertikal, horisontell]
//   ['k', code, ned]                   ['r']  släpp allt
function handle(raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  if (!Array.isArray(m)) return;
  switch (m[0]) {
    case 'm': mouse(MOUSE.MOVE, clamp(m[1] | 0, -4000, 4000), clamp(m[2] | 0, -4000, 4000)); break;
    case 'a': absolute(+m[1], +m[2]); break;
    case 'b': button(m[1] | 0, !!m[2]); break;
    case 'w':
      if (m[1]) mouse(MOUSE.WHEEL, 0, 0, clamp(m[1] | 0, -1200, 1200));
      if (m[2]) mouse(MOUSE.HWHEEL, 0, 0, clamp(m[2] | 0, -1200, 1200));
      break;
    case 'k': if (typeof m[1] === 'string') key(m[1], !!m[2]); break;
    case 'r': releaseAll(); break;
    case 'panic': panic(); break;
  }
}

module.exports = { handle, releaseAll, panic };
