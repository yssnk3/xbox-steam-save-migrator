import React from 'react';
import * as Switch from '@radix-ui/react-switch';

interface AppSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  hint?: string;
  id?: string;
}

export const AppSwitch: React.FC<AppSwitchProps> = ({ checked, onChange, label, hint, id }) => (
  <div className="flex items-start gap-3">
    <Switch.Root
      id={id}
      checked={checked}
      onCheckedChange={onChange}
      className="relative shrink-0 mt-0.5 w-9 h-5 rounded-full border transition-colors data-[state=checked]:bg-ink-accent data-[state=unchecked]:bg-ink-border focus-visible:ring-2 focus-visible:ring-[color:var(--ink-accent)]"
    >
      <Switch.Thumb className="block w-4 h-4 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0.5" />
    </Switch.Root>
    {(label || hint) && (
      <div className="min-w-0">
        {label && <label htmlFor={id} className="block text-[13px] text-ink-text cursor-pointer">{label}</label>}
        {hint && <p className="text-[11px] text-ink-faint leading-relaxed">{hint}</p>}
      </div>
    )}
  </div>
);

export default AppSwitch;