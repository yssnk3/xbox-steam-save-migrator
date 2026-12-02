/**
 * 写路由 preflight 全覆盖：伪造平台客户端进程，逐条写路由必须 409 且零写盘。
 * 覆盖：/api/copy-save、/api/manual/migrate、/api/migrate、/api/migrate-slots、
 *       /api/identify-and-migrate（Steam 目标）与 /api/manual/pack（Xbox 目标）。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { spawn, execFileSync } from 'child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sxsm-preflight-'));
process.env.SXSM_DATA_DIR = path.join(tmp, 'data');
process.env.SXSM_PORT = '43302';
process.env.USERPROFILE = path.join(tmp, 'home');
process.env.APPDATA = path.join(tmp, 'home', 'AppData', 'Roaming');
process.env.LOCALAPPDATA = path.join(tmp, 'home', 'AppData', 'Local');

let failures = 0;
const ok = (l) => console.log(`  PASS  ${l}`);
const fail = (l, d = '') => { console.log(`  FAIL  ${l}${d ? ' — ' + d : ''}`); failures++; };
const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { packFolderToWgs } = await import('../server/wgsEngine.js');
const { checkPlatformClient } = await import('../server/processCheck.js');

// 夹具：Steam 目录 + 合法 WGS 结构
const steamDir = path.join(tmp, 'steam');
fs.mkdirSync(steamDir, { recursive: true });
fs.writeFileSync(path.join(steamDir, 'user1.dat'), Buffer.from('STEAM-SAVE'));
const srcDir = path.join(tmp, 'src');
fs.mkdirSync(srcDir, { recursive: true });
fs.writeFileSync(path.join(srcDir, 'user1.dat'), Buffer.from('NEW-SAVE'));
const xuidWgs = path.join(process.env.LOCALAPPDATA, 'Packages', 'Test.Preflight_abc', 'SystemAppData', 'wgs', '0009_x');
fs.mkdirSync(xuidWgs, { recursive: true });
packFolderToWgs([{ fileName: 'user1.dat', filePath: path.join(srcDir, 'user1.dat') }], xuidWgs, 'Test.Preflight_abc');

await import('../server/index.js');
const API = 'http://127.0.0.1:43302';
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`${API}/api/env`)).ok) break; } catch {}
  await sleep(100);
}

const add = await (await fetch(`${API}/api/custom-games`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: '预检测试游戏', steamSaveRelPath: steamDir, xboxPackageName: 'Test.Preflight_*' }),
})).json();
if (!add.success) { console.log('注册失败', JSON.stringify(add)); process.exit(1); }
const gid = add.game.id;

const before = { steam: md5(path.join(steamDir, 'user1.dat')), wgs: md5(path.join(xuidWgs, 'containers.index')) };

function fakeProcess(name, tag) {
  const exe = path.join(tmp, name);
  fs.copyFileSync(process.execPath, exe);
  const hold = path.join(tmp, `hold-${tag}.cjs`);
  fs.writeFileSync(hold, 'setTimeout(()=>{},20000);');
  const p = spawn(exe, [hold], { stdio: 'ignore', detached: true });
  p.unref();
  return p;
}
function kill(p) {
  if (p?.pid) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(p.pid)], { stdio: 'ignore' }); } catch {} }
}
async function post(route, body) {
  const r = await fetch(`${API}${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

console.log('\n========== 写路由 preflight 全覆盖 ==========');

let steamProc = null;
try {
  steamProc = fakeProcess('steam.exe', 'steam');
  await sleep(900);
  const cases = [
    ['/api/copy-save', { sourcePath: xuidWgs, sourceSide: 'xbox', targetPath: steamDir, targetSide: 'steam' }],
    ['/api/manual/migrate', { steamPath: steamDir, xboxPath: xuidWgs, direction: 'xbox_to_steam' }],
    ['/api/migrate', { gameId: gid, direction: 'xbox_to_steam' }],
    ['/api/migrate-slots', { gameId: gid, direction: 'xbox_to_steam', mappings: [{ from: 1, to: 1 }] }],
    ['/api/identify-and-migrate', { sourcePath: xuidWgs, direction: 'xbox_to_steam', customSteamPath: steamDir, customXboxPath: xuidWgs }],
  ];
  for (const [route, body] of cases) {
    const r = await post(route, body);
    r.status === 409 && r.body.code === 'PLATFORM_RUNNING'
      ? ok(`${route} → 409 PLATFORM_RUNNING`)
      : fail(route, `${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
  }
} finally { kill(steamProc); }

// Steam-target routes must have written nothing at all.
md5(path.join(steamDir, 'user1.dat')) === before.steam
  ? ok('Steam 目标文件零改动') : fail('Steam 文件被改动');
md5(path.join(xuidWgs, 'containers.index')) === before.wgs
  ? ok('WGS 索引零改动（Steam 目标用例）') : fail('WGS 索引被改动');

let xboxProc = null;
try {
  xboxProc = fakeProcess('xboxpcapp.exe', 'xbox');
  await sleep(900);
  const r = await post('/api/manual/pack', { inputFolderPath: srcDir, targetWgsFolderPath: xuidWgs });
  // Xbox 端是"先自动关闭再写入"：要么关闭失败返回 409，要么写入成功且进程已消失。
  const gone = !checkPlatformClient('xbox').running;
  (r.status === 409 && r.body.code === 'PLATFORM_RUNNING') || (r.status === 200 && gone)
    ? ok('/api/manual/pack → 409 或自动关闭后写入，且客户端已退出')
    : fail('/api/manual/pack', `${r.status} gone=${gone} ${JSON.stringify(r.body).slice(0, 120)}`);
} finally { kill(xboxProc); }

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);