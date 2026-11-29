import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { X, Loader2, ArrowRight, ArrowLeft, Layers, RefreshCw, FlaskConical, Plus, Trash2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { GameItem, VerifyReport } from '../types';
import { fetchSlots, migrateSlotsApi, SlotsReport, SlotEntry, SlotMapping } from '../services/api';
import { useToast } from './Toast';

interface SlotMigrateModalProps {
  game: GameItem | null;
  onClose: () => void;
  onAddLog: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onMigrated: () => void;
  /** App 级确认弹窗（danger 变体用于跨槽覆盖确认） */
  showConfirm: (config: { title: string; message: string; confirmLabel: string; variant?: 'default' | 'warning' | 'danger' }) => Promise<boolean>;
}

type Direction = 'xbox_to_steam' | 'steam_to_xbox';

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

function formatDate(s: string): string {
  try { return new Date(s).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  catch { return '—'; }
}

const KIND_BADGE: Record<string, { label: string; cls: string }> = {
  slot: { label: '存档栏', cls: 'bg-ink-accent-soft text-ink-accent' },
  backup: { label: '备份', cls: 'bg-ink-warning-soft text-ink-warning' },
  global: { label: '全局', cls: 'bg-ink-elevated text-ink-muted' },
};

/** 单槽/跨槽移植弹窗：双端槽位枚举 → 连线映射 → 预演 → 执行。 */
export const SlotMigrateModal: React.FC<SlotMigrateModalProps> = ({ game, onClose, onAddLog, onMigrated, showConfirm }) => {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<SlotsReport | null>(null);
  const [direction, setDirection] = useState<Direction>('xbox_to_steam');
  const [mappings, setMappings] = useState<SlotMapping[]>([{ from: 1, to: 1 }]);
  const [includeBackups, setIncludeBackups] = useState(false);
  const [preview, setPreview] = useState<{ plan: NonNullable<import('../services/api').SlotMigrateResponse['plan']>; notes: string[] } | null>(null);
  const [busy, setBusy] = useState<'preview' | 'execute' | null>(null);

  const loadSlots = useCallback(async () => {
    if (!game) return;
    setLoading(true);
    setPreview(null);
    try {
      const r = await fetchSlots(game.id);
      setReport(r);
      // 默认映射：同名栏位对同名栏位（两端都存在的最小槽号）
      const src = direction === 'xbox_to_steam' ? r.xboxSlots : r.steamSlots;
      const dst = direction === 'xbox_to_steam' ? r.steamSlots : r.xboxSlots;
      const firstSrc = src.find(s => s.kind === 'slot' && s.slotNo)?.slotNo ?? 1;
      const firstDst = dst.find(s => s.kind === 'slot' && s.slotNo)?.slotNo ?? 1;
      setMappings([{ from: firstSrc, to: firstDst }]);
    } catch (e: any) {
      toast(`槽位枚举失败：${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [game, direction, toast]);

  useEffect(() => { if (game) void loadSlots(); }, [game, loadSlots]);

  const srcSlots: SlotEntry[] = useMemo(() => {
    if (!report) return [];
    return direction === 'xbox_to_steam' ? report.xboxSlots : report.steamSlots;
  }, [report, direction]);
  const dstSlots: SlotEntry[] = useMemo(() => {
    if (!report) return [];
    return direction === 'xbox_to_steam' ? report.steamSlots : report.xboxSlots;
  }, [report, direction]);

  const srcNumbers = useMemo(
    () => [...new Set(srcSlots.filter(s => s.kind === 'slot' && s.slotNo).map(s => s.slotNo as number))].sort((a, b) => a - b),
    [srcSlots]);
  const dstNumbers = useMemo(
    () => [...new Set(dstSlots.filter(s => s.kind === 'slot' && s.slotNo).map(s => s.slotNo as number))].sort((a, b) => a - b),
    [dstSlots]);

  const buildPayload = (dryRun: boolean) => ({
    gameId: game!.id,
    direction,
    mappings,
    includeBackups,
    dryRun,
  });

  const handlePreview = async () => {
    setBusy('preview');
    setPreview(null);
    try {
      const r = await migrateSlotsApi({ ...buildPayload(true) });
      if (!r.success) throw new Error('预演被拒绝');
      setPreview({ plan: r.plan || [], notes: r.notes || [] });
      onAddLog(`[槽位预演] ${r.plan?.length || 0} 项写入，0 字节落盘`, 'info');
    } catch (e: any) {
      toast(`预演失败：${e.message}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleExecute = async () => {
    const mapText = mappings.map(m => `源第${m.from}栏 → 目标第${m.to}栏`).join('、');
    const ok = await showConfirm({
      title: `确认槽位移植`,
      message: `即将执行 ${direction === 'xbox_to_steam' ? 'Xbox ➔ Steam' : 'Steam ➔ Xbox'} 槽位移植：\n\n${mapText}${includeBackups ? '\n（含备份槽同步）' : ''}\n\n⚠️ 目标栏位的现有存档会被覆盖（执行前自动备份）。是否继续？`,
      confirmLabel: '执行移植',
      variant: 'danger',
    });
    if (!ok) return;
    setBusy('execute');
    try {
      const r = await migrateSlotsApi({ ...buildPayload(false) });
      (r.warnings || []).forEach(w => onAddLog(`[安全提醒] ${w}`, 'warning'));
      (r.notes || []).forEach(n => onAddLog(`[槽位] ${n}`, 'info'));
      if (r.backup) onAddLog(`[安全备份] ${r.backup.backupFileName}`, 'success');
      const v = r.verify as VerifyReport | undefined;
      if (v?.ok) {
        onAddLog(`[槽位移植成功] ${r.message}`, 'success');
        toast(`${r.message}（已写入游戏读取路径，请进游戏读档确认）`, 'success');
      } else {
        onAddLog(`[槽位校验失败] ${r.message}`, 'error');
        toast('槽位移植校验未通过，请查看日志并用备份恢复', 'error');
      }
      (v?.files || []).forEach((f: any) => {
        onAddLog(`✅ ${f.backup ? '[备份]' : ''}${f.name} ← 源第${f.from}栏 (${f.size}B)${f.md5Match === true ? '（MD5 通过）' : f.md5Match === false ? '（⚠️ MD5 不一致）' : '（未校验）'}`, v?.ok ? 'success' : 'error');
      });
      (v?.blobs || []).forEach((b: any) => {
        onAddLog(`✅ Xbox 容器已写入 ${b.name} ← ${b.source} (${b.exists && b.sizeOk ? '成功' : '异常'})`, v?.ok ? 'success' : 'error');
      });
      onMigrated();
      setPreview(null);
    } catch (e: any) {
      onAddLog(`[槽位移植失败] ${e.message}`, 'error');
      toast(`槽位移植失败：${e.message}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  if (!game) return null;

  const renderSlotRow = (s: SlotEntry, side: 'src' | 'dst') => {
    const badge = KIND_BADGE[s.kind] || KIND_BADGE.global;
    const label = side === 'src' ? (s.container ? `${s.container} / ${s.logicalFileName}` : s.name) : (s.container ? `${s.container} / ${s.logicalFileName}` : s.name);
    return (
      <div key={(s.container || s.name || '') + (s.logicalFileName || '')} className="flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] border border-ink-borderSoft bg-ink-elevated/60">
        <span className={`badge shrink-0 ${badge.cls}`}>{badge.label}{s.slotNo ? ` ${s.slotNo}` : ''}</span>
        <span className="t-mono truncate flex-1" title={s.blobPath || s.abs}>{label}</span>
        <span className="text-[11px] text-ink-faint shrink-0 tabular-nums">{formatBytes(s.size)} · {formatDate(s.mtime)}</span>
      </div>
    );
  };

  return (
    <div className="overlay-glass fixed inset-0 z-[85] flex items-center justify-center p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label="槽位移植">
      <div className="glass-panel w-full max-w-3xl max-h-[88vh] overflow-auto p-5 space-y-4" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-card bg-ink-elevated border border-ink-border">
              <Layers className="w-5 h-5 text-ink-text" />
            </div>
            <div>
              <h2 className="t-title">槽位移植</h2>
              <p className="t-meta mt-0.5">《{game.name}》多存档栏位逐槽搬运，支持跨槽映射（如 源第1栏 → 目标第2栏）</p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={() => void loadSlots()} disabled={loading} className="w-7 h-7 flex items-center justify-center rounded-btn text-ink-muted hover:bg-ink-hover hover:text-ink-text transition-colors" title="重新枚举槽位">
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button onClick={onClose} className="p-1.5 rounded-card text-ink-muted hover:text-ink-text hover:bg-ink-hover transition-colors" aria-label="关闭">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 方向 */}
        <div className="flex items-center gap-0.5 p-0.5 rounded-[10px] bg-ink-elevated border border-ink-borderSoft w-fit">
          <button
            onClick={() => setDirection('xbox_to_steam')}
            data-active={direction === 'xbox_to_steam'}
            className="px-3 py-1.5 text-[13px] rounded-[8px] transition-colors flex items-center gap-1.5 text-ink-muted hover:text-ink-text data-[active=true]:bg-ink-base data-[active=true]:text-ink-text data-[active=true]:font-medium"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Xbox ➔ Steam
          </button>
          <button
            onClick={() => setDirection('steam_to_xbox')}
            data-active={direction === 'steam_to_xbox'}
            className="px-3 py-1.5 text-[13px] rounded-[8px] transition-colors flex items-center gap-1.5 text-ink-muted hover:text-ink-text data-[active=true]:bg-ink-base data-[active=true]:text-ink-text data-[active=true]:font-medium"
          >
            Steam ➔ Xbox <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-[13px] text-ink-muted py-8 justify-center">
            <Loader2 className="w-4 h-4 animate-spin" /> 正在枚举双端槽位…
          </div>
        ) : (
          <>
            {/* 双端槽位列表 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-ink-muted">源端（{direction === 'xbox_to_steam' ? 'Xbox' : 'Steam'}）</div>
                {srcSlots.length === 0
                  ? <div className="panel-inset px-3 py-2 text-[12px] text-ink-muted">未检测到任何存档槽位</div>
                  : srcSlots.map(s => renderSlotRow(s, 'src'))}
              </div>
              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-ink-muted">目标端（{direction === 'xbox_to_steam' ? 'Steam' : 'Xbox'}）</div>
                {dstSlots.length === 0
                  ? <div className="panel-inset px-3 py-2 text-[12px] text-ink-muted">未检测到任何存档槽位</div>
                  : dstSlots.map(s => renderSlotRow(s, 'dst'))}
              </div>
            </div>

            {/* 映射编辑 */}
            <div className="space-y-2">
              <div className="text-[12px] font-medium text-ink-muted">栏位映射（源栏 → 目标栏）</div>
              {mappings.map((m, i) => (
                <div key={i} className="flex items-center gap-2">
                  <select
                    value={m.from}
                    onChange={e => setMappings(prev => prev.map((x, j) => j === i ? { ...x, from: Number(e.target.value) } : x))}
                    className="bg-ink-surface border border-ink-border text-ink-text text-[13px] rounded-btn px-2 py-2"
                    aria-label="源栏位"
                  >
                    {srcNumbers.map(n => <option key={n} value={n}>源 第 {n} 栏</option>)}
                  </select>
                  {direction === 'xbox_to_steam' ? <ArrowRight className="w-4 h-4 text-ink-faint" /> : <ArrowLeft className="w-4 h-4 text-ink-faint" />}
                  <select
                    value={m.to}
                    onChange={e => setMappings(prev => prev.map((x, j) => j === i ? { ...x, to: Number(e.target.value) } : x))}
                    className="bg-ink-surface border border-ink-border text-ink-text text-[13px] rounded-btn px-2 py-2"
                    aria-label="目标栏位"
                  >
                    {dstNumbers.map(n => <option key={n} value={n}>目标 第 {n} 栏</option>)}
                  </select>
                  {mappings.length > 1 && (
                    <button onClick={() => setMappings(prev => prev.filter((_, j) => j !== i))} className="p-2 rounded-btn text-ink-faint hover:text-ink-danger hover:bg-ink-hover transition-colors" aria-label="删除该映射" title="删除该映射">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
              <button
                onClick={() => setMappings(prev => [...prev, { from: srcNumbers[0] ?? 1, to: dstNumbers[0] ?? 1 }])}
                disabled={srcNumbers.length === 0 || dstNumbers.length === 0}
                className="btn-text px-2 py-1.5 text-[12px] flex items-center gap-1 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" /> 添加映射
              </button>
              <label className="flex items-center gap-2 text-[12px] text-ink-muted select-none">
                <input type="checkbox" checked={includeBackups} onChange={e => setIncludeBackups(e.target.checked)} className="accent-[color:var(--ink-accent)]" />
                同时同步备份槽（restore 容器 / .bak 文件；缺失端自动跳过）
              </label>
              {(srcNumbers.length === 0 || dstNumbers.length === 0) && (
                <div className="tone-warning rounded-btn px-3 py-2 text-[11px] flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>某一端还没有任何存档栏位：请先在该端启动游戏并新建存档（工具不会凭空创建槽位）。</span>
                </div>
              )}
            </div>

            {/* 预演结果 */}
            {preview && (
              <div className="rounded-[10px] border border-ink-border px-3 py-2.5 space-y-1">
                <div className="text-[12px] font-medium text-ink-text flex items-center gap-1.5">
                  <FlaskConical className="w-3.5 h-3.5 text-ink-accent" /> 预演结果（不写任何字节）
                </div>
                {preview.plan.map((p, i) => (
                  <div key={i} className="text-[11px] text-ink-muted flex items-center gap-1.5 font-mono truncate">
                    <CheckCircle2 className="w-3 h-3 text-ink-success shrink-0" />
                    {p.backup ? '[备份] ' : ''}源第{p.from}栏 → {p.destName || `${p.container} / ${p.logicalFileName}`}
                    <span className="text-ink-faint">({formatBytes(p.sourceSize)})</span>
                  </div>
                ))}
                {preview.notes.map((n, i) => <div key={`n${i}`} className="text-[11px] text-ink-warning">· {n}</div>)}
                {preview.plan.length === 0 && <div className="text-[11px] text-ink-muted">没有可执行的写入项</div>}
              </div>
            )}

            {/* Footer */}
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-ink-faint">global 类（sharedData 等）不参与槽位移植；跨槽覆盖目标栏现有存档</span>
              <div className="flex items-center gap-2 shrink-0">
                <button onClick={handlePreview} disabled={busy !== null || mappings.length === 0} className="btn-ghost px-3 py-2 text-[12px] flex items-center gap-1.5 disabled:opacity-50">
                  <FlaskConical className="w-3.5 h-3.5" /> {busy === 'preview' ? '预演中…' : '预演'}
                </button>
                <button onClick={handleExecute} disabled={busy !== null || mappings.length === 0} className="btn-primary px-5 py-2 text-[13px] font-semibold disabled:opacity-50 flex items-center gap-2">
                  {busy === 'execute' && <Loader2 className="w-4 h-4 animate-spin" />}
                  执行移植
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default SlotMigrateModal;
