import React from 'react';
import * as Popover from '@radix-ui/react-popover';

interface AppPopoverProps {
  trigger: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  className?: string;
}

/** 轻量浮层（筛选/操作菜单）。 */
export const AppPopover: React.FC<AppPopoverProps> = ({ trigger, children, side = 'bottom', align = 'end', className = '' }) => (
  <Popover.Root>
    <Popover.Trigger asChild>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content
        sideOffset={6}
        side={side}
        align={align}
        className={`glass-panel z-[80] p-1.5 min-w-[180px] modal-animate ${className}`}
      >
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
);

export default AppPopover;