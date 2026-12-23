import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import axios from 'axios';
import 'leaflet-routing-machine';
import 'leaflet-routing-machine/dist/leaflet-routing-machine.css';
import 'leaflet.fullscreen';
import '../../node_modules/leaflet.fullscreen/dist/Control.FullScreen.css';
import { Maximize, Minimize, Navigation, LocateFixed, Clock, ChevronDown, ChevronUp, AlertTriangle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const MapDisplay = ({ lat, lng, responderLat, responderLng, onMapClick, onResponderMove, drawRoute = true, responderLabel }) => {
  const { user } = useAuth();
  const resolvedResponderLabel = responderLabel || (user?.role === 'Responder' ? 'YOU' : 'UNIT');
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const responderMarkerRef = useRef(null);
  const responderLabelRef = useRef(null);
  const lastWaypointsRef = useRef(null);
  const routeLayerRef = useRef(null);
  const hasFittedRouteRef = useRef(false);
  const [instruction, setInstruction] = useState('');
  const [distance, setDistance] = useState('');
  const [eta, setEta] = useState('');
  const [allSteps, setAllSteps] = useState([]);
  const [showSteps, setShowSteps] = useState(false);

  // Unmount-only map cleanup
  useEffect(() => {
    return () => {
      const glass = mapContainerRef.current?.closest('.glass-card');
      if (glass) glass.classList.remove('has-fullscreen-map');
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        markerRef.current = null;
        responderMarkerRef.current = null;
        responderLabelRef.current = null;
        lastWaypointsRef.current = null;
        routeLayerRef.current = null;
        hasFittedRouteRef.current = false;
      }
    };
  }, []);

  // 1. Initialize Map once coordinates arrive
  useEffect(() => {
    if (!lat || !lng) return;

    if (!mapRef.current && mapContainerRef.current) {
      const residentIcon = L.divIcon({
        html: `
          <div style="
            background-color: #e74c3c; 
            width: 32px; 
            height: 32px; 
            border: 3px solid #ffffff; 
            border-radius: 50%; 
            box-shadow: 0 4px 10px rgba(0,0,0,0.5);
            display: flex;
            align-items: center;
            justify-content: center;
            color: white;
            font-weight: 900;
            font-size: 11px;
            font-family: sans-serif;
          ">SOS</div>
        `,
        className: 'custom-map-display-marker',
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });

      mapRef.current = L.map(mapContainerRef.current, {
        zoomControl: false,
        dragging: true,
        scrollWheelZoom: true,
        touchZoom: true,
        doubleClickZoom: true,
        attributionControl: false,
        fullscreenControl: true,
        fullscreenControlOptions: { position: 'topright', forcePseudoFullscreen: true }
      }).setView([lat, lng], 15);
      L.control.zoom({ position: 'bottomright' }).addTo(mapRef.current);

      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors'
      }).addTo(mapRef.current);

      const toggleAncestorGlass = (active) => {
        const glass = mapContainerRef.current?.closest('.glass-card');
        if (glass) glass.classList.toggle('has-fullscreen-map', active);
        setTimeout(() => {
          if (mapRef.current) mapRef.current.invalidateSize();
        }, 150);
      };
      mapRef.current.on('enterFullscreen', () => toggleAncestorGlass(true));
      mapRef.current.on('exitFullscreen', () => toggleAncestorGlass(false));

      if (onMapClick) {
        mapRef.current.on('click', (e) => {
          onMapClick(e.latlng.lat, e.latlng.lng);
        });
      }

      markerRef.current = L.marker([lat, lng], { icon: residentIcon }).addTo(mapRef.current);
    }
  }, [lat, lng]);

  // 2. Handle Marker Updates and Route Drawing when coordinates change
  useEffect(() => {
    if (!mapRef.current || !lat || !lng) return;

    if (markerRef.current) {
      markerRef.current.setLatLng([lat, lng]);
    }

    const responderIcon = L.divIcon({
      html: `
        <div style="
          background-color: #3498db; 
          width: 36px; 
          height: 36px; 
          border: 3px solid #ffffff; 
          border-radius: 50%; 
          box-shadow: 0 0 15px rgba(52, 152, 219, 0.9);
          display: flex;
          align-items: center;
          justify-content: center;
          color: white;
          font-weight: 900;
          font-size: 10px;
          font-family: sans-serif;
        ">${resolvedResponderLabel}</div>
      `,
      className: 'custom-map-responder-marker',
      iconSize: [36, 36],
      iconAnchor: [18, 18]
    });

    if (responderLat != null && responderLng != null && Number.isFinite(Number(responderLat)) && Number.isFinite(Number(responderLng))) {
      const rLat = Number(responderLat);
      const rLng = Number(responderLng);
      const tLat = Number(lat);
      const tLng = Number(lng);

      if (!responderMarkerRef.current) {
        responderMarkerRef.current = L.marker([rLat, rLng], {
          icon: responderIcon,
          draggable: Boolean(onResponderMove)
        }).addTo(mapRef.current);
        responderLabelRef.current = resolvedResponderLabel;
        if (onResponderMove) {
          responderMarkerRef.current.on('dragend', () => {
            const pos = responderMarkerRef.current.getLatLng();
            onResponderMove(pos.lat, pos.lng);
          });
        }
      } else {
        responderMarkerRef.current.setLatLng([rLat, rLng]);
        if (responderLabelRef.current !== resolvedResponderLabel) {
          responderMarkerRef.current.setIcon(responderIcon);
          responderLabelRef.current = resolvedResponderLabel;
        }
      }

      if (drawRoute) {
        try {
          const nextWaypoints = [
            L.latLng(rLat, rLng),
            L.latLng(tLat, tLng)
          ];
          const wpKey = `${rLat.toFixed(6)},${rLng.toFixed(6)}->${tLat.toFixed(6)},${tLng.toFixed(6)}`;

          if (routeLayerRef.current) {
            // Update waypoints in place ONLY when coordinates actually moved so OSRM & viewport stay smooth
            if (lastWaypointsRef.current !== wpKey) {
              routeLayerRef.current.setWaypoints(nextWaypoints);
              lastWaypointsRef.current = wpKey;
            }
          } else {
            lastWaypointsRef.current = wpKey;
            routeLayerRef.current = L.Routing.control({
              position: 'bottomleft',
              waypoints: nextWaypoints,
              router: L.Routing.osrmv1({
                serviceUrl: 'https://routing.openstreetmap.de/routed-car/route/v1'
              }),
              lineOptions: {
                styles: [{ color: '#3498db', weight: 6, opacity: 0.9 }, { color: '#2980b9', weight: 2, opacity: 1 }]
              },
              show: false, // Hide the huge native itinerary text panel
              addWaypoints: false,
              routeWhileDragging: false,
              fitSelectedRoutes: false,
              createMarker: () => null // Prevent duplicate default markers
            }).addTo(mapRef.current);

            // Emergency Routing Distance & ETA
            routeLayerRef.current.on('routesfound', function(e) {
              if (!mapRef.current || !e?.routes?.[0]?.summary) return;
              const summary = e.routes[0].summary;

              const distKm = (summary.totalDistance / 1000).toFixed(1);
              const timeMin = Math.round(summary.totalTime / 60);

              setDistance(`${distKm} km`);
              setEta(`${timeMin} min`);
            });

            if (!hasFittedRouteRef.current) {
              hasFittedRouteRef.current = true;
              const bounds = L.latLngBounds([[rLat, rLng], [tLat, tLng]]);
              mapRef.current.fitBounds(bounds, { padding: [40, 40] });
            }
          }
        } catch (err) {
          console.error("Leaflet Routing Machine Failed:", err);
        }
      } else {
        if (routeLayerRef.current) {
          mapRef.current.removeControl(routeLayerRef.current);
          routeLayerRef.current = null;
        }
        if (!hasFittedRouteRef.current) {
          hasFittedRouteRef.current = true;
          const bounds = L.latLngBounds([[rLat, rLng], [tLat, tLng]]);
          mapRef.current.fitBounds(bounds, { padding: [40, 40] });
        }
      }
    } else {
      if (routeLayerRef.current) {
        mapRef.current.removeControl(routeLayerRef.current);
        routeLayerRef.current = null;
      }
      lastWaypointsRef.current = null;
      hasFittedRouteRef.current = false;
      mapRef.current.setView([lat, lng], 15);
      if (responderMarkerRef.current) {
        mapRef.current.removeLayer(responderMarkerRef.current);
        responderMarkerRef.current = null;
      }
    }
  }, [lat, lng, responderLat, responderLng, drawRoute, resolvedResponderLabel]);

  const handleRecenter = () => {
    if (!mapRef.current) return;
    try {
      if (responderLat && responderLng && drawRoute) {
        const bounds = L.latLngBounds([
          [responderLat, responderLng],
          [lat, lng]
        ]);
        mapRef.current.fitBounds(bounds, { padding: [40, 40] });
      } else if (lat && lng) {
        mapRef.current.setView([lat, lng], 15);
      }
    } catch (err) {
      console.error("Recenter failed:", err);
      if (lat && lng) mapRef.current.setView([lat, lng], 15);
    }
  };

  if (!lat || !lng) {
    return <div className="notif-empty" style={{ backgroundColor: 'var(--card-alt)', borderRadius: '10px' }}>No GPS Coordinates available for this report.</div>;
  }

  const mapStyle = {
    position: 'relative',
    height: '400px',
    width: '100%',
    borderRadius: '10px',
    border: '1px solid var(--border-color)',
    overflow: 'hidden'
  };

  return (
    <div style={mapStyle}>
      <div ref={mapContainerRef} style={{ width: '100%', height: '100%' }} />

      {/* Top-Right Buttons */}
      <div style={{ position: 'absolute', top: '50px', right: '12px', display: 'flex', flexDirection: 'column', gap: '8px', zIndex: 1000 }}>
        <button 
          onClick={handleRecenter}
          style={{
            backgroundColor: '#ffffff', color: '#333333',
            border: 'none', borderRadius: '6px', width: '36px', height: '36px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: '0 2px 6px rgba(0,0,0,0.2)', cursor: 'pointer'
          }}
        >
          <LocateFixed size={20} />
        </button>
      </div>
    </div>
  );
};

export default MapDisplay;

