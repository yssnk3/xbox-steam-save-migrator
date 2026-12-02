import fs from 'fs';
import path from 'path';
import { getSteamEnvironment } from './steamLocator.js';
import { getXboxPackagesDir } from './gameDetector.js';
import { lookupPcgw } from './pcgwBundle.js';

/**
 * 从「游戏本体安装目录」自动定位存档 — 「添加自定义游戏」的核心。
 *
 * 用户只知道自己装了游戏、不知道存档在哪，所以：
 *   1. 识别安装来源：Steam 库（祖先目录里有 steamapps/appmanifest_*.acf 且
 *      installdir 匹配）或 UWP 包（目录里有 AppxManifest.xml）；
 *   2. 有 Steam AppID → 直接查所有 userdata\<uid>\<appid>\remote（跨账号/跨库）；
 *   3. 没有则用游戏名变体扫常见存档根（Documents\My Games、%APPDATA%、
 *      %LOCALAPPDATA%、Saved Games、Documents）；
 *   4. UWP → 从 AppxManifest 的 Identity Name 推 PFN（Packages\<Name>_<hash>），
 *      定位 SystemAppData\wgs；
 *   5. 返回可直接持久化的 rel 路径（%STEAM_USERDATA% / %USERPROFILE% 形式），
 *      与 gameDetector 的解析规则完全对齐。
 *
 * 候选按证据强度排序：userdata AppID 直查 > 存档文件计分。
 */

const SAVE_EXT_RE = /\.(sav|data|es3|save|bin|sfs|gsv|hg|csk|wld|plr|sjson|esa|json|cfg|ini|ldb|bson|vdf)$/i;
const JUNK_FILE_RE = /^(steam_autocloud|remotecache|sharedconfig)\.vdf$|\.(tmp|log|txt|md|pdf|dll|exe|pak|assets|bundle|info|meta)$/i;
// 安装目录里应当跳过的非存档子目录
const INSTALL_SKIP_DIR_RE = /_Data$|^Licenses?$|^Plugins?$|^Wallpapers?|^redist|^CommonRedist|^ crack|^修改器|^addons?/i;
const MAX_NAME_VARIANTS = 6;

/** 解析 Steam appmanifest_*.acf 里的 appid / name / installdir（宽松 VDF 解析）。 */
export function parseAcfManifest(text) {
  const out = {};
  const appid = /"appid"\s*"(\d+)"/.exec(text);
  const name = /"name"\s*"((?:\\.|[^"\\])*)"/.exec(text);
  const installdir = /"installdir"\s*"((?:\\.|[^"\\])*)"/.exec(text);
  if (appid) out.appid = appid[1];
  if (name) out.name = name[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"').trim();
  if (installdir) out.installdir = installdir[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"').trim();
  return out;
}

function readAppxIdentity(installPath) {
  try {
    const xml = fs.readFileSync(path.join(installPath, 'AppxManifest.xml'), 'utf8');
    const identity = /<Identity\b[^>]*Name="([^"]+)"[^>]*Version/.exec(xml)
      || /<Identity\b[^>]*Name="([^"]+)"/.exec(xml);
    const displayName = /<DisplayName(?:[^>]*)>([^<]+)<\/DisplayName>/.exec(xml);
    const exe = /<Application\b[^>]*Executable="([^"]+)"/.exec(xml);
    return {
      identityName: identity ? identity[1] : null,
      displayName: displayName ? displayName[1] : null,
      executable: exe ? exe[1] : null,
    };
  } catch {
    return null;
  }
}

/** Packages\<Name>_<hash> 离线推断 PFN：目录名前缀匹配 + wgs 结构确认。
 *  返回的 wgsPath 一律落到 wgs\<XUID> 层（containers.index 所在层），与扫描器一致。 */
function findPfnByIdentity(identityName) {
  try {
    const packagesDir = getXboxPackagesDir();
    if (!fs.existsSync(packagesDir)) return [];
    const prefix = `${identityName}_`.toLowerCase();
    const hits = [];
    for (const entry of fs.readdirSync(packagesDir)) {
      if (!entry.toLowerCase().startsWith(prefix)) continue;
      const wgsRoot = path.join(packagesDir, entry, 'SystemAppData', 'wgs');
      if (!fs.existsSync(wgsRoot)) continue;
      // wgs 下是每账号一个 XUID 目录；取最近修改的那个（含 containers.index 优先）
      let best = wgsRoot;
      let bestM = 0;
      try {
        for (const sub of fs.readdirSync(wgsRoot)) {
          const p = path.join(wgsRoot, sub);
          try {
            if (!fs.statSync(p).isDirectory()) continue;
            const m = fs.statSync(path.join(p, 'containers.index')).mtimeMs || fs.statSync(p).mtimeMs;
            if (m >= bestM) { bestM = m; best = p; }
          } catch {}
        }
      } catch {}
      hits.push({ pfn: entry, wgsPath: best });
    }
    return hits;
  } catch {
    return [];
  }
}

