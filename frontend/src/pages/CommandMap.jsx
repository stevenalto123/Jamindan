import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ShieldAlert, AlertCircle, ArrowLeft, RefreshCw, Layers, Maximize, Minimize, Map as MapIcon, Globe, Moon, Sun } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { useLanguage } from '../context/LanguageContext';
import { hapticTap } from '../utils/haptics';
import { escapeHtml } from '../utils/escapeHtml';

const CommandMap = ({ isWidget = false }) => {
  const { user } = useAuth();
  const { socket } = useSocket();
  const { t } = useLanguage();
  const navigate = useNavigate();
  
  const containerRef = useRef(null);
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const incidentLayerRef = useRef(null);
  const responderLayerRef = useRef(null);
  const incidentMarkersRef = useRef(new Map());
  const responderMarkersRef = useRef(new Map());
  
  const [incidents, setIncidents] = useState([]);
  const [responders, setResponders] = useState([]);
  const [agencyFilter, setAgencyFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [lastRefreshed, setLastRefreshed] = useState(new Date());

  const getAgencyBadge = (agency) => {
    const ag = (agency || 'MDRRMO').toUpperCase();
    if (ag.includes('BFP') || ag.includes('FIRE')) return { bg: 'rgba(249, 115, 22, 0.2)', text: '#fb923c', border: '#ea580c', label: 'BFP FIRE' };
    if (ag.includes('RHU') || ag.includes('HEALTH') || ag.includes('MEDIC')) return { bg: 'rgba(16, 185, 129, 0.2)', text: '#34d399', border: '#059669', label: 'RHU MEDICAL' };
    return { bg: 'rgba(56, 189, 248, 0.2)', text: '#38bdf8', border: '#0284c7', label: 'MDRRMO' };
  };
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const isAnyFullscreen = isFullscreen || isPseudoFullscreen;
  const [mapStyle, setMapStyle] = useState('street');
  const [showStyleMenu, setShowStyleMenu] = useState(false);
  const tileLayerRef = useRef(null);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [activeMobileTab, setActiveMobileTab] = useState('emergencies');

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const mapStyles = {
    street: {
      url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; OpenStreetMap contributors',
      icon: Sun,
      label: 'Street (Light)'
    },
    tactical: {
      url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; OpenStreetMap contributors',
      icon: Moon,
      label: 'Tactical (Dark)'
    },
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Tiles &copy; Esri',
      icon: Globe,
      label: 'Satellite'
    },
    topo: {
      url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      attribution: 'Map data: &copy; OSM, SRTM | Style: &copy; OpenTopoMap',
      icon: MapIcon,
      label: 'Topographic',
      maxNativeZoom: 17,
      maxZoom: 19
    }
  };


  const fetchData = useCallback(async () => {
    try {
      const [incRes, resRes] = await Promise.all([
        axios.get('/api/incidents', {
          params: { status: 'Pending,Acknowledged,Responding,On Scene', limit: 100 }
        }),
        axios.get('/api/users', {
          params: { role: 'Responder', is_on_duty: 1, limit: 100, fields: 'map' }
        })
      ]);
      setIncidents(Array.isArray(incRes.data) ? incRes.data : []);
      setResponders(resRes.data.users || []);
      setLastRefreshed(new Date());
      setLoading(false);
    } catch (err) {
      console.error('Failed to fetch command map data:', err);
    }
  }, []);

  useEffect(() => {
    let initResizeTimer = null;
    if (!mapRef.current && mapContainerRef.current) {
      // Fix for React StrictMode re-mounting
      if (mapContainerRef.current._leaflet_id) {
        mapContainerRef.current._leaflet_id = null;
      }
      
      mapRef.current = L.map(mapContainerRef.current, {
        center: [11.3969, 122.3995],
        zoom: 13,
        zoomControl: false
      });

      L.control.zoom({ position: 'bottomright' }).addTo(mapRef.current);
      const initialStyle = mapStyles[mapStyle];
      tileLayerRef.current = L.tileLayer(initialStyle.url, { 
        attribution: initialStyle.attribution,
        maxZoom: initialStyle.maxZoom || 19,
        maxNativeZoom: initialStyle.maxNativeZoom || 19
      }).addTo(mapRef.current);
      
      incidentLayerRef.current = L.layerGroup().addTo(mapRef.current);
      responderLayerRef.current = L.layerGroup().addTo(mapRef.current);

      // Force a resize check in case flex layout delayed the container dimensions
      initResizeTimer = setTimeout(() => {
        if (mapRef.current) mapRef.current.invalidateSize();
      }, 250);
    }
    
    fetchData();
    // Socket.IO pushes incident changes; keep 30s visibility-aware fallback poll for responder GPS
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        fetchData();
      }
    }, 30000);
    const handleVisibility = () => {
      if (!document.hidden) fetchData();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    
    return () => {
      if (initResizeTimer) clearTimeout(initResizeTimer);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      incidentMarkersRef.current.clear();
      responderMarkersRef.current.clear();
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
      if (mapContainerRef.current) {
        mapContainerRef.current._leaflet_id = null;
      }
    };
  }, [fetchData]);

  useEffect(() => {
    if (!socket) return;
    let debounceTimer = null;
    const handleLiveUpdate = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        fetchData();
      }, 400);
    };
    socket.on('new-incident', handleLiveUpdate);
    socket.on('sos-panic-alert', handleLiveUpdate);
    socket.on('incident-status-updated', handleLiveUpdate);
    socket.on('responder-dispatched', handleLiveUpdate);
    socket.on('agency-handoff', handleLiveUpdate);
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      socket.off('new-incident', handleLiveUpdate);
      socket.off('sos-panic-alert', handleLiveUpdate);
      socket.off('incident-status-updated', handleLiveUpdate);
      socket.off('responder-dispatched', handleLiveUpdate);
      socket.off('agency-handoff', handleLiveUpdate);
    };
  }, [socket, fetchData]);

  useEffect(() => {
    if (mapRef.current) {
      if (tileLayerRef.current) {
        mapRef.current.removeLayer(tileLayerRef.current);
      }
      
      const styleConfig = mapStyles[mapStyle];
      tileLayerRef.current = L.tileLayer(styleConfig.url, { 
        attribution: styleConfig.attribution,
        maxZoom: styleConfig.maxZoom || 19,
        maxNativeZoom: styleConfig.maxNativeZoom || 19
      }).addTo(mapRef.current);
      
      const pane = mapRef.current.getPane('tilePane');
      if (pane) {
        if (mapStyle === 'tactical') {
          pane.style.filter = 'invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%)';
        } else {
          pane.style.filter = 'none';
        }
      }
    }
  }, [mapStyle]);

  // Fullscreen Handler (with CSS pseudo-fullscreen fallback for iOS Safari / unsupported browsers)
  const toggleFullscreen = () => {
    hapticTap();
    if (isPseudoFullscreen) {
      setIsPseudoFullscreen(false);
      setTimeout(() => {
        if (mapRef.current) mapRef.current.invalidateSize();
      }, 200);
      return;
    }
    const fsElement = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fsElement) {
      const target = containerRef.current;
      const reqFs = target?.requestFullscreen || target?.webkitRequestFullscreen;
      if (reqFs) {
        Promise.resolve(reqFs.call(target)).catch((err) => {
          console.warn(`Native fullscreen unavailable, using CSS pseudo-fullscreen: ${err?.message || err}`);
          setIsPseudoFullscreen(true);
          setTimeout(() => {
            if (mapRef.current) mapRef.current.invalidateSize();
          }, 200);
        });
      } else {
        setIsPseudoFullscreen(true);
        setTimeout(() => {
          if (mapRef.current) mapRef.current.invalidateSize();
        }, 200);
      }
    } else {
      const exitFs = document.exitFullscreen || document.webkitExitFullscreen;
      if (exitFs) {
        Promise.resolve(exitFs.call(document)).catch(() => {
          setIsPseudoFullscreen(false);
        });
      }
    }
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      setIsFullscreen(active);
      if (active) setIsPseudoFullscreen(false);
      // Let leaflet know the container size changed
      setTimeout(() => {
        if (mapRef.current) mapRef.current.invalidateSize();
      }, 200);
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isPseudoFullscreen) {
        setIsPseudoFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPseudoFullscreen]);

  useEffect(() => {
    if (mapRef.current) {
      const timer = setTimeout(() => {
        if (mapRef.current) mapRef.current.invalidateSize();
      }, 220);
      return () => clearTimeout(timer);
    }
  }, [isMobile, isPseudoFullscreen, isFullscreen]);

  const filteredIncidents = useMemo(() => incidents.filter(inc => {
    if (agencyFilter === 'ALL') return true;
    const lead = (inc.lead_agency || '').toUpperCase();
    return lead === agencyFilter || (!inc.lead_agency && agencyFilter === 'MDRRMO');
  }), [incidents, agencyFilter]);

  const filteredResponders = useMemo(() => responders.filter(resp => {
    if (agencyFilter === 'ALL') return true;
    const ag = (resp.agency_type || '').toUpperCase();
    if (agencyFilter === 'BFP') return ag === 'BFP' || ag === 'FIRE';
    if (agencyFilter === 'RHU') return ag === 'RHU' || ag === 'MEDICAL' || ag === 'HEALTH';
    if (agencyFilter === 'MDRRMO') return ag === 'MDRRMO' || ag === 'RESCUE' || !ag;
    return true;
  }), [responders, agencyFilter]);

  useEffect(() => {
    window.__goToIncident = (incId) => navigate(`/incidents/${incId}`);
    return () => { delete window.__goToIncident; };
  }, [navigate]);

  // Reconcile incident & responder Leaflet markers in place by ID so open popups are never destroyed on 5s poll
  useEffect(() => {
    if (!mapRef.current || !incidentLayerRef.current || !responderLayerRef.current) return;

    const activeIncidentIds = new Set();

    filteredIncidents.forEach(inc => {
      const lat = Number(inc.location_lat);
      const lng = Number(inc.location_lng);
      if (inc.location_lat === null || inc.location_lat === undefined || inc.location_lng === null || inc.location_lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        return;
      }

      const key = String(inc.id);
      activeIncidentIds.add(key);

      const badge = getAgencyBadge(inc.lead_agency);
      const safeIncidentId = Number.parseInt(inc.id, 10);
      const buttonHtml = Number.isInteger(safeIncidentId)
        ? `<button onclick="if(window.__goToIncident){window.__goToIncident('${safeIncidentId}')}else{window.location.href='/incidents/${safeIncidentId}'}" class="popup-btn">View & Dispatch</button>`
        : '';
      const popupHtml = `
          <div class="premium-popup">
            <b class="popup-title">${escapeHtml(inc.type)}</b>
            <span class="popup-code">CODE: ${escapeHtml(inc.code)}</span>
            <div style="margin: 6px 0;">
              <span style="background: ${badge.bg}; color: ${badge.text}; border: 1px solid ${badge.border}; font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 6px; letter-spacing: 0.5px; display: inline-block;">
                ${escapeHtml(badge.label)}
              </span>
            </div>
            <div class="popup-status">${escapeHtml(inc.status)}</div>
            <p class="popup-address">${escapeHtml(inc.location_address || 'GPS Coordinates Only')}</p>
            ${buttonHtml}
          </div>
        `;

      const existing = incidentMarkersRef.current.get(key);
      if (existing) {
        const curPos = existing.marker.getLatLng();
        if (Math.abs(curPos.lat - lat) > 1e-7 || Math.abs(curPos.lng - lng) > 1e-7) {
          existing.marker.setLatLng([lat, lng]);
        }
        if (existing.popupHtml !== popupHtml) {
          existing.marker.setPopupContent(popupHtml);
          existing.popupHtml = popupHtml;
        }
      } else {
        const customIcon = L.divIcon({
          className: 'custom-div-icon',
          html: `<div class="radar-ripple"><div class="radar-core"></div></div>`,
          iconSize: [40, 40],
          iconAnchor: [20, 20]
        });
        const marker = L.marker([lat, lng], { icon: customIcon });
        marker.bindPopup(popupHtml);
        incidentLayerRef.current.addLayer(marker);
        incidentMarkersRef.current.set(key, { marker, popupHtml });
      }
    });

    for (const [key, entry] of incidentMarkersRef.current.entries()) {
      if (!activeIncidentIds.has(key)) {
        incidentLayerRef.current.removeLayer(entry.marker);
        incidentMarkersRef.current.delete(key);
      }
    }

    const activeResponderIds = new Set();

    filteredResponders.forEach(resp => {
      const lat = Number(resp.current_lat);
      const lng = Number(resp.current_lng);
      if (resp.current_lat === null || resp.current_lat === undefined || resp.current_lng === null || resp.current_lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        return;
      }

      const key = String(resp.id);
      activeResponderIds.add(key);

      const isFire = resp.agency_type === 'BFP' || resp.agency_type === 'Fire';
      const isMedical = resp.agency_type === 'RHU' || resp.agency_type === 'Medical';
      
      let color = '#38bdf8'; // Sky Blue (MDRRMO)
      let iconHtml = '🏛️';
      if (isFire) { color = '#f97316'; iconHtml = '🔥'; }
      else if (isMedical) { color = '#10b981'; iconHtml = '⚕️'; }
      const iconKey = `${color}:${iconHtml}`;

      const popupHtml = `
        <div class="premium-popup">
          <b style="color: ${color}; font-size: 13px; text-transform: uppercase; letter-spacing: 1px;">${escapeHtml(resp.agency_type || 'Responder')}</b>
          <span style="font-weight: 800; font-size: 16px; color: white; display: block; margin: 4px 0;">${escapeHtml(resp.full_name)}</span>
          <span style="font-size: 12px; color: #94a3b8;">${escapeHtml(resp.phone || '')}</span>
        </div>
      `;

      const createResponderIcon = () => L.divIcon({
        className: 'custom-div-icon',
        html: `
          <div style="background-color: ${color}; width: 28px; height: 28px; border-radius: 50%; border: 3px solid #111; box-shadow: 0 0 15px ${color}80; display: flex; align-items: center; justify-content: center; font-size: 14px;">
            ${iconHtml}
          </div>
        `,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      const existing = responderMarkersRef.current.get(key);
      if (existing) {
        const curPos = existing.marker.getLatLng();
        if (Math.abs(curPos.lat - lat) > 1e-7 || Math.abs(curPos.lng - lng) > 1e-7) {
          existing.marker.setLatLng([lat, lng]);
        }
        if (existing.iconKey !== iconKey) {
          existing.marker.setIcon(createResponderIcon());
          existing.iconKey = iconKey;
        }
        if (existing.popupHtml !== popupHtml) {
          existing.marker.setPopupContent(popupHtml);
          existing.popupHtml = popupHtml;
        }
      } else {
        const marker = L.marker([lat, lng], { icon: createResponderIcon() });
        marker.bindPopup(popupHtml);
        responderLayerRef.current.addLayer(marker);
        responderMarkersRef.current.set(key, { marker, popupHtml, iconKey });
      }
    });

    for (const [key, entry] of responderMarkersRef.current.entries()) {
      if (!activeResponderIds.has(key)) {
        responderLayerRef.current.removeLayer(entry.marker);
        responderMarkersRef.current.delete(key);
      }
    }
  }, [filteredIncidents, filteredResponders]);

  const panToIncident = (lat, lng) => {
    const parsedLat = Number(lat);
    const parsedLng = Number(lng);
    if (mapRef.current && lat != null && lng != null && Number.isFinite(parsedLat) && Number.isFinite(parsedLng)) {
      mapRef.current.setView([parsedLat, parsedLng], 17, { animate: true, duration: 1 });
    }
  };

  return (
    <div 
      ref={containerRef}
      className={isPseudoFullscreen ? 'command-map-fullscreen' : ''}
      style={{ 
        position: isPseudoFullscreen ? 'fixed' : 'relative',
        inset: isPseudoFullscreen ? 0 : undefined,
        zIndex: isPseudoFullscreen ? 99999 : undefined,
        display: 'flex', 
        flexDirection: 'column', 
        height: isAnyFullscreen ? '100dvh' : (isWidget ? (isMobile ? '620px' : '700px') : '100dvh'), 
        width: isPseudoFullscreen ? '100vw' : '100%',
        backgroundColor: '#0f172a', 
        borderRadius: isWidget && !isAnyFullscreen ? '20px' : '0', 
        overflow: 'hidden', 
        marginBottom: isWidget && !isAnyFullscreen ? '24px' : '0',
        boxShadow: isWidget && !isAnyFullscreen ? '0 12px 32px rgba(0,0,0,0.2)' : 'none',
        border: (isWidget && !isAnyFullscreen) ? '1px solid #334155' : 'none'
      }}
    >
      <style>{`
        /* Radar Ripple CSS */
        .radar-ripple {
          position: relative;
          width: 40px;
          height: 40px;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .radar-core {
          width: 14px;
          height: 14px;
          background-color: #ef4444;
          border-radius: 50%;
          border: 2px solid white;
          z-index: 2;
          box-shadow: 0 0 10px #ef4444;
        }
        .radar-ripple::before, .radar-ripple::after {
          content: '';
          position: absolute;
          width: 100%;
          height: 100%;
          background-color: transparent;
          border: 2px solid #ef4444;
          border-radius: 50%;
          animation: ripple 2s infinite cubic-bezier(0.1, 0.5, 0.8, 1);
          z-index: 1;
        }
        .radar-ripple::after {
          animation-delay: 1s;
        }
        @keyframes ripple {
          0% { transform: scale(0.3); opacity: 1; border-width: 4px; }
          100% { transform: scale(1.5); opacity: 0; border-width: 1px; }
        }

        /* Premium Leaflet Popup Overrides */
        .leaflet-popup-content-wrapper {
          background: rgba(15, 23, 42, 0.95) !important;
          backdrop-filter: blur(10px);
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 16px !important;
          color: white !important;
          box-shadow: 0 20px 40px rgba(0,0,0,0.5) !important;
        }
        .leaflet-popup-tip {
          background: rgba(15, 23, 42, 0.95) !important;
        }
        .leaflet-container a.leaflet-popup-close-button {
          color: #94a3b8 !important;
          padding: 8px !important;
        }
        .leaflet-container a.leaflet-popup-close-button:hover {
          color: white !important;
        }
        .premium-popup {
          font-family: 'Inter', sans-serif;
          text-align: center;
          padding: 8px 4px;
        }
        .popup-title {
          color: #ef4444;
          font-size: 16px;
          font-weight: 800;
          display: block;
          margin-bottom: 4px;
        }
        .popup-code {
          font-size: 11px;
          color: #94a3b8;
          font-family: monospace;
          background: #1e293b;
          padding: 2px 6px;
          border-radius: 4px;
        }
        .popup-status {
          font-size: 13px;
          color: #38bdf8;
          font-weight: 800;
          margin: 8px 0;
        }
        .popup-address {
          margin: 8px 0 12px 0;
          font-size: 13px;
          color: #cbd5e1;
          font-weight: 500;
          line-height: 1.4;
        }
        .popup-btn {
          display: block;
          width: 100%;
          background: #ef4444;
          color: white;
          padding: 8px 12px;
          border-radius: 8px;
          border: none;
          font-weight: 800;
          cursor: pointer;
          transition: background 0.2s;
        }
        .popup-btn:hover {
          background: #dc2626;
        }

        /* Custom Premium Scrollbar for Sidebar */
        .glass-scrollbar::-webkit-scrollbar {
          width: 6px;
        }
        .glass-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .glass-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.15);
          border-radius: 10px;
        }
        .glass-scrollbar::-webkit-scrollbar-thumb:hover {
          background: rgba(255, 255, 255, 0.25);
        }
      `}</style>

      {/* Top Header */}
      <div style={{ 
        height: '60px', 
        backgroundColor: 'rgba(15, 23, 42, 0.9)', 
        backdropFilter: 'blur(10px)',
        borderBottom: '1px solid rgba(255,255,255,0.05)',
        display: 'flex', 
        alignItems: 'center', 
        padding: isMobile ? '0 12px' : '0 24px',
        justifyContent: 'space-between',
        zIndex: 1000,
        position: 'absolute',
        top: 0, left: 0, right: 0
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? '8px' : '16px' }}>
          {!isWidget && !isAnyFullscreen && (
            <button 
              onClick={() => navigate('/admin')}
              style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '10px', padding: isMobile ? '6px' : '8px', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', transition: 'background 0.2s', flexShrink: 0 }}
              onMouseOver={e => e.currentTarget.style.background = '#334155'}
              onMouseOut={e => e.currentTarget.style.background = '#1e293b'}
            >
              <ArrowLeft size={isMobile ? 16 : 18} />
            </button>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? '8px' : '12px' }}>
            <div style={{ background: 'rgba(56, 189, 248, 0.1)', padding: isMobile ? '6px' : '8px', borderRadius: '10px', flexShrink: 0 }}>
              <Layers size={isMobile ? 16 : 20} color="#38bdf8" />
            </div>
            <h1 style={{ color: '#fff', fontSize: isMobile ? '13px' : '18px', margin: 0, fontWeight: '800', letterSpacing: '0.5px', whiteSpace: 'nowrap' }}>
              {isMobile ? 'COMMAND MAP' : 'LIVE COMMAND MAP'}
            </h1>
          </div>
        </div>
        
        <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? '8px' : '20px' }}>
          {!isMobile && (
            <span style={{ color: '#94a3b8', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '600', whiteSpace: 'nowrap' }}>
              <RefreshCw size={14} className={loading ? 'spinning' : ''} color="#38bdf8" />
              LIVE SYNC: {lastRefreshed.toLocaleTimeString()}
            </span>
          )}
          {isMobile && (
            <RefreshCw size={16} className={loading ? 'spinning' : ''} color="#38bdf8" style={{ flexShrink: 0 }} />
          )}
          <button 
            onClick={toggleFullscreen}
            style={{ background: '#38bdf8', border: 'none', borderRadius: '8px', padding: isMobile ? '6px 8px' : '6px 12px', color: '#0f172a', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '800', fontSize: isMobile ? '10px' : '12px', transition: 'background 0.2s', whiteSpace: 'nowrap', flexShrink: 0 }}
            onMouseOver={e => e.currentTarget.style.background = '#7dd3fc'}
            onMouseOut={e => e.currentTarget.style.background = '#38bdf8'}
          >
            {isAnyFullscreen ? <><Minimize size={isMobile ? 12 : 14} /> EXIT</> : <><Maximize size={isMobile ? 12 : 14} /> FULLSCREEN</>}
          </button>
        </div>
      </div>

      {/* Main Map Content Wrapper */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative', marginTop: '60px', display: 'flex', flexDirection: isMobile ? 'column' : 'row' }}>
        
        {/* Map Container */}
        <div ref={mapContainerRef} style={{ width: '100%', flex: isMobile ? '1 1 52%' : '1 1 100%', minHeight: 0, height: isMobile ? 'auto' : '100%', maxHeight: 'none', backgroundColor: '#020617' }}></div>

        {/* Map Style Switcher */}
        <div style={{ position: 'absolute', top: '20px', right: isWidget ? '20px' : '80px', zIndex: 1000 }}>
          <div style={{ position: 'relative' }}>
            <button 
              onClick={() => setShowStyleMenu(!showStyleMenu)}
              style={{
                width: '44px', height: '44px', borderRadius: '12px',
                background: 'rgba(15, 23, 42, 0.8)', backdropFilter: 'blur(10px)',
                border: '1px solid rgba(255,255,255,0.1)', color: '#fff',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
                transition: 'all 0.2s'
              }}
              title="Change Map Style"
            >
              <Layers size={20} />
            </button>
            
            {showStyleMenu && (
              <div style={{
                position: 'absolute', top: '54px', right: '0',
                background: 'rgba(15, 23, 42, 0.95)', backdropFilter: 'blur(10px)',
                border: '1px solid rgba(255,255,255,0.1)', borderRadius: '12px',
                padding: '8px', display: 'flex', flexDirection: 'column', gap: '4px',
                minWidth: '180px', boxShadow: '0 10px 25px rgba(0,0,0,0.5)'
              }}>
                {Object.entries(mapStyles).map(([key, style]) => {
                  const Icon = style.icon;
                  const isActive = mapStyle === key;
                  return (
                    <button
                      key={key}
                      onClick={() => { setMapStyle(key); setShowStyleMenu(false); }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: '10px',
                        width: '100%', padding: '10px 12px', borderRadius: '8px',
                        background: isActive ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
                        border: 'none', color: isActive ? '#38bdf8' : '#cbd5e1',
                        fontSize: '13px', fontWeight: isActive ? '700' : '500',
                        cursor: 'pointer', textAlign: 'left', transition: 'all 0.2s'
                      }}
                      onMouseOver={e => { if(!isActive) { e.currentTarget.style.background = 'rgba(255,255,255,0.05)'; e.currentTarget.style.color = '#fff'; } }}
                      onMouseOut={e => { if(!isActive) { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = '#cbd5e1'; } }}
                    >
                      <Icon size={16} />
                      {style.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Floating Glassmorphic Sidebar / Mobile Bottom Sheet */}
        <div style={isMobile ? { 
          position: 'relative',
          width: '100%',
          flex: '1 1 48%',
          minHeight: 0,
          background: 'rgba(10, 18, 35, 0.98)', 
          borderTop: '2px solid rgba(56,189,248,0.3)',
          display: 'flex',
          flexDirection: 'column',
          zIndex: 1000,
          overflow: 'hidden'
        } : { 
          position: 'absolute',
          top: '20px',
          left: '20px',
          bottom: '20px',
          width: '360px', 
          background: 'linear-gradient(180deg, rgba(15, 23, 42, 0.85) 0%, rgba(15, 23, 42, 0.7) 100%)', 
          backdropFilter: 'blur(30px)',
          WebkitBackdropFilter: 'blur(30px)',
          border: '1px solid rgba(255, 255, 255, 0.15)',
          borderRadius: '24px',
          display: 'flex',
          flexDirection: 'column',
          zIndex: 1000,
          boxShadow: '0 24px 48px rgba(0,0,0,0.5)',
          overflow: 'hidden'
        }}>
          
          {/* Mobile Tab Switcher */}
          {isMobile && (
            <div style={{
              display: 'flex',
              width: '100%',
              background: 'rgba(15, 23, 42, 0.95)',
              borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
              padding: '6px 8px',
              gap: '6px',
              flexShrink: 0,
              boxSizing: 'border-box'
            }}>
              <button
                type="button"
                onClick={() => setActiveMobileTab('emergencies')}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '5px',
                  padding: '7px 8px',
                  borderRadius: '8px',
                  border: activeMobileTab === 'emergencies' ? '1px solid rgba(239, 68, 68, 0.5)' : '1px solid rgba(255, 255, 255, 0.08)',
                  background: activeMobileTab === 'emergencies' ? 'rgba(239, 68, 68, 0.2)' : 'rgba(255, 255, 255, 0.03)',
                  color: activeMobileTab === 'emergencies' ? '#f87171' : '#94a3b8',
                  fontWeight: '700',
                  fontSize: '11px',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  boxSizing: 'border-box',
                  whiteSpace: 'nowrap'
                }}
              >
                <ShieldAlert size={13} color={activeMobileTab === 'emergencies' ? '#ef4444' : '#94a3b8'} style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>Emergencies</span>
                <span style={{
                  background: activeMobileTab === 'emergencies' ? '#ef4444' : 'rgba(255, 255, 255, 0.15)',
                  color: '#fff',
                  padding: '1px 5px',
                  borderRadius: '10px',
                  fontSize: '10px',
                  fontWeight: '800',
                  flexShrink: 0
                }}>
                  {filteredIncidents.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveMobileTab('responders')}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '5px',
                  padding: '7px 8px',
                  borderRadius: '8px',
                  border: activeMobileTab === 'responders' ? '1px solid rgba(56, 189, 248, 0.5)' : '1px solid rgba(255, 255, 255, 0.08)',
                  background: activeMobileTab === 'responders' ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255, 255, 255, 0.03)',
                  color: activeMobileTab === 'responders' ? '#38bdf8' : '#94a3b8',
                  fontWeight: '700',
                  fontSize: '11px',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  boxSizing: 'border-box',
                  whiteSpace: 'nowrap'
                }}
              >
                <AlertCircle size={13} color={activeMobileTab === 'responders' ? '#38bdf8' : '#94a3b8'} style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>Responders</span>
                <span style={{
                  background: activeMobileTab === 'responders' ? '#38bdf8' : 'rgba(255, 255, 255, 0.15)',
                  color: activeMobileTab === 'responders' ? '#0f172a' : '#fff',
                  padding: '1px 5px',
                  borderRadius: '10px',
                  fontSize: '10px',
                  fontWeight: '800',
                  flexShrink: 0
                }}>
                  {filteredResponders.length}
                </span>
              </button>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
            {/* Incidents Section */}
            {(!isMobile || activeMobileTab === 'emergencies') && (
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                minHeight: 0,
                overflow: 'hidden',
                borderBottom: !isMobile ? '1px solid rgba(255,255,255,0.05)' : 'none'
              }}>
                <div style={{ padding: isMobile ? '8px 12px' : '16px 20px', background: 'rgba(0,0,0,0.2)', borderBottom: '1px solid rgba(255,255,255,0.05)', flexShrink: 0 }}>
                  {!isMobile && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                      <h3 style={{ color: '#fff', margin: 0, fontSize: '13px', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '6px', textTransform: 'uppercase', letterSpacing: '1px' }}>
                        <ShieldAlert size={16} color="#ef4444" />
                        Emergencies <span style={{ background: '#ef4444', color: 'white', padding: '2px 6px', borderRadius: '12px', fontSize: '10px' }}>{filteredIncidents.length}</span>
                      </h3>
                    </div>
                  )}
                  <select
                    value={agencyFilter}
                    onChange={e => setAgencyFilter(e.target.value)}
                    style={{
                      width: '100%',
                      background: 'rgba(15, 23, 42, 0.9)',
                      color: '#e2e8f0',
                      border: '1px solid rgba(255, 255, 255, 0.15)',
                      borderRadius: '8px',
                      padding: '7px 10px',
                      fontSize: '12px',
                      fontWeight: '700',
                      outline: 'none',
                      cursor: 'pointer'
                    }}
                  >
                    <option value="ALL">🏢 All Agencies ({incidents.length})</option>
                    <option value="MDRRMO">🚨 MDRRMO Command</option>
                    <option value="BFP">🔥 BFP Fire Protection</option>
                    <option value="RHU">⚕️ RHU Medical & Health</option>
                  </select>
                </div>
              
                <div className="glass-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: isMobile ? '8px 10px' : '16px', display: 'flex', flexDirection: 'column', gap: '8px', boxSizing: 'border-box' }}>
                  {filteredIncidents.length === 0 ? (
                    <div style={{ color: '#64748b', textAlign: 'center', padding: '30px 0', fontSize: '13px', fontWeight: '600' }}>
                      {agencyFilter === 'ALL' ? 'All clear. No active emergencies.' : `No active emergencies for ${agencyFilter}.`}
                    </div>
                  ) : (
                    filteredIncidents.map(inc => {
                      const badge = getAgencyBadge(inc.lead_agency);
                      return (
                        <div 
                          key={inc.id}
                          onClick={() => panToIncident(inc.location_lat, inc.location_lng)}
                          style={{
                            background: 'linear-gradient(145deg, rgba(255,255,255,0.06) 0%, rgba(255,255,255,0.01) 100%)',
                            borderRadius: '14px',
                            padding: isMobile ? '10px 12px' : '12px 14px',
                            cursor: 'pointer',
                            border: '1px solid rgba(255,255,255,0.08)',
                            borderLeft: `4px solid ${badge.border || '#ef4444'}`,
                            boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
                            transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                            flexShrink: 0,
                            boxSizing: 'border-box'
                          }}
                          onMouseOver={(e) => { e.currentTarget.style.background = 'linear-gradient(145deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.03) 100%)'; e.currentTarget.style.transform = 'translateY(-2px) scale(1.01)'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.2)'; e.currentTarget.style.boxShadow = '0 8px 24px rgba(239,68,68,0.15)'; }}
                          onMouseOut={(e) => { e.currentTarget.style.background = 'linear-gradient(145deg, rgba(255,255,255,0.06) 0%, rgba(255,255,255,0.01) 100%)'; e.currentTarget.style.transform = 'translateY(0) scale(1)'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; e.currentTarget.style.boxShadow = '0 4px 16px rgba(0,0,0,0.2)'; }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', alignItems: 'center', gap: '8px' }}>
                            <span style={{ color: '#ef4444', fontWeight: '800', fontSize: '13px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{inc.type}</span>
                            <span style={{ color: '#94a3b8', fontSize: '11px', fontFamily: 'monospace', background: 'rgba(0,0,0,0.4)', padding: '2px 6px', borderRadius: '4px', whiteSpace: 'nowrap', flexShrink: 0 }}>{inc.code}</span>
                          </div>
                          <div style={{ marginBottom: '6px' }}>
                            <span style={{ background: badge.bg, color: badge.text, border: `1px solid ${badge.border}`, fontSize: '10px', fontWeight: '800', padding: '1px 6px', borderRadius: '4px', display: 'inline-block', whiteSpace: 'nowrap' }}>
                              {badge.label}
                            </span>
                          </div>
                          <div style={{ color: '#cbd5e1', fontSize: '12px', marginBottom: '8px', fontWeight: '500', lineHeight: '1.4', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                            {inc.location_address || 'Coordinates Only'}
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '8px', borderTop: '1px solid rgba(255,255,255,0.05)', gap: '8px' }}>
                            <span style={{ color: '#38bdf8', fontSize: '11px', fontWeight: '800', textTransform: 'capitalize', whiteSpace: 'nowrap' }}>{inc.status}</span>
                            <span style={{ color: '#64748b', fontSize: '11px', fontWeight: '600', whiteSpace: 'nowrap', flexShrink: 0 }}>{new Date(inc.created_at).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
            
            {/* Responders Section */}
            {(!isMobile || activeMobileTab === 'responders') && (
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                flex: isMobile ? 1 : (filteredResponders.length > 2 ? 1 : '0 0 auto'),
                maxHeight: isMobile ? 'none' : '50%',
                minHeight: 0,
                overflow: 'hidden',
                background: 'rgba(0,0,0,0.3)',
                borderTop: !isMobile ? '1px solid rgba(255,255,255,0.1)' : 'none'
              }}>
                {!isMobile && (
                  <div style={{ padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,0.05)', flexShrink: 0 }}>
                    <h3 style={{ color: '#fff', margin: 0, fontSize: '13px', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '6px', textTransform: 'uppercase', letterSpacing: '1px' }}>
                      <AlertCircle size={16} color="#38bdf8" />
                      Responders <span style={{ background: '#38bdf8', color: '#0f172a', padding: '2px 6px', borderRadius: '12px', fontSize: '10px' }}>{filteredResponders.length}</span>
                    </h3>
                  </div>
                )}
                
                <div className="glass-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', padding: isMobile ? '8px 10px' : '12px 16px', boxSizing: 'border-box' }}>
                  {filteredResponders.length === 0 ? (
                    <div style={{ color: '#64748b', fontSize: '13px', textAlign: 'center', padding: '30px 0', fontWeight: '600' }}>No responders currently active</div>
                  ) : (
                    filteredResponders.map(resp => {
                      const isFire = resp.agency_type === 'BFP' || resp.agency_type === 'Fire';
                      const isMedical = resp.agency_type === 'RHU' || resp.agency_type === 'Medical';
                      const agencyColor = isFire ? '#f97316' : isMedical ? '#10b981' : '#38bdf8';
                      const hasGps = Boolean(resp.current_lat && resp.current_lng);
                      
                      return (
                        <div 
                          key={resp.id}
                          onClick={() => {
                            if (hasGps) panToIncident(resp.current_lat, resp.current_lng);
                          }}
                          style={{
                            background: 'linear-gradient(145deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.01) 100%)',
                            borderRadius: '12px',
                            padding: isMobile ? '10px 12px' : '12px 14px',
                            cursor: hasGps ? 'pointer' : 'default',
                            border: '1px solid rgba(255,255,255,0.08)',
                            borderLeft: `4px solid ${agencyColor}`,
                            boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
                            transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                            flexShrink: 0,
                            boxSizing: 'border-box'
                          }}
                          onMouseOver={(e) => { e.currentTarget.style.background = 'linear-gradient(145deg, rgba(255,255,255,0.1) 0%, rgba(255,255,255,0.03) 100%)'; e.currentTarget.style.transform = 'translateY(-1px) scale(1.01)'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.2)'; }}
                          onMouseOut={(e) => { e.currentTarget.style.background = 'linear-gradient(145deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.01) 100%)'; e.currentTarget.style.transform = 'translateY(0) scale(1)'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ color: '#fff', fontSize: '13px', fontWeight: '800', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{resp.full_name}</div>
                              <div style={{ color: '#94a3b8', fontSize: '11px', marginTop: '2px', fontWeight: '500', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <span>{resp.phone || 'No phone'}</span>
                                {hasGps ? (
                                  <span style={{ color: '#10b981', fontSize: '10px', fontWeight: '700' }}>• 📍 Live GPS</span>
                                ) : (
                                  <span style={{ color: '#eab308', fontSize: '10px', fontWeight: '700' }}>• 🏢 Station Standby</span>
                                )}
                              </div>
                            </div>
                            <div style={{ color: agencyColor, fontSize: '10px', fontWeight: '800', background: `${agencyColor}20`, border: `1px solid ${agencyColor}40`, padding: '2px 8px', borderRadius: '4px', whiteSpace: 'nowrap', flexShrink: 0 }}>
                              {resp.agency_type || 'Responder'}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

      </div>
    </div>
  );
};

export default React.memo(CommandMap);
