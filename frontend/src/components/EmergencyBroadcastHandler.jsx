import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import axios from 'axios';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';

// Safely parse initial broadcast from URL or storage
const JAMINDAN_BARANGAYS = [
  'Agambulong', 'Agbun-od', 'Agcagay', 'Aglibacao', 'Agloloway', 
  'Bayebaye', 'Caridad', 'Esperanza', 'Fe', 'Ganzon', 
  'Guintas', 'Igang', 'Jaena Norte', 'Jaena Sur', 'Jagnaya', 
  'Lapaz', 'Linambasan', 'Lucero', 'Maantol', 'Masgrau', 
  'Milan', 'Molet', 'Pangabat', 'Pangabuan', 'Pasol-o', 
  'Poblacion', 'San Jose', 'San Juan', 'San Vicente', 'Santo Rosario'
];

const matchesBarangayInText = (text, brgy) => {
  if (!text || !brgy) return false;
  const clean = brgy.trim().replace(/^Barangay\s+/i, '').replace(/^Brgy\.?\s*/i, '').trim();
  if (!clean) return false;
  const escaped = clean.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const regex = new RegExp(`(^|\\b|\\W)${escaped}(\\b|\\W|$)`, 'i');
  return regex.test(text);
};

const isUserInTargetArea = (user, target_area) => {
  // Unauthenticated visitors on login/register screens should not receive resident alert modals
  if (!user) {
    return false;
  }

  // Admins and Responders ALWAYS receive broadcasts for situational awareness & dispatch
  if (user.role === 'Admin' || user.role === 'Responder') {
    return true;
  }

  if (!target_area) return true;

  const areaStr = String(target_area).trim();
  const areaLower = areaStr.toLowerCase();

  // If municipal-wide or targeting all barangays, everyone receives it
  if (
    areaLower.includes('all barangays') || 
    areaLower === 'municipality of jamindan' ||
    areaLower === 'all'
  ) {
    return true;
  }

  // Resident's registered barangay
  const userBarangay = (user.barangay || '').trim();
  if (!userBarangay) {
    return true;
  }

  // Check if resident's barangay matches target area or cluster
  if (matchesBarangayInText(areaStr, userBarangay)) {
    return true;
  }

  // If the target area specifically names other known Jamindan barangay(s), and this resident is not in any of them
  const mentionsAnyKnownBarangay = JAMINDAN_BARANGAYS.some(b => matchesBarangayInText(areaStr, b));
  if (!mentionsAnyKnownBarangay) {
    return true;
  }

  return false;
};

const getInitialBroadcast = () => {
  try {
    if (typeof window !== 'undefined' && window.location.search) {
      const params = new URLSearchParams(window.location.search);
      if (params.get('broadcast') === '1') {
        const id = params.get('b_id') || ('push_' + Date.now());
        const title = decodeURIComponent(params.get('title') || '🚨 EMERGENCY ALERT: EXTREME');
        if (localStorage.getItem('dismissed_broadcast_' + id) === 'true') {
          window.history.replaceState({}, document.title, window.location.pathname);
          return null;
        }
        const item = {
          id: id,
          title: title,
          message: decodeURIComponent(params.get('msg') || 'Emergency advisory issued by Jamindan MDRRMO.'),
          severity: params.get('severity') || 'extreme',
          target_area: decodeURIComponent(params.get('area') || 'Municipality of Jamindan (All Barangays)'),
          timestamp: new Date().toISOString()
        };
        // Clean URL to avoid endless re-triggering
        window.history.replaceState({}, document.title, window.location.pathname);
        return item;
      }
    }
  } catch (e) {
    console.warn('Initial broadcast pre-capture error:', e);
  }
  return null;
};

