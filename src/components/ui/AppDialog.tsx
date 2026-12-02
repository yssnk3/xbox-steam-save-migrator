import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

interface AppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** 关闭按钮/ Esc 是否可用；危险确认类对话框可关闭 */
  dismissible?: boolean;
}

const SIZE_CLASS: Record<string, string> = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-3xl',
};

/** 统一模态浮层（玻璃 + Radix 行为：焦点圈/Esc/滚动锁）。 */
export const AppDialog: React.FC<AppDialogProps> = ({
  open, onOpenChange, title, description, children, footer, size = 'md', dismissible = true,
}) => (
  <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay-glass fixed inset-0 z-[90]" />
      <Dialog.Content
        className={`glass-panel fixed left-1/2 top-1/2 z-[95] w-[calc(100vw-2rem)] ${SIZE_CLASS[size]} -translate-x-1/2 -translate-y-1/2 flex flex-col max-h-[88vh] overflow-hidden modal-animate`}
        onInteractOutside={(e) => { if (!dismissible) e.preventDefault(); }}
        onEscapeKeyDown={(e) => { if (!dismissible) e.preventDefault(); }}
      >
        <header className="shrink-0 flex items-start justify-between gap-4 px-5 py-4 border-b border-ink-borderSoft">
          <div className="min-w-0">
            <Dialog.Title className="t-title">{title}</Dialog.Title>
            {description && <Dialog.Description className="t-meta mt-0.5">{description}</Dialog.Description>}
          </div>
          {dismissible && (
            <Dialog.Close className="p-1.5 rounded-card text-ink-muted hover:text-ink-text hover:bg-ink-hover transition-colors shrink-0" aria-label="关闭">
              <X className="w-4 h-4" />
            </Dialog.Close>
          )}
        </header>
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="shrink-0 px-5 py-3 border-t border-ink-borderSoft flex items-center justify-end gap-2">{footer}</footer>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
);

export default AppDialog;