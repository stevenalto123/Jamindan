import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.fullscreen';
import '../../node_modules/leaflet.fullscreen/dist/Control.FullScreen.css';
import { Geolocation } from '@capacitor/geolocation';
import { Capacitor } from '@capacitor/core';
import axios from 'axios';
import { Navigation, AlertTriangle } from 'lucide-react';

const MapPicker = ({ lat, lng, onChange }) => {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const onChangeRef = useRef(onChange);
  const userInteractedRef = useRef(false);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    let isMounted = true;
    const hasPrefilledCoords =
      lat !== null && lat !== undefined && lat !== '' &&
      lng !== null && lng !== undefined && lng !== '' &&
      Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
    const startLat = hasPrefilledCoords ? Number(lat) : 11.4287; // Jamindan, Capiz Center
    const startLng = hasPrefilledCoords ? Number(lng) : 122.4842;

    // Define custom theme icon to prevent Vite path breakage and match branding
    const customIcon = L.divIcon({
      html: `
        <div style="
          background-color: #0f4c2c; 
          width: 16px; 
          height: 16px; 
          border: 3px solid #ffffff; 
          border-radius: 50%; 
          box-shadow: 0 2px 5px rgba(0,0,0,0.4);
          transform: translate(-3px, -3px);
        "></div>
      `,
      className: 'custom-map-marker',
      iconSize: [16, 16],
      iconAnchor: [8, 8]
    });

    if (!mapRef.current && mapContainerRef.current) {
      mapRef.current = L.map(mapContainerRef.current, {
        scrollWheelZoom: true,
        touchZoom: true,
        attributionControl: false,
        fullscreenControl: true,
        fullscreenControlOptions: {
          position: 'topright',
          forcePseudoFullscreen: true
        }
      }).setView([startLat, startLng], 14);

      // Auto-detect real GPS location on mount ONLY when no pre-filled coordinates were supplied
      if (!hasPrefilledCoords) {
        if (Capacitor.isNativePlatform()) {
          Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 5000 }).then((coordinates) => {
            if (!isMounted || userInteractedRef.current) return;
            const gpsLat = coordinates.coords.latitude;
            const gpsLng = coordinates.coords.longitude;
            onChangeRef.current?.(gpsLat, gpsLng);
            if (mapRef.current && markerRef.current) {
              mapRef.current.setView([gpsLat, gpsLng], 16);
              markerRef.current.setLatLng([gpsLat, gpsLng]);
            }
          }).catch(err => console.warn("Auto GPS failed", err));
        } else if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition((pos) => {
            if (!isMounted || userInteractedRef.current) return;
            const gpsLat = pos.coords.latitude;
            const gpsLng = pos.coords.longitude;
            onChangeRef.current?.(gpsLat, gpsLng);
            if (mapRef.current && markerRef.current) {
              mapRef.current.setView([gpsLat, gpsLng], 16);
              markerRef.current.setLatLng([gpsLat, gpsLng]);
            }
          }, (err) => {
            console.warn("Browser Auto GPS failed", err);
          }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
        }
      }

      // Add OpenStreetMap tiles
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors'
      }).addTo(mapRef.current);

      // Add draggable marker
      markerRef.current = L.marker([startLat, startLng], {
        icon: customIcon,
        draggable: true
      }).addTo(mapRef.current);

      // Listen to drag events
      markerRef.current.on('dragend', () => {
        if (!markerRef.current) return;
        userInteractedRef.current = true;
        const position = markerRef.current.getLatLng();
        onChangeRef.current?.(position.lat, position.lng);
      });

      // Keep ancestor .glass-card from trapping position:fixed pseudo-fullscreen via backdrop-filter
      const toggleAncestorGlass = (active) => {
        const glass = mapContainerRef.current?.closest('.glass-card');
        if (glass) glass.classList.toggle('has-fullscreen-map', active);
        setTimeout(() => {
          if (mapRef.current) mapRef.current.invalidateSize();
        }, 150);
      };
      mapRef.current.on('enterFullscreen', () => toggleAncestorGlass(true));
      mapRef.current.on('exitFullscreen', () => toggleAncestorGlass(false));

      // Listen to map clicks
      mapRef.current.on('click', (e) => {
        if (!markerRef.current) return;
        userInteractedRef.current = true;
        const { lat: nextLat, lng: nextLng } = e.latlng;
        markerRef.current.setLatLng([nextLat, nextLng]);
        onChangeRef.current?.(nextLat, nextLng);
      });
    }

    return () => {
      isMounted = false;
      const glass = mapContainerRef.current?.closest('.glass-card');
      if (glass) glass.classList.remove('has-fullscreen-map');
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        markerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') {
      return;
    }
    const parsedLat = Number(lat);
    const parsedLng = Number(lng);
    if (!mapRef.current || !markerRef.current || !Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
      return;
    }
    const current = markerRef.current.getLatLng();
    if (Math.abs(current.lat - parsedLat) > 0.00001 || Math.abs(current.lng - parsedLng) > 0.00001) {
      mapRef.current.setView([parsedLat, parsedLng]);
      markerRef.current.setLatLng([parsedLat, parsedLng]);
    }
  }, [lat, lng]);

  const handleGPSDetect = async () => {
    try {
      if (Capacitor.isNativePlatform()) {
        // Request permissions natively on Android/iOS
        const perm = await Geolocation.checkPermissions();
        if (perm.location !== 'granted') {
          const req = await Geolocation.requestPermissions();
          if (req.location !== 'granted') {
            alert("⚠️ GPS permission was denied. Please drag the pin manually or enable it in Settings.");
            return;
          }
        }
        const coordinates = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 10000 });
        const gpsLat = coordinates.coords.latitude;
        const gpsLng = coordinates.coords.longitude;
        onChange(gpsLat, gpsLng);
        if (mapRef.current && markerRef.current) {
          mapRef.current.setView([gpsLat, gpsLng], 16);
          markerRef.current.setLatLng([gpsLat, gpsLng]);
        }
      } else {
        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              const gpsLat = pos.coords.latitude;
              const gpsLng = pos.coords.longitude;
              onChange(gpsLat, gpsLng);
              if (mapRef.current && markerRef.current) {
                mapRef.current.setView([gpsLat, gpsLng], 16);
                markerRef.current.setLatLng([gpsLat, gpsLng]);
              }
            },
            (error) => {
              console.error("GPS detection error", error);
              alert("Could not detect GPS location. Please click or drag the pin on the map manually.");
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
          );
        } else {
          alert("Geolocation is not supported by your browser.");
        }
      }
    } catch (err) {
      console.error("GPS Error:", err);
      alert("⚠️ Error accessing location services. Please check your device settings.");
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div 
        ref={mapContainerRef} 
        style={{ height: '300px', width: '100%', borderRadius: '10px', border: '1px solid var(--border-color)' }} 
      />
      <button 
        type="button" 
        className="btn btn-secondary btn-full" 
        onClick={handleGPSDetect}
        style={{ fontSize: '13px', padding: '8px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
      >
        <Navigation size={16} /> Detect Current GPS Location
      </button>
    </div>
  );
};

export default MapPicker;
