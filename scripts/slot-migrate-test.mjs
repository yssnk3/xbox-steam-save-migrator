/**
 * 槽位移植回归：引擎显式映射（单槽/跨槽/dryRun/失败映射）+ 双端槽位枚举
 * + 真实 API 闭环（枚举 → 预演 → 执行 Xbox→Steam 跨槽 1→2 → 校验）。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sxsm-slot-migrate-'));
process.env.SXSM_DATA_DIR = path.join(tmp, 'data');
process.env.SXSM_PORT = '43301';
process.env.USERPROFILE = path.join(tmp, 'home');
process.env.APPDATA = path.join(tmp, 'home', 'AppData', 'Roaming');
process.env.LOCALAPPDATA = path.join(tmp, 'home', 'AppData', 'Local');

let failures = 0;
const ok = (l) => console.log(`  PASS  ${l}`);
const fail = (l, d = '') => { console.log(`  FAIL  ${l}${d ? ' — ' + d : ''}`); failures++; };
const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
const bytesOf = (n, fill) => Buffer.alloc(n, fill);

const { packFolderToWgs, updateWgsInPlace } = await import('../server/wgsEngine.js');
const { enumerateSteamSlots, enumerateXboxSlots } = await import('../server/slotModel.js');

console.log('\n========== 槽位移植回归 ==========');

// ---- 1) 引擎：显式映射只写目标槽，其余槽不动 ----
const srcDir = path.join(tmp, 'src');
fs.mkdirSync(srcDir, { recursive: true });
const A = bytesOf(64, 0x11), B = bytesOf(72, 0x22), C = bytesOf(80, 0x33), NEW = bytesOf(96, 0x44);
for (const [name, buf] of [['user1.dat', A], ['user2.dat', B], ['user3.dat', C]]) {
  fs.writeFileSync(path.join(srcDir, name), buf);
}
const wgs = path.join(tmp, 'wgs');
packFolderToWgs(fs.readdirSync(srcDir).map(f => ({ fileName: f, filePath: path.join(srcDir, f) })), wgs, 'Test.Slot_abc');
// API 夹具：真实布局要求 wgs\<XUID>\ 层（扫描器按该层解析）
const xuidWgs = path.join(process.env.LOCALAPPDATA, 'Packages', 'Test.Slot_abc', 'SystemAppData', 'wgs', '0009000000000000_x');
fs.mkdirSync(xuidWgs, { recursive: true });
packFolderToWgs(fs.readdirSync(srcDir).map(f => ({ fileName: f, filePath: path.join(srcDir, f) })), xuidWgs, 'Test.Slot_abc');

const srcNew = path.join(srcDir, 'new.dat');
fs.writeFileSync(srcNew, NEW);
const blobOf = (n) => {
  const dir = path.join(wgs, enumerateXboxSlots(wgs).find(s => s.container === `user${n}`)?.blobPath ? '.' : '.');
  return enumerateXboxSlots(wgs).find(s => s.container === `user${n}`)?.blobPath;
};
const before1 = md5(blobOf(1)), before3 = md5(blobOf(3));

const dry = updateWgsInPlace([{ fileName: 'new.dat', filePath: srcNew }], wgs, {
  dryRun: true,
  explicitMappings: [{ container: 'user3', logicalFileName: 'user3.dat', sourceFilePath: srcNew }],
});
dry.updated.length === 1 && dry.mode === 'dry-run'
  ? ok('显式映射 dryRun：报告 1 项且不落盘') : fail('dryRun 报告', JSON.stringify(dry));
md5(blobOf(3)) === before3 ? ok('dryRun 未写任何字节') : fail('dryRun 写盘了');

const real = updateWgsInPlace([{ fileName: 'new.dat', filePath: srcNew }], wgs, {
  explicitMappings: [{ container: 'user3', logicalFileName: 'user3.dat', sourceFilePath: srcNew }],
});
md5(blobOf(3)) === md5(srcNew) ? ok('跨槽写入：user1 字节落到 user3 容器') : fail('跨槽字节不一致');
md5(blobOf(1)) === before1 && md5(blobOf(2)) === md5(path.join(srcDir, 'user2.dat'))
  ? ok('未映射的槽位（user1/user2）字节未动') : fail('未映射槽位被改动');

const bad = updateWgsInPlace([{ fileName: 'new.dat', filePath: srcNew }], wgs, {
  dryRun: true,
  explicitMappings: [{ container: 'user9', logicalFileName: 'user9.dat', sourceFilePath: srcNew }],
});
bad.failedMappings.length === 1 ? ok('不存在的目标容器进入 failedMappings') : fail('failedMappings', JSON.stringify(bad.failedMappings));

// ---- 2) 枚举分类 ----
const steamDir = path.join(tmp, 'home', 'AppData', 'LocalLow', 'Team Cherry', 'Hollow Knight Silksong', '76561198');
fs.mkdirSync(steamDir, { recursive: true });
for (const [name, buf] of [['user1.dat', A], ['user2.dat', B], ['user3.dat', C], ['user4.dat', bytesOf(56, 0x55)]]) {
  fs.writeFileSync(path.join(steamDir, name), buf);
}
fs.writeFileSync(path.join(steamDir, 'user2.dat.bak1'), bytesOf(10, 0x66));
fs.writeFileSync(path.join(steamDir, 'shared.dat'), bytesOf(8, 0x77));
const ss = enumerateSteamSlots(steamDir);
ss.filter(s => s.kind === 'slot').length === 4 ? ok('Steam 端 4 个存档栏位') : fail('Steam 栏位数', JSON.stringify(ss.map(s => [s.name, s.kind])));
ss.some(s => s.name === 'user2.dat.bak1' && s.kind === 'backup') ? ok('.bak1 识别为备份槽') : fail('bak 识别');
ss.some(s => s.name === 'shared.dat' && s.kind === 'global') ? ok('shared.dat 归类为全局态') : fail('global 识别');
const xs = enumerateXboxSlots(wgs);
xs.filter(s => s.kind === 'slot').length === 3 ? ok('Xbox 端 3 个容器槽位（userN 容器名）') : fail('Xbox 槽位数', JSON.stringify(xs.map(s => [s.container, s.kind])));

// ---- 3) 真实 API 闭环 ----
await import('../server/index.js');
const API = 'http://127.0.0.1:43301';
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`${API}/api/env`)).ok) break; } catch {}
  await new Promise(r => setTimeout(r, 100));
}
const add = await (await fetch(`${API}/api/custom-games`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: '槽位测试游戏', steamSaveRelPath: steamDir, xboxPackageName: 'Test.Slot_*' }),
})).json();
add.success ? ok('测试游戏已注册') : fail('注册失败', JSON.stringify(add).slice(0, 120));
const gid = add.game.id;

const slotsRes = await (await fetch(`${API}/api/slots?gameId=${encodeURIComponent(gid)}`)).json();
slotsRes.success && slotsRes.steamSlots.length === 6 && slotsRes.xboxSlots.length === 3
  ? ok('GET /api/slots 双端枚举成功') : fail('slots 枚举', JSON.stringify(slotsRes).slice(0, 200));

const dup = await fetch(`${API}/api/migrate-slots`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ gameId: gid, direction: 'xbox_to_steam', mappings: [{ from: 1, to: 2 }, { from: 3, to: 2 }] }),
});
dup.status === 400 ? ok('重复目标槽位被拒绝') : fail('重复目标未拒绝', String(dup.status));

const steamUser2Before = md5(path.join(steamDir, 'user2.dat'));
const preview = await (await fetch(`${API}/api/migrate-slots`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ gameId: gid, direction: 'xbox_to_steam', mappings: [{ from: 1, to: 2 }], dryRun: true }),
})).json();
preview.success && preview.dryRun && preview.plan.length === 1
  ? ok('预演返回 1 项写入计划') : fail('预演', JSON.stringify(preview).slice(0, 160));
md5(path.join(steamDir, 'user2.dat')) === steamUser2Before ? ok('预演未写盘') : fail('预演写盘了');

const exec = await (await fetch(`${API}/api/migrate-slots`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ gameId: gid, direction: 'xbox_to_steam', mappings: [{ from: 1, to: 2 }] }),
})).json();
exec.success && exec.verify?.ok
  ? ok('执行 Xbox→Steam 跨槽 1→2 成功且校验通过') : fail('执行失败', JSON.stringify(exec).slice(0, 200));
md5(path.join(steamDir, 'user2.dat')) === md5(blobOf(1))
  ? ok('目标第 2 栏字节 == 源第 1 栏（跨槽成立）') : fail('跨槽字节不一致');
md5(path.join(steamDir, 'user1.dat')) === md5(path.join(srcDir, 'user1.dat'))
  ? ok('非目标栏位（第 1 栏）未被动过') : fail('非目标栏被改动');

const s2x = await (await fetch(`${API}/api/migrate-slots`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ gameId: gid, direction: 'steam_to_xbox', mappings: [{ from: 4, to: 3 }] }),
})).json();
s2x.success && s2x.verify?.ok
  ? ok('执行 Steam→Xbox 跨槽 4→3 成功') : fail('Steam→Xbox 失败', JSON.stringify(s2x).slice(0, 200));
const xuidBlobOf = (n) => enumerateXboxSlots(xuidWgs).find(s => s.container === `user${n}`)?.blobPath;
md5(xuidBlobOf(3)) === md5(path.join(steamDir, 'user4.dat'))
  ? ok('Xbox 第 3 栏字节 == Steam 第 4 栏') : fail('Xbox 端跨槽字节不一致');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
