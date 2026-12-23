import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { 
  Bell, 
  MapPin, 
  ShieldAlert, 
  AlertTriangle,
  PhoneCall,
  Clock,
  Radio,
  Power,
  Truck,
  Ambulance,
  BarChart3,
  Users,
  Activity,
  X,
  Map,
  ClipboardList,
  CheckCircle
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import CommandMap from './CommandMap';

const JAMINDAN_BARANGAYS = [
  'Agambulong', 'Agbun-od', 'Agcagay', 'Aglibacao', 'Agloloway', 
  'Bayebaye', 'Caridad', 'Esperanza', 'Fe', 'Ganzon', 
  'Guintas', 'Igang', 'Jaena Norte', 'Jaena Sur', 'Jagnaya', 
  'Lapaz', 'Linambasan', 'Lucero', 'Maantol', 'Masgrau', 
  'Milan', 'Molet', 'Pangabat', 'Pangabuan', 'Pasol-o', 
  'Poblacion', 'San Jose', 'San Juan', 'San Vicente', 'Santo Rosario'
].sort();

const AREA_OPTIONS = {
  ALL: 'Municipality of Jamindan (All Barangays)',
  RIVERBANK: 'Low-lying & Riverbank Barangays (Pangabuan, Jaena Norte, Agambulong, Guintas)',
  POBLACION: 'Town Center & Poblacion Cluster (Poblacion, Esperanza, Fe, Ganzon)',
  UPLAND: 'Upland Mountain Slope Barangays (Agbun-od, Jaena Norte, San Jose, Lucero, Linambasan)',
  EASTERN: 'Eastern Barangays (Milan, Pasol-o, San Vicente, Santo Rosario)'
};

const CLUSTER_PRESETS = [
  {
    key: 'RIVERBANK',
    label: '🌊 Riverbank (4)',
    barangays: ['Agambulong', 'Guintas', 'Jaena Norte', 'Pangabuan']
  },
  {
    key: 'POBLACION',
    label: '🏛️ Poblacion (4)',
    barangays: ['Esperanza', 'Fe', 'Ganzon', 'Poblacion']
  },
  {
    key: 'UPLAND',
    label: '⛰️ Upland (5)',
    barangays: ['Agbun-od', 'Jaena Norte', 'Linambasan', 'Lucero', 'San Jose']
  },
  {
    key: 'EASTERN',
    label: '🧭 Eastern (4)',
    barangays: ['Milan', 'Pasol-o', 'San Vicente', 'Santo Rosario']
  }
];

const formatSelectedBarangays = (selected) => {
  if (!selected || selected.length === 0) return '';
  if (selected.length === JAMINDAN_BARANGAYS.length) return AREA_OPTIONS.ALL;
  const ordered = JAMINDAN_BARANGAYS.filter(b => selected.includes(b));
  if (ordered.length === 1) return `Barangay ${ordered[0]}`;
  return `Barangays ${ordered.join(', ')}`;
};

const NDRRMC_PRESETS = [
  {
    label: '🔴 Red Rainfall / Flood',
    severity: 'extreme',
    title: 'RED RAINFALL WARNING & FLASH FLOOD ADVISORY',
    barangays: ['Agambulong', 'Guintas', 'Jaena Norte', 'Pangabuan'],
    message: 'Torrential rainfall observed due to severe weather disturbance. Severe flooding and river overflow are expected. Residents in low-lying and landslide-prone areas must evacuate immediately to designated evacuation centers or higher ground. Keep hotlines on standby.'
  },
  {
    label: '🌀 Typhoon Signal No. 3',
    severity: 'extreme',
    title: 'TROPICAL CYCLONE WARNING: SIGNAL NO. 3',
    barangays: JAMINDAN_BARANGAYS,
    message: 'Destructive typhoon-force winds and heavy torrential rains expected within 18 hours. Secure dwellings, prepare emergency go-bags, and complete pre-emptive evacuation before nightfall. Stay tuned to MDRRMO Jamindan operations.'
  },
  {
    label: '⛰️ Landslide Warning',
    severity: 'extreme',
    title: 'LANDSLIDE ALERT & UPLAND EVACUATION ADVISORY',
    barangays: ['Agbun-od', 'Jaena Norte', 'Linambasan', 'Lucero', 'San Jose'],
    message: 'Continuous torrential rains have saturated mountain slopes with critical risk of rain-induced landslides, rockfalls, and road blockages. Residents along mountain slopes must evacuate immediately to safe designated zones.'
  },
  {
    label: '🚨 Evacuation Order',
    severity: 'severe',
    title: 'MANDATORY EVACUATION ORDER',
    barangays: ['Agambulong', 'Guintas', 'Jaena Norte', 'Pangabuan'],
    message: 'MDRRMO Jamindan orders mandatory pre-emptive evacuation due to critical water level rise and landslide threat. Barangay DRRM committees and rescue vehicles are deployed. Move immediately to municipal evacuation centers.'
  },
  {
    label: '🌧️ Weather Advisory',
    severity: 'advisory',
    title: 'THUNDERSTORM & HEAVY RAIN ADVISORY',
    barangays: JAMINDAN_BARANGAYS,
    message: 'Moderate to heavy rainshowers with lightning and strong winds expected over Jamindan. Residents are advised to take precautionary measures against localized flash floods and avoid crossing swollen creeks.'
  }
];

const areaMatchesAnyBarangay = (areaText) => {
  if (!areaText) return false;
  return JAMINDAN_BARANGAYS.some((b) => {
    const escaped = b.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    return new RegExp(`(^|\\b|\\W)${escaped}(\\b|\\W|$)`, 'i').test(areaText);
  });
};

const AdminDashboard = () => {
  const { t } = useLanguage();
  const { user, setUser } = useAuth();
  const { socket } = useSocket();
  const [data, setData] = useState(null);
  const [safetyData, setSafetyData] = useState({ summary: { safeCount: 0, evacuatedCount: 0, needsHelpCount: 0 }, recentCheckins: [] });
  const [isCheckinActive, setIsCheckinActive] = useState(false);
  const [togglingCheckin, setTogglingCheckin] = useState(false);
  const [safetyFilter, setSafetyFilter] = useState('All');
  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [safetySearch, setSafetySearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [togglingDuty, setTogglingDuty] = useState(false);
  const [updatingCheckinId, setUpdatingCheckinId] = useState(null);
  const [broadcastTitle, setBroadcastTitle] = useState('');
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [broadcastSeverity, setBroadcastSeverity] = useState('extreme');
  const [selectedBarangays, setSelectedBarangays] = useState(() => [...JAMINDAN_BARANGAYS]);
  const [barangaySearch, setBarangaySearch] = useState('');
  const [broadcastArea, setBroadcastArea] = useState(AREA_OPTIONS.ALL);
  const [isCustomArea, setIsCustomArea] = useState(false);
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const [activeBroadcastData, setActiveBroadcastData] = useState(null);
  const [clearingBroadcast, setClearingBroadcast] = useState(false);
  const [testingSiren, setTestingSiren] = useState(false);
  const lastClearedAtRef = useRef(0);
  const selectAllBarangaysRef = useRef(null);
  const socketRefreshTimerRef = useRef(null);
  const sirenTestCleanupRef = useRef(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (selectAllBarangaysRef.current) {
      selectAllBarangaysRef.current.indeterminate =
        selectedBarangays.length > 0 && selectedBarangays.length < JAMINDAN_BARANGAYS.length;
    }
  }, [selectedBarangays, showBroadcastModal, isCustomArea]);

  const handleToggleSafetyCheckin = async () => {
    setTogglingCheckin(true);
    const targetMode = !isCheckinActive;
    try {
      await axios.post('/api/notifications/safety-checkin/toggle', { active: targetMode });
      setIsCheckinActive(targetMode);
      alert(targetMode ? t('checkinActivatedMsg') : t('checkinDeactivatedMsg'));
      await fetchDashboardStats();
    } catch (err) {
      console.error('Failed to toggle safety check-in status', err);
      const errMsg = err.response?.data?.message || err.message || 'Unknown network error';
      alert(`Failed to update check-in status: ${errMsg}`);
    } finally {
      setTogglingCheckin(false);
    }
  };

  const handleMarkResidentSafe = async (itemOrId) => {
    const targetId = typeof itemOrId === 'object' && itemOrId !== null
      ? itemOrId.id
      : itemOrId;

    if (!targetId) {
      alert('Error: Resident check-in ID is missing.');
      return;
    }

    setUpdatingCheckinId(targetId);
    try {
      // Optimistically update local safety data strictly matching check-in record id
      setSafetyData(prev => {
        if (!prev || !prev.recentCheckins) return prev;
        const updatedCheckins = prev.recentCheckins.map(c => {
          if (c.id === targetId) {
            return { ...c, status: 'Safe' };
          }
          return c;
        });
        const safeCount = updatedCheckins.filter(c => c.status === 'Safe').length;
        const evacCount = updatedCheckins.filter(c => c.status === 'At Evacuation Center').length;
        const needsCount = updatedCheckins.filter(c => c.status === 'Needs Assistance').length;
        return {
          ...prev,
          summary: { safeCount, evacuatedCount: evacCount, needsHelpCount: needsCount },
          recentCheckins: updatedCheckins
        };
      });

      await axios.put(`/api/notifications/safety-checkins/${targetId}/status`, { status: 'Safe' });
      await fetchDashboardStats();
    } catch (err) {
      console.error('Failed to update resident status', err);
      const errMsg = err.response?.data?.message || err.message || 'Unknown network error';
      alert(`Failed to update resident safety status: ${errMsg}`);
      fetchDashboardStats();
    } finally {
      setUpdatingCheckinId(null);
    }
  };

  const updateSelectedBarangays = (nextList) => {
    const ordered = JAMINDAN_BARANGAYS.filter(b => nextList.includes(b));
    setSelectedBarangays(ordered);
    setBroadcastArea(formatSelectedBarangays(ordered));
  };

  const handleToggleBarangay = (brgy) => {
    if (selectedBarangays.includes(brgy)) {
      updateSelectedBarangays(selectedBarangays.filter(b => b !== brgy));
    } else {
      updateSelectedBarangays([...selectedBarangays, brgy]);
    }
  };

  const handleToggleAllBarangays = () => {
    if (selectedBarangays.length === JAMINDAN_BARANGAYS.length) {
      updateSelectedBarangays([]);
    } else {
      updateSelectedBarangays([...JAMINDAN_BARANGAYS]);
    }
  };

  const handleApplyCluster = (clusterBarangays) => {
    if (selectedBarangays.length === JAMINDAN_BARANGAYS.length) {
      updateSelectedBarangays(clusterBarangays);
      return;
    }
    const clusterFullyChecked = clusterBarangays.every(b => selectedBarangays.includes(b));
    if (clusterFullyChecked) {
      updateSelectedBarangays(selectedBarangays.filter(b => !clusterBarangays.includes(b)));
    } else {
      updateSelectedBarangays([...selectedBarangays, ...clusterBarangays]);
    }
  };

  const handleSelectPreset = (preset) => {
    setBroadcastTitle(preset.title);
    setBroadcastMessage(preset.message);
    setBroadcastSeverity(preset.severity);
    const presetBrgys = preset.barangays ? [...preset.barangays] : [...JAMINDAN_BARANGAYS];
    setSelectedBarangays(presetBrgys);
    setBroadcastArea(formatSelectedBarangays(presetBrgys));
    setBarangaySearch('');
    setIsCustomArea(false);
  };

  const fetchDashboardStats = async () => {
    try {
      const [res, safetyRes, broadcastRes] = await Promise.all([
        axios.get('/api/dashboard/stats'),
        axios.get('/api/notifications/safety-checkins').catch(() => ({ data: null })),
        axios.get('/api/notifications/active-broadcast').catch(() => ({ data: null }))
      ]);
      setData(res.data);
      if (safetyRes.data) {
        setSafetyData(safetyRes.data);
        setIsCheckinActive(Boolean(safetyRes.data.isCheckinActive));
      }
      if (broadcastRes?.data) {
        // Prevent resurrecting a broadcast that was stood down within the last 12 seconds
        if (Date.now() - lastClearedAtRef.current > 12000) {
          setActiveBroadcastData(broadcastRes.data);
        }
      }
    } catch (err) {
      console.error('Error fetching admin stats', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDashboardStats();
    // Socket.IO pushes live updates; keep 30s visibility-aware fallback poll
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        fetchDashboardStats();
      }
    }, 30000);
    const handleVisibility = () => {
      if (!document.hidden) fetchDashboardStats();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (socketRefreshTimerRef.current) clearTimeout(socketRefreshTimerRef.current);
      if (sirenTestCleanupRef.current) {
        sirenTestCleanupRef.current();
        sirenTestCleanupRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!socket) return;

    const scheduleRefreshStats = () => {
      if (socketRefreshTimerRef.current) clearTimeout(socketRefreshTimerRef.current);
      socketRefreshTimerRef.current = setTimeout(() => {
        socketRefreshTimerRef.current = null;
        fetchDashboardStats();
      }, 350);
    };
    const handleCheckinModeChanged = (msg) => {
      if (msg && typeof msg.active === 'boolean') {
        setIsCheckinActive(msg.active);
      }
      scheduleRefreshStats();
    };
    const handleNewBroadcast = (msg) => {
      if (msg) {
        lastClearedAtRef.current = 0;
        setActiveBroadcastData({ active: true, broadcast: msg });
      }
      scheduleRefreshStats();
    };
    const handleBroadcastCancelled = () => {
      setActiveBroadcastData({ active: false, broadcast: null });
      scheduleRefreshStats();
    };

    socket.on('new-incident', scheduleRefreshStats);
    socket.on('sos-panic-alert', scheduleRefreshStats);
    socket.on('incident-status-updated', scheduleRefreshStats);
    socket.on('safety-checkin-updated', scheduleRefreshStats);
    socket.on('safety-checkin-mode-changed', handleCheckinModeChanged);
    socket.on('new-broadcast', handleNewBroadcast);
    socket.on('broadcast-cancelled', handleBroadcastCancelled);

    return () => {
      socket.off('new-incident', scheduleRefreshStats);
      socket.off('sos-panic-alert', scheduleRefreshStats);
      socket.off('incident-status-updated', scheduleRefreshStats);
      socket.off('safety-checkin-updated', scheduleRefreshStats);
      socket.off('safety-checkin-mode-changed', handleCheckinModeChanged);
      socket.off('new-broadcast', handleNewBroadcast);
      socket.off('broadcast-cancelled', handleBroadcastCancelled);
    };
  }, [socket]);

  const handleClearBroadcast = async () => {
    if (!window.confirm('Are you sure you want to stand down and cancel the active emergency broadcast across all resident devices?')) {
      return;
    }

    // 1. Instant Optimistic UI Response: dismiss banner & kill local audio immediately (0ms delay)
    lastClearedAtRef.current = Date.now();
    const prevBroadcast = activeBroadcastData;
    setActiveBroadcastData({ active: false, broadcast: null });
    if (window.stopBroadcastAudio) {
      window.stopBroadcastAudio();
    }
    setClearingBroadcast(true);

    try {
      await axios.post('/api/notifications/broadcast/clear', {}, { timeout: 10000 });
      // Successfully cleared and stood down across all devices
    } catch (err) {
      console.error('Failed to stand down broadcast', err);
      // Rollback only if the backend genuinely failed
      lastClearedAtRef.current = 0;
      setActiveBroadcastData(prevBroadcast);
      const errMsg = err.response?.data?.message || err.message || 'Unknown network error';
      alert(`Failed to stand down broadcast: ${errMsg}`);
    } finally {
      setClearingBroadcast(false);
    }
  };

  const handleTestSiren = () => {
    if (testingSiren) return;
    setTestingSiren(true);
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) {
        const audio = document.getElementById('siren-audio');
        if (audio) {
          audio.currentTime = 0;
          audio.play().catch(() => {});
          setTimeout(() => { audio.pause(); audio.currentTime = 0; setTestingSiren(false); }, 4000);
        } else {
          setTestingSiren(false);
        }
        return;
      }
      const ctx = new AudioContext();
      const gain = ctx.createGain();
      gain.connect(ctx.destination);

      let osc1 = null;
      let osc2 = null;
      let pulseInterval = null;

      if (broadcastSeverity === 'advisory') {
        // 🔵 ADVISORY: Gentle single chime sine wave (660 Hz)
        gain.gain.setValueAtTime(0.2, ctx.currentTime);
        osc1 = ctx.createOscillator();
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(660, ctx.currentTime);
        osc1.connect(gain);
        osc1.start();
      } else if (broadcastSeverity === 'severe') {
        // 🟠 SEVERE: Distinct High Alert Warning Tone (750Hz triangle + 950Hz sine rapid warning beeps)
        gain.gain.setValueAtTime(0.22, ctx.currentTime);
        osc1 = ctx.createOscillator();
        osc2 = ctx.createOscillator();
        osc1.type = 'triangle';
        osc1.frequency.setValueAtTime(750, ctx.currentTime);
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(950, ctx.currentTime);
        osc1.connect(gain);
        osc2.connect(gain);
        osc1.start();
        osc2.start();

        let pulse = true;
        pulseInterval = setInterval(() => {
          pulse = !pulse;
          gain.gain.setValueAtTime(pulse ? 0.22 : 0.001, ctx.currentTime);
        }, 250);
      } else {
        // 🔴 EXTREME: Authentic NDRRMC Dual Tone Siren (853Hz + 960Hz pure sines)
        gain.gain.setValueAtTime(0.25, ctx.currentTime);
        osc1 = ctx.createOscillator();
        osc2 = ctx.createOscillator();
        osc1.type = 'sine';
        osc2.type = 'sine';
        osc1.frequency.setValueAtTime(853, ctx.currentTime);
        osc2.frequency.setValueAtTime(960, ctx.currentTime);
        osc1.connect(gain);
        osc2.connect(gain);
        osc1.start();
        osc2.start();
      }

      const cleanup = () => {
        try {
          if (pulseInterval) clearInterval(pulseInterval);
          if (osc1) { osc1.stop(); osc1.disconnect(); }
          if (osc2) { osc2.stop(); osc2.disconnect(); }
          gain.disconnect();
          ctx.close();
        } catch (e) {}
      };
      const stopTimer = setTimeout(() => {
        cleanup();
        sirenTestCleanupRef.current = null;
        setTestingSiren(false);
      }, 4000);
      sirenTestCleanupRef.current = () => {
        clearTimeout(stopTimer);
        cleanup();
      };
    } catch (e) {
      console.warn('Siren preview error:', e);
      setTestingSiren(false);
    }
  };

  const handleBroadcast = async (e) => {
    e.preventDefault();
    if (!broadcastTitle || !broadcastMessage) return;
    const effectiveArea = isCustomArea ? broadcastArea.trim() : formatSelectedBarangays(selectedBarangays);
    if (!effectiveArea) {
      alert(
        isCustomArea
          ? 'Please enter a target hazard area.'
          : 'Please check at least one barangay (or select All Barangays) before transmitting.'
      );
      return;
    }
    setBroadcasting(true);
    try {
      await axios.post('/api/notifications/broadcast', {
        title: broadcastTitle,
        message: broadcastMessage,
        severity: broadcastSeverity,
        target_area: effectiveArea
      });
      const isAllSelected = !isCustomArea && selectedBarangays.length === JAMINDAN_BARANGAYS.length;
      alert(
        isAllSelected
          ? 'NDRRMC Emergency Alert transmitted successfully to all resident devices!'
          : `NDRRMC Emergency Alert transmitted successfully for ${effectiveArea}!`
      );
      setShowBroadcastModal(false);
      setBroadcastTitle('');
      setBroadcastMessage('');
      setBroadcastSeverity('extreme');
      setSelectedBarangays([...JAMINDAN_BARANGAYS]);
      setBarangaySearch('');
      setBroadcastArea(AREA_OPTIONS.ALL);
      setIsCustomArea(false);
      await fetchDashboardStats();
    } catch (err) {
      console.error(err);
      alert('Failed to send broadcast.');
    } finally {
      setBroadcasting(false);
    }
  };

  const handleDutyToggle = async () => {
    if (togglingDuty) return;
    setTogglingDuty(true);
    try {
      const newStatus = user.is_on_duty === 1 ? 0 : 1;
      await axios.put('/api/auth/duty', { is_on_duty: newStatus });
      setUser(prev => {
        const updated = { ...prev, is_on_duty: newStatus };
        const serialized = JSON.stringify(updated);
        try {
          if (sessionStorage.getItem('token')) sessionStorage.setItem('cached_user', serialized);
          if (localStorage.getItem('token')) localStorage.setItem('cached_user', serialized);
        } catch (storageErr) {}
        return updated;
      });
    } catch (err) {
      console.error('Duty toggle error', err);
      alert('Failed to update duty status.');
    } finally {
      setTogglingDuty(false);
    }
  };

  if (loading && !data) {
    return (
      <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-light)', fontWeight: '600', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
        <div style={{ width: '32px', height: '32px', border: '3px solid var(--border-color)', borderTopColor: 'var(--primary-color)', borderRadius: '50%', animation: 'spin 1s linear infinite' }}></div>
        {t('loadingCommandCenter')}
      </div>
    );
  }

  return (
    <div className="content-body" style={{ padding: '24px', margin: '0 auto', maxWidth: '1200px', paddingBottom: '80px' }}>

      {/* Active NDRRMC Emergency Broadcast Banner for Command Center */}
      {user?.role === 'Admin' && activeBroadcastData?.active && activeBroadcastData.broadcast && (
        <div style={{
          backgroundColor: activeBroadcastData.broadcast.severity === 'extreme' ? 'rgba(220, 38, 38, 0.12)' : (activeBroadcastData.broadcast.severity === 'severe' ? 'rgba(234, 88, 12, 0.12)' : 'rgba(37, 99, 235, 0.12)'),
          border: `2px solid ${activeBroadcastData.broadcast.severity === 'extreme' ? '#dc2626' : (activeBroadcastData.broadcast.severity === 'severe' ? '#ea580c' : '#2563eb')}`,
          borderRadius: '20px',
          padding: '18px 24px',
          marginBottom: '24px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '16px',
          boxShadow: '0 8px 30px rgba(220, 38, 38, 0.15)',
          flexWrap: 'wrap'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: '1 1 240px', minWidth: 0 }}>
            <div style={{
              width: '46px',
              height: '46px',
              borderRadius: '14px',
              backgroundColor: activeBroadcastData.broadcast.severity === 'extreme' ? '#dc2626' : (activeBroadcastData.broadcast.severity === 'severe' ? '#ea580c' : '#2563eb'),
              color: 'white',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '24px',
              boxShadow: '0 4px 14px rgba(220, 38, 38, 0.35)'
            }}>
              🚨
            </div>
            <div>
              <div style={{ fontSize: '11px', fontWeight: '900', color: activeBroadcastData.broadcast.severity === 'extreme' ? '#dc2626' : (activeBroadcastData.broadcast.severity === 'severe' ? '#ea580c' : '#2563eb'), textTransform: 'uppercase', letterSpacing: '0.8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#dc2626', animation: 'pulse 1.2s infinite' }}></span>
                Active Broadcast in Progress ({activeBroadcastData.broadcast.severity?.toUpperCase() || 'EXTREME'})
              </div>
              <div style={{ fontSize: '16px', fontWeight: '800', color: 'var(--text-main)', margin: '2px 0' }}>
                {activeBroadcastData.broadcast.title}
              </div>
              <div style={{ fontSize: '13px', color: 'var(--text-light)', fontWeight: '500' }}>
                📍 {activeBroadcastData.broadcast.target_area || 'Municipality of Jamindan'} • {activeBroadcastData.broadcast.message}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              onClick={() => window.previewEmergencyBroadcastModal?.(activeBroadcastData.broadcast)}
              style={{
                backgroundColor: 'var(--card-bg)',
                color: 'var(--text-main)',
                border: '1px solid var(--border-color)',
                borderRadius: '12px',
                padding: '10px 14px',
                fontWeight: '700',
                fontSize: '13px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              👁️ Preview Resident Popup
            </button>
            <button
              onClick={() => setShowBroadcastModal(true)}
              style={{
                backgroundColor: 'var(--card-bg)',
                color: 'var(--text-main)',
                border: '1px solid var(--border-color)',
                borderRadius: '12px',
                padding: '10px 16px',
                fontWeight: '700',
                fontSize: '13px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <Radio size={16} /> Broadcast Controls
            </button>
            <button
              onClick={handleClearBroadcast}
              disabled={clearingBroadcast}
              style={{
                backgroundColor: '#dc2626',
                color: 'white',
                border: 'none',
                borderRadius: '12px',
                padding: '10px 18px',
                fontWeight: '800',
                fontSize: '13px',
                cursor: 'pointer',
                boxShadow: '0 4px 12px rgba(220, 38, 38, 0.35)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              {clearingBroadcast ? 'Stopping...' : '🛑 Stand Down / End Alert'}
            </button>
          </div>
        </div>
      )}

      {/* Admin Exclusive: Top Metrics */}
      {user?.role === 'Admin' && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '16px', marginBottom: '24px' }}>
        
        {/* Pending */}
        <div 
          onClick={() => navigate('/incidents')}
          style={{ 
            background: 'linear-gradient(135deg, #ef4444 0%, #b91c1c 100%)', 
            padding: '16px', 
            borderRadius: '20px', 
            display: 'flex', 
            flexDirection: 'column', 
            gap: '8px', 
            cursor: 'pointer',
            boxShadow: '0 8px 24px rgba(239, 68, 68, 0.3)',
            transition: 'transform 0.2s, box-shadow 0.2s',
            color: 'white'
          }}
          onMouseOver={e => {
            e.currentTarget.style.transform = 'translateY(-4px)';
            e.currentTarget.style.boxShadow = '0 12px 32px rgba(239, 68, 68, 0.4)';
          }}
          onMouseOut={e => {
            e.currentTarget.style.transform = 'translateY(0)';
            e.currentTarget.style.boxShadow = '0 8px 24px rgba(239, 68, 68, 0.3)';
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '36px', fontWeight: '800', lineHeight: '1' }}>{data?.metrics?.pendingReports || 0}</span>
            <AlertTriangle size={24} color="rgba(255,255,255,0.7)" />
          </div>
          <span style={{ fontSize: '15px', fontWeight: '600', color: 'rgba(255,255,255,0.9)' }}>{t('pendingStatus')}</span>
        </div>

        {/* En Route / Progress */}
        <div 
          onClick={() => navigate('/incidents')}
          style={{ 
            background: 'linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%)', 
            padding: '16px', 
            borderRadius: '20px', 
            display: 'flex', 
            flexDirection: 'column', 
            gap: '8px', 
            cursor: 'pointer',
            boxShadow: '0 8px 24px rgba(59, 130, 246, 0.3)',
            transition: 'transform 0.2s, box-shadow 0.2s',
            color: 'white'
          }}
          onMouseOver={e => {
            e.currentTarget.style.transform = 'translateY(-4px)';
            e.currentTarget.style.boxShadow = '0 12px 32px rgba(59, 130, 246, 0.4)';
          }}
          onMouseOut={e => {
            e.currentTarget.style.transform = 'translateY(0)';
            e.currentTarget.style.boxShadow = '0 8px 24px rgba(59, 130, 246, 0.3)';
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '36px', fontWeight: '800', lineHeight: '1' }}>{data?.metrics?.activeIncidents || 0}</span>
            <Ambulance size={24} color="rgba(255,255,255,0.7)" />
          </div>
          <span style={{ fontSize: '15px', fontWeight: '600', color: 'rgba(255,255,255,0.9)' }}>{t('enRoute')}</span>
        </div>

        {/* Resolved */}
        <div 
          onClick={() => navigate('/incidents')}
          style={{ 
            background: 'linear-gradient(135deg, #22c55e 0%, #15803d 100%)', 
            padding: '16px', 
            borderRadius: '20px', 
            display: 'flex', 
            flexDirection: 'column', 
            gap: '8px', 
            cursor: 'pointer',
            boxShadow: '0 8px 24px rgba(34, 197, 94, 0.3)',
            transition: 'transform 0.2s, box-shadow 0.2s',
            color: 'white'
          }}
          onMouseOver={e => {
            e.currentTarget.style.transform = 'translateY(-4px)';
            e.currentTarget.style.boxShadow = '0 12px 32px rgba(34, 197, 94, 0.4)';
          }}
          onMouseOut={e => {
            e.currentTarget.style.transform = 'translateY(0)';
            e.currentTarget.style.boxShadow = '0 8px 24px rgba(34, 197, 94, 0.3)';
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '36px', fontWeight: '800', lineHeight: '1' }}>
              {data?.metrics?.resolvedToday ?? data?.metrics?.resolvedReports ?? 0}
            </span>
            <CheckCircle size={24} color="rgba(255,255,255,0.7)" />
          </div>
          <span style={{ fontSize: '15px', fontWeight: '600', color: 'rgba(255,255,255,0.9)' }}>{t('resolvedToday')}</span>
          <span style={{ fontSize: '11px', color: 'rgba(255,255,255,0.75)', fontWeight: '500', marginTop: '-4px' }}>
            {data?.metrics?.totalResolved || 0} total resolved
          </span>
        </div>

        {/* Active Responders */}
        <div 
          onClick={() => navigate('/responders')}
          style={{ 
            background: 'linear-gradient(135deg, #64748b 0%, #334155 100%)', 
            padding: '16px', 
            borderRadius: '20px', 
            display: 'flex', 
            flexDirection: 'column', 
            gap: '8px', 
            cursor: 'pointer',
            boxShadow: '0 8px 24px rgba(100, 116, 139, 0.3)',
            transition: 'transform 0.2s, box-shadow 0.2s',
            color: 'white'
          }}
          onMouseOver={e => {
            e.currentTarget.style.transform = 'translateY(-4px)';
            e.currentTarget.style.boxShadow = '0 12px 32px rgba(100, 116, 139, 0.4)';
          }}
          onMouseOut={e => {
            e.currentTarget.style.transform = 'translateY(0)';
            e.currentTarget.style.boxShadow = '0 8px 24px rgba(100, 116, 139, 0.3)';
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '36px', fontWeight: '800', lineHeight: '1' }}>{data?.metrics?.respondersOnDuty || 0}</span>
            <Users size={24} color="rgba(255,255,255,0.7)" />
          </div>
          <span style={{ fontSize: '15px', fontWeight: '600', color: 'rgba(255,255,255,0.9)' }}>{t('respondersCount')}</span>
        </div>
        
      </div>
      </>
      )}

      {/* Command Map Widget */}
      {user?.role === 'Admin' && (
        <div style={{ marginBottom: '24px' }}>
          <h3 style={{ margin: '0 0 16px 0', fontSize: '18px', fontWeight: '800', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <MapPin size={20} color="var(--primary-color)" /> {t('liveCommandMap')}
        </h3>
        <div style={{ borderRadius: '20px', overflow: 'hidden', border: '1px solid var(--border-color)', boxShadow: '0 4px 24px rgba(0,0,0,0.06)' }}>
          <CommandMap isWidget={true} />
        </div>
        </div>
      )}

      {/* {t('fleetManagement')} & Quick Actions */}
      {user?.role === 'Admin' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '20px', marginBottom: '24px' }}>
          <button
            onClick={() => navigate('/admin-vehicles')}
            style={{
              background: 'var(--card-bg)',
              padding: '20px',
              borderRadius: '16px',
              color: 'var(--text-main)',
              fontSize: '16px',
              fontWeight: '800',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '12px',
              cursor: 'pointer',
              border: '1px solid var(--border-color)',
              boxShadow: '0 4px 16px rgba(0,0,0,0.03)',
              transition: 'transform 0.2s',
            }}
            onMouseOver={e => e.currentTarget.style.transform = 'translateY(-2px)'}
            onMouseOut={e => e.currentTarget.style.transform = 'translateY(0)'}
          >
            <div style={{ background: 'rgba(59, 130, 246, 0.14)', padding: '10px', borderRadius: '10px' }}><Truck size={20} color="#3b82f6" /></div>
            {t('fleetManagement')}
          </button>
          
          <button
            onClick={() => navigate('/admin-analytics')}
            style={{
              background: 'var(--card-bg)',
              padding: '20px',
              borderRadius: '16px',
              color: 'var(--text-main)',
              fontSize: '16px',
              fontWeight: '800',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '12px',
              cursor: 'pointer',
              border: '1px solid var(--border-color)',
              boxShadow: '0 4px 16px rgba(0,0,0,0.03)',
              transition: 'transform 0.2s',
            }}
            onMouseOver={e => e.currentTarget.style.transform = 'translateY(-2px)'}
            onMouseOut={e => e.currentTarget.style.transform = 'translateY(0)'}
          >
            <div style={{ background: 'rgba(239, 68, 68, 0.14)', padding: '10px', borderRadius: '10px' }}><BarChart3 size={20} color="#ef4444" /></div>
            {t('incidentAnalytics')}
          </button>
          
          <button 
            onClick={() => setShowBroadcastModal(true)}
            style={{ 
              background: 'var(--card-bg)',
              padding: '20px',
              borderRadius: '16px',
              color: 'var(--text-main)',
              fontSize: '16px',
              fontWeight: '800',
              display: 'flex', 
              alignItems: 'center', 
              justifyContent: 'center', 
              gap: '12px',
              cursor: 'pointer',
              border: '1px solid var(--border-color)',
              boxShadow: '0 4px 16px rgba(0,0,0,0.03)',
              transition: 'transform 0.2s',
            }}
            onMouseOver={e => e.currentTarget.style.transform = 'translateY(-2px)'}
            onMouseOut={e => e.currentTarget.style.transform = 'translateY(0)'}
          >
            <div style={{ background: 'rgba(217, 119, 6, 0.14)', padding: '10px', borderRadius: '10px' }}><Radio size={20} color="#d97706" /></div>
            {t('massBroadcast')}
          </button>
        </div>
      )}

      {/* Responder Duty Toggle */}
      {user?.role === 'Responder' && (
        <div style={{ marginBottom: '24px' }}>
          <button
            onClick={handleDutyToggle}
            disabled={togglingDuty}
            style={{
              width: '100%',
              padding: '20px',
              borderRadius: '16px',
              border: user.is_on_duty === 1 ? 'none' : '1px solid var(--border-color)',
              background: user.is_on_duty === 1 ? 'linear-gradient(135deg, #22c55e 0%, #15803d 100%)' : 'var(--card-alt)',
              color: user.is_on_duty === 1 ? 'white' : 'var(--text-main)',
              fontSize: '18px',
              fontWeight: '800',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '12px',
              cursor: 'pointer',
              transition: 'all 0.3s ease',
              boxShadow: user.is_on_duty === 1 ? '0 8px 24px rgba(34, 197, 94, 0.3)' : 'none'
            }}
          >
            <Power size={24} />
            {togglingDuty ? t('updatingStatus') : (user.is_on_duty === 1 ? t('onDutyToggle') : t('offDuty'))}
          </button>
        </div>
      )}

      {/* Resident Safety Check-In Monitor */}
      {user?.role === 'Admin' && (
        <div style={{ marginBottom: '24px' }}>

          {/* Resident Safety Check-In Monitor */}
          <div style={{ background: 'var(--card-bg)', padding: '22px', borderRadius: '20px', border: '1px solid var(--border-color)', boxShadow: '0 4px 24px rgba(0,0,0,0.06)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div style={{ fontWeight: '800', fontSize: '16px', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <CheckCircle size={19} color="#059669" /> Resident Safety Check-In
                </div>

                {/* Live Status Badge */}
                <span style={{
                  fontSize: '11px',
                  fontWeight: '700',
                  padding: '3px 10px',
                  borderRadius: '999px',
                  backgroundColor: isCheckinActive ? 'rgba(22, 163, 74, 0.15)' : 'var(--card-alt)',
                  color: isCheckinActive ? '#16a34a' : 'var(--text-light)',
                  border: isCheckinActive ? '1px solid rgba(22, 163, 74, 0.4)' : '1px solid var(--border-color)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px'
                }}>
                  <span style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    backgroundColor: isCheckinActive ? '#16a34a' : '#94a3b8',
                    boxShadow: isCheckinActive ? '0 0 8px rgba(22, 163, 74, 0.6)' : 'none'
                  }} />
                  {isCheckinActive ? t('checkinStatusActive') : t('checkinStatusInactive')}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {/* Manual Activate / Deactivate Toggle Button */}
                <button
                  type="button"
                  disabled={togglingCheckin}
                  onClick={handleToggleSafetyCheckin}
                  style={{
                    backgroundColor: isCheckinActive ? '#fee2e2' : '#059669',
                    color: isCheckinActive ? '#991b1b' : '#ffffff',
                    border: isCheckinActive ? '1px solid #fca5a5' : 'none',
                    borderRadius: '9px',
                    padding: '6px 12px',
                    fontSize: '11px',
                    fontWeight: '800',
                    cursor: togglingCheckin ? 'not-allowed' : 'pointer',
                    boxShadow: isCheckinActive ? 'none' : '0 2px 8px rgba(5, 150, 105, 0.25)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    transition: 'all 0.15s ease'
                  }}
                  title={isCheckinActive ? 'Turn off safety check-in on resident dashboards' : 'Turn on safety check-in across all resident dashboards'}
                >
                  {togglingCheckin ? t('togglingCheckin') : (isCheckinActive ? t('deactivateSafetyCheckin') : t('activateSafetyCheckin'))}
                </button>

                {safetyData?.recentCheckins?.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSafetyModal(true)}
                    style={{
                      background: 'var(--card-alt)',
                      border: '1px solid var(--border-color)',
                      borderRadius: '8px',
                      padding: '5px 10px',
                      fontSize: '11px',
                      fontWeight: '700',
                      color: 'var(--primary-color)',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    View All ({safetyData.recentCheckins.length})
                  </button>
                )}
              </div>
            </div>

            {/* Interactive Filter Stat Boxes (Click to filter by status) */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', marginBottom: '14px' }}>
              <button
                type="button"
                onClick={() => setSafetyFilter(prev => prev === 'Safe' ? 'All' : 'Safe')}
                style={{
                  background: '#ecfdf5',
                  border: safetyFilter === 'Safe' ? '2px solid #059669' : '1px solid #a7f3d0',
                  borderRadius: '12px',
                  padding: '10px 6px',
                  textAlign: 'center',
                  cursor: 'pointer'
                }}
                title="Click to filter Safe residents"
              >
                <div style={{ fontSize: '20px', fontWeight: '800', color: '#059669' }}>{safetyData?.summary?.safeCount || 0}</div>
                <div style={{ fontSize: '11px', fontWeight: '700', color: '#065f46' }}>✅ Safe</div>
              </button>

              <button
                type="button"
                onClick={() => setSafetyFilter(prev => prev === 'At Evacuation Center' ? 'All' : 'At Evacuation Center')}
                style={{
                  background: '#eff6ff',
                  border: safetyFilter === 'At Evacuation Center' ? '2px solid #2563eb' : '1px solid #bfdbfe',
                  borderRadius: '12px',
                  padding: '10px 6px',
                  textAlign: 'center',
                  cursor: 'pointer'
                }}
                title="Click to filter Evacuated residents"
              >
                <div style={{ fontSize: '20px', fontWeight: '800', color: '#2563eb' }}>{safetyData?.summary?.evacuatedCount || 0}</div>
                <div style={{ fontSize: '11px', fontWeight: '700', color: '#1e40af' }}>🏛️ Evacuated</div>
              </button>

              <button
                type="button"
                onClick={() => setSafetyFilter(prev => prev === 'Needs Assistance' ? 'All' : 'Needs Assistance')}
                style={{
                  background: '#fef2f2',
                  border: safetyFilter === 'Needs Assistance' ? '2px solid #dc2626' : '1px solid #fecaca',
                  borderRadius: '12px',
                  padding: '10px 6px',
                  textAlign: 'center',
                  cursor: 'pointer'
                }}
                title="Click to filter residents who Need Help"
              >
                <div style={{ fontSize: '20px', fontWeight: '800', color: '#dc2626' }}>{safetyData?.summary?.needsHelpCount || 0}</div>
                <div style={{ fontSize: '11px', fontWeight: '700', color: '#991b1b' }}>🆘 Needs Help</div>
              </button>
            </div>

            {safetyFilter !== 'All' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', fontSize: '11px', color: 'var(--text-muted)' }}>
                <span>Filtering: <strong>{safetyFilter}</strong></span>
                <button type="button" onClick={() => setSafetyFilter('All')} style={{ background: 'none', border: 'none', color: 'var(--primary-color)', fontSize: '11px', fontWeight: '700', cursor: 'pointer', padding: 0 }}>
                  Show All
                </button>
              </div>
            )}

            {(() => {
              const filteredList = (safetyData?.recentCheckins || []).filter(item =>
                safetyFilter === 'All' ? true : item.status === safetyFilter
              );

              if (filteredList.length === 0) {
                return (
                  <div style={{ fontSize: '12px', color: 'var(--text-light)', textAlign: 'center', padding: '16px 0' }}>
                    {safetyFilter === 'All' ? 'No resident check-ins recorded yet.' : `No residents currently marked as "${safetyFilter}".`}
                  </div>
                );
              }

              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '240px', overflowY: 'auto', paddingRight: '2px' }}>
                  {filteredList.map(item => {
                    const isNeedsHelp = item.status === 'Needs Assistance';
                    const isEvac = item.status === 'At Evacuation Center';
                    return (
                      <div
                        key={item.id}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                          padding: '10px 12px',
                          borderRadius: '10px',
                          backgroundColor: isNeedsHelp ? 'rgba(239, 68, 68, 0.06)' : 'var(--card-alt)',
                          border: `1px solid ${isNeedsHelp ? 'rgba(239, 68, 68, 0.35)' : 'var(--border-color)'}`
                        }}
                      >
                        {/* Top Row: Name and Status Badge */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <div style={{ fontSize: '13px', fontWeight: '800', color: 'var(--text-main)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.full_name} <span style={{ fontWeight: '600', color: 'var(--text-light)', fontSize: '12px' }}>({item.barangay})</span>
                          </div>
                          <span style={{
                            fontSize: '10px',
                            fontWeight: '800',
                            padding: '3px 8px',
                            borderRadius: '6px',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                            backgroundColor: item.status === 'Safe' ? '#d1fae5' : isEvac ? '#dbeafe' : '#dc2626',
                            color: item.status === 'Safe' ? '#065f46' : isEvac ? '#1e40af' : '#fff'
                          }}>
                            {isNeedsHelp ? '🆘 Needs Help' : isEvac ? '🏛️ Evacuated' : '✅ Safe'}
                          </span>
                        </div>

                        {/* Bottom Row: Phone, Time and Actions */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '11px', color: 'var(--text-light)' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            <a href={`tel:${item.phone}`} style={{ color: 'var(--primary-color)', textDecoration: 'none', fontWeight: '700' }}>
                              📞 {item.phone}
                            </a>
                            <span>• {new Date(item.updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>

                          {isNeedsHelp && (
                            <button
                              type="button"
                              disabled={updatingCheckinId === item.id}
                              onClick={() => handleMarkResidentSafe(item)}
                              title="Mark as Assisted / Safe"
                              style={{
                                backgroundColor: '#059669',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '6px',
                                padding: '3px 8px',
                                fontSize: '10px',
                                fontWeight: '700',
                                cursor: updatingCheckinId === item.id ? 'not-allowed' : 'pointer',
                                opacity: updatingCheckinId === item.id ? 0.6 : 1,
                                whiteSpace: 'nowrap',
                                flexShrink: 0
                              }}
                            >
                              {updatingCheckinId === item.id ? '⏳ Saving...' : '✓ Assisted'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Responder Live Dispatches */}
      {user?.role === 'Responder' && (
        <div style={{ background: 'var(--card-bg)', padding: '24px', borderRadius: '20px', border: '1px solid var(--border-color)', boxShadow: '0 4px 24px rgba(0,0,0,0.06)' }}>
          <div style={{ fontWeight: '800', fontSize: '18px', color: 'var(--text-main)', marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertTriangle size={20} color="#ef4444" /> {t('liveEmergencies')}
          </div>
          
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {(() => {
              const liveEmergencies = (data?.recentIncidents || []).filter(
                inc => inc.status !== 'Resolved' && inc.status !== 'False Alarm'
              );
              return liveEmergencies.length > 0 ? (
                liveEmergencies.map(inc => (
                  <button
                    key={inc.id}
                    onClick={() => navigate('/incidents/' + inc.id)}
                    style={{ width: '100%', padding: '16px', borderRadius: '16px', border: '1px solid var(--border-color)', background: 'var(--card-alt)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', transition: 'all 0.2s ease', boxShadow: '0 2px 4px rgba(0,0,0,0.05)' }}
                  >
                    <div style={{ textAlign: 'left', flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                        <span style={{ fontSize: '12px', fontWeight: '800', backgroundColor: '#ef4444', color: 'white', padding: '2px 8px', borderRadius: '12px' }}>{inc.type}</span>
                        <span style={{ fontSize: '12px', fontWeight: '800', color: '#3b82f6' }}>{inc.code}</span>
                      </div>
                      <div style={{ fontSize: '15px', fontWeight: '700', color: 'var(--text-main)', marginBottom: '2px' }}>{inc.location_address || t('gpsLocation')}</div>
                      <div style={{ fontSize: '12px', color: 'var(--text-light)', fontWeight: '600' }}>{inc.status} • {new Date(inc.created_at).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</div>
                    </div>
                    <div style={{ padding: '10px', background: 'var(--card-bg)', borderRadius: '50%', border: '1px solid var(--border-color)', boxShadow: '0 2px 8px rgba(0,0,0,0.05)' }}>
                      <MapPin size={20} color="#3b82f6" />
                    </div>
                  </button>
                ))
              ) : (
                <div style={{ textAlign: 'center', padding: '32px 0', color: 'var(--text-muted)', fontSize: '15px', fontWeight: '600', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <ShieldAlert size={32} color="var(--text-muted)" style={{ marginBottom: '8px' }} />
                  <div>No active emergencies right now.</div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Premium NDRRMC Emergency Broadcast Modal */}
      {showBroadcastModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(15, 23, 42, 0.88)', backdropFilter: 'blur(10px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
          <div style={{ background: 'var(--card-bg)', width: '100%', maxWidth: '560px', maxHeight: '90dvh', overflowY: 'auto', padding: '26px', borderRadius: '24px', boxShadow: '0 24px 60px rgba(0,0,0,0.3)', border: '1px solid var(--border-color)' }}>
            
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ 
                  background: broadcastSeverity === 'extreme' ? '#fee2e2' : (broadcastSeverity === 'severe' ? '#ffedd5' : '#dbeafe'), 
                  padding: '12px', 
                  borderRadius: '14px', 
                  color: broadcastSeverity === 'extreme' ? '#dc2626' : (broadcastSeverity === 'severe' ? '#ea580c' : '#2563eb') 
                }}>
                  <Radio size={24} />
                </div>
                <div>
                  <h3 style={{ margin: 0, color: 'var(--text-main)', fontSize: '19px', fontWeight: '800' }}>NDRRMC Emergency Alert System</h3>
                  <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: 'var(--text-light)', fontWeight: '500' }}>
                    Transmits dual-tone siren alarm & cell-broadcast modal to residents.
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setShowBroadcastModal(false)} 
                style={{ background: 'var(--card-alt)', border: '1px solid var(--border-color)', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-main)' }}
              >
                <X size={16} />
              </button>
            </div>

            {/* Active Alert Warning in Modal */}
            {activeBroadcastData?.active && activeBroadcastData.broadcast && (
              <div style={{
                marginBottom: '18px',
                padding: '14px 16px',
                borderRadius: '16px',
                backgroundColor: '#fee2e2',
                border: '1.5px solid #dc2626',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px'
              }}>
                <div>
                  <div style={{ fontSize: '11px', fontWeight: '900', color: '#dc2626', textTransform: 'uppercase', letterSpacing: '0.6px' }}>
                    🚨 Broadcast Live on Resident Screens
                  </div>
                  <div style={{ fontSize: '13px', fontWeight: '800', color: '#0f172a', margin: '2px 0' }}>
                    {activeBroadcastData.broadcast.title}
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>
                    Issued: {new Date(activeBroadcastData.broadcast.created_at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleClearBroadcast}
                  disabled={clearingBroadcast}
                  style={{
                    backgroundColor: '#dc2626',
                    color: 'white',
                    border: 'none',
                    borderRadius: '10px',
                    padding: '8px 14px',
                    fontSize: '12px',
                    fontWeight: '800',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    boxShadow: '0 4px 10px rgba(220, 38, 38, 0.3)'
                  }}
                >
                  {clearingBroadcast ? 'Stopping...' : 'Stand Down'}
                </button>
              </div>
            )}

            {/* Quick 1-Click NDRRMC Presets */}
            <div style={{ marginBottom: '18px' }}>
              <label style={{ display: 'block', marginBottom: '8px', fontSize: '12px', fontWeight: '800', color: 'var(--text-light)', textTransform: 'uppercase', letterSpacing: '0.6px' }}>
                ⚡ 1-Click NDRRMC Official Presets
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {NDRRMC_PRESETS.map((preset, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSelectPreset(preset)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '16px',
                      border: '1px solid var(--border-color)',
                      background: 'var(--card-alt)',
                      fontSize: '11px',
                      fontWeight: '700',
                      color: 'var(--text-main)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            
            <form onSubmit={handleBroadcast}>
              {/* Severity Selector */}
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', marginBottom: '8px', fontSize: '13px', fontWeight: '800', color: 'var(--text-main)' }}>
                  Alert Severity Tier
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => setBroadcastSeverity('extreme')}
                    style={{
                      padding: '10px 8px',
                      borderRadius: '12px',
                      border: broadcastSeverity === 'extreme' ? '2px solid #dc2626' : '1px solid var(--border-color)',
                      backgroundColor: broadcastSeverity === 'extreme' ? '#fee2e2' : 'transparent',
                      color: broadcastSeverity === 'extreme' ? '#dc2626' : 'var(--text-main)',
                      fontWeight: '800',
                      fontSize: '12px',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    <span>🔴 EXTREME</span>
                    <span style={{ fontSize: '10px', opacity: 0.8, fontWeight: '600' }}>853Hz+960Hz Siren</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setBroadcastSeverity('severe')}
                    style={{
                      padding: '10px 8px',
                      borderRadius: '12px',
                      border: broadcastSeverity === 'severe' ? '2px solid #ea580c' : '1px solid var(--border-color)',
                      backgroundColor: broadcastSeverity === 'severe' ? '#ffedd5' : 'transparent',
                      color: broadcastSeverity === 'severe' ? '#ea580c' : 'var(--text-main)',
                      fontWeight: '800',
                      fontSize: '12px',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    <span>🟠 SEVERE</span>
                    <span style={{ fontSize: '10px', opacity: 0.8, fontWeight: '600' }}>High Alert Tone</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setBroadcastSeverity('advisory')}
                    style={{
                      padding: '10px 8px',
                      borderRadius: '12px',
                      border: broadcastSeverity === 'advisory' ? '2px solid #2563eb' : '1px solid var(--border-color)',
                      backgroundColor: broadcastSeverity === 'advisory' ? '#dbeafe' : 'transparent',
                      color: broadcastSeverity === 'advisory' ? '#2563eb' : 'var(--text-main)',
                      fontWeight: '800',
                      fontSize: '12px',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    <span>🔵 ADVISORY</span>
                    <span style={{ fontSize: '10px', opacity: 0.8, fontWeight: '600' }}>Public Chime</span>
                  </button>
                </div>
              </div>

              {/* Target Hazard Area */}
              <div style={{ marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '13px', fontWeight: '700', color: 'var(--text-main)', margin: 0 }}>
                    Target Hazard Area (Barangays)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setIsCustomArea(prev => {
                        const nextCustom = !prev;
                        if (nextCustom) {
                          if (broadcastArea === AREA_OPTIONS.ALL) {
                            setBroadcastArea('');
                          }
                        } else {
                          setBroadcastArea(formatSelectedBarangays(selectedBarangays));
                        }
                        return nextCustom;
                      });
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--primary-color)',
                      fontSize: '11px',
                      fontWeight: '800',
                      cursor: 'pointer',
                      padding: 0
                    }}
                  >
                    {isCustomArea ? '☑️ Select Barangay Checkboxes' : '✍️ Type Custom Area'}
                  </button>
                </div>

                {!isCustomArea ? (
                  <div style={{
                    borderRadius: '14px',
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-color)',
                    padding: '12px'
                  }}>
                    {/* Top Control Bar: All Barangays Checkbox + Count + Clear */}
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      flexWrap: 'wrap',
                      paddingBottom: '10px',
                      marginBottom: '10px',
                      borderBottom: '1px solid var(--border-color)'
                    }}>
                      <label style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        cursor: 'pointer',
                        userSelect: 'none',
                        fontSize: '13px',
                        fontWeight: '800',
                        color: 'var(--text-main)',
                        margin: 0
                      }}>
                        <input
                          ref={selectAllBarangaysRef}
                          type="checkbox"
                          checked={selectedBarangays.length === JAMINDAN_BARANGAYS.length}
                          onChange={handleToggleAllBarangays}
                          style={{
                            width: '16px',
                            height: '16px',
                            accentColor: 'var(--primary-color)',
                            cursor: 'pointer',
                            margin: 0
                          }}
                        />
                        <span>All Barangays ({JAMINDAN_BARANGAYS.length})</span>
                      </label>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{
                          fontSize: '11px',
                          fontWeight: '800',
                          padding: '3px 9px',
                          borderRadius: '999px',
                          backgroundColor: selectedBarangays.length === 0
                            ? 'rgba(220, 38, 38, 0.14)'
                            : selectedBarangays.length === JAMINDAN_BARANGAYS.length
                              ? 'rgba(22, 163, 74, 0.15)'
                              : 'rgba(37, 99, 235, 0.15)',
                          color: selectedBarangays.length === 0
                            ? '#dc2626'
                            : selectedBarangays.length === JAMINDAN_BARANGAYS.length
                              ? '#16a34a'
                              : '#2563eb'
                        }}>
                          {selectedBarangays.length} / {JAMINDAN_BARANGAYS.length} selected
                        </span>

                        {selectedBarangays.length > 0 && (
                          <button
                            type="button"
                            onClick={() => updateSelectedBarangays([])}
                            style={{
                              padding: '3px 9px',
                              borderRadius: '8px',
                              border: '1px solid var(--border-color)',
                              background: 'var(--card-bg)',
                              color: 'var(--text-light)',
                              fontSize: '11px',
                              fontWeight: '700',
                              cursor: 'pointer'
                            }}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Quick Zone Cluster Chips */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', marginBottom: '10px' }}>
                      <span style={{ fontSize: '11px', fontWeight: '700', color: 'var(--text-light)', marginRight: '2px' }}>
                        Quick Zones:
                      </span>
                      {CLUSTER_PRESETS.map(cluster => {
                        const isClusterActive =
                          selectedBarangays.length < JAMINDAN_BARANGAYS.length &&
                          cluster.barangays.every(b => selectedBarangays.includes(b));
                        return (
                          <button
                            key={cluster.key}
                            type="button"
                            onClick={() => handleApplyCluster(cluster.barangays)}
                            style={{
                              padding: '4px 10px',
                              borderRadius: '999px',
                              border: isClusterActive ? '1.5px solid var(--primary-color)' : '1px solid var(--border-color)',
                              background: isClusterActive ? 'rgba(22, 163, 74, 0.15)' : 'var(--card-bg)',
                              color: 'var(--text-main)',
                              fontSize: '11px',
                              fontWeight: '700',
                              cursor: 'pointer',
                              transition: 'all 0.15s ease'
                            }}
                          >
                            {cluster.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Quick Barangay Filter Input */}
                    <div style={{ position: 'relative', marginBottom: '10px' }}>
                      <input
                        type="text"
                        value={barangaySearch}
                        onChange={e => setBarangaySearch(e.target.value)}
                        placeholder="🔍 Filter barangay name..."
                        aria-label="Filter barangays"
                        style={{
                          width: '100%',
                          padding: '8px 30px 8px 12px',
                          borderRadius: '10px',
                          border: '1px solid var(--border-color)',
                          background: 'var(--card-bg)',
                          color: 'var(--text-main)',
                          fontSize: '13px',
                          fontWeight: '600',
                          boxSizing: 'border-box'
                        }}
                      />
                      {barangaySearch && (
                        <button
                          type="button"
                          onClick={() => setBarangaySearch('')}
                          aria-label="Clear barangay search"
                          style={{
                            position: 'absolute',
                            right: '8px',
                            top: '50%',
                            transform: 'translateY(-50%)',
                            background: 'none',
                            border: 'none',
                            color: 'var(--text-light)',
                            cursor: 'pointer',
                            padding: '2px',
                            display: 'flex',
                            alignItems: 'center'
                          }}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>

                    {/* Scrollable 30-Barangay Checkbox Grid */}
                    {(() => {
                      const query = barangaySearch.trim().toLowerCase();
                      const filteredBarangays = query
                        ? JAMINDAN_BARANGAYS.filter(b => b.toLowerCase().includes(query))
                        : JAMINDAN_BARANGAYS;
                      if (filteredBarangays.length === 0) {
                        return (
                          <div style={{ padding: '16px 8px', textAlign: 'center', fontSize: '12px', color: 'var(--text-light)', fontWeight: '600' }}>
                            No barangay found matching "{barangaySearch}".
                          </div>
                        );
                      }
                      return (
                        <div style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))',
                          gap: '6px',
                          maxHeight: '196px',
                          overflowY: 'auto',
                          paddingRight: '2px'
                        }}>
                          {filteredBarangays.map(brgy => {
                            const isChecked = selectedBarangays.includes(brgy);
                            return (
                              <label
                                key={brgy}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '8px',
                                  padding: '8px 10px',
                                  borderRadius: '10px',
                                  border: isChecked ? '1.5px solid var(--primary-color)' : '1px solid var(--border-color)',
                                  background: isChecked ? 'rgba(22, 163, 74, 0.12)' : 'var(--card-bg)',
                                  color: 'var(--text-main)',
                                  fontSize: '12.5px',
                                  fontWeight: isChecked ? '700' : '500',
                                  cursor: 'pointer',
                                  userSelect: 'none',
                                  transition: 'all 0.15s ease',
                                  margin: 0,
                                  minWidth: 0
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => handleToggleBarangay(brgy)}
                                  style={{
                                    width: '15px',
                                    height: '15px',
                                    accentColor: 'var(--primary-color)',
                                    cursor: 'pointer',
                                    flexShrink: 0,
                                    margin: 0
                                  }}
                                />
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {brgy}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>
                ) : (
                  <div>
                    <input
                      type="text"
                      required
                      value={broadcastArea}
                      onChange={e => setBroadcastArea(e.target.value)}
                      placeholder="e.g. Purok 4, Riverbank, Sitio Malipayon, Brgy. Pangabuan..."
                      style={{
                        width: '100%',
                        padding: '12px 14px',
                        borderRadius: '12px',
                        border: '1.5px solid var(--primary-color)',
                        background: 'var(--bg-color)',
                        color: 'var(--text-main)',
                        fontSize: '14px',
                        fontWeight: '600'
                      }}
                      autoFocus
                    />
                    <div style={{ fontSize: '11px', color: 'var(--text-light)', marginTop: '4px' }}>
                      Type any specific barangay, sitio, purok, or landmark.
                    </div>
                  </div>
                )}

                {/* Target Audience Delivery Badge */}
                {(() => {
                  const noBarangaySelected = !isCustomArea && selectedBarangays.length === 0;
                  if (noBarangaySelected) {
                    return (
                      <div style={{
                        marginTop: '8px',
                        padding: '9px 12px',
                        borderRadius: '10px',
                        backgroundColor: 'rgba(220, 38, 38, 0.1)',
                        border: '1px solid rgba(220, 38, 38, 0.35)',
                        fontSize: '11px',
                        color: '#dc2626',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontWeight: '700'
                      }}>
                        <span>⚠️</span>
                        <span>Please check at least one barangay above (or select All Barangays) to transmit this alert.</span>
                      </div>
                    );
                  }
                  const isMunicipalWide =
                    (!isCustomArea && selectedBarangays.length === JAMINDAN_BARANGAYS.length) ||
                    (isCustomArea && (!broadcastArea || broadcastArea.toLowerCase().includes('all barangays') || !areaMatchesAnyBarangay(broadcastArea)));
                  return (
                    <div style={{
                      marginTop: '8px',
                      padding: '9px 12px',
                      borderRadius: '10px',
                      backgroundColor: isMunicipalWide ? 'rgba(22, 163, 74, 0.1)' : 'rgba(37, 99, 235, 0.1)',
                      border: `1px solid ${isMunicipalWide ? 'rgba(22, 163, 74, 0.35)' : 'rgba(37, 99, 235, 0.35)'}`,
                      fontSize: '11px',
                      color: 'var(--text-main)',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '6px',
                      fontWeight: '600',
                      lineHeight: '1.4'
                    }}>
                      <span>{isMunicipalWide ? '📢' : '🎯'}</span>
                      <span>
                        {isMunicipalWide
                          ? 'Municipal-wide (All 30 Barangays): All residents, responders, and admins across Jamindan will receive this alert.'
                          : !isCustomArea
                            ? `Targeted Delivery (${selectedBarangays.length} ${selectedBarangays.length === 1 ? 'barangay' : 'barangays'}): Only residents registered in ${broadcastArea} (plus all on-duty Responders & Admins) will receive this alert.`
                            : `Targeted Delivery: Only residents registered in ${broadcastArea} (plus all on-duty Responders & Admins) will receive this alert.`
                        }
                      </span>
                    </div>
                  );
                })()}
              </div>

              {/* Alert Title */}
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', marginBottom: '8px', fontSize: '13px', fontWeight: '700', color: 'var(--text-main)' }}>
                  Alert Title
                </label>
                <input 
                  type="text" 
                  required 
                  value={broadcastTitle} 
                  onChange={e => setBroadcastTitle(e.target.value)} 
                  placeholder="e.g. RED RAINFALL WARNING & FLOOD ADVISORY" 
                  style={{ width: '100%', padding: '12px 14px', borderRadius: '12px', border: '1px solid var(--border-color)', background: 'var(--bg-color)', color: 'var(--text-main)', fontSize: '14px', fontWeight: '700' }}
                />
              </div>

              {/* Message Content */}
              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', marginBottom: '8px', fontSize: '13px', fontWeight: '700', color: 'var(--text-main)' }}>
                  Message Content & Instructions
                </label>
                <textarea 
                  required 
                  rows="4" 
                  value={broadcastMessage} 
                  onChange={e => setBroadcastMessage(e.target.value)} 
                  placeholder="Type emergency instructions, evacuation directions, or hotlines..."
                  style={{ width: '100%', padding: '12px 14px', borderRadius: '12px', border: '1px solid var(--border-color)', background: 'var(--bg-color)', color: 'var(--text-main)', fontSize: '14px', resize: 'vertical' }}
                ></textarea>
              </div>

              {/* Resident Display Preview */}
              {(broadcastTitle || broadcastMessage) && (
                <div style={{ 
                  marginBottom: '20px', 
                  padding: '14px', 
                  borderRadius: '14px', 
                  border: `1px solid ${broadcastSeverity === 'extreme' ? '#f87171' : (broadcastSeverity === 'severe' ? '#fb923c' : '#60a5fa')}`,
                  backgroundColor: broadcastSeverity === 'extreme' ? 'rgba(220, 38, 38, 0.10)' : (broadcastSeverity === 'severe' ? 'rgba(234, 88, 12, 0.10)' : 'rgba(37, 99, 235, 0.10)') 
                }}>
                  <div style={{ fontSize: '11px', fontWeight: '900', color: broadcastSeverity === 'extreme' ? '#dc2626' : (broadcastSeverity === 'severe' ? '#ea580c' : '#2563eb'), textTransform: 'uppercase', marginBottom: '4px' }}>
                    📱 Resident Device Preview:
                  </div>
                  <div style={{ fontWeight: '800', fontSize: '13px', color: 'var(--text-main)' }}>
                    {broadcastTitle || 'Alert Title'}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-light)', marginTop: '2px' }}>
                    📍 <strong>{broadcastArea || 'No barangay selected'}</strong>
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-main)', marginTop: '4px', lineHeight: '1.4' }}>
                    {broadcastMessage || 'Message content...'}
                  </div>
                </div>
              )}
              
              <button
                type="button"
                onClick={handleTestSiren}
                disabled={testingSiren}
                style={{
                  width: '100%',
                  padding: '11px',
                  marginBottom: '14px',
                  borderRadius: '12px',
                  border: `1.5px dashed ${broadcastSeverity === 'extreme' ? '#dc2626' : (broadcastSeverity === 'severe' ? '#ea580c' : '#2563eb')}`,
                  backgroundColor: testingSiren ? 'var(--card-alt)' : (broadcastSeverity === 'extreme' ? 'rgba(220, 38, 38, 0.1)' : (broadcastSeverity === 'severe' ? 'rgba(234, 88, 12, 0.1)' : 'rgba(37, 99, 235, 0.1)')),
                  color: broadcastSeverity === 'extreme' ? '#dc2626' : (broadcastSeverity === 'severe' ? '#ea580c' : '#2563eb'),
                  fontWeight: '800',
                  fontSize: '12px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  transition: 'all 0.2s ease'
                }}
              >
                {testingSiren 
                  ? `🔊 Sounding ${broadcastSeverity.toUpperCase()} Audio Preview (4s)...` 
                  : (broadcastSeverity === 'extreme' 
                      ? '🔊 Test EXTREME NDRRMC Siren (853Hz+960Hz) Locally (4s)' 
                      : (broadcastSeverity === 'severe' 
                          ? '🔊 Test SEVERE High Alert Warning Tone Locally (4s)' 
                          : '🔊 Test ADVISORY Public Chime (660Hz) Locally (4s)'))
                }
              </button>
              
              <div style={{ display: 'flex', gap: '12px' }}>
                <button type="button" style={{ flex: 1, padding: '14px', borderRadius: '12px', background: 'var(--card-alt)', border: '1px solid var(--border-color)', color: 'var(--text-main)', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }} onClick={() => setShowBroadcastModal(false)}>
                  Cancel
                </button>
                <button 
                  type="submit" 
                  style={{ 
                    flex: 1.5, 
                    padding: '14px', 
                    borderRadius: '12px', 
                    background: broadcastSeverity === 'extreme' ? '#dc2626' : (broadcastSeverity === 'severe' ? '#ea580c' : '#2563eb'), 
                    border: 'none', 
                    color: 'white', 
                    fontWeight: '800', 
                    fontSize: '14px', 
                    cursor: (broadcasting || (!isCustomArea && selectedBarangays.length === 0)) ? 'not-allowed' : 'pointer', 
                    opacity: (broadcasting || (!isCustomArea && selectedBarangays.length === 0)) ? 0.6 : 1,
                    display: 'flex', 
                    justifyContent: 'center', 
                    alignItems: 'center', 
                    gap: '8px',
                    boxShadow: broadcastSeverity === 'extreme' ? '0 4px 15px rgba(220, 38, 38, 0.4)' : 'none'
                  }} 
                  disabled={broadcasting || (!isCustomArea && selectedBarangays.length === 0)}
                >
                  {broadcasting ? (
                    <><div style={{ width: '16px', height: '16px', border: '2px solid white', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 1s linear infinite' }}></div> Transmitting...</>
                  ) : (
                    <>🚨 TRANSMIT ALERT</>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full Resident Safety Check-In Directory Modal */}
      {showSafetyModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.6)',
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px'
          }}
          onClick={() => setShowSafetyModal(false)}
        >
          <div
            className="glass-card"
            style={{
              width: '100%',
              maxWidth: '680px',
              maxHeight: '85vh',
              borderRadius: '16px',
              padding: '20px 22px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              backgroundColor: 'var(--card-bg)',
              border: '1px solid var(--border-color)'
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-color)', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '800', fontSize: '16px', color: 'var(--text-main)' }}>
                <CheckCircle size={20} color="#059669" />
                Resident Safety Check-In Directory ({safetyData?.recentCheckins?.length || 0})
              </div>
              <button
                type="button"
                onClick={() => setShowSafetyModal(false)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: '4px' }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Search + Filter Bar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between' }}>
              <input
                type="text"
                placeholder="Search resident name, barangay, or phone..."
                value={safetySearch}
                onChange={e => setSafetySearch(e.target.value)}
                style={{
                  flex: '1 1 220px',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--card-alt)',
                  color: 'var(--text-main)',
                  fontSize: '13px'
                }}
              />

              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {[
                  { id: 'All', label: 'All' },
                  { id: 'Needs Assistance', label: `🆘 Needs Help (${safetyData?.summary?.needsHelpCount || 0})` },
                  { id: 'At Evacuation Center', label: `🏛️ Evacuated (${safetyData?.summary?.evacuatedCount || 0})` },
                  { id: 'Safe', label: `✅ Safe (${safetyData?.summary?.safeCount || 0})` }
                ].map(tab => {
                  const active = safetyFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setSafetyFilter(tab.id)}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '8px',
                        fontSize: '11px',
                        fontWeight: '700',
                        border: active ? '1px solid var(--primary-color)' : '1px solid var(--border-color)',
                        backgroundColor: active ? 'var(--primary-color)' : 'var(--card-alt)',
                        color: active ? '#fff' : 'var(--text-light)',
                        cursor: 'pointer'
                      }}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Scrollable Resident List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', overflowY: 'auto', maxHeight: '55vh', paddingRight: '4px' }}>
              {(() => {
                const modalList = (safetyData?.recentCheckins || []).filter(item => {
                  const matchStatus = safetyFilter === 'All' || item.status === safetyFilter;
                  const q = safetySearch.toLowerCase();
                  const matchQuery = !q ||
                    item.full_name?.toLowerCase().includes(q) ||
                    item.barangay?.toLowerCase().includes(q) ||
                    item.phone?.includes(q);
                  return matchStatus && matchQuery;
                });

                if (modalList.length === 0) {
                  return (
                    <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '13px' }}>
                      No matching resident check-ins found.
                    </div>
                  );
                }

                return modalList.map(item => {
                  const isNeedsHelp = item.status === 'Needs Assistance';
                  const isEvac = item.status === 'At Evacuation Center';
                  return (
                    <div
                      key={item.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '12px',
                        padding: '12px 14px',
                        borderRadius: '10px',
                        backgroundColor: isNeedsHelp ? 'rgba(239, 68, 68, 0.06)' : 'var(--card-alt)',
                        border: `1px solid ${isNeedsHelp ? 'rgba(239, 68, 68, 0.35)' : 'var(--border-color)'}`
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: '14px', fontWeight: '800', color: 'var(--text-main)' }}>
                          {item.full_name} <span style={{ fontWeight: '600', color: 'var(--text-light)' }}>• Brgy. {item.barangay}</span>
                        </div>
                        <div style={{ fontSize: '12px', color: 'var(--text-light)', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <a href={`tel:${item.phone}`} style={{ color: 'var(--primary-color)', fontWeight: '700', textDecoration: 'none' }}>
                            📞 {item.phone}
                          </a>
                          <span>Updated {new Date(item.updated_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                        <span style={{
                          fontSize: '11px',
                          fontWeight: '800',
                          padding: '5px 10px',
                          borderRadius: '6px',
                          whiteSpace: 'nowrap',
                          backgroundColor: item.status === 'Safe' ? '#d1fae5' : isEvac ? '#dbeafe' : '#dc2626',
                          color: item.status === 'Safe' ? '#065f46' : isEvac ? '#1e40af' : '#fff'
                        }}>
                          {isNeedsHelp ? '🆘 Needs Help' : isEvac ? '🏛️ Evacuated' : '✅ Safe'}
                        </span>

                        {isNeedsHelp && (
                          <button
                            type="button"
                            disabled={updatingCheckinId === item.id}
                            onClick={() => handleMarkResidentSafe(item)}
                            style={{
                              backgroundColor: '#059669',
                              color: '#fff',
                              border: 'none',
                              borderRadius: '6px',
                              padding: '5px 10px',
                              fontSize: '11px',
                              fontWeight: '700',
                              cursor: updatingCheckinId === item.id ? 'not-allowed' : 'pointer',
                              opacity: updatingCheckinId === item.id ? 0.6 : 1,
                              whiteSpace: 'nowrap'
                            }}
                          >
                            {updatingCheckinId === item.id ? '⏳ Saving...' : '✓ Mark Assisted'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

export default AdminDashboard;
