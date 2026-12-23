import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { 
  BrowserRouter as Router, 
  Routes, 
  Route, 
  Navigate, 
  useLocation 
} from 'react-router-dom';
import axios from 'axios';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SocketProvider } from './context/SocketContext';
import { LanguageProvider } from './context/LanguageContext';
import { SystemProvider } from './context/SystemContext';
import { Geolocation } from '@capacitor/geolocation';

// Components & Layout
import Sidebar from './components/Sidebar';
import Header from './components/Header';
import MobileBottomNav from './components/MobileBottomNav';
import NotificationHandler from './components/NotificationHandler';
import EmergencyBroadcastHandler from './components/EmergencyBroadcastHandler';
import { syncOfflineQueue, syncOfflineIncidentDraft } from './utils/offlineQueue';

// Route-level code-splitting (React.lazy) — keeps /login and first paint ultra-lean
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const ResidentDashboard = lazy(() => import('./pages/ResidentDashboard'));
const ReportIncident = lazy(() => import('./pages/ReportIncident'));
const IncidentList = lazy(() => import('./pages/IncidentList'));
const TrackStatus = lazy(() => import('./pages/TrackStatus'));
const NewsUpdates = lazy(() => import('./pages/NewsUpdates'));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard'));
const UserManagement = lazy(() => import('./pages/UserManagement'));
const CommandMap = lazy(() => import('./pages/CommandMap'));
const AdminVehicles = lazy(() => import('./pages/AdminVehicles'));
const AdminAnalytics = lazy(() => import('./pages/AdminAnalytics'));

