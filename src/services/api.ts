import { GameItem, BackupItem, VerifyReport, IdentifiedInfo, PortabilityReport, XboxInstalledGame, XboxCloudSyncStopResult, FailureContext, AppSettings, AiExplanation, AppearanceSettings, EnvInfo, AiHistoryItem, AiSession } from '../types';

const API_BASE = typeof window !== 'undefined' && window.location.protocol === 'file:'
  ? 'http://localhost:3001'
  : '';

/** Failure raised by the backend, carrying the code/context the AI assistant needs. */
export class ApiError extends Error {
  code: string | null;
  context: FailureContext | null;
  constructor(message: string, code: string | null, context: FailureContext | null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.context = context;
  }
}

async function apiFetch(path: string, options?: RequestInit) {
  const res = await fetch(`${API_BASE}${path}`, options);
  const data = await res.json();
  if (!data.success) {
    // Preserve code + context so callers can branch and feed the AI assistant.
    throw new ApiError(
      data.error || 'Request failed',
      data.code || null,
      data.context || null,
    );
  }
  return data;
}

export async function fetchGames(): Promise<{ steamDetected: boolean; steamDirs?: string[]; steamUserCount?: number; games: GameItem[] }> {
  return apiFetch('/api/games');
}

export async function openFolder(folderPath: string) {
  return apiFetch('/api/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath }),
  });
}

export async function inspectSave(gameId: string) {
  return apiFetch('/api/inspect-save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gameId }),
  });
}

// Resolve both platform save paths for an identified game (auto-fill the
// counterpart side of a manual migration).
export async function resolveCounterpart(gameId: string) {
  return apiFetch('/api/resolve-counterpart', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gameId }),
  });
}

// One-shot: identify a source path, auto-fill the counterpart, and migrate.
export async function identifyAndMigrate(params: {
  sourcePath: string;
  direction: 'xbox_to_steam' | 'steam_to_xbox';
}): Promise<{
  success: boolean;
  message: string;
  identified?: IdentifiedInfo;
  warnings?: string[];
  backup?: { backupFileName: string } | null;
  verify?: VerifyReport;
  result?: any;
}> {
  return apiFetch('/api/identify-and-migrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}

export async function migrateSave(params: {
  gameId: string;
  direction: 'xbox_to_steam' | 'steam_to_xbox';
  customSteamPath?: string;
  customXboxPath?: string;
}): Promise<{
  success: boolean;
  message: string;
  warnings?: string[];
  backup?: { backupFileName: string } | null;
  verify?: VerifyReport;
  result?: any;
}> {
  return apiFetch('/api/migrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}

export async function fetchBackups(): Promise<BackupItem[]> {
  const data = await apiFetch('/api/backups');
  return data.backups;
}

export async function restoreBackupApi(backupPath: string, targetFolderPath: string) {
  return apiFetch('/api/backups/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupPath, targetFolderPath }),
  });
}

export async function deleteBackupApi(backupPath: string) {
  return apiFetch('/api/backups', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupPath }),
  });
}

export async function openBackupFolder(backupPath: string) {
  return apiFetch('/api/backups/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupPath }),
  });
}

export async function manualExtractWgs(wgsFolderPath: string, outputFolderPath: string) {
  return apiFetch('/api/manual/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wgsFolderPath, outputFolderPath }),
  });
}

export async function manualPackWgs(inputFolderPath: string, targetWgsFolderPath: string, packageName?: string, allowRebuild?: boolean) {
  return apiFetch('/api/manual/pack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ inputFolderPath, targetWgsFolderPath, packageName, allowRebuild }),
  });
}

