import React, { Suspense, lazy, useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import DeviceExpiredOverlay from './components/common/DeviceExpiredOverlay';

// Auth
const LoginPage = lazy(() => import('./views/LoginPage'));

// Child views
const ChildApp  = lazy(() => import('./views/child/ChildApp'));

// Parent views
const ParentApp = lazy(() => import('./views/parent/ParentApp'));

// Kiosk view
const KioskApp  = lazy(() => import('./views/KioskApp'));

const MIN_LOADING_MS = 1000;

function AppRouter() {
  const { user, loading } = useAuth();
  const [minElapsed, setMinElapsed] = useState(false);
  const [deviceExpired, setDeviceExpired] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setMinElapsed(true), MIN_LOADING_MS);
    return () => clearTimeout(t);
  }, []);

  // Listen for DEVICE_REQUIRED events fired by api.js
  useEffect(() => {
    function onExpired() { setDeviceExpired(true); }
    window.addEventListener('device-key-required', onExpired);
    return () => window.removeEventListener('device-key-required', onExpired);
  }, []);

  if (loading || !minElapsed) {
    return (
      <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100vh', flexDirection:'column', gap:'1rem', background:'var(--bg)' }}>
        <img src="/loading.png" alt="" style={{ width: 220, height: 220, objectFit: 'contain' }} />
        <div className="spinner" />
      </div>
    );
  }

  if (deviceExpired) {
    return <DeviceExpiredOverlay onDismiss={() => setDeviceExpired(false)} />;
  }

  if (!user) return <LoginPage />;

  if (user.role === 'child')  return <ChildApp />;
  if (user.role === 'kiosk')  return <KioskApp />;
  return <ParentApp />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Suspense fallback={<div className="spinner" style={{ marginTop:'40vh' }} />}>
          <AppRouter />
        </Suspense>
      </AuthProvider>
    </BrowserRouter>
  );
}
