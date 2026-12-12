import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './app';
import { AppErrorBoundary, OutdatedBar } from './components/app-guard';
import { ToastProvider } from './components/toast';
import { installClientErrorReporting } from './client-errors';
import './styles.css';

installClientErrorReporting();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename="/admin">
      <AppErrorBoundary>
        <ToastProvider>
          <App />
        </ToastProvider>
        <OutdatedBar />
      </AppErrorBoundary>
    </BrowserRouter>
  </StrictMode>,
);
