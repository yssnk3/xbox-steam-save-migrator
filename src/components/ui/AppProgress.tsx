import React from 'react';
import * as Progress from '@radix-ui/react-progress';

interface AppProgressProps {
  value: number | null;
  label?: string;
}

/** 进度条（null = 不确定态，做循环动画）。 */
export const AppProgress: React.FC<AppProgressProps> = ({ value, label }) => (
  <div className="space-y-1">
    {label && <div className="flex items-center justify-between text-[11px] text-ink-muted"><span>{label}</span>{value !== null && <span className="tabular-nums">{value}%</span>}</div>}
    <Progress.Root
      value={value ?? undefined}
      className="relative h-1.5 w-full overflow-hidden rounded-full bg-ink-elevated border border-ink-borderSoft"
    >
      <Progress.Indicator
        className={`h-full bg-ink-accent transition-all duration-200 ${value === null ? 'w-1/3 animate-pulse' : ''}`}
        style={value !== null ? { width: `${value}%` } : undefined}
      />
    </Progress.Root>
  </div>
);

export default AppProgress;