const EmergencyBroadcastHandler = () => {
  const [activeBroadcast, setActiveBroadcast] = useState(getInitialBroadcast);
  const [isAudioActive, setIsAudioActive] = useState(false);
  const location = useLocation();
  const { user, loading: authLoading } = useAuth();
  const { socket } = useSocket();
  const sirenRef = useRef(null);
  const chimeRef = useRef(null);

  // Nonstop Authentic NDRRMC Two-Tone Siren (853 Hz + 960 Hz) & Nonstop Vibration
  useEffect(() => {
    let interval = null;
    let audioCtx = null;
    let osc1 = null;
    let osc2 = null;
    let gainNode = null;
    let compressor = null;
    let oscInterval = null;

    const getMediaEl = (sev) => {
      if (sev === 'advisory') return chimeRef.current;
      if (sev === 'severe') return null; // Severe uses dedicated synthesized Web Audio High Alert Tone
      return sirenRef.current; // Extreme uses full dual-frequency NDRRMC siren audio
    };

    const stopAudio = () => {
      const wasActive = Boolean(window.isBroadcastActive || interval || oscInterval);
      window.unlockBroadcastAudio = null;
      window.stopBroadcastAudio = null;
      setIsAudioActive(false);

      if (interval) {
        clearInterval(interval);
        interval = null;
      }
      if (oscInterval) {
        clearInterval(oscInterval);
        oscInterval = null;
      }
      if (osc1) {
        try { osc1.stop(); osc1.disconnect(); } catch (e) {}
        osc1 = null;
      }
      if (osc2) {
        try { osc2.stop(); osc2.disconnect(); } catch (e) {}
        osc2 = null;
      }
      if (gainNode) {
        try { gainNode.disconnect(); } catch (e) {}
        gainNode = null;
      }
      if (compressor) {
        try { compressor.disconnect(); } catch (e) {}
        compressor = null;
      }
      window.isBroadcastActive = false;
      [sirenRef.current, chimeRef.current].forEach((el) => {
        if (el) {
          el.pause();
          el.currentTime = 0;
        }
      });
      // Only cancel active vibration; calling navigator.vibrate(0) on initial idle mount triggers browser blocked warnings
      if (wasActive && typeof navigator !== 'undefined' && navigator.vibrate) {
        try {
          navigator.vibrate(0);
        } catch (e) {}
      }
    };

    const unlockAudio = () => {
      try {
        if (audioCtx && audioCtx.state === 'suspended') {
          audioCtx.resume().catch(e => console.warn('AudioContext resume:', e));
        }
        if (window.globalAudioCtx && window.globalAudioCtx.state === 'suspended') {
          window.globalAudioCtx.resume().catch(e => console.warn('Global AudioContext resume:', e));
        }
        const mediaEl = getMediaEl(activeBroadcast?.severity);
        if (mediaEl) {
          mediaEl.volume = 1.0;
          mediaEl.currentTime = 0;
          mediaEl.loop = true;
          mediaEl.play().then(() => {
            setIsAudioActive(true);
          }).catch(e => console.warn('HTML5 siren play on gesture:', e));
        }
        setIsAudioActive(true);
        if (navigator.vibrate) {
          navigator.vibrate([3000, 600, 3000, 600]);
        }
      } catch (e) {
        console.warn('Unlock audio failed:', e);
      }
    };

    window.unlockBroadcastAudio = unlockAudio;
    window.stopBroadcastAudio = stopAudio;

    if (activeBroadcast) {
      window.isBroadcastActive = true;
      const severity = activeBroadcast.severity || 'extreme';

      // 1. In-App Vibration Pattern (Extreme: long continuous, Severe: rapid urgent pulses, Advisory: gentle blips)
      const vibPattern = severity === 'advisory' 
        ? [500, 300, 500] 
        : (severity === 'severe' 
            ? [700, 200, 700, 200, 700, 200] 
            : [3500, 500, 3500, 500, 3500, 500]);

      if (navigator.vibrate) {
        navigator.vibrate(vibPattern);
      }
      interval = setInterval(() => {
        if (navigator.vibrate && window.isBroadcastActive) {
          navigator.vibrate(vibPattern);
        }
      }, severity === 'severe' ? 2500 : 4000);

      // 2. Synthesize Multi-Tier Alert Audio (Extreme: 853Hz+960Hz NDRRMC, Severe: 750Hz+950Hz High Alert Tone, Advisory: 660Hz Chime)
      const playNdrrmcTwoTone = () => {
        try {
          const AudioContext = window.AudioContext || window.webkitAudioContext;
          if (!AudioContext) return;

          audioCtx = (window.globalAudioCtx && window.globalAudioCtx.state !== 'closed')
            ? window.globalAudioCtx
            : new AudioContext();
          window.globalAudioCtx = audioCtx;

          if (audioCtx.state === 'suspended') {
            audioCtx.resume().catch(e => console.warn('AudioContext initial resume:', e));
          }

          gainNode = audioCtx.createGain();
          const maxGain = severity === 'advisory' ? 0.6 : (severity === 'severe' ? 0.85 : 1.0);
          gainNode.gain.setValueAtTime(maxGain, audioCtx.currentTime);

          compressor = audioCtx.createDynamicsCompressor();
          compressor.threshold.setValueAtTime(-14, audioCtx.currentTime);
          compressor.knee.setValueAtTime(6, audioCtx.currentTime);
          compressor.ratio.setValueAtTime(14, audioCtx.currentTime);
          compressor.attack.setValueAtTime(0.003, audioCtx.currentTime);
          compressor.release.setValueAtTime(0.25, audioCtx.currentTime);

          gainNode.connect(compressor);
          compressor.connect(audioCtx.destination);

          if (severity === 'advisory') {
            // 🔵 ADVISORY: Gentle single chime sine wave
            osc1 = audioCtx.createOscillator();
            osc1.type = 'sine';
            osc1.frequency.setValueAtTime(660, audioCtx.currentTime);
            osc1.connect(gainNode);
            osc1.start();
          } else if (severity === 'severe') {
            // 🟠 SEVERE: Distinct High Alert Warning Tone (750 Hz triangle + 950 Hz sine rapid warning cadence)
            osc1 = audioCtx.createOscillator();
            osc2 = audioCtx.createOscillator();

            osc1.type = 'triangle'; // Penetrating crisp alert timbre
            osc1.frequency.setValueAtTime(750, audioCtx.currentTime);

            osc2.type = 'sine';
            osc2.frequency.setValueAtTime(950, audioCtx.currentTime);

            osc1.connect(gainNode);
            osc2.connect(gainNode);

            osc1.start();
            osc2.start();
          } else {
            // 🔴 EXTREME: Official NDRRMC Dual-Frequency Attention Signal (853 Hz + 960 Hz pure sines)
            osc1 = audioCtx.createOscillator();
            osc2 = audioCtx.createOscillator();

            osc1.type = 'sine';
            osc1.frequency.setValueAtTime(853, audioCtx.currentTime);

            osc2.type = 'sine';
            osc2.frequency.setValueAtTime(960, audioCtx.currentTime);

            osc1.connect(gainNode);
            osc2.connect(gainNode);

            osc1.start();
            osc2.start();
          }

          // HTML5 Audio siren or advisory chime in parallel (Severe uses pure Web Audio high-alert tone without heavy air-raid siren)
          const currentMedia = getMediaEl(severity);
          if (currentMedia) {
            currentMedia.volume = 1.0;
            currentMedia.currentTime = 0;
            currentMedia.loop = true;
            currentMedia.play().then(() => {
              setIsAudioActive(true);
            }).catch(e => console.warn('HTML5 siren deferred until user gesture:', e));
          }

          if (audioCtx && audioCtx.state === 'running') {
            setIsAudioActive(true);
          }

          // Dynamic Cadence: Severe = 250ms rapid warning beeps; Extreme = 800ms NDRRMC pulse; Advisory = 1200ms chime pulse
          let isPulseOn = true;
          const pulseIntervalMs = severity === 'severe' ? 250 : (severity === 'advisory' ? 1200 : 800);
          oscInterval = setInterval(() => {
            if (audioCtx && audioCtx.state !== 'closed' && gainNode) {
              isPulseOn = !isPulseOn;
              const now = audioCtx.currentTime;
              gainNode.gain.cancelScheduledValues(now);
              gainNode.gain.setValueAtTime(isPulseOn ? maxGain : 0.001, now);
            } else {
              clearInterval(oscInterval);
            }
          }, pulseIntervalMs);

        } catch (err) {
          console.warn('NDRRMC audio synthesis error:', err);
          const currentMedia = getMediaEl(severity);
          if (currentMedia) {
            currentMedia.volume = 1.0;
            currentMedia.currentTime = 0;
            currentMedia.loop = true;
            currentMedia.play().catch(e => console.warn(e));
          }
        }
      };

      playNdrrmcTwoTone();
    } else {
      window.isBroadcastActive = false;
      stopAudio();
    }

    return () => {
      window.isBroadcastActive = false;
      stopAudio();
    };
  }, [activeBroadcast]);

  // Universal pre-warm of siren and chime audio elements on first user interaction
  useEffect(() => {
    const prewarmMedia = () => {
      // Never pause or mute an already-playing broadcast alarm
      if (window.isBroadcastActive) return;
      [sirenRef.current, chimeRef.current].forEach(el => {
        if (el && el.paused) {
          el.volume = 0.001;
          el.play().then(() => {
            if (!window.isBroadcastActive) {
              el.pause();
              el.currentTime = 0;
            }
            el.volume = 1.0;
          }).catch(() => {
            el.volume = 1.0;
          });
        }
      });
    };
    window.addEventListener('click', prewarmMedia, { once: true });
    window.addEventListener('touchstart', prewarmMedia, { once: true });
    return () => {
      window.removeEventListener('click', prewarmMedia);
      window.removeEventListener('touchstart', prewarmMedia);
    };
  }, []);

  // Allow AdminDashboard to preview the Resident broadcast modal on demand
  useEffect(() => {
    window.previewEmergencyBroadcastModal = (b) => {
      if (!b) return;
      setActiveBroadcast({
        id: b.id || ('preview_' + Date.now()),
        title: b.title || 'NDRRMC EMERGENCY ALERT',
        message: b.message || 'Critical emergency advisory issued by Jamindan MDRRMO.',
        severity: b.severity || 'extreme',
        target_area: b.target_area || 'Municipality of Jamindan (All Barangays)',
        timestamp: b.created_at || new Date().toISOString(),
        isPreview: true
      });
    };
    return () => {
      delete window.previewEmergencyBroadcastModal;
    };
  }, []);

  // Check backend active broadcast or listen to real-time socket events
  useEffect(() => {
    // Wait for AuthContext loading === false before evaluating or clearing push notification state
    if (authLoading) {
      return;
    }
    if (!user) {
      setActiveBroadcast(null);
      return;
    }

    // Never hijack Admin command views automatically (Admins use Command Center Banner & Preview)
    if (user.role === 'Admin') {
      setActiveBroadcast(prev => (prev && !prev.isPreview ? null : prev));
      return;
    }

    const checkActiveBroadcast = async () => {
      try {
        const res = await axios.get('/api/notifications/active-broadcast');
        if (res.data?.active && res.data.broadcast) {
          const b = res.data.broadcast;
          const dismissedById = localStorage.getItem('dismissed_broadcast_' + b.id);
          if (dismissedById === 'true') return;

          // STRICT AREA FILTER: Check if this user is in the target area (or is a Responder/Admin)
          if (!isUserInTargetArea(user, b.target_area)) {
            setActiveBroadcast(null);
            return;
          }

          setActiveBroadcast({
            id: b.id,
            title: b.title,
            message: b.message,
            severity: b.severity || 'extreme',
            target_area: b.target_area || 'Municipality of Jamindan (All Barangays)',
            timestamp: b.created_at
          });
        } else {
          setActiveBroadcast(prev => (prev && !prev.isPreview ? null : prev));
        }
      } catch (err) {
        console.warn('Failed to check active broadcast:', err);
      }
    };

    checkActiveBroadcast();
    window.addEventListener('focus', checkActiveBroadcast);

    if (!socket) {
      return () => {
        window.removeEventListener('focus', checkActiveBroadcast);
      };
    }

    const handleNewBroadcast = (data) => {
      const broadcastId = data.id || ('live_' + Date.now());
      if (localStorage.getItem('dismissed_broadcast_' + broadcastId) === 'true') {
        return;
      }

      // STRICT AREA FILTER: Sound siren and trigger modal ONLY if this user is in the target area
      if (!isUserInTargetArea(user, data.target_area)) {
        return;
      }

      setActiveBroadcast({
        id: broadcastId,
        title: data.title,
        message: data.message,
        severity: data.severity || (data.type === 'advisory' ? 'advisory' : 'extreme'),
        target_area: data.target_area || 'Municipality of Jamindan (All Barangays)',
        timestamp: data.created_at || new Date().toISOString()
      });
    };

    const handleBroadcastCancelled = () => {
      if (window.stopBroadcastAudio) {
        window.stopBroadcastAudio();
      }
      setIsAudioActive(false);
      setActiveBroadcast(null);
    };

    socket.on('new-broadcast', handleNewBroadcast);
    socket.on('broadcast-cancelled', handleBroadcastCancelled);

    return () => {
      window.removeEventListener('focus', checkActiveBroadcast);
      socket.off('new-broadcast', handleNewBroadcast);
      socket.off('broadcast-cancelled', handleBroadcastCancelled);
    };
  }, [user?.id, user?.role, user?.barangay, authLoading, socket]);

  // If user profile loads or changes and they are not targeted, ensure active alert closes
  useEffect(() => {
    if (activeBroadcast && !activeBroadcast.isPreview && user?.role === 'Resident') {
      if (!isUserInTargetArea(user, activeBroadcast.target_area)) {
        if (window.stopBroadcastAudio) {
          window.stopBroadcastAudio();
        }
        setIsAudioActive(false);
        setActiveBroadcast(null);
      }
    }
  }, [user?.role, user?.barangay, activeBroadcast?.id]);

  const handleAcknowledgeBroadcast = async (e) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }

    // 1. Immediately kill all audio & vibration
    if (window.stopBroadcastAudio) {
      window.stopBroadcastAudio();
    }
    [sirenRef.current, chimeRef.current].forEach((el) => {
      if (el) {
        el.pause();
        el.currentTime = 0;
      }
    });
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(0);
    }
    setIsAudioActive(false);

    // 2. Persist dismissal by canonical batch ID (skip persistence if this was an Admin preview)
    if (activeBroadcast?.id && !activeBroadcast.isPreview) {
      localStorage.setItem('dismissed_broadcast_' + activeBroadcast.id, 'true');
      if (user) {
        try {
          await axios.put(`/api/notifications/broadcast/${encodeURIComponent(activeBroadcast.id)}/read`);
        } catch (err) {
          console.warn('Failed to mark broadcast as read:', err);
        }
      }
    }

    // 3. Close the modal
    setActiveBroadcast(null);
  };

  return (
    <>
      <audio id="broadcast-siren-audio" ref={sirenRef} src="/siren.wav" preload="auto" loop style={{ display: 'none' }}></audio>
      <audio id="broadcast-chime-audio" ref={chimeRef} src="/chime.wav" preload="auto" loop style={{ display: 'none' }}></audio>

      {activeBroadcast && (() => {
        const severity = activeBroadcast.severity || 'extreme';
        const isExtreme = severity === 'extreme';
        const isSevere = severity === 'severe';

        const accentColor = isExtreme ? '#dc2626' : (isSevere ? '#ea580c' : '#2563eb');
        const accentGlow = isExtreme ? 'rgba(220, 38, 38, 0.4)' : (isSevere ? 'rgba(234, 88, 12, 0.4)' : 'rgba(37, 99, 235, 0.4)');
        const alertBadgeText = isExtreme ? '🚨 EXTREME EMERGENCY ALERT' : (isSevere ? '⚠️ SEVERE EMERGENCY ALERT' : '📢 MUNICIPAL ADVISORY');
        const displayArea = activeBroadcast.target_area || 'Municipality of Jamindan (All Barangays)';
        const displayMessage = activeBroadcast.message || 'Critical emergency alert issued by Jamindan MDRRMO.';

        const formatPst = (iso) => {
          try {
            const d = iso ? new Date(iso) : new Date();
            return d.toLocaleString('en-US', {
              timeZone: 'Asia/Manila',
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: true
            }) + ' PST';
          } catch (e) {
            return new Date().toLocaleTimeString() + ' PST';
          }
        };

        return (
          <div 
            onClick={() => {
              if (!isAudioActive && window.unlockBroadcastAudio) {
                window.unlockBroadcastAudio();
              }
            }}
            onTouchStart={() => {
              if (!isAudioActive && window.unlockBroadcastAudio) {
                window.unlockBroadcastAudio();
              }
            }}
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: 'rgba(10, 15, 29, 0.94)',
              zIndex: 999999,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '16px',
              textAlign: 'center',
              backdropFilter: 'blur(12px)'
            }}
          >
            <div 
              onClick={(e) => {
                if (!isAudioActive && window.unlockBroadcastAudio) {
                  window.unlockBroadcastAudio();
                }
              }}
              style={{
                maxWidth: '490px',
                width: '100%',
                maxHeight: '90dvh',
                overflowY: 'auto',
                backgroundColor: 'var(--card-bg, #ffffff)',
                borderRadius: '24px',
                padding: '28px 24px',
                boxShadow: `0 25px 60px ${accentGlow}, 0 0 0 3px ${accentColor}`,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '14px',
                animation: 'pulse 1.8s infinite ease-in-out'
              }}
            >
              {/* Emergency Beacon Icon */}
              <div style={{
                width: '74px',
                height: '74px',
                borderRadius: '50%',
                backgroundColor: isExtreme ? '#fee2e2' : (isSevere ? '#ffedd5' : '#dbeafe'),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '38px',
                boxShadow: `0 0 25px ${accentGlow}`
              }}>
                {isExtreme ? '🚨' : (isSevere ? '⚠️' : '📢')}
              </div>

              {/* NDRRMC Cell-Broadcast Authority Badge */}
              <div style={{
                backgroundColor: accentColor,
                color: '#ffffff',
                fontSize: '11px',
                fontWeight: '900',
                padding: '6px 16px',
                borderRadius: '30px',
                letterSpacing: '1.2px',
                textTransform: 'uppercase',
                boxShadow: `0 4px 14px ${accentGlow}`
              }}>
                {alertBadgeText}
              </div>

              <div style={{ fontSize: '11px', fontWeight: '800', color: 'var(--text-light, #64748b)', letterSpacing: '0.8px', textTransform: 'uppercase' }}>
                NDRRMC • MDRRMO JAMINDAN OPERATIONS CENTER
              </div>

              {/* Target Hazard Area Pill */}
              <div style={{
                backgroundColor: 'rgba(0,0,0,0.05)',
                border: '1px solid var(--border-color, #e2e8f0)',
                padding: '6px 12px',
                borderRadius: '10px',
                fontSize: '12px',
                fontWeight: '700',
                color: 'var(--text-main, #0f172a)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                width: '100%',
                justifyContent: 'center'
              }}>
                <span>📍</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Target Area: <strong>{displayArea}</strong>
                </span>
              </div>

              {/* Timestamp */}
              <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '600' }}>
                Issued: {formatPst(activeBroadcast.timestamp)}
              </div>

              {/* Alert Title */}
              <h2 style={{ fontSize: '20px', fontWeight: '900', margin: '2px 0 0', color: 'var(--text-main, #0f172a)', lineHeight: '1.3' }}>
                {activeBroadcast.title || 'CRITICAL EMERGENCY ADVISORY'}
              </h2>

              {/* Message Content */}
              <div style={{
                fontSize: '14px',
                color: 'var(--text-light, #334155)',
                lineHeight: '1.6',
                maxHeight: '180px',
                overflowY: 'auto',
                backgroundColor: 'rgba(0,0,0,0.02)',
                padding: '12px 14px',
                borderRadius: '12px',
                border: '1px solid var(--border-color, #f1f5f9)',
                textAlign: 'left',
                width: '100%',
                whiteSpace: 'pre-line'
              }}>
                {displayMessage}
              </div>

              {/* Emergency Audio State & Tap-to-Sound Trigger */}
              {!isAudioActive ? (
                <div 
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.unlockBroadcastAudio) window.unlockBroadcastAudio();
                  }}
                  onTouchStart={(e) => {
                    e.stopPropagation();
                    if (window.unlockBroadcastAudio) window.unlockBroadcastAudio();
                  }}
                  style={{
                    width: '100%',
                    padding: '12px 14px',
                    backgroundColor: '#fee2e2',
                    border: `2px dashed ${accentColor}`,
                    borderRadius: '12px',
                    color: accentColor,
                    fontWeight: '900',
                    fontSize: '13px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    animation: 'pulse 1.2s infinite'
                  }}
                >
                  <span style={{ fontSize: '18px' }}>🔊</span> {severity === 'advisory' ? 'TAP TO SOUND ADVISORY CHIME' : 'TAP TO SOUND EMERGENCY SIREN'}
                </div>
              ) : (
                <div 
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    backgroundColor: severity === 'advisory' ? 'rgba(37, 99, 235, 0.1)' : 'rgba(239, 68, 68, 0.1)',
                    border: `1px solid ${accentColor}`,
                    borderRadius: '10px',
                    color: accentColor,
                    fontWeight: '800',
                    fontSize: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px'
                  }}
                >
                  <span>{severity === 'advisory' ? '📢' : '🚨'}</span> {severity === 'advisory' ? 'PUBLIC ADVISORY CHIME ACTIVE' : 'EMERGENCY SIREN ACTIVE (FULL VOLUME)'}
                </div>
              )}

              {/* Big Acknowledge / Silence Siren Button + Quick "I Am Safe" Check-In (Residents Only) */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%', marginTop: '4px' }}>
                {user?.role === 'Resident' && !activeBroadcast.isPreview && (
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      try {
                        await axios.post('/api/notifications/safety-checkin', { status: 'Safe' });
                      } catch (err) {
                        console.warn('Could not record safety check-in:', err);
                      }
                      handleAcknowledgeBroadcast(e);
                    }}
                    onTouchStart={(e) => e.stopPropagation()}
                    style={{
                      width: '100%',
                      padding: '14px 20px',
                      fontSize: '14px',
                      fontWeight: '900',
                      backgroundColor: '#059669',
                      color: 'white',
                      border: 'none',
                      borderRadius: '14px',
                      cursor: 'pointer',
                      boxShadow: '0 6px 20px rgba(5, 150, 105, 0.35)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px'
                    }}
                  >
                    <span>✅</span> I AM SAFE (CHECK IN & SILENCE ALARM)
                  </button>
                )}

                <button 
                  onClick={(e) => {
                    e.stopPropagation();
                    handleAcknowledgeBroadcast(e);
                  }}
                  onTouchStart={(e) => e.stopPropagation()}
                  style={{
                    width: '100%',
                    padding: '14px 20px',
                    fontSize: '14px',
                    fontWeight: '900',
                    backgroundColor: accentColor,
                    color: 'white',
                    border: 'none',
                    borderRadius: '14px',
                    cursor: 'pointer',
                    boxShadow: `0 8px 25px ${accentGlow}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px'
                  }}
                >
                  <span>🔕</span> ACKNOWLEDGE & SILENCE ALARM
                </button>
              </div>

              {/* Regulatory citation */}
              <div style={{ fontSize: '10px', color: '#94a3b8', lineHeight: '1.4' }}>
                Republic Act 10639 (Free Mobile Disaster Alerts Act) • MDRRMO Jamindan
              </div>
            </div>
          </div>
        );
      })()}
    </>
  );
};

export default EmergencyBroadcastHandler;
