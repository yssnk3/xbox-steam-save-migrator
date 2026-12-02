import React from 'react';
import { GameItem } from '../types';
import IdentifyMigratePanel from './IdentifyMigratePanel';
import { GameGrid } from './GameGrid';
import { EmptyState } from './ui/States';

interface MigrationWorkspaceProps {
  games: GameItem[];
  loadingGames: boolean;
  isMigrating: boolean;
  onAddLog: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onMigrated: () => void;
  onConfirmMigrate: (info: { dirText: string; gameName?: string; direction: 'xbox_to_steam' | 'steam_to_xbox' }) => Promise<boolean>;
  onPreviewGame: (gameId: string) => void;
  onMigratingChange: (v: boolean) => void;
  onSelectGame: (game: GameItem) => void;
  onQuickMigrate: (game: GameItem, direction: 'xbox_to_steam' | 'steam_to_xbox') => void;
  onSlots: (game: GameItem) => void;
  onRescan: () => void;
  /** 搜索跳转要高亮的游戏 id */
  highlightKey?: string | null;
}

const STEPS = ['选择存档', '识别双端', '方向/槽位', '预演与执行'];

/** 迁移工作台：主任务唯一入口。上方是识别向导，下方是本机游戏。 */
export const MigrationWorkspace: React.FC<MigrationWorkspaceProps> = ({
  games, loadingGames, isMigrating, onAddLog, onMigrated, onConfirmMigrate, onPreviewGame, onMigratingChange, onSelectGame, onQuickMigrate, onSlots, onRescan, highlightKey,
}) => {
  return (
    <div className="space-y-6">
      {/* 步骤指示（进度可见、可回退） */}
      <div className="panel px-5 py-4">
        <ol className="flex items-center gap-2 text-[12px] text-ink-muted flex-wrap">
          {STEPS.map((s, i) => (
            <li key={s} className="flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-ink-elevated border border-ink-borderSoft flex items-center justify-center text-[11px] font-semibold text-ink-text">{i + 1}</span>
              {s}
              {i < STEPS.length - 1 && <span className="text-ink-faint px-1">›</span>}
            </li>
          ))}
        </ol>
      </div>

      <IdentifyMigratePanel
        onAddLog={onAddLog}
        onMigrated={onMigrated}
        isMigrating={isMigrating}
        onConfirmMigrate={onConfirmMigrate as never}
        onMigratingChange={onMigratingChange}
        onPreviewGame={onPreviewGame}
      />

      <section className="space-y-3">
        {loadingGames ? (
          <EmptyState title="正在扫描本机存档…" hint="首次扫描需要读取注册表与各盘用户数据，请稍候。" />
        ) : games.length === 0 ? (
          <EmptyState
            title="没有扫描到任何游戏"
            hint="确认 Steam 与 Xbox Game Pass 已安装并有存档后重新扫描；或从上方「选择存档文件夹」直接识别。"
            action={<button className="btn-primary px-4 py-2 text-[13px]" onClick={onRescan}>重新扫描</button>}
          />
        ) : (
          <GameGrid
            games={games}
            onSelectGame={onSelectGame}
            onQuickMigrate={onQuickMigrate}
            onSlots={onSlots}
            onTestGame={(g) => onPreviewGame(g.id)}
            isMigrating={isMigrating}
          />
        )}
      </section>
    </div>
  );
};

export default MigrationWorkspace;