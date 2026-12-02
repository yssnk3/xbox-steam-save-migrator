import React from 'react';
import * as Tabs from '@radix-ui/react-tabs';

interface AppTabsProps {
  value: string;
  onValueChange: (value: string) => void;
  items: { value: string; label: string }[];
  ariaLabel?: string;
}

/** 页签（次级导航复用，键盘方向键可切换）。 */
export const AppTabs: React.FC<AppTabsProps> = ({ value, onValueChange, items, ariaLabel }) => (
  <Tabs.Root value={value} onValueChange={onValueChange}>
    <Tabs.List
      aria-label={ariaLabel}
      className="flex items-center gap-0.5 p-0.5 rounded-[10px] bg-ink-elevated border border-ink-borderSoft w-fit"
    >
      {items.map((i) => (
        <Tabs.Trigger
          key={i.value}
          value={i.value}
          className="px-3 py-1.5 text-[13px] rounded-[8px] text-ink-muted hover:text-ink-text transition-colors data-[state=active]:bg-ink-base data-[state=active]:text-ink-text data-[state=active]:font-medium"
        >
          {i.label}
        </Tabs.Trigger>
      ))}
    </Tabs.List>
  </Tabs.Root>
);

export default AppTabs;