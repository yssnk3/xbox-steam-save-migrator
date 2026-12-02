import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface EmptyStateProps {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}

/** 空态：说明 + 一个明确动作（不允许「一片空白」）。 */
export const EmptyState: React.FC<EmptyStateProps> = ({ title, hint, action, icon }) => (
  <div className="panel p-8 flex flex-col items-center text-center gap-3">
    <div className="w-10 h-10 rounded-card bg-ink-elevated border border-ink-border flex items-center justify-center text-ink-muted">
      {icon || <RefreshCw className="w-4 h-4" />}
    </div>
    <div className="text-[14px] font-medium text-ink-text">{title}</div>
    {hint && <p className="text-[12px] text-ink-muted leading-relaxed max-w-md">{hint}</p>}
    {action}
  </div>
);

interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
}

export const ErrorState: React.FC<ErrorStateProps> = ({ title = '出错了', message, onRetry }) => (
  <div className="panel p-6 flex flex-col items-start gap-3 border-ink-danger-border">
    <div className="flex items-center gap-2 text-ink-danger">
      <AlertTriangle className="w-4 h-4" />
      <span className="text-[14px] font-medium">{title}</span>
    </div>
    <p className="text-[12px] text-ink-muted leading-relaxed">{message}</p>
    {onRetry && (
      <button onClick={onRetry} className="btn-ghost px-3 py-1.5 text-[12px] flex items-center gap-1.5">
        <RefreshCw className="w-3.5 h-3.5" /> 重试
      </button>
    )}
  </div>
);

export const Skeleton: React.FC<{ lines?: number; className?: string }> = ({ lines = 3, className = '' }) => (
  <div className={`space-y-2 ${className}`} aria-hidden="true">
    {Array.from({ length: lines }).map((_, i) => (
      <div key={i} className="h-3.5 rounded-full bg-ink-elevated animate-pulse" style={{ width: `${100 - i * 8}%` }} />
    ))}
  </div>
);

export default EmptyState;