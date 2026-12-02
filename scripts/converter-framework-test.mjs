/** 转换器框架回归：注册表可见、模板 convert 真实复制、非法注册被拒。 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { listConverters, getConverter, registerConverter } from '../server/converters/index.js';

let failures = 0;
const ok = (l) => console.log(`  PASS  ${l}`);
const fail = (l, d = '') => { console.log(`  FAIL  ${l}${d ? ' — ' + d : ''}`); failures++; };

const list = listConverters();
list.some((c) => c.id === 'passthrough') ? ok('passthrough 已注册') : fail('注册表缺少 passthrough');
const c = getConverter('passthrough');
c ? ok('getConverter 命中') : fail('getConverter 未命中');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sxsm-converter-'));
const src = path.join(tmp, 'src');
const out = path.join(tmp, 'out');
fs.mkdirSync(src, { recursive: true });
fs.writeFileSync(path.join(src, 'a.sav'), Buffer.from('A'));
const r = c.convert([{ fileName: 'a.sav', filePath: path.join(src, 'a.sav') }], out);
r.written === 1 && fs.readFileSync(path.join(out, 'a.sav'), 'utf8') === 'A'
  ? ok('convert 原样复制 1 文件') : fail('convert 结果');

let rejected = false;
try { registerConverter({ id: 'bad' }); } catch { rejected = true; }
rejected ? ok('非法转换器被拒绝') : fail('非法注册未拒绝');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);