function listExecutableNames(installPath) {
  try {
    return fs.readdirSync(installPath)
      .filter((f) => f.toLowerCase().endsWith('.exe') && !/crashhandler|uninstall|redist|setup|dxsetup/i.test(f))
      .map((f) => f.replace(/\.exe$/i, ''));
  } catch {
    return [];
  }
}

/** 存档目录打分：目录内（含一层子目录）存档样文件的数量。
 *  名字带 save/profile/slot 的子目录里的文件无条件计为存档（Unity 常见无扩展名存档）。 */
function scoreSaveDir(dir) {
  let count = 0;
  const saveNamed = /save|profile|slot|backup|存档/i;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isFile()) {
        if (!JUNK_FILE_RE.test(e.name) && (SAVE_EXT_RE.test(e.name) || saveNamed.test(e.name))) count++;
      } else if (e.isDirectory() && !/^cache|logs?|crash|i18n|lang/i.test(e.name)) {
        const dirIsSave = saveNamed.test(e.name);
        try {
          for (const f of fs.readdirSync(p)) {
            if (JUNK_FILE_RE.test(f)) continue;
            if (dirIsSave || SAVE_EXT_RE.test(f)) count++;
          }
        } catch {}
      }
    }
  } catch {}
  return count;
}

/** 生成游戏名变体：原始名、去商标符、去空格等，供目录名匹配。 */
export function nameVariants(...raws) {
  const out = [];
  const push = (v) => {
    if (!v) return;
    const clean = String(v).replace(/[™®©]/g, '').trim();
    if (clean && !out.includes(clean) && out.length < MAX_NAME_VARIANTS) out.push(clean);
    const noSpace = clean.replace(/\s+/g, '');
    if (noSpace && noSpace !== clean && !out.includes(noSpace) && out.length < MAX_NAME_VARIANTS) out.push(noSpace);
  };
  for (const r of raws) push(r);
  return out;
}

/**
 * 主入口：给定游戏本体目录，返回存档候选与可持久化字段。
 * @returns {{ ok: boolean, ...分析结果, error?: string }}
 */
