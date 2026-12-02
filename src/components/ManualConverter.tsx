import React, { useState } from 'react';
import { manualExtractWgs, manualPackWgs, pickFolder } from '../services/api';
import { useToast } from './Toast';
import { Cpu, ArrowDown, ArrowUp, Folder } from 'lucide-react';

interface ManualConverterProps {
 onAddLog: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

export const ManualConverter: React.FC<ManualConverterProps> = ({ onAddLog }) => {
 const toast = useToast();

 const [extractWgsPath, setExtractWgsPath] = useState('');
 const [extractOutputPath, setExtractOutputPath] = useState('');
 const [packInputPath, setPackInputPath] = useState('');
 const [packTargetWgsPath, setPackTargetWgsPath] = useState('');
  const [packageName, setPackageName] = useState('GamePassSave');
  const [allowRebuild, setAllowRebuild] = useState(false);
  const [rebuildAck, setRebuildAck] = useState(false);

 const [isExtracting, setIsExtracting] = useState(false);
 const [isPacking, setIsPacking] = useState(false);

 const handlePickFolder = async (setter: (v: string) => void) => {
 try {
 const path = await pickFolder();
 if (path) setter(path);
 } catch (err: any) {
 toast(`无法打开文件夹选择器: ${err.message}`, 'error');
 }
 };

 const handleExtract = async () => {
 if (!extractWgsPath || !extractOutputPath) {
 toast('请填写完整的 WGS 目录路径与导出目标目录路径！', 'warning');
 return;
 }

 setIsExtracting(true);
 try {
 const res = await manualExtractWgs(extractWgsPath, extractOutputPath);
 onAddLog(`手动 WGS 解包成功！共解包出 ${res.result.extractedFiles.length} 个文件至 ${extractOutputPath}`, 'success');
 toast(`提取成功！共提取出 ${res.result.extractedFiles.length} 个文件。`, 'success');
 } catch (err: any) {
 onAddLog(`手动 WGS 解包失败: ${err.message}`, 'error');
 toast(`解包失败: ${err.message}`, 'error');
 } finally {
 setIsExtracting(false);
 }
 };

 const handlePack = async () => {
 if (!packInputPath || !packTargetWgsPath) {
 toast('请填写完整的存档目录路径与目标 WGS 目录路径！', 'warning');
 return;
 }

 setIsPacking(true);
 try {
 const res = await manualPackWgs(packInputPath, packTargetWgsPath, packageName, allowRebuild);
 const rebuilt = (res as any).warnings?.length > 0;
 onAddLog(`手动 WGS 打包成功！${rebuilt ? '（实验性从零构建）' : ''}目标目录: ${packTargetWgsPath}`, rebuilt ? 'warning' : 'success');
 toast(rebuilt ? '打包完成（实验性从零构建）：容器名按文件名推断，游戏可能读不到，请进游戏读档确认。' : '打包成功！已在目标目录重构 containers.index 与 Blob 容器文件。', rebuilt ? 'warning' : 'success');
 } catch (err: any) {
 onAddLog(`手动 WGS 打包失败: ${err.message}`, 'error');
 toast(`打包失败: ${err.message}`, 'error');
 } finally {
 setIsPacking(false);
 }
 };

 const FolderPickButton = ({ onClick }: { onClick: () => void }) => (
 <button
 onClick={onClick}
 className="px-3 py-1.5 text-[13px] btn-ghost flex items-center gap-1 shrink-0"
 >
 <Folder className="w-3.5 h-3.5" />
 <span>浏览</span>
 </button>
 );

 return (
 <div className="panel p-5 space-y-5">

 {/* Description */}
 <div className="flex items-start gap-3">
 <div className="w-7 h-7 rounded-[5px] bg-ink-elevated border border-ink-border flex items-center justify-center text-ink-muted shrink-0">
 <Cpu className="w-3.5 h-3.5" />
 </div>
 <div className="min-w-0">
 <h2 className="text-[14px] font-medium text-ink-text leading-tight">容器解包与打包</h2>
 <p className="text-[12px] text-ink-muted mt-1">
 对于未包含在预设数据库中的游戏，直接指定 WGS 目录路径进行通用解包与结构重写。点击"浏览"按钮选择目录，无需手敲路径。
 </p>
 </div>
 </div>

 {/* Grid containing Extract and Pack panels */}
 <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
 
 {/* WGS Extract Panel */}
 <div className="space-y-3">
 <div className="flex items-center gap-2 text-[13px] font-medium text-ink-text border-b border-ink-borderSoft pb-2.5">
 <ArrowDown className="w-4 h-4" />
 <span>解包模式 (WGS → 普通存档文件)</span>
 </div>

 <div className="space-y-3 text-[12px]">
 <div>
 <label className="text-ink-muted block mb-1 font-medium">源 Xbox WGS 目录 (包含 containers.index)：</label>
 <div className="flex gap-2">
 <input
 type="text"
 placeholder="点击右侧浏览按钮选择目录..."
 value={extractWgsPath}
 onChange={e => setExtractWgsPath(e.target.value)}
 className="flex-1 min-w-0 bg-ink-base border border-ink-border rounded-btn px-3 py-2 font-mono text-[11px] text-ink-text hover:border-ink-faint focus:outline-none focus:border-ink-accent focus:shadow-[0_0_0_2px_var(--ink-accent-soft)]"
 />
 <FolderPickButton onClick={() => handlePickFolder(setExtractWgsPath)} />
 </div>
 </div>

 <div>
 <label className="text-ink-muted block mb-1 font-medium">提取目的输出目录：</label>
 <div className="flex gap-2">
 <input
 type="text"
 placeholder="点击右侧浏览按钮选择目录..."
 value={extractOutputPath}
 onChange={e => setExtractOutputPath(e.target.value)}
 className="flex-1 min-w-0 bg-ink-base border border-ink-border rounded-btn px-3 py-2 font-mono text-[11px] text-ink-text hover:border-ink-faint focus:outline-none focus:border-ink-accent focus:shadow-[0_0_0_2px_var(--ink-accent-soft)]"
 />
 <FolderPickButton onClick={() => handlePickFolder(setExtractOutputPath)} />
 </div>
 </div>
 </div>

 <button
 onClick={handleExtract}
 disabled={isExtracting}
 className="w-full py-2 text-[13px] btn-primary disabled:opacity-50 flex items-center justify-center gap-2"
 >
 {isExtracting && <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></span>}
 {isExtracting ? '解包中...' : '解析 containers.index 并提取文件'}
 </button>
 </div>

 {/* WGS Pack Panel */}
 <div className="space-y-3">
 <div className="flex items-center gap-2 text-[13px] font-medium text-ink-text border-b border-ink-borderSoft pb-2.5">
 <ArrowUp className="w-4 h-4" />
 <span>打包模式 (普通存档文件 → Xbox WGS 格式)</span>
 </div>

 <div className="space-y-3 text-[12px]">
 <div>
 <label className="text-ink-muted block mb-1 font-medium">包含存档文件的本地源目录：</label>
 <div className="flex gap-2">
 <input
 type="text"
 placeholder="点击右侧浏览按钮选择存档目录..."
 value={packInputPath}
 onChange={e => setPackInputPath(e.target.value)}
 className="flex-1 min-w-0 bg-ink-base border border-ink-border rounded-btn px-3 py-2 font-mono text-[11px] text-ink-text hover:border-ink-faint focus:outline-none focus:border-ink-accent focus:shadow-[0_0_0_2px_var(--ink-accent-soft)]"
 />
 <FolderPickButton onClick={() => handlePickFolder(setPackInputPath)} />
 </div>
 </div>

 <div>
 <label className="text-ink-muted block mb-1 font-medium">目标 Xbox WGS 导出目录：</label>
 <div className="flex gap-2">
 <input
 type="text"
 placeholder="点击右侧浏览按钮选择目标目录..."
 value={packTargetWgsPath}
 onChange={e => setPackTargetWgsPath(e.target.value)}
 className="flex-1 min-w-0 bg-ink-base border border-ink-border rounded-btn px-3 py-2 font-mono text-[11px] text-ink-text hover:border-ink-faint focus:outline-none focus:border-ink-accent focus:shadow-[0_0_0_2px_var(--ink-accent-soft)]"
 />
 <FolderPickButton onClick={() => handlePickFolder(setPackTargetWgsPath)} />
 </div>
 </div>

 <div>
 <label className="text-ink-muted block mb-1 font-medium">包名标识 (Package Family Name):</label>
 <input
 type="text"
 value={packageName}
 onChange={e => setPackageName(e.target.value)}
 className="w-full bg-ink-base border border-ink-border rounded-btn px-3 py-2 font-mono text-[11px] text-ink-text hover:border-ink-faint focus:outline-none focus:border-ink-accent focus:shadow-[0_0_0_2px_var(--ink-accent-soft)]"
 />
 <p className="text-[11px] text-ink-faint mt-1">填入 Xbox 包名，可在 Packages 目录下查看，如 DeveloperName.GameName</p>
 </div>

 <div className="rounded-btn border border-ink-borderSoft bg-ink-elevated px-3 py-2 space-y-1.5">
 <label className="flex items-center gap-2 text-[12px] text-ink-muted select-none cursor-pointer">
 <input type="checkbox" checked={allowRebuild} onChange={e => { setAllowRebuild(e.target.checked); setRebuildAck(false); }} className="w-3.5 h-3.5 accent-ink-muted" />
 <span>实验性：目标没有 WGS 结构时从零构建（默认关闭）</span>
 </label>
 <p className="text-[11px] text-ink-warning leading-relaxed">
 风险：容器名按文件名推断，游戏可能读不到、或与云端冲突。仅在确认目标确实没有结构、且愿意承担风险时使用；更稳妥的做法是先在 Xbox 端启动一次游戏生成结构。
 </p>
 {allowRebuild && (
 <label className="flex items-center gap-2 text-[12px] text-ink-danger select-none cursor-pointer font-medium">
 <input type="checkbox" checked={rebuildAck} onChange={e => setRebuildAck(e.target.checked)} className="w-3.5 h-3.5 accent-[color:var(--ink-danger)]" />
 <span>我已知晓风险，仍要从零构建</span>
 </label>
 )}
 </div>
 </div>

 <button
 onClick={handlePack}
 disabled={isPacking || (allowRebuild && !rebuildAck)}
 className="w-full py-2 text-[13px] btn-primary disabled:opacity-50 flex items-center justify-center gap-2"
 >
 {isPacking && <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></span>}
 {isPacking ? '打包中...' : '构造 Blob 文件并重新写入 containers.index'}
 </button>
 </div>

 </div>

 </div>
 );
};
