import React, { useState } from 'react';
import { addCustomGameApi, analyzeCustomGameApi, pickFolder, CustomGameAnalysis } from '../services/api';
import { useToast } from './Toast';
import { X, Plus, FolderOpen, Loader2, Search, CheckCircle2, AlertTriangle, ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';

interface CustomGameModalProps {
 visible: boolean;
 onClose: () => void;
 onSaved: () => void;
 onAddLog: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * 添加自定义游戏 —— 主流程是「自动探测」：
 * 用户只选游戏本体的安装目录（steamapps\common\<游戏> 或 UWP 包目录），
 * 工具识别来源并自动定位存档；手动填路径降级为兜底模式。
 */
export const CustomGameModal: React.FC<CustomGameModalProps> = ({ visible, onClose, onSaved, onAddLog }) => {
 const toast = useToast();
 // ---- 自动探测状态机：idle → analyzing → analyzed ----
 const [phase, setPhase] = useState<'idle' | 'analyzing' | 'analyzed'>('idle');
 const [analysis, setAnalysis] = useState<CustomGameAnalysis | null>(null);
 const [name, setName] = useState('');
 const [steamRel, setSteamRel] = useState('');
 const [steamEvidence, setSteamEvidence] = useState('');
 const [steamAppId, setSteamAppId] = useState('');
 const [xboxPfn, setXboxPfn] = useState('');
 const [installPath, setInstallPath] = useState('');

 // ---- 手动兜底（保留原有全部字段） ----
 const [manualOpen, setManualOpen] = useState(false);
 const [mSteamRel, setMSteamRel] = useState('');
 const [mXboxPfn, setMXboxPfn] = useState('');
 const [mAppId, setMAppId] = useState('');
 const [saveFilePattern, setSaveFilePattern] = useState('*');
 const [mProcess, setMProcess] = useState('');
 const [notes, setNotes] = useState('');
 const [saving, setSaving] = useState(false);

 if (!visible) return null;

 const reset = () => {
 setPhase('idle'); setAnalysis(null); setName(''); setSteamRel(''); setSteamEvidence('');
 setSteamAppId(''); setXboxPfn(''); setInstallPath('');
 setManualOpen(false); setMSteamRel(''); setMXboxPfn(''); setMAppId('');
 setSaveFilePattern('*'); setMProcess(''); setNotes('');
 };

 const handlePickInstall = async () => {
 try {
 const folder = await pickFolder({ title: '选择游戏本体目录（如 steamapps\\common\\<游戏>）' });
 if (!folder) return;
 setPhase('analyzing');
 setAnalysis(null);
 const r = await analyzeCustomGameApi(folder);
 setInstallPath(r.installPath);
 setName(r.name);
 setSteamAppId(r.steamAppId || '');
 setXboxPfn(r.xboxPackageName || '');
 const best = r.steamCandidates[0] || null;
 setSteamRel(best ? best.rel : '');
 setSteamEvidence(best ? best.evidence : '');
 setAnalysis(r);
 setPhase('analyzed');
 if (r.isLikelySaveDir) {
 toast(r.hints[0] || '该目录本身像存档目录', 'warning');
 } else {
 onAddLog(`自动探测《${r.name}》：来源=${r.source}，Steam 候选 ${r.steamCandidates.length} 个，Xbox ${r.xboxCandidates.length} 个`, 'info');
 }
 } catch (err: any) {
 setPhase('idle');
 toast(`探测失败：${err.message}`, 'error');
 }
 };

 // 自动模式下允许用户在多个候选间切换
 const applySteamCandidate = (rel: string, evidence: string) => {
 setSteamRel(rel);
 setSteamEvidence(evidence);
 };

 const canSaveAuto = name.trim() && (steamRel.trim() || xboxPfn.trim());

 const handleSubmit = async () => {
 const useAuto = !manualOpen;
 const finalName = name.trim();
 const finalSteam = useAuto ? steamRel.trim() : mSteamRel.trim();
 const finalXbox = useAuto ? xboxPfn.trim() : mXboxPfn.trim();
 const finalAppId = useAuto ? steamAppId.trim() : mAppId.trim();
 const finalProc = useAuto ? (analysis?.processNames || []) : mProcess.split(/[,\s]+/).filter(Boolean);

 if (!finalName) { toast('请填写游戏名称', 'warning'); return; }
 if (!finalSteam && !finalXbox) {
 toast(useAuto ? '未定位到任何存档位置：请展开「手动指定」填写，或确认该游戏本机已游玩过' : '请至少填写 Steam 存档路径或 Xbox 包名之一', 'warning');
 return;
 }

 setSaving(true);
 try {
 await addCustomGameApi({
 name: finalName,
 steamSaveRelPath: finalSteam,
 xboxPackageName: finalXbox,
 steamAppId: finalAppId,
 saveFilePattern: saveFilePattern.trim() || '*',
 processNames: finalProc,
 notes: useAuto && installPath
 ? `自动探测添加（来源：${analysis?.source || 'unknown'}；安装目录：${installPath}）`
 : (notes.trim() || '用户自定义游戏'),
 });
 onAddLog(`已添加自定义游戏：${finalName}${finalSteam ? ' · Steam 存档已定位' : ''}${finalXbox ? ' · Xbox 包已登记' : ''}`, 'success');
 toast(`游戏《${finalName}》添加成功，已进入扫描列表！`, 'success');
 reset();
 onSaved();
 } catch (err: any) {
 onAddLog(`添加自定义游戏失败: ${err.message}`, 'error');
 toast(`添加失败: ${err.message}`, 'error');
 } finally {
 setSaving(false);
 }
 };

 const inputCls = 'w-full bg-ink-base border border-ink-border rounded-btn px-3 py-2 text-[13px] text-ink-text hover:border-ink-faint focus:outline-none focus:border-ink-accent focus:shadow-[0_0_0_2px_var(--ink-accent-soft)]';
 const monoCls = 'w-full bg-ink-base border border-ink-border rounded-btn px-3 py-2 font-mono text-[11px] text-ink-text hover:border-ink-faint focus:outline-none focus:border-ink-accent focus:shadow-[0_0_0_2px_var(--ink-accent-soft)]';

 return (
 <div
 className="overlay-glass fixed inset-0 z-50 flex items-center justify-center p-4"
 onClick={e => { if (e.target === e.currentTarget) onClose(); }}
 role="dialog"
 aria-modal="true"
 aria-label="添加自定义游戏"
 >
 <div className="glass-panel w-full max-w-lg overflow-hidden modal-animate">

 {/* Header */}
 <div className="px-6 py-4 border-b border-ink-borderSoft flex items-center justify-between">
 <div className="flex items-center gap-3">
 <div className="p-2 rounded-card bg-ink-elevated border border-ink-border">
 <Plus className="w-5 h-5 text-ink-text" />
 </div>
 <div>
 <h2 className="font-semibold text-[15px] text-ink-text">添加自定义游戏</h2>
 <p className="text-[11px] text-ink-muted mt-0.5">只需选择游戏本体目录，存档位置由工具自动定位</p>
 </div>
 </div>
 <button onClick={onClose} className="p-1.5 rounded-card text-ink-muted hover:text-ink-text hover:bg-ink-hover transition-colors" aria-label="关闭">
 <X className="w-4 h-4" />
 </button>
 </div>

 {/* Body */}
 <div className="p-6 space-y-4">
 {/* Step 1: 选安装目录 */}
 <div>
 <label className="text-ink-muted text-[12px] block mb-1.5 font-medium">1 · 游戏本体目录</label>
 <div className="flex gap-2">
 <button
 onClick={handlePickInstall}
 disabled={phase === 'analyzing'}
 className="btn-primary flex-1 px-4 py-2.5 text-[13px] flex items-center justify-center gap-2 disabled:opacity-50"
 title="选择安装目录，如 steamapps\\common\\<游戏> 或 UWP 包安装目录"
 >
 {phase === 'analyzing'
 ? <Loader2 className="w-4 h-4 animate-spin" />
 : phase === 'analyzed' ? <RefreshCw className="w-4 h-4" /> : <FolderOpen className="w-4 h-4" />}
 {phase === 'analyzing' ? '正在定位存档…' : phase === 'analyzed' ? '重新选择目录' : '选择游戏本体文件夹'}
 </button>
 </div>
 <p className="text-[11px] text-ink-faint mt-1.5">
 例如 <span className="font-mono">…\steamapps\common\Hades II</span>；工具会读取 Steam 清单 / UWP 清单，并扫描 userdata、文档、AppData 等常见存档位置
 </p>
 </div>

 {/* Step 2: 探测结果 */}
 {phase === 'analyzed' && analysis && (
 <div className="space-y-3">
 {analysis.isLikelySaveDir && (
 <div className="tone-warning rounded-btn px-3 py-2 text-[12px] flex items-start gap-2">
 <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
 <span>{analysis.hints[0]}</span>
 </div>
 )}

 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">2 · 确认识别结果</label>
 <div className="flex items-center gap-2 mb-2">
 <span className="badge tone-accent">
 {analysis.source === 'steam' ? `Steam · AppID ${analysis.steamAppId || '?'}`
 : analysis.source === 'uwp' ? 'UWP 包'
 : '未识别来源'}
 </span>
 <span className="text-[11px] text-ink-faint truncate font-mono" title={installPath}>{installPath}</span>
 </div>
 </div>

 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">游戏名称 *</label>
 <input type="text" value={name} onChange={e => setName(e.target.value)} className={inputCls} />
 </div>

 {/* Steam 存档候选 */}
 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">Steam 存档位置（自动定位）</label>
 {analysis.steamCandidates.length > 0 ? (
 <div className="space-y-1.5">
 {analysis.steamCandidates.slice(0, 3).map((c, i) => (
 <button
 key={c.abs}
 onClick={() => applySteamCandidate(c.rel, c.evidence)}
 className={`w-full text-left rounded-btn border px-3 py-2 transition-colors ${
 steamRel === c.rel
 ? 'border-ink-accent bg-ink-accent-soft'
 : 'border-ink-border hover:border-ink-faint hover:bg-ink-hover'
 }`}
 >
 <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink-text">
 {steamRel === c.rel && <CheckCircle2 className="w-3.5 h-3.5 text-ink-accent shrink-0" />}
 <span className="font-mono truncate">{c.rel}</span>
 </div>
 <div className="text-[11px] text-ink-faint mt-0.5 truncate" title={c.evidence}>{c.evidence}</div>
 </button>
 ))}
 </div>
 ) : (
 <div className="panel-inset px-3 py-2 text-[12px] text-ink-muted">
 未找到 Steam 存档目录（该游戏可能未游玩过，或存档在非常规位置）
 </div>
 )}
 </div>

 {/* Xbox 端 */}
 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">Xbox / Game Pass 端</label>
 {analysis.xboxCandidates.length > 0 ? (
 <div className="rounded-btn border border-ink-border px-3 py-2">
 <div className="flex items-center gap-1.5 text-[12px] text-ink-text">
 <CheckCircle2 className="w-3.5 h-3.5 text-ink-success shrink-0" />
 <span className="font-mono truncate">{analysis.xboxCandidates[0].pfn}</span>
 </div>
 <div className="text-[11px] text-ink-faint mt-0.5 truncate" title={analysis.xboxCandidates[0].evidence}>
 {analysis.xboxCandidates[0].evidence}
 </div>
 </div>
 ) : (
 <div className="panel-inset px-3 py-2 text-[12px] text-ink-muted">
 未检测到本机 UWP 包数据目录（Xbox 端需先启动一次游戏生成存档结构）
 </div>
 )}
 </div>

 {analysis.hints.filter((_, i) => !(analysis.isLikelySaveDir && i === 0)).map((h, i) => (
 <div key={i} className="tone-warning rounded-btn px-3 py-2 text-[11px] flex items-start gap-2">
 <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
 <span>{h}</span>
 </div>
 ))}
 </div>
 )}

 {/* 手动兜底 */}
 <div className="pt-1">
 <button
 onClick={() => setManualOpen(!manualOpen)}
 className="btn-text px-2 py-1.5 text-[12px] flex items-center gap-1"
 title="自动探测失败时手动填写存档路径"
 >
 <Search className="w-3.5 h-3.5" />
 手动指定路径（高级）
 {manualOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
 </button>
 </div>

 {manualOpen && (
 <div className="space-y-3 panel-inset p-4">
 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">Steam 存档路径（支持环境变量）</label>
 <input type="text" value={mSteamRel} onChange={e => setMSteamRel(e.target.value)}
 placeholder="例如：%APPDATA%\\Hades II\\Saves\\" className={monoCls} />
 <p className="text-[11px] text-ink-faint mt-1">支持 %APPDATA%, %LOCALAPPDATA%, %USERPROFILE%, %STEAM_USERDATA% 等</p>
 </div>
 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">Xbox 包名通配模式</label>
 <input type="text" value={mXboxPfn} onChange={e => setMXboxPfn(e.target.value)}
 placeholder="例如：SupergiantGames.HadesII_*" className={monoCls} />
 </div>
 <div className="grid grid-cols-2 gap-3">
 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">Steam App ID</label>
 <input type="text" value={mAppId} onChange={e => setMAppId(e.target.value)} placeholder="可选" className={inputCls} />
 </div>
 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">文件模式</label>
 <input type="text" value={saveFilePattern} onChange={e => setSaveFilePattern(e.target.value)} placeholder="*.sav" className={inputCls} />
 </div>
 </div>
 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">游戏进程名（逗号分隔，用于迁移前检测）</label>
 <input type="text" value={mProcess} onChange={e => setMProcess(e.target.value)} placeholder="例如：Hades2" className={inputCls} />
 </div>
 <div>
 <label className="text-ink-muted text-[12px] block mb-1 font-medium">备注</label>
 <textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="兼容性说明或安全提示..." rows={2}
 className="w-full bg-ink-base border border-ink-border rounded-btn px-3 py-2 text-[13px] text-ink-text hover:border-ink-faint focus:outline-none focus:border-ink-accent focus:shadow-[0_0_0_2px_var(--ink-accent-soft)] resize-none" />
 </div>
 </div>
 )}
 </div>

 {/* Footer */}
 <div className="px-6 py-4 border-t border-ink-borderSoft flex items-center justify-between gap-3">
 <span className="text-[11px] text-ink-faint truncate">
 {canSaveAuto || manualOpen ? '保存后立即进入扫描列表' : '选择游戏目录后即可保存'}
 </span>
 <div className="flex items-center gap-3 shrink-0">
 <button onClick={() => { reset(); onClose(); }} className="px-4 py-2 text-[13px] font-semibold text-ink-muted hover:text-ink-text transition-colors">
 取消
 </button>
 <button
 onClick={handleSubmit}
 disabled={saving || (!manualOpen && !canSaveAuto) || (manualOpen && !name.trim())}
 className="btn-primary px-6 py-2.5 text-[13px] font-semibold disabled:opacity-50 flex items-center gap-2"
 >
 {saving && <span className="w-3.5 h-3.5 border-2 border-ink-base border-t-transparent rounded-full animate-spin"></span>}
 {saving ? '保存中...' : '添加游戏'}
 </button>
 </div>
 </div>
 </div>
 </div>
 );
};

export default CustomGameModal;
