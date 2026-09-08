import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './index.css';
import App from './App.tsx';
import { AuthProvider } from './auth/AuthContext';
import { iniciarPausaPorInactividad } from './lib/inactividad';
import { ErrorBoundary } from './lib/ErrorBoundary';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

// Corta el polling de respaldo cuando nadie toca el equipo: una pestaña
// olvidada mantenía despierto el compute de Neon toda la noche. Ver
// src/lib/inactividad.ts.
iniciarPausaPorInactividad(queryClient);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Red de contención de último recurso: cubre también lo que no pasa por
        ShellAdmin — el POS de CAJERO/ENCARGADO y las pantallas de PRODUCCION. */}
    <ErrorBoundary nombre="la aplicación">
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <App />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);
