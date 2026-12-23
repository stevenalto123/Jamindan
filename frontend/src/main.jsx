import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './index.css';
import { registerSW } from 'virtual:pwa-register';
import axios from 'axios';

// Connect directly to the cloud backend on Render
const BACKEND_URL = import.meta.env.VITE_API_URL || 'https://jamindan-sg.onrender.com';
axios.defaults.baseURL = BACKEND_URL;

const getOriginSafe = (urlStr, base) => {
  try {
    return (base ? new URL(urlStr, base) : new URL(urlStr)).origin;
  } catch (e) {
    return null;
  }
};

const isBackendRequest = (config) => {
  const url = String(config?.url || '').trim();
  if (!url) return false;
  // Reject protocol-relative URLs (both '//evil.com' and '/\evil.com')
  if (url.startsWith('//') || url.startsWith('/\\')) return false;

  const fallbackOrigin = typeof window !== 'undefined' ? window.location.origin : null;
  const trustedOrigin = getOriginSafe(axios.defaults.baseURL || BACKEND_URL) || getOriginSafe(BACKEND_URL) || fallbackOrigin;
  if (!trustedOrigin) return false;

  const effectiveBase = config?.baseURL || axios.defaults.baseURL || BACKEND_URL || fallbackOrigin;
  try {
    const resolved = new URL(url, effectiveBase);
    return (
      (resolved.protocol === 'https:' || resolved.protocol === 'http:') &&
      resolved.origin === trustedOrigin
    );
  } catch (e) {
    return false;
  }
};

// Automatically attach authentication Bearer token ONLY to backend API requests (never third-party hosts)
axios.interceptors.request.use((config) => {
  try {
    if (isBackendRequest(config)) {
      const token = sessionStorage.getItem('token') || localStorage.getItem('token');
      if (token) {
        config.headers = config.headers || {};
        if (!config.headers['Authorization'] && !config.headers.Authorization) {
          config.headers['Authorization'] = `Bearer ${token}`;
        }
      }
    }
  } catch (e) {
    // Ignore restricted WebView storage errors
  }
  return config;
}, (error) => Promise.reject(error));

// Register PWA Service Worker for offline support
registerSW({ immediate: true });

// Restore theme from localStorage safely
try {
  const savedTheme = localStorage.getItem('theme');
  if (savedTheme) {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
} catch (e) {
  // Ignore restricted WebView storage errors
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
