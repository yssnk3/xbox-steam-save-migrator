import React from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';

/** 统一 tooltip（图标按钮必须带可读标签，键盘可触发）。 */
export const AppTooltip: React.FC<{ content: string; children: React.ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }> = ({ content, children, side = 'top' }) => (
  <Tooltip.Root delayDuration={200}>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Content
        side={side}
        sideOffset={6}
        className="glass-panel z-[100] px-2 py-1 text-[11px] text-ink-text max-w-[220px]"
      >
        {content}
      </Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>
);