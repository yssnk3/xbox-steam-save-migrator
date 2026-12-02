import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { Readable } from 'stream';
import { parserStream } from 'stream-json';
import { pick } from 'stream-json/filters/pick.js';
import { streamArray } from 'stream-json/streamers/stream-array.js';
import { getDataFilePath } from './dataDir.js';

/**
 * PCGamingWiki 存档路径数据包（可选）。
 *
 * 直连 PCGW 会被 Cloudflare 403（Node 非浏览器），因此使用 GSBS 项目每周发布的
 * 公开 R2 清单：index.json（版本/ETag）+ manifest.json.gz（约 42MB，SHA256 校验）。
 * 只在用户点击「下载/更新」时联网；解析后落一份紧凑缓存（appid → 路径行），
 * 之后完全离线。原始包不落库、不再分发；出处与许可见 README 署名。
 */

const INDEX_URL = 'https://gsbs.ohhcloud.com/manifest/index.json';
const USER_AGENT = 'xbox-steam-save-migrator/1.0 (https://github.com/yssnk3/xbox-steam-save-migrator)';
const INDEX_CACHE = getDataFilePath('pcgw-index.json');
const COMPACT_CACHE = getDataFilePath('pcgw-compact.json');

let syncPromise = null;
let status = { syncing: false, error: null };

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeAtomic(file, value) {
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
  fs.renameSync(tmp, file);
}

/** 把 GSBS 的占位符归一化成我们的路径写法；无法识别的返回 null。 */
export function normalizeBundlePath(raw) {
  let s = String(raw || '').trim();
  if (!s || s.startsWith('==')) return null;
  s = s.replace(/\//g, '\\');
  // <SteamLibrary-folder>\userdata\<user-id>\<appid>\remote\... → 我们的多账号形式
  const userdata = /^<SteamLibrary-folder>\\userdata\\<user-id>\\(.+)$/i.exec(s);
  if (userdata) s = `%STEAM_USERDATA%\\${userdata[1]}`;
  s = s.replace(/<SteamLibrary-folder>/gi, '%STEAM_ROOT%')
    .replace(/<game-install-folder>/gi, '%GAME_INSTALL%')
    .replace(/\\{2,}/g, '\\')
    .replace(/\\+$/, '');
  return s || null;
}

export function getPcgwStatus() {
  const compact = readJson(COMPACT_CACHE, null);
  return {
    ...status,
    ready: Boolean(compact),
    version: compact?.version ?? null,
    generatedAt: compact?.generatedAt ?? null,
    rows: compact?.rows ?? 0,
    builtAt: compact?.builtAt ?? null,
  };
}

async function fetchIndex() {
  const cached = readJson(INDEX_CACHE, null);
  const headers = { 'User-Agent': USER_AGENT };
  if (cached?.etag) headers['If-None-Match'] = cached.etag;
  const res = await fetch(INDEX_URL, { headers, signal: AbortSignal.timeout(30000) });
  if (res.status === 304 && cached) return { index: cached, notModified: true };
  if (!res.ok) throw new Error(`PCGW 清单请求失败：HTTP ${res.status}`);
  const index = await res.json();
  writeAtomic(INDEX_CACHE, { ...index, etag: res.headers.get('etag') || cached?.etag || null, fetchedAt: new Date().toISOString() });
  return { index, notModified: false };
}

async function buildCompact(index) {
  const res = await fetch(index.full.url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(300000) });
  if (!res.ok) throw new Error(`PCGW 数据包下载失败：HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return buildCompactFromBuffer(buf, index);
}

/** 从已下载的 gzip 包构建紧凑缓存（可测试，不联网）。 */
export async function buildCompactFromBuffer(buf, index) {
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha !== index.full.sha256) throw new Error('PCGW 数据包 SHA256 校验失败，已放弃导入');

  const byAppId = {};
  let rows = 0;
  const stream = Readable.from(buf)
    .pipe(zlib.createGunzip())
    .pipe(parserStream())
    .pipe(pick.asStream({ filter: 'game_save_locations' }))
    .pipe(streamArray.asStream());
  for await (const { value } of stream) {
    if (value.platform !== 'windows') continue; // 本工具仅 Windows
    const p = normalizeBundlePath(value.path_template);
    if (!p) continue;
    const row = {
      path: p,
      config: Boolean(value.is_config),
      slot: value.save_rules?.[0]?.slot_label ?? null,
      syncAll: value.save_rules?.[0]?.sync_all ?? false,
      title: value.game_title || '',
    };
    for (const appid of value.steam_app_ids || []) {
      (byAppId[String(appid)] ||= []).push(row);
    }
    rows++;
  }
  return {
    version: index.manifest_version,
    generatedAt: index.generated_at,
    builtAt: new Date().toISOString(),
    source: 'GSBS public PCGW bundle (weekly)',
    rows,
    byAppId,
  };
}

/** 启动一次同步；并发调用共享同一个 Promise。失败只记录状态，不抛出给 UI。 */
export function syncPcgwBundle() {
  if (syncPromise) return syncPromise;
  status = { syncing: true, error: null };
  syncPromise = (async () => {
    try {
      const { index, notModified } = await fetchIndex();
      const compact = readJson(COMPACT_CACHE, null);
      if (notModified && compact) {
        status = { syncing: false, error: null };
        return getPcgwStatus();
      }
      const built = await buildCompact(index);
      writeAtomic(COMPACT_CACHE, built);
      status = { syncing: false, error: null };
      return getPcgwStatus();
    } catch (err) {
      status = { syncing: false, error: err.message };
      return getPcgwStatus();
    } finally {
      syncPromise = null;
    }
  })();
  return syncPromise;
}

/** 按 Steam AppID 或游戏名查紧凑缓存；无缓存返回 null。 */
export function lookupPcgw(appidOrName) {
  const compact = readJson(COMPACT_CACHE, null);
  if (!compact) return null;
  const key = String(appidOrName || '').trim();
  if (!key) return null;
  if (compact.byAppId[key]) return compact.byAppId[key];
  const lower = key.toLowerCase();
  const rows = [];
  for (const list of Object.values(compact.byAppId)) {
    for (const r of list) if (r.title && r.title.toLowerCase() === lower) rows.push(r);
  }
  return rows.length ? rows : null;
}

export function clearPcgwCache() {
  for (const f of [COMPACT_CACHE, INDEX_CACHE]) {
    try { fs.unlinkSync(f); } catch {}
  }
  status = { syncing: false, error: null };
  return getPcgwStatus();
}