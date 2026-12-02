import React from 'react';
import * as Select from '@radix-ui/react-select';
import { ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
}

interface FieldProps {
  label?: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}

/** 字段包装：显式 label 关联控件（不用 placeholder 代替 label）。 */
export const Field: React.FC<FieldProps> = ({ label, hint, className = '', children }) => (
  <div className={`space-y-1.5 ${className}`}>
    {label && <label className="block text-[12px] font-medium text-ink-muted">{label}</label>}
    {children}
    {hint && <p className="text-[11px] text-ink-faint leading-relaxed">{hint}</p>}
  </div>
);

interface AppSelectProps {
  label?: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  className?: string;
  ariaLabel?: string;
}

export const AppSelect: React.FC<AppSelectProps> = ({ label, hint, value, onChange, options, className = '', ariaLabel }) => (
  <Field label={label} hint={hint} className={className}>
    <Select.Root value={value} onValueChange={onChange}>
      <Select.Trigger
        aria-label={ariaLabel || label}
        className="w-full flex items-center justify-between gap-2 bg-ink-base border border-ink-border rounded-btn px-3 py-2 text-[13px] text-ink-text hover:border-ink-faint focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--ink-accent)] transition-colors"
      >
        <Select.Value />
        <Select.Icon><ChevronDown className="w-3.5 h-3.5 text-ink-faint" /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="glass-panel z-[95] p-1 min-w-[var(--radix-select-trigger-width)] modal-animate">
          <Select.Viewport>
            {options.map((o) => (
              <Select.Item
                key={o.value}
                value={o.value}
                className="px-2.5 py-1.5 text-[13px] rounded-btn text-ink-text cursor-pointer data-[highlighted]:bg-ink-hover outline-none"
              >
                <Select.ItemText>{o.label}</Select.ItemText>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  </Field>
);

export default AppSelect;