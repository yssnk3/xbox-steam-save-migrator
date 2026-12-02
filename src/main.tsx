import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ToastProvider } from './components/Toast';
import { ConfirmProvider } from './components/ui/AppConfirm';
import * as Tooltip from '@radix-ui/react-tooltip';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ToastProvider>
      <ConfirmProvider>
        <Tooltip.Provider delayDuration={200} skipDelayDuration={300}>
          <App />
        </Tooltip.Provider>
      </ConfirmProvider>
    </ToastProvider>
  </React.StrictMode>
);