// Subpages
const EmergencyTips = lazy(() => import('./pages/EmergencyTips'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'));
const UserProfile = lazy(() => import('./pages/UserProfile'));
const AdminResponders = lazy(() => import('./pages/AdminResponders'));
const SystemLogs = lazy(() => import('./pages/SystemLogs'));
const AdminVerifyUsers = lazy(() => import('./pages/AdminVerifyUsers'));
const AdminViewUser = lazy(() => import('./pages/AdminViewUser'));
const MoreMenu = lazy(() => import('./pages/MoreMenu'));

// Community & Utility Pages
const Household = lazy(() => import('./pages/Household'));
const EvacuationCenters = lazy(() => import('./pages/EvacuationCenters'));
const Hotlines = lazy(() => import('./pages/Hotlines'));
const DownloadApp = lazy(() => import('./pages/DownloadApp'));
const Settings = lazy(() => import('./pages/Settings'));

const RouteLoader = () => (
  <div style={{
    display: 'flex',
    minHeight: '55vh',
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'column',
    gap: '12px',
    color: 'var(--text-light)'
  }}>
    <div style={{
      border: '3px solid var(--border-color)',
      borderTop: '3px solid var(--primary-color)',
      borderRadius: '50%',
      width: '32px',
      height: '32px',
      animation: 'spin 0.9s linear infinite'
    }} />
    <span style={{ fontSize: '13px', fontWeight: '600' }}>Loading...</span>
  </div>
);

// Protected Route Wrapper
const ProtectedRoute = ({ children, allowedRoles }) => {
  const { user, loading } = useAuth();
  const location = useLocation();
  const [showSlowWarning, setShowSlowWarning] = useState(false);

  useEffect(() => {
    let timer;
    if (loading) {
      timer = setTimeout(() => {
        setShowSlowWarning(true);
      }, 4000); // Show warning after 4 seconds of loading
    }
    return () => clearTimeout(timer);
  }, [loading]);

  if (loading) {
    return (
      <div style={{ display: 'flex', height: '100vh', width: '100vw', alignItems: 'center', justifyContent: 'center', backgroundColor: 'var(--bg-color)', flexDirection: 'column', gap: '12px' }}>
        <div style={{ border: '4px solid var(--border-color)', borderTop: '4px solid var(--primary-color)', borderRadius: '50%', width: '40px', height: '40px', animation: 'pulse 1s infinite' }}></div>
        <p style={{ fontFamily: 'var(--font-display)', fontWeight: '600', color: 'var(--primary-color)' }}>Loading Jamindan Emergency Response Platform...</p>
        {showSlowWarning && (
          <p style={{ fontSize: '13px', color: 'var(--text-light)', textAlign: 'center', maxWidth: '300px', marginTop: '10px' }}>
            Waking up the cloud server... This can take up to 50 seconds on the free tier. Please wait.
          </p>
        )}
      </div>
    );
  }

  if (!user) {
    return <Navigate to={`/login${location.search}`} state={{ from: location }} replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    if (user.role === 'Admin' || user.role === 'Responder') {
      return <Navigate to={`/admin${location.search}`} replace />;
    } else {
      return <Navigate to={`/dashboard${location.search}`} replace />;
    }
  }

  return children;
};

// Root Redirect Preserving Broadcast Query Parameters
const RootRedirect = () => {
  const location = useLocation();
  return <Navigate to={`/dashboard${location.search}`} replace />;
};

const getSafeAudioUnlocked = () => {
  try {
    return sessionStorage.getItem('audio_unlocked') === 'true';
  } catch (e) {
    return false;
  }
};

window.globalAudioCtx = null;

// Main App Layout Wrapper (Resolves titles dynamically to match templates)
const AppLayout = ({ children }) => {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const toggleSidebar = () => setSidebarOpen(!sidebarOpen);
  const { user, setUser } = useAuth();
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [audioUnlocked, setAudioUnlocked] = useState(() => getSafeAudioUnlocked());
  const [goingOnDuty, setGoingOnDuty] = useState(false);

  const [installPrompt, setInstallPrompt] = useState(null);

  // Keep audio unlock gate synchronized with sessionStorage when switching accounts on shared devices
  useEffect(() => {
    setAudioUnlocked(getSafeAudioUnlocked());
  }, [user?.id]);

  // Unlock single canonical Web Audio + HTML5 <audio> pair mounted in NotificationHandler (NO duty mutation)
  const unlockAudioOnly = () => {
    try {
      const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
      if (AudioCtxClass) {
        if (!window.globalAudioCtx || window.globalAudioCtx.state === 'closed') {
          window.globalAudioCtx = new AudioCtxClass();
        }
        if (window.globalAudioCtx.state === 'suspended') {
          window.globalAudioCtx.resume().catch(() => {});
        }
        // Play and cleanly stop a brief 50ms silent tone to unlock Web Audio for this session
        const osc = window.globalAudioCtx.createOscillator();
        const gain = window.globalAudioCtx.createGain();
        osc.connect(gain);
        gain.connect(window.globalAudioCtx.destination);
        gain.gain.value = 0.000001;
        const now = window.globalAudioCtx.currentTime;
        osc.onended = () => {
          try { osc.disconnect(); gain.disconnect(); } catch (e) {}
        };
        osc.start(now);
        osc.stop(now + 0.05);
      }

      const sirenEl = document.getElementById('siren-audio');
      window.sirenAudio = sirenEl;
      if (sirenEl && sirenEl.paused) {
        sirenEl.volume = 0.001;
        sirenEl.play().then(() => {
          if (window.isAlarmStopped !== false) {
            sirenEl.pause();
            sirenEl.currentTime = 0;
          }
          sirenEl.volume = 1;
        }).catch(() => {
          sirenEl.volume = 1;
        });
      }

      const chimeEl = document.getElementById('chime-audio');
      window.chimeAudio = chimeEl;
      if (chimeEl && chimeEl.paused) {
        chimeEl.volume = 0.001;
        chimeEl.play().then(() => {
          chimeEl.pause();
          chimeEl.currentTime = 0;
          chimeEl.volume = 1;
        }).catch(() => {
          chimeEl.volume = 1;
        });
      }
    } catch (e) {
      console.warn('Audio unlock failed:', e);
    }
  };

  // Passive audio pre-warm on first gesture ONLY for non-staff users (never bypasses Responder Go On Duty gate or mutates duty)
  useEffect(() => {
    const isStaff = user && (user.role === 'Admin' || user.role === 'Responder');
    if (isStaff && !audioUnlocked) return;

    const unlockOnFirstInteraction = () => {
      if (!getSafeAudioUnlocked()) {
        unlockAudioOnly();
        setAudioUnlocked(true);
        try { sessionStorage.setItem('audio_unlocked', 'true'); } catch (storageErr) {}
      }
    };
    window.addEventListener('click', unlockOnFirstInteraction, { once: true });
    window.addEventListener('touchstart', unlockOnFirstInteraction, { once: true });
    return () => {
      window.removeEventListener('click', unlockOnFirstInteraction);
      window.removeEventListener('touchstart', unlockOnFirstInteraction);
    };
  }, [user?.role, audioUnlocked]);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    
    const handleOnline = async () => { 
      setIsOffline(false); 
      try {
        const syncRes = await syncOfflineQueue();
        if (syncRes && syncRes.synced) {
          console.log('[OfflineQueue] Successfully auto-synced queued offline SOS report:', syncRes);
        }
      } catch (e) {
        console.warn('[OfflineQueue] Sync failed on reconnect:', e);
      }
      try {
        const draftRes = await syncOfflineIncidentDraft();
        if (draftRes && draftRes.synced) {
          console.log('[OfflineQueue] Successfully auto-synced queued offline incident draft:', draftRes);
        }
      } catch (e) {
        console.warn('[OfflineQueue] Draft sync failed on reconnect:', e);
      }
    };
    let startupTimer = null;
    if (navigator.onLine && user) {
      startupTimer = setTimeout(() => handleOnline(), 1000);
    }
    const handleOffline = () => setIsOffline(true);

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      if (startupTimer) clearTimeout(startupTimer);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [user?.id]);

  const handleInstallClick = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome === 'accepted') {
      setInstallPrompt(null);
    }
  };
  const location = useLocation();

  // Resolve Header parameters based on route and user profile
  let pageTitle = "Emergency Response";
  let pageSubtitle = "Municipality of Jamindan";

  const path = location.pathname;

  // Throttled Live Location Sync (prevents 60 req/min GPS write spam & battery drain)
  useEffect(() => {
    if (!user?.id) return;

    let watchId = null;
    let cancelled = false;
    let lastSentAt = 0;
    let lastLat = null;
    let lastLng = null;
    const isResponder = user.role === 'Responder';
    const MIN_INTERVAL_MS = isResponder ? 15000 : 60000;
    const MIN_DISTANCE_M = isResponder ? 20 : 50;

    const haversineMeters = (lat1, lng1, lat2, lng2) => {
      const toRad = (deg) => (deg * Math.PI) / 180;
      const R = 6371000;
      const dLat = toRad(lat2 - lat1);
      const dLng = toRad(lng2 - lng1);
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
      return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    };

    const sendLocation = async (latitude, longitude, force = false) => {
      const now = Date.now();
      if (!force) {
        if (now - lastSentAt < MIN_INTERVAL_MS) return;
        if (lastLat !== null && lastLng !== null && haversineMeters(lastLat, lastLng, latitude, longitude) < MIN_DISTANCE_M) {
          return;
        }
      }
      lastSentAt = now;
      lastLat = latitude;
      lastLng = longitude;
      try {
        await axios.put('/api/auth/location', { latitude, longitude });
      } catch (err) {
        console.error('Failed to sync live location', err);
      }
    };

    const initTracking = async () => {
      if (window.Capacitor) {
        try {
          const perm = await Geolocation.checkPermissions();
          if (perm.location !== 'granted') {
            const req = await Geolocation.requestPermissions();
            if (req.location !== 'granted') return;
          }
          if (cancelled) return;
          
          const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: isResponder });
          if (cancelled) return;
          sendLocation(pos.coords.latitude, pos.coords.longitude, true);

          // Continuous high-frequency watch only for on-duty Responders; Residents/Admins sync on initial load + movement >= 50m / 60s
          const nativeWatchId = await Geolocation.watchPosition(
            { enableHighAccuracy: isResponder, timeout: 15000, maximumAge: 15000 },
            (pos, err) => {
              if (!cancelled && pos) sendLocation(pos.coords.latitude, pos.coords.longitude, false);
            }
          );
          if (cancelled) {
            if (nativeWatchId !== null && nativeWatchId !== undefined) {
              Geolocation.clearWatch({ id: nativeWatchId });
            }
            return;
          }
          watchId = nativeWatchId;
        } catch (e) {
          console.warn('Native GPS tracking failed', e);
        }
      } else if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => { if (!cancelled) sendLocation(pos.coords.latitude, pos.coords.longitude, true); },
          (err) => console.warn('Initial GPS query failed', err),
          { enableHighAccuracy: isResponder, maximumAge: 15000, timeout: 10000 }
        );

        // Only maintain continuous watchPosition for Responders (keeps Residents & Admins off continuous GPS battery/DB drain)
        if (isResponder) {
          watchId = navigator.geolocation.watchPosition(
            (pos) => { if (!cancelled) sendLocation(pos.coords.latitude, pos.coords.longitude, false); },
            (err) => console.warn('GPS movement watch failed', err),
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 15000 }
          );
        }
      }
    };

    initTracking();

    return () => {
      cancelled = true;
      if (window.Capacitor && watchId !== null && watchId !== undefined) {
        Geolocation.clearWatch({ id: watchId });
      } else if (watchId !== null && watchId !== undefined) {
        navigator.geolocation.clearWatch(watchId);
      }
    };
  }, [user?.id, user?.role]);

    // Global Audio Alarm is now handled by NotificationHandler
  if (path === '/dashboard') {
    pageTitle = "Dashboard";
    pageSubtitle = "Stay safe. We're here to help.";
  } else if (path === '/report') {
    pageTitle = "Report Incident";
    pageSubtitle = "Please provide details about the incident";
  } else if (path.startsWith('/incidents')) {
    if (path.includes('/') && path.split('/').length > 2) {
      pageTitle = "Track Status";
      pageSubtitle = "View the status of your reports";
    } else {
      pageTitle = user?.role === 'Resident' ? "Track Status" : "Incident Inbox";
      pageSubtitle = user?.role === 'Resident' ? "View the status of your reports" : "Manage incoming incident logs";
    }
  } else if (path === '/news') {
    pageTitle = "News & Updates";
    pageSubtitle = "Stay informed with the latest updates";
  } else if (path === '/tips') {
    pageTitle = "Emergency Tips";
    pageSubtitle = "Essential safety guides and checklists";
  } else if (path === '/notifications') {
    pageTitle = "Notifications";
    pageSubtitle = "System alerts and feedback messages";
  } else if (path === '/profile') {
    pageTitle = "Profile settings";
    pageSubtitle = "Configure user details and credentials";
  } else if (path === '/settings') {
    pageTitle = "Settings";
    pageSubtitle = "Manage system preferences";
  } else if (path === '/admin') {
    pageTitle = user?.role === 'Responder' ? "Responder Dashboard" : "Admin Dashboard";
    pageSubtitle = user?.role === 'Responder' ? "Active Incident Operations" : "Overview of the system";
  } else if (path === '/users') {
    pageTitle = "User Management";
    pageSubtitle = "Manage all platform users";
  } else if (path === '/responders') {
    pageTitle = "Responder Directory";
    pageSubtitle = "Active rescue dispatch lists";
  } else if (path === '/logs') {
    pageTitle = "System Audit Logs";
    pageSubtitle = "System operations history";
  } else if (path === '/more') {
    pageTitle = "More";
    pageSubtitle = "Additional modules and settings";
  } else if (path === '/evacuation') {
    pageTitle = "Evacuation Centers";
    pageSubtitle = "Locate safe shelters and view capacity";
  } else if (path === '/household') {
    pageTitle = "Household List";
    pageSubtitle = "Manage family members and details";
  } else if (path === '/hotlines') {
    pageTitle = "Emergency Hotlines";
    pageSubtitle = "Direct access to emergency responders";
  } else if (path === '/admin-analytics') {
    pageTitle = "Analytics & Reports";
    pageSubtitle = "System performance and incident metrics";
  } else if (path === '/admin-vehicles') {
    pageTitle = "Emergency Vehicles";
    pageSubtitle = "Fleet status and deployment tracking";
  } else if (path === '/verifications') {
    pageTitle = "Pending Verifications";
    pageSubtitle = "Review new user registrations";
  } else if (path.startsWith('/admin/users/')) {
    pageTitle = "User Profile";
    pageSubtitle = "View and edit user details";
  }

  const handleUnlockAudio = async () => {
    if (goingOnDuty) return;
    setGoingOnDuty(true);

    // 1. Synchronously unlock the canonical Web Audio & <audio> elements inside the user gesture stack
    unlockAudioOnly();

    // 2. Persist ON DUTY on the server and synchronize AuthContext + cached user storage immediately
    try {
      if (user && (user.role === 'Admin' || user.role === 'Responder')) {
        await axios.put('/api/auth/duty', { is_on_duty: 1 });
        setUser(prev => {
          if (!prev) return prev;
          const updated = { ...prev, is_on_duty: 1 };
          const serialized = JSON.stringify(updated);
          try {
            if (sessionStorage.getItem('token')) sessionStorage.setItem('cached_user', serialized);
            if (localStorage.getItem('token')) localStorage.setItem('cached_user', serialized);
          } catch (storageErr) {}
          return updated;
        });
      }
    } catch (dutyErr) {
      console.warn('Failed to update on-duty status:', dutyErr);
    } finally {
      setAudioUnlocked(true);
      try { sessionStorage.setItem('audio_unlocked', 'true'); } catch (storageErr) {}
      setGoingOnDuty(false);
    }
  };

  // If Admin/Responder and Audio is NOT unlocked, show the Go On Duty Screen
  if (user && (user.role === 'Admin' || user.role === 'Responder') && !audioUnlocked) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw', alignItems: 'center', justifyContent: 'center', backgroundColor: 'var(--bg-color)', padding: '20px', textAlign: 'center', zIndex: 9999 }}>
        <div style={{ background: 'var(--card-bg)', padding: '40px 30px', borderRadius: '24px', boxShadow: '0 10px 40px rgba(0,0,0,0.1)', maxWidth: '400px', width: '100%' }}>
          <div style={{ width: '80px', height: '80px', background: 'rgba(231, 76, 60, 0.1)', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 24px' }}>
            <span style={{ fontSize: '40px' }}>🔔</span>
          </div>
          <h2 style={{ fontSize: '24px', fontWeight: '800', color: 'var(--text-main)', marginBottom: '12px' }}>Ready for Duty?</h2>
          <p style={{ fontSize: '15px', color: 'var(--text-light)', marginBottom: '32px', lineHeight: '1.5' }}>
            Browser policies require you to click before audio alarms can play. Click the button below to go on duty and enable the emergency siren.
          </p>
          <button 
            type="button"
            disabled={goingOnDuty}
            onClick={handleUnlockAudio}
            style={{ width: '100%', padding: '16px', background: 'var(--danger-color)', color: 'white', border: 'none', borderRadius: '14px', fontSize: '16px', fontWeight: '800', cursor: goingOnDuty ? 'wait' : 'pointer', opacity: goingOnDuty ? 0.8 : 1, boxShadow: '0 4px 15px rgba(231, 76, 60, 0.4)' }}
          >
            {goingOnDuty ? 'Going On Duty...' : 'Go On Duty'}
          </button>
        </div>
      </div>
    );
  }    return (
      <><div className="app-container">
      <Sidebar 
        isOpen={sidebarOpen} 
        toggleSidebar={toggleSidebar} 
      />
      <div className="main-content">
        
        {isOffline && (
          <div style={{ backgroundColor: '#f39c12', color: 'white', padding: '10px', textAlign: 'center', fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
            <span style={{ fontSize: '18px' }}>⚠️</span> Offline Mode: Showing cached emergency data.
          </div>
        )}
        <Header title={pageTitle} subtitle={pageSubtitle} toggleSidebar={toggleSidebar} />
        {children}<div style={{ height: "100px", width: "100%", flexShrink: 0 }} className="mobile-bottom-spacer"></div>
      </div>
      {installPrompt && (
        <div style={{ position: 'fixed', bottom: '80px', right: '20px', left: 'auto', width: 'calc(100% - 40px)', maxWidth: '350px', padding: '16px', backgroundColor: '#eaf5ee', borderRadius: '12px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', border: '1px solid #a9dfbf', display: 'flex', justifyContent: 'space-between', alignItems: 'center', zIndex: 9999 }}>
          <div>
            <div style={{ fontWeight: '800', color: 'var(--primary-color)', fontSize: '15px', marginBottom: '4px' }}>Install App</div>
            <div style={{ fontSize: '12px', color: 'var(--text-light)', lineHeight: '1.4' }}>Add to home screen for offline emergency access.</div>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button onClick={() => setInstallPrompt(null)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: '12px', cursor: 'pointer', padding: '8px' }}>Dismiss</button>
            <button onClick={handleInstallClick} className="btn btn-primary" style={{ padding: '8px 16px', fontSize: '13px', fontWeight: '700' }}>Install</button>
          </div>
        </div>
      )}

      {sidebarOpen && (
        <div 
          onClick={toggleSidebar} 
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 95 }}
          className="menu-toggle"
        />
      )}
      </div><MobileBottomNav />
    </>
  );
};

