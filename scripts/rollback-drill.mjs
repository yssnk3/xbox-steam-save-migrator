/**
 * 回滚演练（BASELINE → MODIFIED → ROLLBACK），并把真实输出写入 VERIFICATION.txt。
 * 另用一份未还原的副本 B 作对照，证明还原只作用于目标目录。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sxsm-rollback-drill-'));
process.env.SXSM_DATA_DIR = path.join(tmp, 'data');
const { createBackup, restoreBackupAuto } = await import('../server/backupManager.js');

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
const lines = [];
const log = (s) => { lines.push(s); console.log(s); };

const A = path.join(tmp, 'A');
const B = path.join(tmp, 'B');
for (const d of [A, B]) {
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'save1.dat'), Buffer.from('ORIGINAL-SAVE-1'));
  fs.writeFileSync(path.join(d, 'save2.dat'), Buffer.from('ORIGINAL-SAVE-2'));
}
const baseA1 = md5(path.join(A, 'save1.dat'));
const baseA2 = md5(path.join(A, 'save2.dat'));
log(`BASELINE A/save1.dat md5=${baseA1}`);
log(`BASELINE A/save2.dat md5=${baseA2}`);

const backup = await createBackup(A, 'rollback-drill', 'steam', { restoreTargetPath: A, direction: 'drill', gameName: '演练' });
log(`BACKUP ${backup.backupFileName} size=${backup.size}`);

// MODIFIED：模拟一次移植（覆盖 + 新增文件）
fs.writeFileSync(path.join(A, 'save1.dat'), Buffer.from('MODIFIED-SAVE-1'));
fs.writeFileSync(path.join(A, 'new-session.dat'), Buffer.from('EXTRA'));
fs.writeFileSync(path.join(B, 'save1.dat'), Buffer.from('MODIFIED-SAVE-1'));
const modA1 = md5(path.join(A, 'save1.dat'));
log(`MODIFIED A/save1.dat md5=${modA1} (expect != baseline)`);

const res = await restoreBackupAuto(backup.backupPath);
log(`ROLLBACK restored=${res.restored} quarantined=${res.quarantined} quarantineDir=${res.quarantineDir || '-'}`);

const afterA1 = md5(path.join(A, 'save1.dat'));
const afterA2 = md5(path.join(A, 'save2.dat'));
const quarantined = res.quarantineDir ? path.join(A, res.quarantineDir, 'new-session.dat') : null;
const bStillModified = fs.readFileSync(path.join(B, 'save1.dat'), 'utf8') === 'MODIFIED-SAVE-1';
log(`ROLLBACK A/save1.dat md5=${afterA1} (expect == baseline)`);
log(`ROLLBACK A/save2.dat md5=${afterA2} (expect == baseline)`);
check('save1 restored', afterA1 === baseA1);
check('save2 restored', afterA2 === baseA2);
check('extra file quarantined', Boolean(quarantined) && fs.existsSync(quarantined));
check('control copy B untouched', bStillModified);

function check(name, cond) { log(`${cond ? 'PASS' : 'FAIL'} ${name}`); if (!cond) process.exitCode = 1; }

const out = [
  'VERIFICATION — rollback drill',
  `date=${new Date().toISOString()}`,
  `workspace=${process.cwd()}`,
  '',
  ...lines,
  '',
  `result=${process.exitCode ? 'FAIL' : 'PASS'}`,
].join('\n');
fs.writeFileSync(path.join(process.cwd(), 'VERIFICATION.txt'), out, 'utf8');
console.log('written VERIFICATION.txt');
fs.rmSync(tmp, { recursive: true, force: true });