export async function manualMigrateSave(params: {
  steamPath: string;
  xboxPath: string;
  direction: 'xbox_to_steam' | 'steam_to_xbox';
}): Promise<{
  success: boolean;
  message: string;
  warnings?: string[];
  backup?: { backupFileName: string } | null;
  verify?: VerifyReport;
  result?: any;
}> {
  return apiFetch('/api/manual/migrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}

// Side-agnostic copy: source and target each carry their own side, so the
// same endpoint covers all four cross-platform cases incl. same-side copies
// (multi-account / multi-instance / cross-machine restore).
export async function copySave(params: {
  sourcePath: string;
  sourceSide: 'xbox' | 'steam';
  targetPath: string;
  targetSide: 'xbox' | 'steam';
  targetSteamAppId?: string;
}): Promise<{
  success: boolean;
  message: string;
  warnings?: string[];
  backup?: { backupFileName: string } | null;
  verify?: VerifyReport;
  result?: any;
}> {
  return apiFetch('/api/copy-save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}

export async function identifySave(savePath: string) {
  return apiFetch('/api/identify-save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ savePath }),
  });
}

// Read-only portability prediction ("移植测试/预演"): dry-runs the real
// writer for both directions and reports what would land where without
// writing anything. Safe to call repeatedly.
export async function portabilityReport(params: {
  gameId: string;
  customSteamPath?: string;
  customXboxPath?: string;
}): Promise<PortabilityReport> {
  const data = await apiFetch('/api/portability-report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return data as unknown as PortabilityReport;
}

// Native dialogs: in the Electron build the renderer calls window.zcode
// (preload bridge → main process → dialog.showOpenDialog). That path shows
// the Windows folder/file picker in under 100ms, vs ~1s for the PowerShell +
// .NET Forms path the API fallback uses. The browser-mode fallback is kept
// so the dev server / non-Electron users still get a working picker.
declare global {
  interface Window { zcode?: { pickFolder: (opts?: any) => Promise<{ canceled: boolean; path?: string }>; pickFile: (opts?: any) => Promise<{ canceled: boolean; path?: string }>; openFolder: (p: string) => Promise<boolean>; isElectron: boolean } }
}

export async function pickFolder(opts: { title?: string; defaultPath?: string } = {}): Promise<string> {
  if (typeof window !== 'undefined' && window.zcode?.pickFolder) {
    const r = await window.zcode.pickFolder(opts);
    if (r.canceled || !r.path) throw new Error('已取消');
    return r.path;
  }
  const data = await apiFetch('/api/pick-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
  });
  return data.path;
}

export async function pickFile(opts: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] } = {}): Promise<string> {
  if (typeof window !== 'undefined' && window.zcode?.pickFile) {
    const r = await window.zcode.pickFile(opts);
    if (r.canceled || !r.path) throw new Error('已取消');
    return r.path;
  }
  const data = await apiFetch('/api/pick-file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
  });
  return data.path;
}

export async function fetchCustomGames() {
  return apiFetch('/api/custom-games');
}

export interface CustomGameAnalysis {
  ok: boolean;
  installPath: string;
  source: 'steam' | 'uwp' | 'unknown';
  name: string;
  nameSource: 'acf' | 'manifest' | 'folder';
  steamAppId: string | null;
  xboxPackageName: string | null;
  steamCandidates: { rel: string; abs: string; evidence: string; score: number }[];
  xboxCandidates: { pfn: string; wgsPath: string; evidence: string }[];
  processNames: string[];
  isLikelySaveDir: boolean;
  hints: string[];
}

/** 从游戏本体安装目录自动定位存档候选（添加自定义游戏第一步）。 */
export async function analyzeCustomGameApi(installPath: string): Promise<CustomGameAnalysis> {
  return apiFetch('/api/custom-game/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ installPath }),
  });
}

export async function addCustomGameApi(game: {
  name: string;
  steamSaveRelPath?: string;
  xboxPackageName?: string;
  steamAppId?: string;
  saveFilePattern?: string;
  notes?: string;
  processNames?: string[];
}) {
  return apiFetch('/api/custom-games', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(game),
  });
}

