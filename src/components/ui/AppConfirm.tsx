import React, { useCallback, useRef, useState } from 'react';
import { AppDialog } from './AppDialog';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'default' | 'warning' | 'danger';
}

interface ConfirmState extends ConfirmOptions {
  resolve: (v: boolean) => void;
}

const ConfirmContext = React.createContext<(opts: ConfirmOptions) => Promise<boolean>>(() => Promise.resolve(false));

/** 全应用统一确认对话框（替换 window.confirm）。 */
export const ConfirmProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<ConfirmState | null>(null);
  const idRef = useRef(0);

  const ask = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      idRef.current += 1;
      setState({ ...opts, resolve });
    });
  }, []);

  const settle = (value: boolean) => {
    state?.resolve(value);
    setState(null);
  };

  const variant = state?.variant ?? 'default';
  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <AppDialog
        open={Boolean(state)}
        onOpenChange={(open) => { if (!open) settle(false); }}
        title={state?.title || ''}
        size="sm"
        footer={(
          <>
            <button className="px-4 py-2 text-[13px] text-ink-muted hover:text-ink-text btn-text" onClick={() => settle(false)}>
              {state?.cancelLabel || '取消'}
            </button>
            <button
              className={`px-4 py-2 text-[13px] font-semibold text-white ${variant === 'danger' ? 'bg-ink-danger' : variant === 'warning' ? 'bg-ink-warning' : 'bg-ink-solid'} disabled:opacity-50`}
              style={{ borderRadius: 10 }}
              onClick={() => settle(true)}
            >
              {state?.confirmLabel || '确认'}
            </button>
          </>
        )}
      >
        <p className="text-[13px] text-ink-text leading-relaxed whitespace-pre-wrap">{state?.message}</p>
      </AppDialog>
    </ConfirmContext.Provider>
  );
};

export const useConfirm = () => React.useContext(ConfirmContext);