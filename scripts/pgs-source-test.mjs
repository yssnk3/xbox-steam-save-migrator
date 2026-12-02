/**
 * PGS 存档源回归：枚举、current 快照解析、文件清单、SHA-256 完整备份、ContainersRoot 提取。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sxsm-pgs-'));
process.env.SystemDrive = tmp;

let failures = 0;
const ok = (l) => console.log(`  PASS  ${l}`);
const fail = (l, d = '') => { console.log(`  FAIL  ${l}${d ? ' — ' + d : ''}`); failures++; };

const { getPgsRoot, enumeratePgsUserRoots, resolvePgsSnapshot, listPgsSnapshotFiles, exportPgsBackup, extractPgsContainers } = await import('../server/pgsSource.js');

const root = getPgsRoot();
const userRoot = path.join(root, 'u_123_ABCDEF');
const snap100 = path.join(userRoot, '100');
fs.mkdirSync(path.join(snap100, 'ContainersRoot', 'save1'), { recursive: true });
fs.writeFileSync(path.join(snap100, 'ContainersRoot', 'save1', 'slot.dat'), Buffer.from('PGS-SAVE'));
fs.writeFileSync(path.join(snap100, 'meta.json'), '{"slot":1}');
fs.mkdirSync(path.join(userRoot, '200'), { recursive: true });
fs.writeFileSync(path.join(userRoot, '200', 'old.dat'), 'old');
try { fs.symlinkSync(snap100, path.join(userRoot, 'current'), 'junction'); } catch { /* 无权限时回退最大编号 */ }

console.log('\n========== PGS 存档源回归 ==========');
const roots = enumeratePgsUserRoots();
roots.length === 1 ? ok('枚举到 1 个 PGS 用户目录') : fail('枚举数量', String(roots.length));
roots[0]?.gameId === 'ABCDEF' ? ok('GAMEID 解析') : fail('GAMEID', String(roots[0]?.gameId));
roots[0]?.current === '100' ? ok('current 快照解析为 100') : fail('current', String(roots[0]?.current));

const resolved = resolvePgsSnapshot(userRoot);
resolved.snapshotId === '100' ? ok('resolvePgsSnapshot 命中 100') : fail('resolve', resolved.snapshotId);
const files = listPgsSnapshotFiles(resolved.snapshotRoot);
files.length === 2 ? ok('清单含 ContainersRoot 文件 + 顶层 json') : fail('清单数量', String(files.length));

const out = path.join(tmp, 'out');
const backup = await exportPgsBackup(userRoot, out);
backup.files === 2 && fs.existsSync(backup.sha256File)
  ? ok('完整备份 2 文件 + SHA256SUMS') : fail('备份', JSON.stringify(backup));
const sums = fs.readFileSync(backup.sha256File, 'utf8');
sums.includes('ContainersRoot/save1/slot.dat') ? ok('SHA256SUMS 含相对路径') : fail('SHA 清单内容');

const extracted = path.join(tmp, 'extracted');
const ex = extractPgsContainers(userRoot, extracted);
fs.readFileSync(path.join(extracted, 'save1', 'slot.dat'), 'utf8') === 'PGS-SAVE'
  ? ok('ContainersRoot 提取内容一致') : fail('提取内容');
ex.files === 1 ? ok('提取文件数 = 1') : fail('提取数量', String(ex.files));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);