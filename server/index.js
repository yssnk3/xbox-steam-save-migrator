import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { execFile, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { scanInstalledGames, resolveAppxInfos, readAppxManifestInfo, getXboxPackagesDir } from './gameDetector.js';
import { extractWgsToFolder, parseContainersIndex, parseContainerFolderFiles, updateWgsInPlace, hasExistingWgsStructure, packFolderToWgs } from './wgsEngine.js';
import { listSteamCloudMirrors, predictSteamToXbox, predictXboxToSteam } from './portability.js';
import { createBackup, listBackups, restoreBackup, restoreBackupAuto, deleteBackup, pruneBackups } from './backupManager.js';
import { addCustomGame, deleteCustomGame, getCustomGames } from './customGamesStore.js';
import { analyzeInstallFolder } from './customGameAnalyzer.js';
import { enumerateSteamSlots, enumerateXboxSlots } from './slotModel.js';
import { syncPcgwBundle, getPcgwStatus, clearPcgwCache } from './pcgwBundle.js';
import { enumeratePgsUserRoots, exportPgsBackup, extractPgsContainers } from './pgsSource.js';
import { checkGameRunning, checkPlatformClient, closePlatformClient } from './processCheck.js';
import { friendlyError } from './errorMessages.js';
import { identifySavePath, resolveCounterpartPath, findGameById } from './gameIdentifier.js';
import { enrichGames, steamIconFor } from './steamMetadata.js';
import { scanXboxLibrary, launchXboxGame, checkXboxGameRunning, stopCloudSync } from './xboxLibrary.js';
import { scanGamesWithXboxLibrary } from './gameLibrary.js';
import { getPublicSettings, writeSettings, readSettings } from './settingsStore.js';
import { getSteamEnvironment } from './steamLocator.js';
import { explainFailure, testAiConnection, AiError } from './aiAssistant.js';
import { listAiHistory, getAiHistoryEntry, appendAiHistory, updateAiHistory, deleteAiHistory, clearAiHistory, exportAiSessionMarkdown } from './aiHistoryStore.js';
import { getScannedGames, addScannedGame, deleteScannedGame, clearScannedGames } from './scannedGamesStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// MD5 hex digest of a file for write-back integrity verification.
/** Atomic file copy used by the same-side Steam → Steam copy. */
function copyFileAtomic(src, dest) {
  const tmp = dest + '.tmp.' + process.pid;
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dest);
}

/** Shallow file listing (no recursion); only files, not directories. */
function listFilesShallow(dir) {
  try {
    return fs.readdirSync(dir)
      .filter(f => {
        try { return fs.statSync(path.join(dir, f)).isFile(); } catch { return false; }
      })
      .map(f => path.join(dir, f));
  } catch { return []; }
}

function fileMd5(filePath) {
  return crypto.createHash('md5').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * Turn "what actually landed where" into a single ok verdict + audit report.
 * File side (xbox→steam): every landed file exists, is non-empty, and its
 * on-disk MD5 matches the source blob (or the source hash was unavailable).
 * WGS side (steam→xbox): containers.index exists, ≥1 container written, and
 * every blob actually exists on disk at the recorded size.
 * This is what the UI grades "成功/需复查/失败" against — a migration can only
 * claim success if the files the game will read are really there and intact.
 */
function buildVerify(wgsResult, opts = {}) {
  if (opts.files) {
    const files = opts.files;
    const allLanded = files.length > 0 && files.every(f => f.size > 0);
    // false is a real mismatch and fails verification. 'unchecked' means no
    // comparison happened: do NOT report it as a pass — surface it so the UI
    // grades the migration as needs-review instead of success.
    const allHashOk = files.every(f => f.md5Match !== false);
    return {
      ok: allLanded && allHashOk,
      hashUnchecked: files.some(f => f.md5Match === 'unchecked'),
      targetPath: opts.targetPath,
      files,
      note: opts.note || '文件已写入目标目录且尺寸非 0；MD5 对比结果见每项明细（未校验项不代表一致）。存档能否被游戏读取，需启动游戏读档确认一次（各游戏存档字节格式由游戏自身决定）。'
    };
  }
  if (opts.blobs) {
    const blobs = opts.blobs;
    const blobsOk = blobs.length > 0 && blobs.every(b => b.exists && b.sizeOk && b.md5Match !== false);
    return {
      ok: opts.indexExists && opts.containersCount > 0 && blobsOk,
      hashUnchecked: blobs.some(b => b.md5Match === 'unchecked'),
      targetPath: opts.targetPath,
      containers: opts.containersCount,
      indexExists: opts.indexExists,
      blobs,
      note: opts.note || '文件已构造成 Xbox WGS v14 格式写入，且每个 WGS blob 均已落盘、大小与来源一致。首次启动 Xbox 游戏请按提示选择“使用本地存档”，并留意云同步冲突。'
    };
  }
  return { ok: false, targetPath: opts.targetPath || '', note: opts.note || '未生成校验报告。' };
}

/**
 * Best-effort game record for a bare Xbox WGS path (manual routes have no game
 * id). Reuses the identifier so per-game filename maps — the only way to know
 * Steam's `shared.dat` is Xbox's `sharedData.dat` — still apply.
 */
function inferGameRecordFromWgsPath(xboxPath) {
  try {
    const id = identifySavePath(xboxPath);
    const top = id.matches && id.matches[0];
    return top ? findGameById(top.id) : null;
  } catch {
    return null;
  }
}

/**
 * Hard gates shared by every route, derived purely from the game record.
 * Returns a refusal message, or null when the game may migrate directly.
 */
function migrationRefusalFor(gameRecord) {
  if (!gameRecord) return null;
  if (gameRecord.needsConversionTool) {
    return `该游戏 Xbox(XGP) 端与 Steam 端存档不是同一种字节布局，需先用 ${gameRecord.needsConversionTool} 等外部工具转换，暂不支持直接移植（已阻止写入以保护你的存档）。识别与提取备份功能不受影响。`;
  }
  return null;
}

/**
 * Single preflight for EVERY write route: the game itself must be closed and
 * the client owning the TARGET side's cloud sync must not push its stale state
 * back over the files we are about to write. Kept in one place so the manual /
 * copy / identify routes cannot silently bypass the guards used by /api/migrate.
 * Returns an error descriptor for the route to send, or null when clear.
 */
async function preflightWrite({ targetSide, gameName = '', processNames = [] }) {
  if (processNames.length > 0) {
    const proc = checkGameRunning(processNames);
    if (proc.running) {
      return {
        status: 409,
        code: 'GAME_RUNNING',
        error: `${gameName ? `《${gameName}》` : '游戏'}仍在运行（${proc.matchedNames.join('、')}）。请先完全退出游戏后再执行存档移植。`,
      };
    }
  }

  const platform = checkPlatformClient(targetSide);
  if (platform.running) {
    if (targetSide === 'xbox') {
      const closed = await closePlatformClient('xbox');
      if (closed.stillRunning.length > 0) {
        return {
          status: 409,
          code: 'PLATFORM_RUNNING',
          error: `已尝试自动关闭 Xbox 应用但仍有进程未退出（${closed.stillRunning.join('、')}）。${closed.hint ? closed.hint + '。' : '请手动退出 Xbox 应用（右下角托盘图标 → 退出）后'}重试。`,
        };
      }
    } else {
      return {
        status: 409,
        code: 'PLATFORM_RUNNING',
        error: '检测到 Steam 客户端正在运行。为防止云同步把旧存档覆盖回刚移植的文件，请完全退出 Steam（右下角托盘图标 → 退出）后重试。',
      };
    }
  }
  return null;
}

/** Convert a preflight error descriptor into an HTTP response, or do nothing. */
function sendPreflightError(res, blocked) {
  if (blocked) {
    res.status(blocked.status).json({ success: false, code: blocked.code, error: blocked.error });
    return true;
  }
  return false;
}

/**
 * Post-migrate Steam cloud hints, driven by what is actually in the target
 * directory (tutorial case: Vampire Survivors keeps cloud mirrors that revert
 * a migrated save when Steam syncs).
 */
function steamCloudWarnings(steamPath) {
  const warnings = [];
  try {
    if (!fs.existsSync(steamPath)) return warnings;
    const cloudMarkers = fs.readdirSync(steamPath)
      .filter(f => /^steam_autocloud\.vdf$|^remotecache\.vdf$/i.test(f));
    if (cloudMarkers.length > 0) {
      warnings.push('检测到目标目录存在 Steam 云同步清单（' + cloudMarkers.join('、') + '）：若移植后游戏读不到新档，多半是云同步用云端旧档回滚了本地文件。请在 Steam 设置中暂时关闭该游戏的云同步后重试，启动游戏遇到云冲突时选择「使用本地存档」。');
    }
  } catch {}
  return warnings;
}

/**
 * Universal Steam cloud-mirror sync (Xbox -> Steam). Some games keep byte
 * copies of their saves under <Steam>\userdata\<uid>\<appid>\remote\ while the
 * live saves live elsewhere (Vampire Survivors keeps several locations — the
 * tutorial authors copy every one by hand, or Steam cloud reverts the
 * migration on next launch). The READ-ONLY enumeration of which mirrors exist
 * lives in portability.js (listSteamCloudMirrors); this function just writes
 * the same bytes + fresh mtime into each one. No new mirror files are created;
 * mirrors equal to the primary location are skipped.
 */
function syncSteamCloudMirrors(landedFiles, steamPath, steamAppId) {
  const synced = [];
  if (!Array.isArray(landedFiles) || landedFiles.length === 0) return synced;
  const byName = new Map();
  for (const f of landedFiles) if (f && f.name && f.path) byName.set(String(f.name).toLowerCase(), f);
  const targets = listSteamCloudMirrors(
    landedFiles.map(f => ({ name: f.name, path: f.path })),
    steamPath,
    steamAppId,
  );
  for (const t of targets) {
    const src = byName.get(t.name.toLowerCase());
    if (!src || !src.path || !fs.existsSync(src.path)) continue;
    try {
      const tmp = t.path + '.tmp.' + process.pid;
      fs.copyFileSync(src.path, tmp);
      fs.renameSync(tmp, t.path);
      const now = new Date();
      try { fs.utimesSync(t.path, now, now); } catch {}
      // The mirror is part of the cloud-overwrite defense — verify its bytes
      // against the landed source instead of reporting a fake "unchecked".
      let md5Match = 'unchecked';
      try { md5Match = fileMd5(t.path) === fileMd5(src.path); } catch {}
      synced.push({ name: t.name, path: t.path, size: fs.statSync(t.path).size, md5Match, mirror: true });
    } catch {}
  }
  return synced;
}

/**
 * Every backup goes through here so the `backup.keepCount` setting actually
 * prunes old archives. Pruning is best-effort: a locked/stale zip must never
 * fail the migration that just created a fresh backup.
 */
async function backupAndPrune(sourceFolderPath, gameId, platform, meta) {
  const info = await createBackup(sourceFolderPath, gameId, platform, meta);
  try {
    const keep = readSettings().backup?.keepCount;
    if (Number.isFinite(Number(keep)) && Number(keep) > 0) pruneBackups(Number(keep));
  } catch (err) {
    console.warn('[backup] prune skipped:', err.message);
  }
  return info;
}

/**
 * Single Steam -> Xbox write path shared by every route.
 *
 * UNIVERSAL, zero per-game config: the write only lands bytes in slots whose
 * logical name is derived from a Steam file name (exact, or version-suffix
 * slot); every container participates, rollback containers included. The target
 * MUST already carry the game's own WGS structure — when it doesn't, we refuse
 * instead of rebuilding guessed container names, because guessed names are
 * exactly what the game cannot read (the original "shows success but doesn't
 * work" failure). The fix is the tutorial method: launch the game once on the
 * Xbox side to let IT create the structure, then migrate.
 */
function writeSteamToXbox(filesInSteamDir, xboxPath, opts = {}) {
  const idxPath = path.join(xboxPath, 'containers.index');

  if (opts.byteIncompatible) {
    return {
      result: null,
      verify: null,
      refused: '该游戏经实测确认 Steam 与 Xbox 端存档字节格式不兼容（移植后游戏无法读取、启动黑屏），已阻止写入以保护你的 Xbox 存档。可用 Xbox→Steam 方向提取备份，或等待后续版本支持字节转换。',
    };
  }

  if (!hasExistingWgsStructure(xboxPath)) {
    // 实验性逃生门：仅在调用方显式 allowRebuild 时从零构造 v14 结构。
    // 默认仍然拒绝——猜容器名正是游戏读不到存档的主因。
    if (opts.allowRebuild) {
      const packed = packFolderToWgs(filesInSteamDir, xboxPath, opts.packageName || 'ManualPackage');
      const blobs = packed.blobs.map((b) => {
        const exists = Boolean(b.blobPath && fs.existsSync(b.blobPath));
        const sizeOk = exists && fs.statSync(b.blobPath).size === b.size;
        return { name: b.name, exists, sizeOk, md5Match: 'unchecked', blobPath: b.blobPath, size: b.size };
      });
      const verify = {
        ok: packed.containersCount > 0 && blobs.every((b) => b.exists && b.sizeOk),
        hashUnchecked: true,
        targetPath: xboxPath,
        mode: 'rebuild',
        containers: packed.containersCount,
        indexExists: fs.existsSync(idxPath),
        blobs,
        note: '实验性从零构建：容器名按文件名推断，游戏可能读不到。仅在你明确确认风险后执行；建议先在 Xbox 端启动一次游戏让游戏自己生成结构。',
      };
      return { result: packed, verify, rebuilt: true };
    }
    return {
      result: null,
      verify: null,
      refused: 'Xbox 端还没有该游戏自己生成的存档结构（containers.index 缺失或无有效容器）。工具不会凭文件名猜测并新建容器——那是游戏读不到存档的主要原因。请先在 Xbox 端启动一次该游戏并存档，让游戏建立结构后再回来移植（教程通用方法）。',
    };
  }

  const r = updateWgsInPlace(filesInSteamDir, xboxPath);
  const blobs = r.updated.map(u => {
    const exists = Boolean(u.blobPath && fs.existsSync(u.blobPath));
    const sizeOk = exists && fs.statSync(u.blobPath).size === u.size;
    let md5Match = 'unchecked';
    if (exists && u.srcMd5) md5Match = fileMd5(u.blobPath) === u.srcMd5;
    return {
      name: `${u.container} / ${u.logicalFileName}`,
      source: u.sourceFileName,
      exists,
      sizeOk,
      md5Match,
      blobPath: u.blobPath,
      size: u.size,
    };
  });
  const allOk = blobs.length > 0
    && blobs.every(b => b.exists && b.sizeOk && b.md5Match !== false);
  const verify = {
    ok: allOk && fs.existsSync(idxPath),
    hashUnchecked: blobs.some(b => b.md5Match === 'unchecked'),
    targetPath: xboxPath,
    mode: 'in-place',
    containers: r.containersCount,
    indexExists: fs.existsSync(idxPath),
    blobs,
    skippedContainers: r.skippedContainers,
    unusedSteamFiles: r.unusedSteamFiles,
    historyBackups: r.historyBackups,
    note: '已按 Xbox 端原有容器结构就地替换存档字节（容器名、容器/blob GUID、清单均未改动），并同步时间戳。'
      + (r.unusedSteamFiles.length
        ? ` 注意：有 ${r.unusedSteamFiles.length} 个 Steam 存档文件在 Xbox 结构中找不到同名或版本号对应的存档位（${r.unusedSteamFiles.join('、')}），这些进度未被写入；Xbox 端的共享/设置类容器也不会被跨名写入。`
        : '')
      + (r.historyBackups.length
        ? ` 另有 ${r.historyBackups.length} 个带版本号的历史备份档（如 ${r.historyBackups.slice(0, 2).join('、')}${r.historyBackups.length > 2 ? ' 等' : ''}）属游戏自动轮转备份，Xbox 端无对应槽位，无需移植。`
        : '')
      + ' 存档能否被游戏读取，仍需启动游戏读档确认一次。',
  };
  return { result: r, verify };
}

/**
 * Normalize extracted Xbox blob filenames to the names the Steam game reads.
 * Unity-style games name the current save `userN.dat` and rotate backups as
 * `userN_1.0.<pkg.ver>.dat`; exposing the freshly extracted save under the
 * bare name makes it the game's "current" save. A per-game rename map (e.g.
 * sharedData.dat -> shared.dat) is applied first, then version-suffixed names
 * are collapsed onto their bare form when a matching current file already
 * exists in the target folder (so we never invent names the game doesn't use).
 * Each record carries { original, final, path, size } so the caller can build
 * an auditable "what actually landed where" report.
 */
function applySteamFileNameNormalization(extracted, targetDir, game) {
  const map = (game && game.steamFileRenameMap) || {};
  // Remember whatever "current" (bare) save names the target already uses.
  let existing = new Set();
  try { existing = new Set(fs.readdirSync(targetDir)); } catch {}

  const records = [];
  for (const f of extracted) {
    let name = map[f.logicalFileName] || f.logicalFileName;
    const original = name;

    // Collapse user1_1.0.30000.dat -> user1.dat (strip `_<digits>.<digits>` run)
    // only when the bare form already exists in the target folder.
    if (game && game.steamStripVersionSuffix) {
      const m = /^(.+?)_\d+(?:\.\d+)*(\.[^.]+)$/.exec(name);
      if (m && existing.has(m[1] + m[2])) {
        name = m[1] + m[2];
      }
    }

    const destPath = path.join(targetDir, name);
    fs.copyFileSync(f.extractedPath, destPath);
    records.push({
      original,
      final: name,
      path: destPath,
      size: fs.existsSync(destPath) ? fs.statSync(destPath).size : 0,
      srcMd5: f.md5
    });
  }
  return records;
}

const app = express();
const PORT = Number(process.env.SXSM_PORT) || 3001;
// Progress of the (potentially 30s) cloud-sync shutdown. The operation runs
// asynchronously; the UI polls /status instead of freezing on a sync request.
let cloudSyncProgress = { stage: 'idle', at: null, done: false, result: null, error: null };

// Only same-machine origins may call this API: it can read/write arbitrary
// save folders and holds the AI API key in settings. Binding to all interfaces
// (or allowing any CORS origin) exposed those capabilities to the LAN.
app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true); // same-origin / non-browser clients
    return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
      ? cb(null, true)
      : cb(new Error('Cross-origin request blocked'));
  },
}));
app.use(express.json());