export async function deleteCustomGameApi(id: string) {
  return apiFetch(`/api/custom-games/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ===== 槽位移植 =====

export interface SlotEntry {
  /** Steam 端：文件名；Xbox 端：容器内的逻辑名 */
  name?: string;
  container?: string;
  logicalFileName?: string;
  abs?: string;
  blobPath?: string;
  size: number;
  mtime: string;
  slotNo: number | null;
  kind: 'slot' | 'backup' | 'global';
}

export interface SlotsReport {
  game: { id: string; name: string; category: string };
  steamPath: string | null;
  xboxPath: string | null;
  steamSlots: SlotEntry[];
  xboxSlots: SlotEntry[];
  note: string;
}

export async function fetchSlots(gameId: string): Promise<SlotsReport> {
  return apiFetch(`/api/slots?gameId=${encodeURIComponent(gameId)}`);
}

export interface SlotMapping { from: number; to: number }

export interface SlotMigrateResponse {
  success: boolean;
  dryRun?: boolean;
  message?: string;
  plan?: { from: number; to: number; source: string; dest?: string; destName?: string; container?: string; logicalFileName?: string; sourceSize: number; backup?: boolean }[];
  notes?: string[];
  warnings?: string[];
  backup?: { backupFileName: string; backupPath: string } | null;
  verify?: VerifyReport;
  result?: unknown;
}

export async function migrateSlotsApi(payload: {
  gameId: string;
  direction: 'xbox_to_steam' | 'steam_to_xbox';
  mappings: SlotMapping[];
  includeBackups?: boolean;
  dryRun?: boolean;
}): Promise<SlotMigrateResponse> {
  return apiFetch('/api/migrate-slots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// ===== 扫描文件夹：扫描 + 识别 + 落盘 =====

export async function scanFolder(folderPath: string): Promise<{
  games: { folderPath: string; files: { name: string; size: number; modified: string }[]; matchedGameId: string | null; matchedGameName: string | null; steamSavePath: string | null; xboxWgsPath: string | null }[];
  total: number;
}> {
  return apiFetch('/api/scan-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath }),
  });
}

export async function fetchScannedGames(): Promise<{ games: any[] }> {
  return apiFetch('/api/scanned-games');
}

export async function deleteScannedGame(id: string): Promise<{ success: boolean }> {
  return apiFetch(`/api/scanned-games/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function clearScannedGames(): Promise<{ success: boolean }> {
  return apiFetch('/api/scanned-games', { method: 'DELETE' });
}

// ===== Xbox 游戏库：扫描 / AUMID 直启 / 运行检测 / 云存档同步控制 =====

export async function fetchXboxLibrary(refresh = false): Promise<{ games: XboxInstalledGame[] }> {
  return apiFetch(`/api/xbox/library${refresh ? '?refresh=1' : ''}`);
}

export async function launchXboxGame(aumid: string): Promise<{ launched: boolean }> {
  return apiFetch('/api/xbox/launch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ aumid }),
  });
}

export async function checkXboxGameRunning(installLocation: string): Promise<{ running: boolean; matchedNames: string[] }> {
  return apiFetch('/api/xbox/check-running', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ installLocation }),
  });
}

export async function stopXboxCloudSync(): Promise<{ started: boolean }> {
  return apiFetch('/api/xbox/stop-cloud-sync', { method: 'POST' });
}

export interface CloudSyncProgress {
  stage: string;
  at: string | null;
  done: boolean;
  result?: XboxCloudSyncStopResult | null;
  error?: string | null;
}

export async function getXboxCloudSyncStatus(): Promise<CloudSyncProgress> {
  return apiFetch('/api/xbox/stop-cloud-sync/status');
}

// ===== PCGamingWiki 数据包（可选） =====

export interface PcgwStatus {
  ready: boolean;
  version: number | null;
  generatedAt: string | null;
  rows: number;
  builtAt: string | null;
  syncing: boolean;
  error: string | null;
}

export async function fetchPcgwStatus(): Promise<PcgwStatus> {
  return apiFetch('/api/pcgw/status');
}

export async function syncPcgwBundleApi(): Promise<{ started: boolean }> {
  return apiFetch('/api/pcgw/sync', { method: 'POST' });
}

export async function clearPcgwApi(): Promise<PcgwStatus> {
  return apiFetch('/api/pcgw', { method: 'DELETE' });
}

// ===== PGS（新形态）存档 =====

export interface PgsRoot {
  xuid: string;
  gameId: string;
  dir: string;
  current: string | null;
  snapshots: string[];
}

export async function fetchPgsRoots(): Promise<{ roots: PgsRoot[] }> {
  return apiFetch('/api/pgs/roots');
}

export async function exportPgsBackupApi(userRoot: string, outputDir: string, snapshotId?: string) {
  return apiFetch('/api/pgs/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userRoot, outputDir, snapshotId }),
  });
}

// ===== 备份版本化还原 =====

export async function restoreBackupAutoApi(backupPath: string) {
  return apiFetch('/api/backups/restore-auto', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupPath }),
  });
}

// ===== 设置 =====

export async function fetchSettings(): Promise<{ settings: AppSettings }> {
  return apiFetch('/api/settings');
}

