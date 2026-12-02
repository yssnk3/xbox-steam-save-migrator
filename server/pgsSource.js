import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * PGS（新形态）存档源 —— 只读。
 *
 * 新游戏把存档放在 `%SystemDrive%\XboxGames\GameSave\pgs\u_<XUID>_<GAMEID>\`：
 *   - `current` 是指向数字快照目录的符号链接（无权限时退化为普通目录/取最大编号）
 *   - 数字快照目录内含 `ContainersRoot\` 文件树 + 顶层 `*.json` 元数据
 * 本模块只做枚举、解析、清单与完整备份（含 SHA-256），不写回 PGS（官方事务未公开）。
 */

const USER_ROOT_RE = /^u_(\d+)_([0-9A-Fa-f]+)$/;

export function getPgsRoot() {
  const systemDrive = process.env.SystemDrive || 'C:';
  return path.join(`${systemDrive}\\`, 'XboxGames', 'GameSave', 'pgs');
}

function listNumericSnapshots(userRoot) {
  try {
    return fs.readdirSync(userRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d+$/.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => Number(a) - Number(b));
  } catch { return []; }
}

/** current 符号链接 → 快照目录；失败时回退到最大数字快照。 */
export function resolvePgsSnapshot(userRoot, snapshotId = null) {
  if (snapshotId) {
    if (!/^\d+$/.test(String(snapshotId))) throw new Error('PGS 快照编号必须为数字');
    const dir = path.join(userRoot, String(snapshotId));
    if (!fs.existsSync(dir)) throw new Error(`PGS 快照不存在：${dir}`);
    return { snapshotId: String(snapshotId), snapshotRoot: dir, viaCurrent: false };
  }
  const current = path.join(userRoot, 'current');
  try {
    if (fs.existsSync(current)) {
      const target = fs.realpathSync(current);
      const parent = path.dirname(target);
      if (parent === path.resolve(userRoot)) {
        const id = path.basename(target);
        if (/^\d+$/.test(id)) return { snapshotId: id, snapshotRoot: target, viaCurrent: true };
      }
    }
  } catch { /* 无权限/非链接：回退 */ }
  const snapshots = listNumericSnapshots(userRoot);
  if (snapshots.length === 0) throw new Error('PGS 用户目录下没有数字快照');
  const id = snapshots[snapshots.length - 1];
  return { snapshotId: id, snapshotRoot: path.join(userRoot, id), viaCurrent: false };
}

export function enumeratePgsUserRoots() {
  const root = getPgsRoot();
  if (!fs.existsSync(root)) return [];
  const out = [];
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const m = USER_ROOT_RE.exec(entry.name);
      if (!m) continue;
      const dir = path.join(root, entry.name);
      let current = null;
      let snapshots = [];
      try {
        const resolved = resolvePgsSnapshot(dir);
        current = resolved.snapshotId;
        snapshots = listNumericSnapshots(dir);
      } catch { /* 无快照：仍列出，UI 提示 */ }
      out.push({ xuid: m[1], gameId: m[2].toUpperCase(), dir, current, snapshots });
    }
  } catch { return []; }
  return out.sort((a, b) => a.gameId.localeCompare(b.gameId));
}

function walkFiles(root, base = root, out = []) {
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const abs = path.join(root, e.name);
    if (e.isDirectory()) walkFiles(abs, base, out);
    else if (e.isFile()) out.push({ rel: path.relative(base, abs), abs, size: fs.statSync(abs).size, mtime: fs.statSync(abs).mtime.toISOString() });
  }
  return out;
}

/** 快照内文件清单：ContainersRoot 全树 + 顶层 json 元数据。 */
export function listPgsSnapshotFiles(snapshotRoot) {
  const containersRoot = path.join(snapshotRoot, 'ContainersRoot');
  const files = [];
  if (fs.existsSync(containersRoot)) files.push(...walkFiles(containersRoot, snapshotRoot));
  try {
    for (const e of fs.readdirSync(snapshotRoot, { withFileTypes: true })) {
      if (e.isFile() && e.name.toLowerCase().endsWith('.json')) {
        const abs = path.join(snapshotRoot, e.name);
        files.push({ rel: e.name, abs, size: fs.statSync(abs).size, mtime: fs.statSync(abs).mtime.toISOString() });
      }
    }
  } catch {}
  return files.sort((a, b) => a.rel.localeCompare(b.rel));
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

/**
 * 完整备份一个 PGS 快照：复制到 outputDir/<userRootName>/<snapshotId>/，
 * 顶层元数据一并复制，并生成 SHA256SUMS（相对路径 + 哈希）。
 */
export function exportPgsBackup(userRoot, outputDir, snapshotId = null) {
  const resolved = resolvePgsSnapshot(userRoot, snapshotId);
  const safeRoot = path.basename(path.resolve(userRoot));
  const dest = path.join(outputDir, safeRoot, resolved.snapshotId);
  fs.mkdirSync(dest, { recursive: true });
  const files = listPgsSnapshotFiles(resolved.snapshotRoot);
  if (files.length === 0) throw new Error('PGS 快照中没有可备份的文件');
  const lines = [];
  for (const f of files) {
    const target = path.join(dest, f.rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(f.abs, target);
    lines.push(`${sha256File(target)}  ${f.rel.replace(/\\/g, '/')}`);
  }
  const sumsPath = path.join(dest, 'SHA256SUMS');
  fs.writeFileSync(sumsPath, lines.join('\n') + '\n', 'utf8');
  return { userRoot, snapshotId: resolved.snapshotId, viaCurrent: resolved.viaCurrent, outputDir: dest, files: files.length, sha256File: sumsPath };
}

/** 仅提取 ContainersRoot 文件树到指定目录（不写回 PGS）。 */
export function extractPgsContainers(userRoot, outputDir, snapshotId = null) {
  const resolved = resolvePgsSnapshot(userRoot, snapshotId);
  const containersRoot = path.join(resolved.snapshotRoot, 'ContainersRoot');
  if (!fs.existsSync(containersRoot)) throw new Error('该 PGS 快照没有 ContainersRoot');
  const files = walkFiles(containersRoot);
  for (const f of files) {
    const target = path.join(outputDir, f.rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(f.abs, target);
  }
  return { snapshotId: resolved.snapshotId, files: files.length, outputDir };
}