/**
 * AI 流式诊断端到端：假 OpenAI SSE 服务 → 真实后端 /stream → 校验增量、done、usage、落盘。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sxsm-ai-stream-'));
process.env.SXSM_DATA_DIR = tmp;
process.env.SXSM_PORT = '43303';

let failures = 0;
const ok = (l) => console.log(`  PASS  ${l}`);
const fail = (l, d = '') => { console.log(`  FAIL  ${l}${d ? ' — ' + d : ''}`); failures++; };

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    const chunks = ['原因：流式', '测试。', '\n可能方案：', '检查。'];
    let i = 0;
    const timer = setInterval(() => {
      if (i < chunks.length) {
        res.write(`data: ${JSON.stringify({ model: 'fake-stream', choices: [{ delta: { content: chunks[i] } }] })}\n\n`);
        i++;
      } else {
        clearInterval(timer);
        res.write(`data: ${JSON.stringify({ model: 'fake-stream', choices: [], usage: { prompt_tokens: 7, completion_tokens: 9, total_tokens: 16 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }, 20);
  });
});
await new Promise((r) => fake.listen(8801, r));

await import('../server/index.js');
const API = 'http://127.0.0.1:43303';
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`${API}/api/env`)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 100));
}
await fetch(`${API}/api/settings`, {
  method: 'PUT', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ai: { enabled: true, baseUrl: 'http://127.0.0.1:8801/v1', model: 'fake-stream', apiKey: 'k' } }),
});

console.log('\n========== AI 流式诊断端到端 ==========');
const res = await fetch(`${API}/api/ai/explain-failure/stream`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ context: { gameName: '测试', code: 'VERIFY_FAILED' }, messages: [] }),
});
res.ok ? ok('stream 路由 200') : fail('stream 状态', String(res.status));
const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
let text = '';
let done = null;
let deltas = 0;
while (true) {
  const { done: finished, value } = await reader.read();
  if (finished) break;
  buffer += decoder.decode(value, { stream: true });
  let sep;
  while ((sep = buffer.indexOf('\n\n')) >= 0) {
    const event = buffer.slice(0, sep);
    buffer = buffer.slice(sep + 2);
    const line = event.split(/\r?\n/).find((l) => l.startsWith('data:'));
    if (!line) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    const json = JSON.parse(payload);
    if (json.delta) { text += json.delta; deltas++; }
    if (json.done) done = json;
  }
}
deltas >= 4 ? ok(`收到 ${deltas} 个增量块`) : fail('增量数量', String(deltas));
done?.done === true ? ok('收到 done 事件') : fail('done 事件');
done?.text === text && text.length > 0 ? ok('done.text 与增量一致') : fail('done.text 不一致');
done?.usage?.total_tokens === 16 ? ok('usage 透传') : fail('usage', JSON.stringify(done?.usage));
done?.sessionId ? ok('流式会话已落盘') : fail('sessionId');

fs.rmSync(tmp, { recursive: true, force: true });
fake.close();
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);