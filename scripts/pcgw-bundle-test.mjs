/**
 * PCGW 数据包回归：路径归一化、Windows 过滤、脏数据剔除、紧凑缓存构建与查询。
 * 用合成的小 gzip 包，不联网、不下载 42MB。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sxsm-pcgw-'));
process.env.SXSM_DATA_DIR = path.join(tmp, 'data');

let failures = 0;
const ok = (l) => console.log(`  PASS  ${l}`);
const fail = (l, d = '') => { console.log(`  FAIL  ${l}${d ? ' — ' + d : ''}`); failures++; };

const { normalizeBundlePath, buildCompactFromBuffer, lookupPcgw, getPcgwStatus, clearPcgwCache } = await import('../server/pcgwBundle.js');

console.log('\n========== PCGW 数据包回归 ==========');

const cases = [
  ['<SteamLibrary-folder>/userdata/<user-id>/1030300/remote/', '%STEAM_USERDATA%\\1030300\\remote'],
  ['%LOCALAPPDATA%/Packages/Foo/SystemAppData/wgs', '%LOCALAPPDATA%\\Packages\\Foo\\SystemAppData\\wgs'],
  ['<game-install-folder>/Saves', '%GAME_INSTALL%\\Saves'],
  ['==Save game data location===', null],
];
for (const [input, expected] of cases) {
  const got = normalizeBundlePath(input);
  got === expected ? ok(`normalize ${input} → ${got}`) : fail(`normalize ${input}`, `got ${got} expected ${expected}`);
}

const payload = {
  schema_version: 2,
  counts: { game_save_locations: 5 },
  game_save_locations: [
    { game_title: 'Silksong', platform: 'windows', path_template: '%USERPROFILE%/AppData/LocalLow/Team Cherry/Game/', is_config: false, steam_app_ids: ['1030300'], save_rules: [{ slot_label: '0', sync_all: true }] },
    { game_title: 'Silksong', platform: 'windows', path_template: '<SteamLibrary-folder>/userdata/<user-id>/1030300/remote/', is_config: false, steam_app_ids: ['1030300'], save_rules: [{ slot_label: '1', sync_all: true }] },
    { game_title: 'Silksong', platform: 'linux', path_template: '%APPDATA%/unity3d/Game/', is_config: false, steam_app_ids: ['1030300'], save_rules: [] },
    { game_title: 'Bad', platform: 'windows', path_template: '==Save game data location===', is_config: true, steam_app_ids: ['999'], save_rules: [] },
    { game_title: 'NoAppid', platform: 'windows', path_template: '%APPDATA%\\NoAppid\\', is_config: false, steam_app_ids: [], save_rules: [] },
  ],
};
const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload)));
const sha = crypto.createHash('sha256').update(gz).digest('hex');
const built = await buildCompactFromBuffer(gz, { manifest_version: 1, generated_at: '2026-11-30T00:00:00Z', full: { sha256: sha } });
built.rows === 3 ? ok('仅保留 Windows 有效行（3 条，含无 AppID 行）') : fail('rows', String(built.rows));
const rows = built.byAppId['1030300'] || [];
rows.length === 2 ? ok('按 AppID 聚合 2 条路径') : fail('byAppId', String(rows.length));
rows.some((r) => r.path === '%STEAM_USERDATA%\\1030300\\remote') ? ok('userdata 占位符归一化') : fail('userdata 归一化');
rows.every((r) => !r.path.startsWith('==')) ? ok('脏数据行被剔除') : fail('脏数据未剔除');
Object.keys(built.byAppId).includes('999') === false ? ok('脏行不进入索引') : fail('脏行进入索引');

// 写入紧凑缓存后 lookup 与 status 可用
fs.mkdirSync(path.dirname(path.join(process.env.SXSM_DATA_DIR, 'x')), { recursive: true });
const cacheFile = path.join(process.env.SXSM_DATA_DIR, 'pcgw-compact.json');
fs.writeFileSync(cacheFile, JSON.stringify(built), 'utf8');
const hit = lookupPcgw('1030300');
hit && hit.length === 2 ? ok('lookupPcgw 命中') : fail('lookupPcgw', String(hit?.length));
getPcgwStatus().ready === true ? ok('status.ready=true') : fail('status.ready');
clearPcgwCache();
getPcgwStatus().ready === false ? ok('clear 后 ready=false') : fail('clear 无效');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);