// Top-Level Error Boundary to protect iOS and mobile web views from white screens
class GlobalErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[GlobalErrorBoundary] Caught rendering error:', error, errorInfo);
  }

  handleReload = () => {
    try {
      sessionStorage.clear();
      window.location.reload();
    } catch (e) {
      window.location.href = '/login';
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh',
          padding: '24px',
          textAlign: 'center',
          backgroundColor: '#eaeeeb',
          fontFamily: 'sans-serif'
        }}>
          <div style={{
            maxWidth: '440px',
            width: '100%',
            backgroundColor: '#ffffff',
            padding: '30px 24px',
            borderRadius: '16px',
            boxShadow: '0 8px 30px rgba(0,0,0,0.12)',
            border: '1px solid #dbe2dd'
          }}>
            <div style={{ fontSize: '40px', marginBottom: '12px' }}>🚨</div>
            <h2 style={{ fontSize: '20px', fontWeight: '800', color: '#2c3e50', marginBottom: '8px' }}>
              Jamindan Emergency Response
            </h2>
            <p style={{ fontSize: '13px', color: '#5a6e5f', marginBottom: '20px', lineHeight: '1.5' }}>
              The platform encountered a display issue on this device. Tap the button below to restore your session.
            </p>
            <button
              onClick={this.handleReload}
              style={{
                width: '100%',
                padding: '14px',
                backgroundColor: '#3d7a50',
                color: '#ffffff',
                border: 'none',
                borderRadius: '10px',
                fontWeight: '700',
                fontSize: '14px',
                cursor: 'pointer'
              }}
            >
              🔄 Refresh & Restore
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function App() {
  return (
    <GlobalErrorBoundary>
      <AuthProvider>
        <SocketProvider>
          <NotificationHandler />
          <LanguageProvider>
            <SystemProvider>
              <Router>
              <EmergencyBroadcastHandler />
              <Suspense fallback={<RouteLoader />}>
            <Routes>
              {/* Public Routes */}
              <Route path="/" element={<RootRedirect />} />
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/download" element={<DownloadApp />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password/:token" element={<ResetPassword />} />

              {/* Resident Routes */}
              <Route path="/dashboard" element={
                <ProtectedRoute allowedRoles={['Resident']}>
                  <AppLayout>
                    <ResidentDashboard />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/report" element={
                <ProtectedRoute allowedRoles={['Resident', 'Admin', 'Responder']}>
                  <AppLayout>
                    <ReportIncident />
                  </AppLayout>
                </ProtectedRoute>
              } />

              {/* Shared / Multi-role Status Tracking Routes */}
              <Route path="/incidents" element={
                <ProtectedRoute allowedRoles={['Resident', 'Admin', 'Responder']}>
                  <AppLayout>
                    <IncidentList />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/incidents/:id" element={
                <ProtectedRoute allowedRoles={['Resident', 'Admin', 'Responder']}>
                  <AppLayout>
                    <TrackStatus />
                  </AppLayout>
                </ProtectedRoute>
              } />

              {/* News & Bulletins */}
              <Route path="/news" element={
                <ProtectedRoute allowedRoles={['Resident', 'Admin', 'Responder']}>
                  <AppLayout>
                    <NewsUpdates />
                  </AppLayout>
                </ProtectedRoute>
              } />

              {/* Subpages for Resident */}
              <Route path="/tips" element={
                <ProtectedRoute allowedRoles={['Resident', 'Admin', 'Responder']}>
                  <AppLayout>
                    <EmergencyTips />
                  </AppLayout>
                </ProtectedRoute>
              } />
              
              <Route path="/more" element={
                <ProtectedRoute allowedRoles={['Resident', 'Responder', 'Admin']}>
                  <AppLayout>
                    <MoreMenu />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/household" element={
                <ProtectedRoute allowedRoles={['Resident']}>
                  <AppLayout>
                    <Household />
                  </AppLayout>
                </ProtectedRoute>
              } />
              
              {/* Other App Sections */}
              <Route path="/hotlines" element={
                <ProtectedRoute>
                  <AppLayout>
                    <Hotlines />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/evacuation" element={
                <ProtectedRoute><AppLayout><EvacuationCenters /></AppLayout></ProtectedRoute>
              } />
              <Route path="/settings" element={
                <ProtectedRoute><AppLayout><Settings /></AppLayout></ProtectedRoute>
              } />
              <Route path="/notifications" element={
                <ProtectedRoute allowedRoles={['Resident', 'Admin', 'Responder']}>
                  <AppLayout>
                    <NotificationsPage />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/profile" element={
                <ProtectedRoute allowedRoles={['Resident', 'Admin', 'Responder']}>
                  <AppLayout>
                    <UserProfile />
                  </AppLayout>
                </ProtectedRoute>
              } />

              {/* Administrative / Responder Routes */}
              <Route path="/admin" element={
                <ProtectedRoute allowedRoles={['Admin', 'Responder']}>
                  <AppLayout>
                    <AdminDashboard />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/command-map" element={
                <ProtectedRoute allowedRoles={['Admin', 'Responder']}>
                  <CommandMap />
                </ProtectedRoute>
              } />
              <Route path="/admin-vehicles" element={
                <ProtectedRoute allowedRoles={['Admin']}>
                  <AppLayout>
                    <AdminVehicles />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/admin-analytics" element={
                <ProtectedRoute allowedRoles={['Admin']}>
                  <AppLayout>
                    <AdminAnalytics />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/verifications" element={
                <ProtectedRoute allowedRoles={['Admin']}>
                  <AppLayout>
                    <AdminVerifyUsers />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/users" element={
                <ProtectedRoute allowedRoles={['Admin']}>
                  <AppLayout>
                    <UserManagement />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/admin/users/:id" element={
                <ProtectedRoute allowedRoles={['Admin']}>
                  <AppLayout>
                    <AdminViewUser />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/responders" element={
                <ProtectedRoute allowedRoles={['Admin', 'Responder']}>
                  <AppLayout>
                    <AdminResponders />
                  </AppLayout>
                </ProtectedRoute>
              } />
              <Route path="/logs" element={
                <ProtectedRoute allowedRoles={['Admin']}>
                  <AppLayout>
                    <SystemLogs />
                  </AppLayout>
                </ProtectedRoute>
              } />

              {/* Redirects */}
              <Route path="*" element={<Navigate to="/login" replace />} />
            </Routes>
              </Suspense>
          </Router>
        </SystemProvider>
      </LanguageProvider>
      </SocketProvider>
    </AuthProvider>
    </GlobalErrorBoundary>
  );
}

export default App;





