/**
 * Failure-context collector.
 *
 * Every failure branch in this file returns `{ success: false, error, code? }`,
 * which is all the UI gets — not enough for the AI assistant to diagnose.
 * Instead of editing 100+ branches, wrap res.json so any non-2xx or
 * success:false response is enriched in one place with the request body and a
 * best-effort game/direction reading. Routes that already supply `context`
 * keep it untouched.
 */
app.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (payload) => {
    if (payload && typeof payload === 'object' && payload.success === false && !payload.context) {
      const body = req.body || {};
      payload.context = {
        stage: `${req.method} ${req.path}`,
        code: payload.code || null,
        error: payload.error || null,
        gameId: body.gameId || null,
        direction: body.direction || null,
        steamPath: body.customSteamPath || body.steamPath || null,
        xboxPath: body.customXboxPath || body.xboxPath || null,
        sourcePath: body.sourcePath || null,
        targetPath: body.targetPath || null,
      };
    }
    return originalJson(payload);
  };
  next();
});

// Serve built frontend static assets from dist/
const distPath = path.join(__dirname, '../dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
}

// API: Get Installed Games with Save Details
app.get('/api/games', async (req, res) => {
  try {
    // 主扫描 + Xbox 游戏库已安装游戏（后者覆盖装了但还没启动过的情况）
    const data = scanGamesWithXboxLibrary();
    // Network auto-search: fetch Chinese names for placeholder/English titles
    // and route Steam icons through the local proxy (CDN often blocked in CN).
    await enrichGames(data.games);
    res.json({ success: true, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Local proxy for a Steam game's header art. The renderer loads from
// localhost only, so a blocked Steam CDN can't blank out icons anymore.
app.get('/api/steam-icon/:appId', async (req, res) => {
  const appId = String(req.params.appId || '').trim();
  if (!/^\d+$/.test(appId)) {
    return res.status(400).json({ success: false, error: '无效的 Steam AppID' });
  }
  try {
    const buf = await steamIconFor(appId);
    if (!buf) {
      return res.status(404).json({ success: false, error: '未找到该游戏的图标' });
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(buf);
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: User-defined games for scan fallback
app.get('/api/custom-games', (req, res) => {
  res.json({ success: true, games: getCustomGames() });
});

// API: 从游戏本体安装目录自动定位存档 —— 「添加自定义游戏」的第一步。
// 用户只选安装目录（如 steamapps\common\<游戏>），工具识别来源（Steam/UWP）
// 并给出可持久化的存档候选（%STEAM_USERDATA% / PFN 形式，与扫描器对齐）。
app.post('/api/custom-game/analyze', (req, res) => {
  const { installPath } = req.body || {};
  try {
    const result = analyzeInstallFolder(installPath);
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

app.post('/api/custom-games', (req, res) => {
  const { name, steamSaveRelPath, xboxPackageName, steamAppId, saveFilePattern, notes, processNames } = req.body || {};
  if (!name || (!steamSaveRelPath && !xboxPackageName)) {
    return res.status(400).json({ success: false, error: '请至少填写游戏名称和 Steam 存档路径或 Xbox 包名' });
  }
  try {
    const game = addCustomGame({ name, steamSaveRelPath, xboxPackageName, steamAppId, saveFilePattern, notes, processNames });
    res.json({ success: true, game });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

app.delete('/api/custom-games/:id', (req, res) => {
  try {
    deleteCustomGame(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Open Folder in Windows File Explorer
app.post('/api/open-folder', (req, res) => {
  const { folderPath } = req.body;
  if (!folderPath || !fs.existsSync(folderPath)) {
    return res.status(400).json({ success: false, error: '目录不存在或无效' });
  }

  try {
    execFile('explorer.exe', [folderPath]);
    res.json({ success: true, message: '已在 Windows 资源管理器中打开该目录' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// API: Save File Inspection & Validation
app.post('/api/inspect-save', (req, res) => {
  const { gameId } = req.body;
  try {
    const gamesData = scanInstalledGames();
    const game = gamesData.games.find(g => g.id === gameId);
    if (!game) {
      return res.status(404).json({ success: false, error: '未找到对应游戏' });
    }

    const steamInspection = {
      exists: game.isSteamDetected,
      path: game.steamSavePath,
      lastModified: game.steamLastModified,
      files: []
    };

    if (game.isSteamDetected && fs.existsSync(game.steamSavePath)) {
      try {
        const files = fs.readdirSync(game.steamSavePath);
        for (const f of files) {
          const fp = path.join(game.steamSavePath, f);
          if (fs.statSync(fp).isFile()) {
            const fileBuf = fs.readFileSync(fp);
            const md5 = crypto.createHash('md5').update(fileBuf).digest('hex');
            steamInspection.files.push({
              fileName: f,
              size: fileBuf.length,
              md5,
              mtime: fs.statSync(fp).mtime
            });
          }
        }
      } catch (e) { }
    }

    const xboxInspection = {
      exists: game.isXboxDetected,
      path: game.xboxWgsPath,
      lastModified: game.xboxLastModified,
      containers: []
    };

    if (game.isXboxDetected && fs.existsSync(game.xboxWgsPath)) {
      try {
        const indexPath = path.join(game.xboxWgsPath, 'containers.index');
        if (fs.existsSync(indexPath)) {
          const indexParsed = parseContainersIndex(indexPath);
          for (const c of indexParsed.containers) {
            const cPath = path.join(game.xboxWgsPath, c.guidHex);
            const mappedFiles = parseContainerFolderFiles(cPath);
            xboxInspection.containers.push({
              containerName: c.containerName,
              cloudName: c.cloudName,
              guidHex: c.guidHex,
              size: c.size,
              mappedFiles
            });
          }
        }
      } catch (e) { }
    }

    // Recommendation logic
    let recommendation = 'none';
    let recommendationReason = '';

    if (game.isSteamDetected && game.isXboxDetected) {
      const sTime = game.steamLastModified ? new Date(game.steamLastModified).getTime() : 0;
      const xTime = game.xboxLastModified ? new Date(game.xboxLastModified).getTime() : 0;

      if (xTime > sTime + 5000) {
        recommendation = 'xbox_to_steam';
        const diffMins = Math.round((xTime - sTime) / 60000);
        recommendationReason = `Xbox 端的存档更新 (比 Steam 晚 ${diffMins} 分钟)，建议【从 Xbox 提取至 Steam】。`;
      } else if (sTime > xTime + 5000) {
        recommendation = 'steam_to_xbox';
        const diffMins = Math.round((sTime - xTime) / 60000);
        recommendationReason = `Steam 端的存档更新 (比 Xbox 晚 ${diffMins} 分钟)，建议【从 Steam 打包至 Xbox】。`;
      } else {
        recommendation = 'synced';
        recommendationReason = '双端存档时间完全同步。';
      }
    } else if (game.isXboxDetected) {
      recommendation = 'xbox_to_steam';
      recommendationReason = '已检测到 Xbox 存档，建议提取并备份至 Steam 目录。';
    } else if (game.isSteamDetected) {
      recommendation = 'steam_to_xbox';
      recommendationReason = '已检测到 Steam 存档，建议打包写入 Xbox Game Pass 目录。';
    }

    res.json({
      success: true,
      game,
      steamInspection,
      xboxInspection,
      recommendation,
      recommendationReason
    });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Resolve both platform save paths for an identified game (auto-fill the
// counterpart side of a manual migration).
app.post('/api/resolve-counterpart', (req, res) => {
  const { gameId } = req.body || {};
  try {
    if (!gameId) return res.status(400).json({ success: false, error: '缺少 gameId' });
    const result = resolveCounterpartPath(gameId);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Serve an installed UWP game's store logo. The renderer can't read
// WindowsApps directly, so the server streams it; falls back through common
// logo asset names when the manifest's Logo attribute misses.
app.get('/api/xbox-icon/:pkg', (req, res) => {
  const pkg = decodeURIComponent(req.params.pkg || '');
  try {
    if (!/^[A-Za-z0-9.\-_]+$/.test(pkg)) {
      return res.status(400).json({ success: false, error: '无效的包名' });
    }
    const appx = resolveAppxInfos([pkg]).get(pkg);
    if (!appx || !appx.installLocation) {
      return res.status(404).json({ success: false, error: '未找到该应用的安装位置' });
    }

    const candidates = [];
    const info = readAppxManifestInfo(appx.installLocation);
    if (info.logoRel) candidates.push(path.join(appx.installLocation, info.logoRel));
    // Common fallbacks inside Assets\ (store logos are usually plain PNG).
    const base = path.join(appx.installLocation, 'Assets');
    for (const f of [
      'StoreLogo.png',
      'Square44x44Logo.targetsize-96_altform-unplated.png',
      'Square44x44Logo.targetsize-256_altform-unplated.png',
      'Square150x150Logo.png',
      'Logo.png',
    ]) candidates.push(path.join(base, f));

    for (const p of candidates) {
      try {
        if (p && fs.existsSync(p) && fs.statSync(p).isFile()) {
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Cache-Control', 'public, max-age=86400');
          return res.sendFile(p);
        }
      } catch {}
    }
    return res.status(404).json({ success: false, error: '未找到可用的图标资源' });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Scan every installed packaged app, flag Game Pass games.
// 60s cached; pass ?refresh=1 to force a fresh PowerShell sweep.
app.get('/api/xbox/library', (req, res) => {
  try {
    const result = scanXboxLibrary({ refresh: req.query.refresh === '1' });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Launch a packaged app by AUMID via shell activation (no Xbox client UI).
app.post('/api/xbox/launch', (req, res) => {
  const { aumid } = req.body || {};
  try {
    if (!aumid) {
      return res.status(400).json({ success: false, error: '缺少 aumid' });
    }
    res.json({ success: true, message: '启动指令已发出，正在等待游戏进程出现', ...launchXboxGame(aumid) });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Is the packaged app (any top-level exe of the install dir) running?
app.post('/api/xbox/check-running', (req, res) => {
  const { installLocation, extraProcessNames } = req.body || {};
  try {
    if (!installLocation || !fs.existsSync(installLocation)) {
      return res.status(400).json({ success: false, error: '缺少或无效的 installLocation' });
    }
    res.json({ success: true, ...checkXboxGameRunning(installLocation, extraProcessNames || []) });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Best-effort cloud-sync kill switch — close the Xbox app suite, kill
// XboxPcAppFT, try to stop GamingServices (admin-gated, failure is tolerated).
app.post('/api/xbox/stop-cloud-sync', (req, res) => {
  cloudSyncProgress = { stage: '准备中…', at: new Date().toISOString(), done: false, result: null, error: null };
  const onProgress = (stage) => {
    cloudSyncProgress = { ...cloudSyncProgress, stage, at: new Date().toISOString() };
  };
  stopCloudSync(onProgress)
    .then(result => {
      cloudSyncProgress = { ...cloudSyncProgress, stage: '完成', done: true, result, at: new Date().toISOString() };
    })
    .catch(err => {
      cloudSyncProgress = { ...cloudSyncProgress, stage: '失败', done: true, error: friendlyError(err), at: new Date().toISOString() };
    });
  res.json({ success: true, started: true });
});

app.get('/api/xbox/stop-cloud-sync/status', (req, res) => {
  res.json({ success: true, ...cloudSyncProgress });
});

// API: Identify a source path, resolve both platform paths, and migrate in one shot.
// Goal: "drop in an unknown save folder -> system figures out the game + direction
// -> fills in the counterpart path -> migrates".
app.post('/api/identify-and-migrate', async (req, res) => {
  const { sourcePath, direction, customSteamPath, customXboxPath } = req.body || {};
  try {
    if (!sourcePath) {
      return res.status(400).json({ success: false, error: '缺少源存档路径 sourcePath' });
    }
    if (!direction || !['xbox_to_steam', 'steam_to_xbox'].includes(direction)) {
      return res.status(400).json({ success: false, error: '缺少或无效的 direction' });
    }

    // Identify first so the shared preflight can also check the game's own
    // processes (the picked source path is our only clue at this point).
    const idResult = identifySavePath(sourcePath);
    const topMatch = idResult.matches && idResult.matches[0];

    // Full DB record (carries per-game rename maps that a bare match lacks).
    const gameRecord = topMatch ? findGameById(topMatch.id) : null;

    // Cloud-overwrite + game-process guard, shared with every write route.
    const idTargetSide = direction === 'xbox_to_steam' ? 'steam' : 'xbox';
    if (sendPreflightError(res, await preflightWrite({
      targetSide: idTargetSide,
      gameName: topMatch ? topMatch.name : '',
      processNames: gameRecord && gameRecord.processNames ? gameRecord.processNames : [],
    }))) return;

    // Resolve counterpart (and confirm the chosen sides) via the identified game.
    let counterpart = null;
    if (topMatch) {
      counterpart = resolveCounterpartPath(topMatch.id);
    }

    let steamPath = customSteamPath || (counterpart && counterpart.steamSavePath) || null;
    let xboxPath = customXboxPath || (counterpart && counterpart.xboxWgsPath) || null;

    // Honor the folder the user actually picked: when it IS the source side for
    // the chosen direction, migrate FROM it rather than from the auto-resolved
    // library path (the two differ for archived/relocated copies). The picked
    // folder is only an identification hint for the opposite direction.
    if (direction === 'xbox_to_steam' && idResult.side === 'xbox' && !customXboxPath) {
      xboxPath = sourcePath;
    } else if (direction === 'steam_to_xbox' && idResult.side === 'steam' && !customSteamPath) {
      steamPath = sourcePath;
    }

    // If the source itself is clearly one side, sanity-check we're not migrating
    // in a nonsensical direction for it.
    if (!steamPath || !xboxPath) {
      return res.status(400).json({
        success: false,
        error: `无法自动补全对面平台的路径。识别结果：${idResult.side}${topMatch ? '（' + topMatch.name + '）' : ''}。请在手动移植面板中自行指定两个路径，或确认该游戏已安装两边。`
      });
    }

    // Identify-only (Category C) games are recognized for identification but
    // have no verified steam↔xbox layout — surface that in the report so the
    // UI can warn instead of claiming a sure success.
    const isIdentifyOnly = topMatch && (topMatch.category === 'C' || gameRecord?.category === 'C');
    const ruleSource = gameRecord || topMatch || null;
    const identifiedInfo = {
      side: idResult.side,
      gameId: topMatch ? topMatch.id : null,
      name: topMatch ? topMatch.name : null,
      confidence: topMatch ? topMatch.confidence : null,
      identifyOnly: Boolean(isIdentifyOnly),
      byteIncompatible: Boolean(ruleSource && ruleSource.steamXboxByteIncompatible),
      needsConversionTool: Boolean(ruleSource && ruleSource.needsConversionTool),
      accountBound: Boolean(ruleSource && ruleSource.accountBound),
      writeRuleNote: (ruleSource && ruleSource.xboxWriteRule && ruleSource.xboxWriteRule.note) || null,
    };

    // HARD GATES FIRST. Refusing after createBackup/extractWgsToFolder meant a
    // Palworld "已阻止写入保护你的存档" response had already overwritten the
    // Steam side. Nothing below this point runs for a refused game.
    const convRefusal = migrationRefusalFor(ruleSource);
    if (convRefusal) {
      return res.status(400).json({
        success: false,
        code: 'CONVERSION_REQUIRED',
        error: `《${topMatch ? topMatch.name : '游戏'}》${convRefusal}`
      });
    }
    if (direction === 'steam_to_xbox' && ruleSource && ruleSource.steamXboxByteIncompatible) {
      return res.status(400).json({
        success: false,
        code: 'BYTE_INCOMPATIBLE',
        error: `《${topMatch ? topMatch.name : '游戏'}》该游戏经实测确认 Steam 与 Xbox 端存档字节格式不兼容（移植后游戏无法读取、启动黑屏），已阻止写入以保护你的 Xbox 存档。可用 Xbox→Steam 方向提取备份，或等待后续版本支持字节转换。`
      });
    }

    let backupInfo = null;
    // Always back up the side that is about to be OVERWRITTEN, not the source.
    if (direction === 'xbox_to_steam') {
      if (fs.existsSync(steamPath)) backupInfo = await backupAndPrune(steamPath, 'identify', 'steam', { restoreTargetPath: steamPath, direction, gameName: topMatch ? topMatch.name : null });
    } else if (fs.existsSync(xboxPath)) {
      backupInfo = await backupAndPrune(xboxPath, 'identify', 'xbox', { restoreTargetPath: xboxPath, direction, gameName: topMatch ? topMatch.name : null });
    }

    const result = direction === 'xbox_to_steam'
      ? await extractWgsToFolder(xboxPath, steamPath)
      : null;

    if (direction === 'xbox_to_steam') {
      if (result.extractedFiles.length === 0) {
        return res.status(500).json({ success: false, error: '未能从 Xbox WGS 目录提取到任何存档文件。' });
      }
      const renamed = applySteamFileNameNormalization(result.extractedFiles, steamPath, gameRecord || topMatch || {});
      // Audit report: landed name + size + MD5 match vs the source blob, then
      // universal Steam cloud-mirror sync (same save names under userdata).
      const files = renamed.map(r => {
        let md5Match = 'unchecked';
        if (r.srcMd5 && r.size > 0) {
          md5Match = fileMd5(r.path) === r.srcMd5;
        }
        return { name: r.final, original: r.original, size: r.size, path: r.path, md5Match };
      });
      const mirrors = syncSteamCloudMirrors(files, steamPath, (gameRecord || topMatch || {}).steamAppId);
      if (mirrors.length > 0) files.push(...mirrors);
      const verify = buildVerify(null, {
        files,
        targetPath: steamPath,
        note: '已根据识别结果自动补全路径并完成 Xbox→Steam 移植。' + (isIdentifyOnly ? '（注意：该游戏属于“识别专用”分类，双端存档布局未经实测验证，启动游戏后请务必确认一次读档情况。）' : '')
      });
      return res.json({
        success: true,
        message: `识别成功（${topMatch ? topMatch.name : '未知游戏'}），完成 Xbox→Steam 移植。`,
        identified: identifiedInfo,
        warnings: [
          ...steamCloudWarnings(steamPath),
          ...(mirrors.length > 0 ? [`已同步 ${mirrors.length} 个 Steam 云镜像中的同名存档（userdata\\<账号>\\${(gameRecord || topMatch || {}).steamAppId}\\remote），防止云同步用旧镜像回滚。`] : []),
          ...(ruleSource && ruleSource.accountBound ? ['注意：该游戏为在线服务类，存档与微软/游戏账号绑定——只移植你自己账号的存档，使用他人存档可能无法读档甚至有封号风险。'] : []),
        ],
        backup: backupInfo,
        verify,
        result
      });
    } else {
      // steam_to_xbox
      if (!fs.existsSync(steamPath)) {
        return res.status(400).json({ success: false, error: `未找到 Steam 存档目录：${steamPath}` });
      }
      const filesInSteamDir = fs.readdirSync(steamPath)
        .filter(f => fs.statSync(path.join(steamPath, f)).isFile())
        .map(f => ({ fileName: f, filePath: path.join(steamPath, f) }));
      if (filesInSteamDir.length === 0) {
        return res.status(400).json({ success: false, error: `Steam 存档目录为空：${steamPath}` });
      }
      const { result: pkgResult, verify, refused } = writeSteamToXbox(filesInSteamDir, xboxPath, {
        byteIncompatible: Boolean(gameRecord && gameRecord.steamXboxByteIncompatible),
      });
      if (refused) {
        return res.status(400).json({
          success: false,
          code: 'BYTE_INCOMPATIBLE',
          error: `《${topMatch ? topMatch.name : '游戏'}》${refused}`
        });
      }
      if (isIdentifyOnly) {
        verify.note += '（注意：该游戏属于“识别专用”分类，双端存档布局未经实测验证，启动游戏后请务必确认一次读档情况。）';
      }
      return res.json({
        success: true,
        message: `识别成功（${topMatch ? topMatch.name : '游戏'}），完成 Steam→Xbox 移植。`,
        identified: identifiedInfo,
        warnings: [
          ...(ruleSource && ruleSource.accountBound ? ['注意：该游戏为在线服务类，存档与微软/游戏账号绑定——只移植你自己账号的存档，使用他人存档可能无法读档甚至有封号风险。'] : []),
        ],
        backup: backupInfo,
        verify,
        result: pkgResult
      });
    }
  } catch (err) {
    console.error('Identify-and-migrate Error:', err);
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Migrate Saves between Steam and Xbox
app.post('/api/migrate', async (req, res) => {
  const { gameId, direction, customSteamPath, customXboxPath } = req.body;

  if (!gameId || !direction) {
    return res.status(400).json({ success: false, error: 'Missing gameId or direction' });
  }

  try {
    const gamesData = scanInstalledGames();
    const game = gamesData.games.find(g => g.id === gameId);

    if (!game) {
      return res.status(404).json({ success: false, error: 'Game not found in database' });
    }

    // Hard gate: games needing an external byte-conversion tool never migrate
    // directly (Palworld: XGP .SAV ≠ Steam .sav — tutorial-verified).
    const refusal = migrationRefusalFor(game);
    if (refusal) {
      return res.status(400).json({ success: false, code: 'CONVERSION_REQUIRED', error: `《${game.name}》${refusal}` });
    }

    // Game + cloud-sync owner guards (shared with every write route).
    const targetSide = direction === 'xbox_to_steam' ? 'steam' : 'xbox';
    if (sendPreflightError(res, await preflightWrite({
      targetSide,
      gameName: game.name,
      processNames: game.processNames || [],
    }))) return;

    const steamPath = customSteamPath || game.steamSavePath;
    const xboxPath = customXboxPath || game.xboxWgsPath;

    let backupInfo = null;

    if (direction === 'xbox_to_steam') {
      if (!fs.existsSync(xboxPath) || !fs.existsSync(path.join(xboxPath, 'containers.index'))) {
        return res.status(400).json({ success: false, error: `Xbox WGS 目录无效或缺少 containers.index：${xboxPath}` });
      }

      if (fs.existsSync(steamPath)) {
        backupInfo = await backupAndPrune(steamPath, gameId, 'steam', { restoreTargetPath: steamPath, direction, gameName: game.name });
      }

      const result = extractWgsToFolder(xboxPath, steamPath);

      if (result.extractedFiles.length === 0) {
        return res.status(500).json({ success: false, error: '未能从 Xbox WGS 目录提取到任何存档文件，请检查该游戏是否真的有本地存档。' });
      }

const renamed = applySteamFileNameNormalization(result.extractedFiles, steamPath, game);

      // Build an auditable landed-file report for the UI, then keep any Steam
      // cloud mirrors of the same save names in sync (universal multi-location
      // rule — otherwise cloud sync can revert the migration).
      const files = renamed.map(r => {
        let md5Match = 'unchecked';
        if (r.srcMd5 && r.size > 0) {
          md5Match = fileMd5(r.path) === r.srcMd5;
        }
        return { name: r.final, original: r.original, size: r.size, path: r.path, md5Match };
      });
      const mirrors = syncSteamCloudMirrors(files, steamPath, game.steamAppId);
      if (mirrors.length > 0) files.push(...mirrors);
      const verify = buildVerify(null, {
        files,
        targetPath: steamPath,
        note: '文件已写入 Steam 存档目录且尺寸非 0；MD5 对比结果见每项明细（未校验项不代表一致）。存档能否被游戏读取，需启动游戏读档确认一次（各游戏存档字节格式由游戏自身决定）。'
      });

      return res.json({
        success: true,
        message: `成功从 Xbox 提取并移植 ${renamed.length} 个存档文件至 Steam 目录！`,
        warnings: [
          '移植时已要求退出 Steam；现在重新打开 Steam 即可。启动游戏后 Steam 会自动把新存档上传为云端最新版。',
          '如果启动游戏时弹出云同步冲突选择框，请务必选择「使用本地存档」，避免云端旧存档覆盖刚移植的文件。',
          ...steamCloudWarnings(steamPath),
          ...(mirrors.length > 0 ? [`已同步 ${mirrors.length} 个 Steam 云镜像中的同名存档（userdata\\<账号>\\${game.steamAppId}\\remote），防止云同步用旧镜像回滚。`] : []),
          ...(game.accountBound ? ['注意：该游戏为在线服务类，存档与微软/游戏账号绑定——只移植你自己账号的存档，使用他人存档可能无法读档甚至有封号风险。'] : []),
        ],
        backup: backupInfo,
        verify,
        result
      });
    } else if (direction === 'steam_to_xbox') {
      if (!fs.existsSync(steamPath)) {
        return res.status(400).json({ success: false, error: `未找到 Steam 存档目录：${steamPath}` });
      }

      if (fs.existsSync(xboxPath)) {
        backupInfo = await backupAndPrune(xboxPath, gameId, 'xbox', { restoreTargetPath: xboxPath, direction, gameName: game.name });
      }

      const filesInSteamDir = fs.readdirSync(steamPath)
        .filter(f => fs.statSync(path.join(steamPath, f)).isFile())
        .map(f => ({
          fileName: f,
          filePath: path.join(steamPath, f)
        }));

      if (filesInSteamDir.length === 0) {
        return res.status(400).json({ success: false, error: `Steam 存档目录中未找到有效文件：${steamPath}` });
      }

      const { result, verify, refused } = writeSteamToXbox(filesInSteamDir, xboxPath, {
        byteIncompatible: Boolean(game.steamXboxByteIncompatible),
      });
      if (refused) {
        return res.status(400).json({
          success: false,
          code: 'BYTE_INCOMPATIBLE',
          error: `《${game.name}》${refused}`
        });
      }

      return res.json({
        success: true,
        message: `成功将 Steam 存档写入 Xbox 目录！`,
        warnings: [
          'Xbox 应用已在移植前自动关闭（防止其推送云端旧档）；现在重新打开 Xbox 应用再启动游戏。存档时间戳已同步为最新，云端会自动拉取本地新档。',
          '若首次启动弹出云同步冲突选择框，请务必选择「使用本地存档」。建议先断网启动一次游戏确认读档正常，再恢复联网。',
          ...(game.accountBound ? ['注意：该游戏为在线服务类，存档与微软/游戏账号绑定——只移植你自己账号的存档，使用他人存档可能无法读档甚至有封号风险。'] : []),
        ],
        backup: backupInfo,
        verify,
        result
      });
    } else {
      return res.status(400).json({ success: false, error: 'Invalid migration direction' });
    }
  } catch (err) {
    console.error('Migration Error:', err);
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: 槽位枚举 —— 多存档游戏「槽位移植」的第一步。
// 零配置：槽位从实际存档文件（Steam）/容器（Xbox）枚举，global 类不参与移植。
app.get('/api/slots', (req, res) => {
  const gameId = req.query.gameId;
  const customSteamPath = req.query.customSteamPath || null;
  const customXboxPath = req.query.customXboxPath || null;
  if (!gameId) return res.status(400).json({ success: false, error: '请提供 gameId' });
  try {
    const gamesData = scanInstalledGames();
    const game = gamesData.games.find(g => g.id === gameId);
    if (!game) return res.status(404).json({ success: false, error: `未找到游戏 ${gameId}（可能本机未检测到）` });
    const steamPath = customSteamPath || game.steamSavePath;
    const xboxPath = customXboxPath || game.xboxWgsPath;
    const steamSlots = (steamPath && fs.existsSync(steamPath)) ? enumerateSteamSlots(steamPath) : [];
    const xboxSlots = (xboxPath && fs.existsSync(xboxPath) && hasExistingWgsStructure(xboxPath)) ? enumerateXboxSlots(xboxPath) : [];
    res.json({
      success: true,
      game: { id: game.id, name: game.name, category: game.category },
      steamPath, xboxPath, steamSlots, xboxSlots,
      note: '槽位从实际文件/容器枚举：slot=存档栏，backup=滚动备份，global（sharedData 等）不参与槽位移植。',
    });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: 槽位移植 —— 单槽与跨槽映射（源端第 N 栏 → 目标端第 M 栏）。
// Steam 端槽=文件，Xbox 端槽=容器；只写选定栏位，其余栏位/全局容器一律不动。
app.post('/api/migrate-slots', async (req, res) => {
  const { gameId, direction, customSteamPath, customXboxPath, mappings, includeBackups = false, dryRun = false } = req.body || {};
  if (!gameId || !direction || !['xbox_to_steam', 'steam_to_xbox'].includes(direction)) {
    return res.status(400).json({ success: false, error: '请提供 gameId 与有效 direction' });
  }
  if (!Array.isArray(mappings) || mappings.length === 0) {
    return res.status(400).json({ success: false, error: '请至少提供一条槽位映射（mappings）' });
  }
  const norm = mappings.map(m => ({ from: Number(m?.from), to: Number(m?.to) }));
  if (norm.some(m => !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < 1 || m.to < 1)) {
    return res.status(400).json({ success: false, error: '槽位编号必须为从 1 开始的整数' });
  }
  const dests = norm.map(m => m.to);
  if (new Set(dests).size !== dests.length) {
    return res.status(400).json({ success: false, error: '存在重复的目标槽位：一次移植中每个目标栏只能被写入一次' });
  }

  try {
    const gamesData = scanInstalledGames();
    const game = gamesData.games.find(g => g.id === gameId);
    if (!game) return res.status(404).json({ success: false, error: `未找到游戏 ${gameId}` });
    const refusal = migrationRefusalFor(game);
    if (refusal) return res.status(400).json({ success: false, code: 'CONVERSION_REQUIRED', error: `《${game.name}》${refusal}` });
    if (direction === 'steam_to_xbox' && game.steamXboxByteIncompatible) {
      return res.status(400).json({ success: false, code: 'BYTE_INCOMPATIBLE', error: `《${game.name}》两端存档字节格式不兼容，已阻止写入。` });
    }

    const targetSide = direction === 'xbox_to_steam' ? 'steam' : 'xbox';
    if (sendPreflightError(res, await preflightWrite({
      targetSide, gameName: game.name, processNames: game.processNames || [],
    }))) return;

    const steamPath = customSteamPath || game.steamSavePath;
    const xboxPath = customXboxPath || game.xboxWgsPath;
    const steamSlots = (steamPath && fs.existsSync(steamPath)) ? enumerateSteamSlots(steamPath) : [];
    const xboxSlots = (xboxPath && fs.existsSync(xboxPath) && hasExistingWgsStructure(xboxPath)) ? enumerateXboxSlots(xboxPath) : [];

    // ---- Xbox → Steam：源 = save{from} 容器 blob；目标 = user{to}.dat ----
    if (direction === 'xbox_to_steam') {
      const srcOf = (slotNo, kind) => xboxSlots.find(s => s.kind === kind && s.slotNo === slotNo) || null;
      const plan = [];
      const errors = [];
      const notes = [];
      for (const m of norm) {
        const src = srcOf(m.from, 'slot');
        if (!src) {
          const available = [...new Set(xboxSlots.filter(s => s.kind === 'slot' && s.slotNo).map(s => s.slotNo))].join('、') || '无';
          errors.push(`Xbox 端不存在第 ${m.from} 栏（可用槽位：${available}）`);
          continue;
        }
        const destName = `user${m.to}.dat`;
        const dest = path.join(steamPath || '', destName);
        if (!steamPath || !fs.existsSync(dest)) {
          errors.push(`Steam 端不存在第 ${m.to} 栏（${destName}）。请先在游戏内新建该栏位存档后再移植——工具不会凭空创建槽位文件。`);
          continue;
        }
        plan.push({ from: m.from, to: m.to, source: src.blobPath, dest, destName, sourceSize: src.size });
        if (includeBackups) {
          const bakSrc = srcOf(m.from, 'backup');
          if (bakSrc) {
            const bakName = `user${m.to}.dat.bak1`;
            plan.push({ from: m.from, to: m.to, source: bakSrc.blobPath, dest: path.join(steamPath, bakName), destName: bakName, sourceSize: bakSrc.size, backup: true });
          } else {
            notes.push(`第 ${m.from} 栏在 Xbox 端没有备份容器（restore），已跳过备份同步`);
          }
        }
      }
      if (errors.length) return res.status(400).json({ success: false, code: 'SLOT_NOT_FOUND', error: errors.join('；') });
      if (!steamPath || !fs.existsSync(steamPath)) return res.status(400).json({ success: false, error: `Steam 存档目录不存在：${steamPath}` });

      if (dryRun) {
        return res.json({ success: true, dryRun: true, direction, mappings: norm, plan, notes, warnings: [] });
      }

      let backupInfo = null;
      if (fs.existsSync(steamPath)) {
        backupInfo = await backupAndPrune(steamPath, gameId, 'steam', { restoreTargetPath: steamPath, direction: 'slot_migrate', gameName: game.name });
      }
      const landed = [];
      for (const p of plan) {
        copyFileAtomic(p.source, p.dest);
        try { fs.utimesSync(p.dest, new Date(), new Date()); } catch {}
        let md5Match = 'unchecked';
        try { md5Match = fileMd5(p.dest) === fileMd5(p.source); } catch {}
        landed.push({ name: p.destName, original: path.basename(p.source), size: fs.statSync(p.dest).size, path: p.dest, md5Match, backup: Boolean(p.backup), from: p.from, to: p.to });
      }
      const mainFiles = landed.filter(f => !f.backup);
      const mirrors = syncSteamCloudMirrors(mainFiles, steamPath, game.steamAppId);
      if (mirrors.length > 0) landed.push(...mirrors);
      const verify = buildVerify(null, {
        files: landed,
        targetPath: steamPath,
        note: '槽位移植完成：仅写入选定栏位，其余栏位未动。MD5 对比结果见明细（未校验项不代表一致）。存档能否被游戏读取，需启动游戏读档确认一次。',
      });
      return res.json({
        success: true,
        message: `完成槽位移植：${norm.map(m => `源第${m.from}栏 → 目标第${m.to}栏`).join('、')}`,
        warnings: [
          '如果启动游戏时弹出云同步冲突选择框，请务必选择「使用本地存档」。',
          ...(mirrors.length > 0 ? [`已同步 ${mirrors.length} 个 Steam 云镜像，防止云同步回滚。`] : []),
        ],
        backup: backupInfo, verify, plan, notes,
        result: { written: landed.filter(f => !f.backup).length, mirrors: mirrors.length },
      });
    }

    // ---- Steam → Xbox：源 = user{from}.dat；目标 = save{to} 容器的现有 blob ----
    const srcOfSteam = (slotNo) => steamSlots.find(s => s.kind === 'slot' && s.slotNo === slotNo) || null;
    const dstOfXbox = (slotNo, kind) => xboxSlots.find(s => s.kind === kind && s.slotNo === slotNo) || null;
    const plan = [];
    const errors = [];
    const notes = [];
    for (const m of norm) {
      const src = srcOfSteam(m.from);
      if (!src) {
        const available = steamSlots.filter(s => s.kind === 'slot' && s.slotNo).map(s => s.slotNo).join('、') || '无';
        errors.push(`Steam 端不存在第 ${m.from} 栏（可用槽位：${available}）`);
        continue;
      }
      const dst = dstOfXbox(m.to, 'slot');
      if (!dst) {
        errors.push(`Xbox 端不存在第 ${m.to} 栏容器（save${m.to}）。请先在 Xbox 端启动游戏创建该栏位。`);
        continue;
      }
      plan.push({ from: m.from, to: m.to, source: src.abs, container: dst.container, logicalFileName: dst.logicalFileName, dest: dst.blobPath, sourceSize: src.size });
      if (includeBackups) {
        const bakSrc = steamSlots.find(s => s.kind === 'backup' && s.slotNo === m.from && /\.bak/i.test(s.name));
        const dstBak = dstOfXbox(m.to, 'backup');
        if (bakSrc && dstBak) {
          plan.push({ from: m.from, to: m.to, source: bakSrc.abs, container: dstBak.container, logicalFileName: dstBak.logicalFileName, dest: dstBak.blobPath, sourceSize: bakSrc.size, backup: true });
        } else {
          notes.push(`第 ${m.from} 栏的备份在某一端缺失，已跳过备份同步`);
        }
      }
    }
    if (errors.length) return res.status(400).json({ success: false, code: 'SLOT_NOT_FOUND', error: errors.join('；') });
    if (!steamPath || !fs.existsSync(steamPath)) return res.status(400).json({ success: false, error: `Steam 存档目录不存在：${steamPath}` });
    if (!xboxPath || !hasExistingWgsStructure(xboxPath)) {
      return res.status(400).json({ success: false, error: 'Xbox 端还没有该游戏生成的 WGS 结构，请先启动一次游戏。' });
    }

    if (dryRun) {
      return res.json({ success: true, dryRun: true, direction, mappings: norm, plan, notes, warnings: [] });
    }

    let backupInfo = null;
    if (fs.existsSync(xboxPath)) {
      backupInfo = await backupAndPrune(xboxPath, gameId, 'xbox', { restoreTargetPath: xboxPath, direction: 'slot_migrate', gameName: game.name });
    }
    const inputFiles = plan.map(p => ({ fileName: path.basename(p.source), filePath: p.source }));
    const explicitMappings = plan.map(p => ({ container: p.container, logicalFileName: p.logicalFileName, sourceFilePath: p.source }));
    const r = updateWgsInPlace(inputFiles, xboxPath, { explicitMappings });
    if (r.failedMappings && r.failedMappings.length > 0) {
      return res.status(400).json({ success: false, code: 'SLOT_NOT_FOUND', error: '部分槽位映射在 Xbox 结构中找不到目标（结构可能在扫描后变化），已取消写入。' });
    }
    const blobs = r.updated.map(u => {
      const exists = Boolean(u.blobPath && fs.existsSync(u.blobPath));
      const sizeOk = exists && fs.statSync(u.blobPath).size === u.size;
      let md5Match = 'unchecked';
      if (exists && u.srcMd5) md5Match = fileMd5(u.blobPath) === u.srcMd5;
      return { name: `${u.container} / ${u.logicalFileName}`, source: u.sourceFileName, exists, sizeOk, md5Match, blobPath: u.blobPath, size: u.size };
    });
    const verify = {
      ok: blobs.length > 0 && blobs.every(b => b.exists && b.sizeOk && b.md5Match !== false) && fs.existsSync(path.join(xboxPath, 'containers.index')),
      hashUnchecked: blobs.some(b => b.md5Match === 'unchecked'),
      targetPath: xboxPath,
      mode: 'in-place',
      containers: r.containersCount,
      indexExists: fs.existsSync(path.join(xboxPath, 'containers.index')),
      blobs,
      skippedContainers: r.skippedContainers,
      unusedSteamFiles: r.unusedSteamFiles,
      historyBackups: r.historyBackups,
      note: '槽位移植完成：仅写入选定的容器栏位，其余容器（含 sharedData 全局容器）未动，容器名/GUID/清单未改。存档能否被游戏读取，需启动游戏读档确认一次。',
    };
    return res.json({
      success: true,
      message: `完成槽位移植：${norm.map(m => `源第${m.from}栏 → 目标第${m.to}栏`).join('、')}`,
      warnings: ['若首次启动弹出云同步冲突选择框，请务必选择「使用本地存档」。'],
      backup: backupInfo, verify, plan, notes,
      result: r,
    });
  } catch (err) {
    console.error('Slot migrate Error:', err);
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Choose a Windows folder for the manual converter.
app.post('/api/pick-folder', (req, res) => {
  if (process.platform !== 'win32') {
    return res.status(400).json({ success: false, error: '文件夹选择器仅支持 Windows' });
  }
  try {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$d.Description = \'请选择目录\'',
      '$d.ShowNewFolderButton = $true',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($d.SelectedPath) }'
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true });
    let output = '';
    let error = '';
    child.stdout.on('data', data => { output += data.toString(); });
    child.stderr.on('data', data => { error += data.toString(); });
    child.on('close', code => {
      if (code !== 0) return res.status(500).json({ success: false, error: error.trim() || '无法打开文件夹选择器' });
      res.json({ success: true, path: output.trim() });
    });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Choose a single save FILE on Windows (OpenFileDialog).
app.post('/api/pick-file', (req, res) => {
  if (process.platform !== 'win32') {
    return res.status(400).json({ success: false, error: '文件选择器仅支持 Windows' });
  }
  try {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.OpenFileDialog',
      '$d.Title = \'请选择存档文件\'',
      '$d.Filter = \'存档文件 (*.dat;*.sav;*.json;*.sfs;*.bin;*.save;*.gsv;*.hg;*.csk;*.wld;*.plr;*.sjson)|*.dat;*.sav;*.json;*.sfs;*.bin;*.save;*.gsv;*.hg;*.csk;*.wld;*.plr;*.sjson|所有文件 (*.*)|*.*\'',
      '$d.CheckFileExists = $true',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($d.FileName) }'
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true });
    let output = '';
    let error = '';
    child.stdout.on('data', data => { output += data.toString(); });
    child.stderr.on('data', data => { error += data.toString(); });
    child.on('close', code => {
      if (code !== 0) return res.status(500).json({ success: false, error: error.trim() || '无法打开文件选择器' });
      res.json({ success: true, path: output.trim() });
    });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Backup restore/delete/open
app.post('/api/backups/restore', async (req, res) => {
  try {
    const { backupPath, targetFolderPath } = req.body || {};
    const result = await restoreBackup(backupPath, targetFolderPath);
    res.json({ success: true, result });
  } catch (err) {
    res.status(400).json({ success: false, error: friendlyError(err) });
  }
});

app.delete('/api/backups', (req, res) => {
  try {
    const result = deleteBackup(req.body?.backupPath);
    res.json({ success: true, result });
  } catch (err) {
    res.status(400).json({ success: false, error: friendlyError(err) });
  }
});

app.post('/api/backups/open', (req, res) => {
  try {
    const backupPath = req.body?.backupPath;
    if (!backupPath || !fs.existsSync(backupPath)) return res.status(400).json({ success: false, error: '备份文件不存在' });
    execFile('explorer.exe', [`/select,"${backupPath}"`]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Restore using the directory recorded in the backup's sidecar (one-click rollback).
app.post('/api/backups/restore-auto', async (req, res) => {
  try {
    const { backupPath } = req.body || {};
    const result = await restoreBackupAuto(backupPath);
    res.json({ success: true, result });
  } catch (err) {
    res.status(400).json({ success: false, error: friendlyError(err) });
  }
});

// API: 设置读写。GET 永不回传 API Key 明文，只回 hint。
app.get('/api/settings', (req, res) => {
  try {
    res.json({ success: true, settings: getPublicSettings() });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: 环境自检 — 启动时告诉前端 Steam / Xbox 是否被正确探测到。
// 前端据此在顶部显示可操作的提示条（而不是让用户对着空列表猜）。
app.get('/api/env', (req, res) => {
  try {
    const steamEnv = getSteamEnvironment();
    const packagesRoot = getXboxPackagesDir();
    let packageCount = 0;
    try {
      if (fs.existsSync(packagesRoot)) {
        packageCount = fs.readdirSync(packagesRoot).length;
      }
    } catch {
      // 无权限读取时保持 0，detected 仍以目录存在为准
    }
    const settings = readSettings();
    res.json({
      success: true,
      env: {
        steam: {
          detected: Boolean(steamEnv.steamDetected),
          dirs: steamEnv.steamDirs || [],
          userCount: steamEnv.steamUserCount || 0,
          override: settings.paths?.steamRoot || '',
        },
        xbox: {
          detected: fs.existsSync(packagesRoot),
          packagesRoot,
          packageCount,
          override: settings.paths?.xboxPackagesRoot || '',
        },
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: PCGamingWiki 存档路径数据包（可选，默认不联网）。
// API: PGS（新形态）存档 —— 只读枚举 / 完整备份 / 提取 ContainersRoot。
app.get('/api/pgs/roots', (req, res) => {
  try {
    res.json({ success: true, roots: enumeratePgsUserRoots() });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

app.post('/api/pgs/export', (req, res) => {
  const { userRoot, outputDir, snapshotId } = req.body || {};
  if (!userRoot || !outputDir) return res.status(400).json({ success: false, error: '请提供 userRoot 与 outputDir' });
  try {
    res.json({ success: true, result: exportPgsBackup(userRoot, outputDir, snapshotId) });
  } catch (err) {
    res.status(400).json({ success: false, error: friendlyError(err) });
  }
});

app.post('/api/pgs/extract', (req, res) => {
  const { userRoot, outputDir, snapshotId } = req.body || {};
  if (!userRoot || !outputDir) return res.status(400).json({ success: false, error: '请提供 userRoot 与 outputDir' });
  try {
    res.json({ success: true, result: extractPgsContainers(userRoot, outputDir, snapshotId) });
  } catch (err) {
    res.status(400).json({ success: false, error: friendlyError(err) });
  }
});

app.get('/api/pcgw/status', (req, res) => {
  try {
    res.json({ success: true, ...getPcgwStatus() });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

app.post('/api/pcgw/sync', (req, res) => {
  // 启动后台同步并立即返回；UI 轮询 /status 显示真实阶段。
  void syncPcgwBundle();
  res.json({ success: true, started: true });
});

app.delete('/api/pcgw', (req, res) => {
  try {
    res.json({ success: true, ...clearPcgwCache() });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

app.put('/api/settings', (req, res) => {
  try {
    writeSettings(req.body || {});
    res.json({ success: true, settings: getPublicSettings() });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: 测试 AI 连通性（设置页「测试连接」按钮）。
// 接受表单当前值，未保存也能验证；缺省字段回落到已保存配置。
app.post('/api/settings/test-ai', async (req, res) => {
  try {
    const { baseUrl, model, apiKey, timeoutMs } = req.body || {};
    const result = await testAiConnection({ baseUrl, model, apiKey, timeoutMs });
    res.json({ success: true, ...result });
  } catch (err) {
    const code = err instanceof AiError ? err.code : 'AI_UNKNOWN';
    res.status(400).json({ success: false, error: err.message || friendlyError(err), code });
  }
});

// API: AI 失败诊断 — 用户手动触发，输入是一次移植失败的现场上下文。
// 带 sessionId 时追加到该会话；不带时新建会话。
app.post('/api/ai/explain-failure', async (req, res) => {
  try {
    const context = req.body?.context || {};
    const messages = req.body?.messages;
    const logs = req.body?.logs;
    const sessionIdReq = req.body?.sessionId || null;
    // 通用问答：没有失败现场时，问题本身就是首轮 user 消息
    const question = req.body?.question || null;
    const result = await explainFailure(context, { messages, logs, question });

    // 落盘：带 sessionId 追加轮次；否则新建会话（旧行为：只记首轮）
    let sessionId = null;
    try {
      const isFollowUp = Array.isArray(messages) && messages.length > 0;
      const lastUserMsg = isFollowUp
        ? [...messages].reverse().find(m => m?.role === 'user')?.content
        : question;
      if (sessionIdReq || !isFollowUp) {
        const session = appendAiHistory({
          sessionId: sessionIdReq,
          context,
          question: lastUserMsg || null,
          answer: result.text,
          model: result.model,
          title: req.body?.title || null,
          replaceTurns: req.body?.replaceTurns === true,
          usage: result.usage || null,
          contextTruncated: Boolean(result.contextTruncated),
        });
        sessionId = session?.id || null;
      }
    } catch {
      // 历史写入失败不影响本次回答
    }

    res.json({ success: true, ...result, sessionId });
  } catch (err) {
    const code = err instanceof AiError ? err.code : 'AI_UNKNOWN';
    res.status(400).json({ success: false, error: err.message || friendlyError(err), code });
  }
});

// API: AI 诊断会话列表
// API: AI 失败诊断（SSE 流式）——逐 token 推送，结束时落盘同一会话。
app.post('/api/ai/explain-failure/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  const context = req.body?.context || {};
  const messages = req.body?.messages;
  const logs = req.body?.logs;
  const sessionIdReq = req.body?.sessionId || null;
  const question = req.body?.question || null;
  try {
    const result = await explainFailure(context, {
      messages, logs, question,
      onDelta: (delta) => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify({ delta })}\n\n`);
      },
    });
    let sessionId = null;
    try {
      const isFollowUp = Array.isArray(messages) && messages.length > 0;
      const lastUserMsg = isFollowUp
        ? [...messages].reverse().find((m) => m?.role === 'user')?.content
        : question;
      if (sessionIdReq || !isFollowUp) {
        const session = appendAiHistory({
          sessionId: sessionIdReq,
          context,
          question: lastUserMsg || null,
          answer: result.text,
          model: result.model,
          title: req.body?.title || null,
          replaceTurns: req.body?.replaceTurns === true,
          usage: result.usage || null,
          contextTruncated: Boolean(result.contextTruncated),
        });
        sessionId = session?.id || null;
      }
    } catch { /* 历史写入失败不影响本次回答 */ }
    res.write(`data: ${JSON.stringify({
      done: true, text: result.text, model: result.model,
      usage: result.usage || null, contextTruncated: Boolean(result.contextTruncated), sessionId,
    })}\n\n`);
  } catch (err) {
    const code = err instanceof AiError ? err.code : 'AI_UNKNOWN';
    res.write(`data: ${JSON.stringify({ error: err.message || friendlyError(err), code })}\n\n`);
  }
  res.end();
});

app.get('/api/ai/history', (req, res) => {
  try {
    res.json({ success: true, history: listAiHistory() });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

app.get('/api/ai/history/:id', (req, res) => {
  try {
    const entry = getAiHistoryEntry(req.params.id);
    if (!entry) return res.status(404).json({ success: false, error: '记录不存在' });
    res.json({ success: true, entry });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// 重命名 / 置顶
app.patch('/api/ai/history/:id', (req, res) => {
  try {
    const session = updateAiHistory(req.params.id, req.body || {});
    if (!session) return res.status(404).json({ success: false, error: '记录不存在' });
    res.json({ success: true, session });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// 导出 Markdown
app.get('/api/ai/history/:id/export', (req, res) => {
  try {
    const session = getAiHistoryEntry(req.params.id);
    if (!session) return res.status(404).json({ success: false, error: '记录不存在' });
    const md = exportAiSessionMarkdown(session);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ai-session-${session.id}.md"`);
    res.send(md);
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

app.delete('/api/ai/history/:id', (req, res) => {
  try {
    const ok = deleteAiHistory(req.params.id);
    if (!ok) return res.status(404).json({ success: false, error: '记录不存在' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

app.delete('/api/ai/history', (req, res) => {
  try {
    clearAiHistory();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Manual WGS Extraction
app.post('/api/manual/extract', (req, res) => {
  const { wgsFolderPath, outputFolderPath } = req.body;
  if (!wgsFolderPath || !outputFolderPath) {
    return res.status(400).json({ success: false, error: 'Missing folder paths' });
  }

  try {
    const result = extractWgsToFolder(wgsFolderPath, outputFolderPath);
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Manual WGS Packing (advanced tool). Goes through the same
// structure-preserving writer as the migration routes, and backs up the target
// first — this route used to call the destructive rebuild with no backup at all.
app.post('/api/manual/pack', async (req, res) => {
  const { inputFolderPath, targetWgsFolderPath, packageName, allowRebuild } = req.body;
  if (!inputFolderPath || !targetWgsFolderPath) {
    return res.status(400).json({ success: false, error: 'Missing folder paths' });
  }

  try {
    if (sendPreflightError(res, await preflightWrite({ targetSide: 'xbox' }))) return;

    const files = fs.readdirSync(inputFolderPath)
      .filter(f => fs.statSync(path.join(inputFolderPath, f)).isFile())
      .map(f => ({ fileName: f, filePath: path.join(inputFolderPath, f) }));

    if (files.length === 0) {
      return res.status(400).json({ success: false, error: `来源目录中未找到有效文件：${inputFolderPath}` });
    }

    let backupInfo = null;
    if (fs.existsSync(targetWgsFolderPath)) {
      backupInfo = await backupAndPrune(targetWgsFolderPath, 'manual-pack', 'xbox', { restoreTargetPath: targetWgsFolderPath, direction: 'pack', gameName: null });
    }

    const { result, verify, refused, rebuilt } = writeSteamToXbox(files, targetWgsFolderPath, {
      packageName: packageName || 'ManualPackage',
      allowRebuild: allowRebuild === true,
    });
    if (refused) return res.status(400).json({ success: false, code: 'BYTE_INCOMPATIBLE', error: refused });
    res.json({
      success: true,
      backup: backupInfo,
      verify,
      result,
      warnings: rebuilt ? ['实验性从零构建：容器名按文件名推断，游戏可能读不到；请启动游戏读档确认，异常时用备份恢复。'] : [],
    });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Side-AGNOSTIC save copy. Source and target each carry their own
// (independently resolved) side, so the same endpoint covers four cases:
//   xbox  -> xbox   (multi-user, multi-instance, WGS backup/restore)
//   steam -> steam  (cross-account, cross-machine restore, manual mirroring)
//   xbox  -> steam  (异端提取)
//   steam -> xbox   (异端打包)
// The WGS writer is end-agnostic: Steam files fed into an Xbox target still
// go through the universal slot-matching contract.
app.post('/api/copy-save', async (req, res) => {
  const { sourcePath, sourceSide, targetPath, targetSide, targetSteamAppId } = req.body || {};
  if (!sourcePath || !targetPath || !sourceSide || !targetSide) {
    return res.status(400).json({ success: false, error: '请同时提供 sourcePath、sourceSide、targetPath、targetSide' });
  }
  if (!['xbox', 'steam'].includes(sourceSide) || !['xbox', 'steam'].includes(targetSide)) {
    return res.status(400).json({ success: false, error: 'sourceSide / targetSide 必须为 xbox 或 steam' });
  }
  // Same guards as /api/migrate: arbitrary-path copies must not run while the
  // game or the target side's cloud client is alive.
  if (sendPreflightError(res, await preflightWrite({ targetSide }))) return;
  try {
    if (path.resolve(sourcePath) === path.resolve(targetPath)) {
      return res.status(400).json({ success: false, error: '源目录与目标目录相同，复制没有意义。' });
    }
  } catch {}

  try {
    let backupInfo = null;

    if (sourceSide === 'xbox' && targetSide === 'xbox') {
      const idxPath = path.join(sourcePath, 'containers.index');
      if (!fs.existsSync(sourcePath) || !fs.existsSync(idxPath)) {
        return res.status(400).json({ success: false, error: `源 WGS 目录无效或缺少 containers.index：${sourcePath}` });
      }
      if (!hasExistingWgsStructure(targetPath)) {
        return res.status(400).json({ success: false, error: `目标 WGS 目录还没有该游戏自己生成的存档结构。工具不凭文件名猜测并新建容器（那是游戏读不到存档的主要原因），请先启动一次游戏让 Xbox 端生成结构。` });
      }
      if (fs.existsSync(targetPath)) {
        backupInfo = await backupAndPrune(targetPath, 'copy-xbox-xbox', 'xbox', { restoreTargetPath: targetPath, direction: 'xbox_to_xbox', gameName: null });
      }
      const { parseContainersIndexDetailed, parseContainerFolderFiles } = await import('./wgsEngine.js');
      const detailed = parseContainersIndexDetailed(path.join(sourcePath, 'containers.index'));
      const inputFiles = [];
      for (const c of detailed.containers) {
        const srcDir = path.join(sourcePath, c.guidHex);
        for (const m of parseContainerFolderFiles(srcDir)) {
          if (m.blobPath) inputFiles.push({ fileName: m.logicalFileName, filePath: m.blobPath });
        }
      }
      const { result, verify, refused } = writeSteamToXbox(inputFiles, targetPath, { byteIncompatible: false });
      if (refused) return res.status(400).json({ success: false, code: 'BYTE_INCOMPATIBLE', error: refused });
      return res.json({
        success: true,
        message: `完成 Xbox→Xbox 同端复制（${result.updated.length} 个槽位已写入目标容器）。`,
        warnings: [
          '同端复制常用于多账号切换、备份恢复或 WGS 实例迁移；操作前已自动备份目标目录。',
          '若首次启动弹出云同步冲突选择框，请务必选择「使用本地存档」。',
        ],
        backup: backupInfo,
        verify,
        result,
      });
    }

    if (sourceSide === 'steam' && targetSide === 'steam') {
      if (!fs.existsSync(sourcePath)) {
        return res.status(400).json({ success: false, error: `源目录不存在：${sourcePath}` });
      }
      const files = listFilesShallow(sourcePath);
      if (files.length === 0) {
        return res.status(400).json({ success: false, error: `源目录中没有任何文件：${sourcePath}` });
      }
      if (fs.existsSync(targetPath)) {
        backupInfo = await backupAndPrune(targetPath, 'copy-steam-steam', 'steam', { restoreTargetPath: targetPath, direction: 'steam_to_steam', gameName: null });
      } else {
        fs.mkdirSync(targetPath, { recursive: true });
      }
      const landed = [];
      for (const f of files) {
        const dest = path.join(targetPath, path.basename(f));
        copyFileAtomic(f, dest);
        try { fs.utimesSync(dest, new Date(), new Date()); } catch {}
        let md5Match = 'unchecked';
        try { md5Match = fileMd5(dest) === fileMd5(f); } catch {}
        landed.push({ name: path.basename(f), original: path.basename(f), size: fs.statSync(dest).size, path: dest, md5Match });
      }
      const mirrors = syncSteamCloudMirrors(landed, targetPath, targetSteamAppId);
      if (mirrors.length > 0) landed.push(...mirrors);
      const verify = buildVerify(null, {
        files: landed,
        targetPath,
        note: '文件已复制到目标 Steam 存档目录；同名云镜像（如 userdata\\<账号>\\<appid>\\remote\\ 中的文件）也已同步更新。MD5 对比结果见明细（未校验项不代表一致）。',
      });
      return res.json({
        success: true,
        message: `完成 Steam→Steam 同端复制（${landed.length - mirrors.length} 个文件${mirrors.length ? ` + ${mirrors.length} 个云镜像` : ''}）。`,
        warnings: [
          '同端复制常用于多账号切换、跨机恢复或手动镜像。',
          '如果启动游戏时弹出云同步冲突选择框，请务必选择「使用本地存档」。',
          ...(mirrors.length > 0 ? [`已同步 ${mirrors.length} 个 Steam 云镜像（userdata\\<账号>\\${targetSteamAppId || '?'}\\remote），防止云同步回滚。`] : []),
        ],
        backup: backupInfo,
        verify,
        result: { copied: landed.length, mirrors: mirrors.length },
      });
    }

    if (sourceSide === 'xbox' && targetSide === 'steam') {
      const idxPath = path.join(sourcePath, 'containers.index');
      if (!fs.existsSync(sourcePath) || !fs.existsSync(idxPath)) {
        return res.status(400).json({ success: false, error: `源 WGS 目录无效或缺少 containers.index：${sourcePath}` });
      }
      if (fs.existsSync(targetPath)) {
        backupInfo = await backupAndPrune(targetPath, 'copy-xbox-steam', 'steam', { restoreTargetPath: targetPath, direction: 'xbox_to_steam', gameName: null });
      } else {
        fs.mkdirSync(targetPath, { recursive: true });
      }
      const result = extractWgsToFolder(sourcePath, targetPath);
      if (result.extractedFiles.length === 0) {
        return res.status(500).json({ success: false, error: '未能从 Xbox WGS 目录提取到任何存档文件。' });
      }
      const files = result.extractedFiles.map(f => {
        let md5Match = 'unchecked';
        if (f.md5 && f.size > 0 && fs.existsSync(f.extractedPath)) md5Match = fileMd5(f.extractedPath) === f.md5;
        return { name: f.logicalFileName, original: f.logicalFileName, size: f.size, path: f.extractedPath, md5Match };
      });
      const mirrors = syncSteamCloudMirrors(files, targetPath, targetSteamAppId);
      if (mirrors.length > 0) files.push(...mirrors);
      const verify = buildVerify(null, {
        files,
        targetPath,
        note: '已从 Xbox WGS 提取并写入目标 Steam 目录，尺寸非 0；MD5 对比结果见明细（未校验项不代表一致）。',
      });
      return res.json({
        success: true,
        message: `完成 Xbox→Steam 提取（${files.length - mirrors.length} 个文件${mirrors.length ? ` + ${mirrors.length} 个云镜像` : ''}）。`,
        warnings: [
          '如果启动游戏时弹出云同步冲突选择框，请务必选择「使用本地存档」。',
          ...(mirrors.length > 0 ? [`已同步 ${mirrors.length} 个 Steam 云镜像（userdata\\<账号>\\${targetSteamAppId || '?'}\\remote），防止云同步用旧镜像回滚。`] : []),
        ],
        backup: backupInfo,
        verify,
        result,
      });
    }

    if (sourceSide === 'steam' && targetSide === 'xbox') {
      if (!fs.existsSync(sourcePath)) {
        return res.status(400).json({ success: false, error: `源 Steam 目录不存在：${sourcePath}` });
      }
      const inputFiles = listFilesShallow(sourcePath).map(p => ({ fileName: path.basename(p), filePath: p }));
      if (inputFiles.length === 0) {
        return res.status(400).json({ success: false, error: `源目录中没有任何文件：${sourcePath}` });
      }
      if (!hasExistingWgsStructure(targetPath)) {
        return res.status(400).json({ success: false, error: `目标 WGS 目录还没有该游戏自己生成的存档结构。工具不凭文件名猜测并新建容器，请先在 Xbox 端启动一次游戏让游戏建立结构。` });
      }
      if (fs.existsSync(targetPath)) {
        backupInfo = await backupAndPrune(targetPath, 'copy-steam-xbox', 'xbox', { restoreTargetPath: targetPath, direction: 'steam_to_xbox', gameName: null });
      }
      const { result, verify, refused } = writeSteamToXbox(inputFiles, targetPath, { byteIncompatible: false });
      if (refused) return res.status(400).json({ success: false, code: 'BYTE_INCOMPATIBLE', error: refused });
      return res.json({
        success: true,
        message: `完成 Steam→Xbox 移植（${result.updated.length} 个槽位已写入目标容器）。`,
        warnings: [
          '若首次启动弹出云同步冲突选择框，请务必选择「使用本地存档」。',
        ],
        backup: backupInfo,
        verify,
        result,
      });
    }

    return res.status(400).json({ success: false, error: `不支持的复制方向：${sourceSide} → ${targetSide}` });
  } catch (err) {
    console.error('Copy-save Error:', err);
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Identify which game a user-selected save folder belongs to.
app.post('/api/identify-save', (req, res) => {
  const { savePath } = req.body || {};
  if (!savePath) {
    return res.status(400).json({ success: false, error: '请提供待识别的存档路径' });
  }
  try {
    const result = identifySavePath(savePath);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: 扫描文件夹 — 遍历子目录，识别已知游戏 + 列出未知存档
app.post('/api/scan-folder', (req, res) => {
  const { folderPath } = req.body || {};
  if (!folderPath) {
    return res.status(400).json({ success: false, error: '请提供要扫描的文件夹路径' });
  }
  try {
    if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
      return res.status(400).json({ success: false, error: '路径不存在或不是文件夹' });
    }

    const entries = fs.readdirSync(folderPath, { withFileTypes: true });
    const subdirs = entries.filter(e => e.isDirectory()).map(e => path.join(folderPath, e.name));

    // 如果选中的文件夹本身就是存档目录（没有子文件夹），也扫描它自己
    if (subdirs.length === 0) {
      subdirs.push(folderPath);
    }

    const results = [];
    for (const dir of subdirs) {
      try {
        // 收集该目录下的存档文件
        const files = fs.readdirSync(dir, { withFileTypes: true })
          .filter(e => e.isFile())
          .map(e => {
            const fp = path.join(dir, e.name);
            const stat = fs.statSync(fp);
            return { name: e.name, size: stat.size, modified: stat.mtime.toISOString() };
          });

        if (files.length === 0) continue;

        // identifySavePath returns { side, matches:[{id,name,...}] }, not
        // flat gameId/gameName fields. Use the top match so scanned rows can
        // be resolved to both ends by the UI.
        const identified = identifySavePath(dir);
        const topMatch = identified && identified.matches && identified.matches[0];
        let counterpartForScan = null;
        if (topMatch) {
          try { counterpartForScan = resolveCounterpartPath(topMatch.id); } catch {}
        }
        const entry = {
          folderPath: dir,
          files,
          matchedGameId: topMatch ? topMatch.id : null,
          matchedGameName: topMatch ? topMatch.name : null,
          steamSavePath: counterpartForScan?.steamSavePath || null,
          xboxWgsPath: counterpartForScan?.xboxWgsPath || null,
        };

        addScannedGame(entry);
        results.push(entry);
      } catch {
        // 跳过无法读取的子目录
      }
    }

    res.json({ success: true, games: results, total: results.length });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: 扫描结果列表
app.get('/api/scanned-games', (req, res) => {
  try {
    res.json({ success: true, games: getScannedGames() });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: 删除单条扫描结果
app.delete('/api/scanned-games/:id', (req, res) => {
  try {
    const ok = deleteScannedGame(req.params.id);
    if (!ok) return res.status(404).json({ success: false, error: '记录不存在' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: 清空扫描结果
app.delete('/api/scanned-games', (req, res) => {
  try {
    clearScannedGames();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: Read-only portability prediction ("移植测试 / 预演"). Runs the EXACT
// dry-run matching the real migration would use, so a green verdict and the
// actual write can never disagree. No bytes are written, ever.
app.post('/api/portability-report', (req, res) => {
  const { gameId, customSteamPath, customXboxPath } = req.body || {};
  if (!gameId) {
    return res.status(400).json({ success: false, error: '请提供 gameId' });
  }
  try {
    const gamesData = scanInstalledGames();
    const game = gamesData.games.find(g => g.id === gameId);
    if (!game) {
      return res.status(404).json({ success: false, error: '未找到该游戏（可能未在本机检测到）' });
    }
    const steamPath = customSteamPath || game.steamSavePath;
    const xboxPath = customXboxPath || game.xboxWgsPath;
    const s2x = predictSteamToXbox(game, steamPath, xboxPath);
    const x2s = predictXboxToSteam(game, steamPath, xboxPath);
    res.json({
      success: true,
      game: {
        id: game.id,
        name: game.name,
        category: game.category,
        needsConversionTool: game.needsConversionTool || null,
        accountBound: Boolean(game.accountBound),
        identifyOnly: game.category === 'C',
      },
      steamPath,
      xboxPath,
      steamToXbox: s2x,
      xboxToSteam: x2s,
      note: '预演结果：写入是否落对槽位已验证（同名/版本后缀/容器名三条名字派生通道），但游戏是否接受外来字节（加密/校验和/账号绑定）仍需进游戏读档确认一次。',
    });
  } catch (err) {
    console.error('Portability-report Error:', err);
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});


// API: Manual point-and-click migration between arbitrary Steam folder and
// arbitrary Xbox WGS folder — no preset game entry required. The user picks
// both folders; this validates them, backs up the target, and runs the
// matching WGS engine direction. Package name for packing is inferred from
// the WGS path (Packages\<PackageFamilyName> segment) when not provided.
app.post('/api/manual/migrate', async (req, res) => {
  const { steamPath, xboxPath, direction } = req.body || {};

  if (!steamPath || !xboxPath) {
    return res.status(400).json({ success: false, error: '请同时指定 Steam 存档目录与 Xbox WGS 目录' });
  }
  if (direction !== 'xbox_to_steam' && direction !== 'steam_to_xbox') {
    return res.status(400).json({ success: false, error: '无效的移植方向' });
  }

  // Cloud-overwrite guard — same shared preflight as /api/migrate.
  const manualTargetSide = direction === 'xbox_to_steam' ? 'steam' : 'xbox';
  if (sendPreflightError(res, await preflightWrite({ targetSide: manualTargetSide }))) return;

  try {
    // One game-record lookup for both directions: rename maps, per-game write
    // rules and hard gates all follow the WGS folder the user picked.
    const manualGame = inferGameRecordFromWgsPath(xboxPath);
    if (manualGame && manualGame.steamXboxByteIncompatible) {
      return res.status(400).json({
        success: false,
        code: 'BYTE_INCOMPATIBLE',
        error: `《${manualGame.name}》${'该游戏经实测确认 Steam 与 Xbox 端存档字节格式不兼容（移植后游戏无法读取、启动黑屏），已阻止写入以保护你的存档。'}`
      });
    }
    const manualRefusal = migrationRefusalFor(manualGame);
    if (manualRefusal) {
      return res.status(400).json({
        success: false,
        code: 'CONVERSION_REQUIRED',
        error: `《${manualGame.name}》${manualRefusal}`
      });
    }

    if (direction === 'xbox_to_steam') {
      const indexPath = path.join(xboxPath, 'containers.index');
      if (!fs.existsSync(xboxPath) || !fs.existsSync(indexPath)) {
        return res.status(400).json({ success: false, error: `Xbox WGS 目录无效或缺少 containers.index：${xboxPath}` });
      }

      let backupInfo = null;
      if (fs.existsSync(steamPath)) {
        backupInfo = await backupAndPrune(steamPath, 'manual', 'steam', { restoreTargetPath: steamPath, direction, gameName: null });
      }

      const result = extractWgsToFolder(xboxPath, steamPath);

      if (result.extractedFiles.length === 0) {
        return res.status(500).json({ success: false, error: '未能从 Xbox WGS 目录提取到任何存档文件，请检查该游戏是否真的有本地存档。' });
      }

      // Audit report: landed name + size + MD5 match vs the source blob, then
      // universal Steam cloud-mirror sync (same save names under userdata).
      const files = result.extractedFiles.map(f => {
        let md5Match = 'unchecked';
        if (f.md5 && f.size > 0 && fs.existsSync(f.extractedPath)) {
          md5Match = fileMd5(f.extractedPath) === f.md5;
        }
        return { name: f.logicalFileName, original: f.logicalFileName, size: f.size, path: f.extractedPath, md5Match };
      });
      const mirrors = syncSteamCloudMirrors(files, steamPath, (manualGame || {}).steamAppId);
      if (mirrors.length > 0) files.push(...mirrors);
      const verify = buildVerify(null, {
        files,
        targetPath: steamPath,
        note: '文件已写入指定 Steam 存档目录且尺寸非 0；MD5 对比结果见明细（未校验项不代表一致）。存档能否被游戏读取，需启动游戏读档确认一次。'
      });

      return res.json({
        success: true,
        message: `成功从 Xbox 提取并移植 ${result.extractedFiles.length} 个存档文件至 Steam 目录！`,
        warnings: [
          '移植时已要求退出 Steam；现在重新打开 Steam 即可。启动游戏后 Steam 会自动把新存档上传为云端最新版。',
          '如果启动游戏时弹出云同步冲突选择框，请务必选择「使用本地存档」，避免云端旧存档覆盖刚移植的文件。',
          ...steamCloudWarnings(steamPath),
          ...(mirrors.length > 0 ? [`已同步 ${mirrors.length} 个 Steam 云镜像中的同名存档（userdata\\<账号>\\${(manualGame || {}).steamAppId || '?'}\\remote），防止云同步用旧镜像回滚。`] : []),
          ...(manualGame && manualGame.accountBound ? ['注意：该游戏为在线服务类，存档与微软/游戏账号绑定——只移植你自己账号的存档，使用他人存档可能无法读档甚至有封号风险。'] : []),
        ],
        backup: backupInfo,
        verify,
        result
      });
    } else {
      if (!fs.existsSync(steamPath)) {
        return res.status(400).json({ success: false, error: `未找到 Steam 存档目录：${steamPath}` });
      }

      const filesInSteamDir = fs.readdirSync(steamPath)
        .filter(f => fs.statSync(path.join(steamPath, f)).isFile())
        .map(f => ({
          fileName: f,
          filePath: path.join(steamPath, f)
        }));

      if (filesInSteamDir.length === 0) {
        return res.status(400).json({ success: false, error: `Steam 存档目录中未找到有效文件：${steamPath}` });
      }

      let backupInfo = null;
      if (fs.existsSync(xboxPath)) {
        backupInfo = await backupAndPrune(xboxPath, 'manual', 'xbox', { restoreTargetPath: xboxPath, direction, gameName: null });
      }

      const { result, verify, refused } = writeSteamToXbox(filesInSteamDir, xboxPath);
      // writeSteamToXbox refuses to write when the target has no game-generated
      // WGS structure. Ignoring `refused` here reported "写入成功" with verify:null,
      // which graded as needs-review and hid the fact that nothing was written.
      if (refused) {
        return res.status(400).json({ success: false, code: 'BYTE_INCOMPATIBLE', error: refused });
      }

      return res.json({
        success: true,
        message: '成功将 Steam 存档写入 Xbox 目录！',
        warnings: [
          '首次启动 Xbox 游戏时请留意云同步冲突提示。若出现选择框，请务必选择"使用本地存档"。',
          '建议先禁用云同步启动一次游戏确认存档无误，再恢复同步。'
        ],
        backup: backupInfo,
        verify,
        result
      });
    }
  } catch (err) {
    console.error('Manual Migration Error:', err);
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// API: List Backups
app.get('/api/backups', (req, res) => {
  try {
    const backups = listBackups();
    res.json({ success: true, backups });
  } catch (err) {
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// Fallback route for Single Page Application
if (fs.existsSync(distPath)) {
  app.get('*', (req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

// Export the configured app + PORT so electron/main.js can reuse it.
export { app, PORT };

// Only start listening when run directly via `node server/index.js` (not when
// imported by Electron). In Electron production, electron/main.js calls
// serverApp.listen() itself. In dev mode, `npm run server` runs this directly.
const isMainModule = !process.versions.electron;
if (isMainModule) {
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`[Xbox-Steam Migrator Backend] Running on http://localhost:${PORT}`);
  });
}
