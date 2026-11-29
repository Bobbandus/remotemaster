// Testar inloggnings-API:t mot en körande dev-server (npm run dev).
// Läser testkonton från .env.local.
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:3000';
const env = Object.fromEntries(fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
  .split(/\r?\n/).filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));

let fails = 0;
const check = (name, ok) => { console.log((ok ? 'OK   ' : 'FAIL ') + name); if (!ok) fails++; };
const login = (user, pass) => fetch(BASE + '/api/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user, pass })
});
const me = (cookie) => fetch(BASE + '/api/me', { headers: cookie ? { cookie } : {} });

check('utan cookie -> 401', (await me()).status === 401);
check('fel lösenord -> 401', (await login(env.ADMIN_USERNAME, 'admin')).status === 401);
check('okänd användare -> 401', (await login('nobody', env.ADMIN_PASSWORD)).status === 401);
check('testarens lösenord på admin -> 401', (await login(env.ADMIN_USERNAME, env.TESTER_PASSWORD)).status === 401);

const ok = await login(env.ADMIN_USERNAME, env.ADMIN_PASSWORD);
check('rätt admin -> 200', ok.status === 200);
const cookie = ok.headers.get('set-cookie').split(';')[0];
check('cookie är HttpOnly+Secure+Strict', /HttpOnly/.test(ok.headers.get('set-cookie')) && /Secure/.test(ok.headers.get('set-cookie')) && /SameSite=Strict/.test(ok.headers.get('set-cookie')));
const m = await me(cookie);
check('me med cookie -> admin', m.status === 200 && (await m.json()).role === 'admin');

const [p, s] = cookie.split('=')[1].split('.');
const forged = Buffer.from(JSON.stringify({ u: env.ADMIN_USERNAME, r: 'admin', exp: 9999999999 })).toString('base64url');
check('förfalskad cookie -> 401', (await me(`rm_s=${forged}.${s}`)).status === 401);

const t = await login(env.TESTER_USERNAME.toLowerCase(), env.TESTER_PASSWORD);
check('testare (gemener i namn) -> tester', t.status === 200 && (await t.json()).role === 'tester');

console.log(fails ? `\n${fails} fel` : '\nAlla tester gick igenom');
process.exit(fails ? 1 : 0);
