import React from 'react';
import * as Checkbox from '@radix-ui/react-checkbox';
import { Check } from 'lucide-react';

interface AppCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  hint?: string;
  id?: string;
}

export const AppCheckbox: React.FC<AppCheckboxProps> = ({ checked, onChange, label, hint, id }) => (
  <div className="space-y-0.5">
    <div className="flex items-start gap-2.5">
      <Checkbox.Root
        id={id}
        checked={checked}
        onCheckedChange={(v) => onChange(v === true)}
        className="shrink-0 mt-0.5 w-[18px] h-[18px] rounded-[5px] border border-ink-border bg-ink-surface data-[state=checked]:bg-ink-accent data-[state=checked]:border-ink-accent flex items-center justify-center focus-visible:ring-2 focus-visible:ring-[color:var(--ink-accent)]"
      >
        <Checkbox.Indicator><Check className="w-3 h-3 text-white" strokeWidth={3} /></Checkbox.Indicator>
      </Checkbox.Root>
      <label htmlFor={id} className="text-[12px] text-ink-muted leading-relaxed cursor-pointer select-none">{label}</label>
    </div>
    {hint && <p className="text-[11px] text-ink-faint pl-[26px]">{hint}</p>}
  </div>
);

export default AppCheckbox;