export async function saveSettings(patch: {
  ai?: Partial<{ enabled: boolean; baseUrl: string; model: string; timeoutMs: number; autoAnalyze: boolean; apiKey: string | null }>;
  backup?: Partial<{ keepCount: number }>;
  paths?: Partial<{ steamRoot: string; xboxPackagesRoot: string }>;
  appearance?: Partial<AppearanceSettings>;
  layout?: Record<string, number>;
}): Promise<{ settings: AppSettings }> {
  return apiFetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

/** 测试 AI 连通性。传入表单当前值即可在保存前验证。 */
export async function testAiConnectionApi(overrides: {
  baseUrl?: string; model?: string; apiKey?: string; timeoutMs?: number;
} = {}): Promise<{ ok: boolean; model: string }> {
  return apiFetch('/api/settings/test-ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(overrides),
  });
}

// ===== AI 失败诊断 =====

export async function explainFailureApi(
  context: FailureContext,
  options: {
    messages?: { role: 'user' | 'assistant'; content: string }[];
    logs?: { type?: string; message: string }[];
    /** 续接已有会话：给了就把本轮追加到该会话 */
    sessionId?: string | null;
    /** 通用问答：没有失败现场时，问题本身就是首轮提问 */
    question?: string | null;
    /** 会话标题（新建时用） */
    title?: string | null;
    /** 重新诊断：用本轮结果替换该会话的旧轮次，而不是追加 */
    replaceTurns?: boolean;
    /** 取消进行中的请求 */
    signal?: AbortSignal;
  } = {},
): Promise<AiExplanation> {
  return apiFetch('/api/ai/explain-failure', {
    method: 'POST',
    signal: options.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      context,
      messages: options.messages,
      logs: options.logs,
      sessionId: options.sessionId,
      question: options.question,
      title: options.title,
      replaceTurns: options.replaceTurns,
    }),
  });
}

export async function explainFailureStreamApi(
  context: FailureContext,
  options: {
    messages?: { role: 'user' | 'assistant'; content: string }[];
    logs?: { type?: string; message: string }[];
    sessionId?: string | null;
    question?: string | null;
    title?: string | null;
    replaceTurns?: boolean;
    signal?: AbortSignal;
  } = {},
  onDelta?: (delta: string) => void,
): Promise<AiExplanation & { sessionId?: string | null }> {
  const res = await fetch(`${API_BASE}/api/ai/explain-failure/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: options.signal,
    body: JSON.stringify({
      context,
      messages: options.messages,
      logs: options.logs,
      sessionId: options.sessionId,
      question: options.question,
      title: options.title,
      replaceTurns: options.replaceTurns,
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || 'Request failed', data.code || null, data.context || null);
  }
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let done: any = null;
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
      try {
        const json = JSON.parse(payload);
        if (json.error) throw new ApiError(json.error, json.code || null, null);
        if (json.delta) { text += json.delta; onDelta?.(json.delta); }
        if (json.done) done = json;
      } catch (e) {
        if (e instanceof ApiError) throw e;
      }
    }
  }
  if (!done) throw new ApiError('AI 流式响应意外结束', 'AI_BAD_RESPONSE', null);
  return {
    text: done.text || text,
    model: done.model,
    usage: done.usage ?? null,
    contextTruncated: Boolean(done.contextTruncated),
    sessionId: done.sessionId ?? null,
  };
}

// ===== 环境自检 =====

export async function fetchEnv(): Promise<{ env: EnvInfo }> {
  return apiFetch('/api/env');
}

// ===== AI 诊断会话 =====

export async function fetchAiHistory(): Promise<{ history: AiHistoryItem[] }> {
  return apiFetch('/api/ai/history');
}

export async function fetchAiHistoryEntry(id: string): Promise<{ entry: AiSession }> {
  return apiFetch(`/api/ai/history/${encodeURIComponent(id)}`);
}

/** 重命名 / 置顶会话 */
export async function updateAiSession(
  id: string,
  patch: { title?: string; pinned?: boolean },
): Promise<{ session: AiSession }> {
  return apiFetch(`/api/ai/history/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

/** 导出会话为 Markdown（返回文件名与内容，不落盘） */
export async function exportAiSession(id: string): Promise<{ filename: string; markdown: string }> {
  const res = await fetch(`${API_BASE}/api/ai/history/${encodeURIComponent(id)}/export`);
  if (!res.ok) throw new Error(`导出失败（HTTP ${res.status}）`);
  const markdown = await res.text();
  return { filename: `ai-session-${id}.md`, markdown };
}

export async function deleteAiHistoryApi(id: string): Promise<{ success: boolean }> {
  return apiFetch(`/api/ai/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function clearAiHistoryApi(): Promise<{ success: boolean }> {
  return apiFetch('/api/ai/history', { method: 'DELETE' });
}