export function analyzeInstallFolder(installPath) {
  const raw = String(installPath || '').trim();
  if (!raw) return { ok: false, error: '请提供游戏本体目录' };
  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return { ok: false, error: `目录不存在或不是文件夹：${resolved}` };
  }

  const result = {
    ok: true,
    installPath: resolved,
    source: 'unknown',
    name: path.basename(resolved),
    nameSource: 'folder',
    steamAppId: null,
    xboxPackageName: null,
    steamCandidates: [],
    xboxCandidates: [],
    processNames: listExecutableNames(resolved),
    isLikelySaveDir: false,
    hints: [],
  };

  // ---- 0) 用户可能直接选了存档目录：识别出来并提示改走识别面板 ----
  if (scoreSaveDir(resolved) >= 2) {
    result.isLikelySaveDir = true;
    result.hints.push('该目录看起来本身就是存档目录（有多个存档文件）。请改用「识别存档」面板直接选择它进行移植，无需注册自定义游戏。');
  }

  // ---- 1) Steam 库识别：向上找 steamapps/appmanifest_*.acf ----
  let steamEnv = null;
  try { steamEnv = getSteamEnvironment(); } catch { steamEnv = null; }
  const baseName = path.basename(resolved);
  let cursor = resolved;
  for (let depth = 0; depth < 4 && cursor; depth++) {
    const steamapps = path.join(cursor, 'steamapps');
    const manifestDir = fs.existsSync(steamapps) ? steamapps : null;
    if (manifestDir) {
      try {
        for (const f of fs.readdirSync(manifestDir)) {
          if (!/^appmanifest_\d+\.acf$/i.test(f)) continue;
          const meta = parseAcfManifest(fs.readFileSync(path.join(manifestDir, f), 'utf8'));
          if (meta.installdir && meta.installdir.toLowerCase() === baseName.toLowerCase()) {
            result.source = 'steam';
            result.steamAppId = meta.appid || null;
            if (meta.name) { result.name = meta.name; result.nameSource = 'acf'; }
            break;
          }
        }
      } catch {}
      if (result.source === 'steam') break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  // ---- 1b) Unity 识别：安装目录里的 <名>_Data\app.info（两行：公司、产品名）----
  // Unity 是独立/绿色版最常见的引擎；其存档在 LocalLow\<公司>\<产品>，
  // 公司名与游戏名往往不同，必须从 app.info 拿到公司名才扫得到。
  let unity = null;
  const unityDataDir = path.join(resolved, `${baseName}_Data`);
  const appInfoPath = path.join(unityDataDir, 'app.info');
  if (fs.existsSync(appInfoPath)) {
    try {
      const lines = fs.readFileSync(appInfoPath, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (lines.length >= 1) {
        unity = { company: lines[0], product: lines[1] || lines[0] };
        result.source = result.source === 'steam' ? result.source : 'unity';
        if (result.nameSource === 'folder') { result.name = unity.product; result.nameSource = 'unity'; }
      }
    } catch {}
  }

  // ---- 2) UWP 识别：AppxManifest.xml ----
  if (result.source !== 'steam') {
    const appx = readAppxIdentity(resolved);
    if (appx && appx.identityName) {
      result.source = 'uwp';
      if (appx.displayName) { result.name = appx.displayName; result.nameSource = 'manifest'; }
      const pfns = findPfnByIdentity(appx.identityName);
      for (const p of pfns) {
        result.xboxPackageName = result.xboxPackageName || p.pfn;
        result.xboxCandidates.push({
          pfn: p.pfn,
          wgsPath: p.wgsPath,
          evidence: `AppxManifest Identity "${appx.identityName}" → Packages\\${p.pfn}\\SystemAppData\\wgs`,
        });
      }
      if (appx.executable) result.processNames = [...new Set([appx.executable.replace(/\.exe$/i, ''), ...result.processNames])];
    }
  }

  // ---- 3) Steam 存档候选：AppID 直查 userdata ----
  const variants = nameVariants(result.name, baseName);
  if (steamEnv && result.steamAppId) {
    const roots = (steamEnv.userdataDirs && steamEnv.userdataDirs.length)
      ? steamEnv.userdataDirs
      : (steamEnv.userDataDir ? [steamEnv.userDataDir] : []);
    for (const root of roots || []) {
      try {
        for (const uid of fs.readdirSync(root)) {
          if (!/^\d+$/.test(uid)) continue;
          const remote = path.join(root, uid, String(result.steamAppId), 'remote');
          if (!fs.existsSync(remote)) continue;
          const score = scoreSaveDir(remote);
          result.steamCandidates.push({
            rel: `%STEAM_USERDATA%\\${result.steamAppId}\\remote`,
            abs: remote,
            evidence: `Steam userdata\\${uid}\\${result.steamAppId}\\remote（AppID 直查，含 ${score} 个存档样文件）`,
            score: 1000 + score,
          });
        }
      } catch {}
    }
  }

  // ---- 4) 按游戏名扫常见存档根 ----
  const NAME_ROOTS = [
    { base: '%USERPROFILE%\\Documents\\My Games', label: '文档\\My Games', boost: 5 },
    { base: '%USERPROFILE%\\AppData\\LocalLow', label: 'LocalLow', boost: 4 },
    { base: '%USERPROFILE%\\Saved Games', label: 'Saved Games', boost: 3 },
    { base: '%APPDATA%', label: 'Roaming', boost: 0 },
    { base: '%LOCALAPPDATA%', label: 'Local', boost: 0 },
    { base: '%USERPROFILE%\\Documents', label: '文档', boost: 1 },
  ];
  for (const { base, label, boost } of NAME_ROOTS) {
    for (const variant of variants) {
      const expanded = base.replace(/%([^%]+)%/g, (_, n) => process.env[n] || '');
      const dir = path.join(expanded, variant);
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      const score = scoreSaveDir(dir);
      if (score === 0) continue;
      result.steamCandidates.push({
        rel: `${base}\\${variant}`,
        abs: dir,
        evidence: `${label}\\${variant}（${score} 个存档样文件）`,
        score: score * 10 + boost,
      });
    }
  }

  // 排序 + 按 abs 去重
  const seen = new Set();
  result.steamCandidates = result.steamCandidates
    .sort((a, b) => b.score - a.score)
    .filter((c) => (seen.has(c.abs) ? false : (seen.add(c.abs), true)));

  // ---- 4b) LocalLow 双层（Unity 标准布局：LocalLow\<公司>\<产品>）----
  try {
    const localLow = path.join(process.env.USERPROFILE || '', 'AppData', 'LocalLow');
    if (fs.existsSync(localLow)) {
      const wanted = [...new Set([...variants, unity?.product || '', result.name].filter(Boolean))];
      for (const company of fs.readdirSync(localLow)) {
        const companyDir = path.join(localLow, company);
        try {
          if (!fs.statSync(companyDir).isDirectory()) continue;
          const companyMatches = unity && company.toLowerCase() === unity.company.toLowerCase();
          for (const v of wanted) {
            const dir = path.join(companyDir, v);
            if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
            const score = scoreSaveDir(dir);
            if (score === 0 && !companyMatches) continue;
            result.steamCandidates.push({
              rel: dir,
              abs: dir,
              evidence: `LocalLow\\${company}\\${path.basename(dir)}（Unity 存档布局${score ? `，${score} 个存档样文件` : ''}）`,
              score: score * 12 + 8 + (companyMatches ? 4 : 0),
            });
          }
        } catch {}
      }
    }
  } catch {}

  // ---- 4c) 安装目录内的存档簇（GOG/绿色版常见：SaveGame\、Saves\ 或根目录散落存档）----
  try {
    for (const e of fs.readdirSync(resolved, { withFileTypes: true })) {
      if (!e.isDirectory() || INSTALL_SKIP_DIR_RE.test(e.name)) continue;
      const sub = path.join(resolved, e.name);
      const score = scoreSaveDir(sub);
      if (score === 0) continue;
      result.steamCandidates.push({
        rel: sub,
        abs: sub,
        evidence: `安装目录内 ${e.name}\\（${score} 个存档样文件）`,
        score: score * 10 + 4,
      });
    }
    if (!result.isLikelySaveDir) {
      const rootScore = scoreSaveDir(resolved);
      if (rootScore > 0) {
        result.steamCandidates.push({
          rel: resolved,
          abs: resolved,
          evidence: `安装目录根（${rootScore} 个存档样文件，便携式存档）`,
          score: rootScore * 8 + 2,
        });
      }
    }
  } catch {}

  // ---- 5) PCGamingWiki 数据包候选（可选；仅当用户已下载紧凑缓存）----
  // 只做离线查表，不联网；路径为归一化后的候选，最终是否可用仍由存在性/解析决定。
  try {
    const pcgwRows = result.steamAppId ? lookupPcgw(result.steamAppId) : lookupPcgw(result.name);
    if (pcgwRows) {
      for (const row of pcgwRows) {
        if (result.steamCandidates.some((c) => c.rel === row.path || c.abs === row.path)) continue;
        result.steamCandidates.push({
          rel: row.path,
          abs: row.path,
          evidence: `PCGamingWiki 数据包（${row.config ? '配置' : '存档'}，槽 ${row.slot ?? '-'}）`,
          score: row.config ? 800 : 940,
          source: 'pcgw',
        });
      }
    }
  } catch {}

  // 排序 + 按 abs 去重（4b/4c/5 的新候选一并纳入）
  const seen2 = new Set();
  result.steamCandidates = result.steamCandidates
    .sort((a, b) => b.score - a.score)
    .filter((c) => (seen2.has(c.abs) ? false : (seen2.add(c.abs), true)));

  if (result.source === 'steam' && result.steamCandidates.length === 0) {
    result.hints.push('已识别为 Steam 游戏（AppID ' + result.steamAppId + '），但未在任何账号的 userdata 里找到它的云存档目录——该游戏可能把存档写在 Documents/Local 而不用 Steam Cloud，或本机尚未游玩过。');
  }
  if (result.source === 'uwp' && result.xboxCandidates.length === 0) {
    result.hints.push('已识别为 UWP 包，但本机 Packages 里没有它带 wgs 结构的数据目录——请先在 Xbox 端启动一次该游戏生成存档结构。');
  }
  if (result.steamCandidates.length === 0 && !result.isLikelySaveDir) {
    result.hints.push('未能自动定位存档：该游戏可能把存档放在非常规位置，或本机尚未游玩过。可先游玩一次存档后再重新探测，或展开「手动指定路径」直接填写。');
  }

  return result;
}
