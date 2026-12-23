import axios from 'axios';

const OFFLINE_SOS_KEY = 'jamindan_active_offline_sos';
const LEGACY_OFFLINE_INCIDENT_KEY = 'offline_incident_payload';
const OFFLINE_DB_NAME = 'OfflineSyncDB';
const OFFLINE_STORE_NAME = 'incidents';
const OFFLINE_DRAFT_ID = 'draft_1';

// Module-level in-flight mutexes to prevent concurrent duplicate submissions
let inFlightSyncPromise = null;
let inFlightDraftSyncPromise = null;

const getStoredAuthToken = () => {
  try {
    return sessionStorage.getItem('token') || localStorage.getItem('token') || null;
  } catch (e) {
    return null;
  }
};

/**
 * Save or overwrite the single active offline SOS ticket.
 * Guarantees that spam-tapping while offline NEVER creates multiple tickets.
 */
export const saveOfflineSos = ({ lat, lng, note, timestamp = new Date().toISOString() }) => {
  try {
    const existing = getOfflineSos();
    const count = existing ? (existing.tapCount || 1) + 1 : 1;

    const payload = {
      id: 'current_pending_sos',
      type: 'SOS Panic',
      description: '[SOS PANIC ALARM] Instantly triggered by resident via 3-second press while in dead signal zone. Auto-transmitted on reconnection.',
      location_lat: lat !== undefined ? lat : (existing?.location_lat ?? null),
      location_lng: lng !== undefined ? lng : (existing?.location_lng ?? null),
      note: note || existing?.note || null,
      timestamp,
      tapCount: count,
      queuedAt: existing?.queuedAt || timestamp
    };

    localStorage.setItem(OFFLINE_SOS_KEY, JSON.stringify(payload));
    return payload;
  } catch (err) {
    console.error('Failed to save offline SOS to storage:', err);
    return null;
  }
};

/**
 * Retrieve the active queued offline SOS ticket, if any.
 */
export const getOfflineSos = () => {
  try {
    const raw = localStorage.getItem(OFFLINE_SOS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.error('Failed to read offline SOS from storage:', err);
    return null;
  }
};

/**
 * Clear the offline SOS ticket once verified and sent.
 */
export const clearOfflineSos = () => {
  try {
    localStorage.removeItem(OFFLINE_SOS_KEY);
  } catch (err) {
    console.error('Failed to clear offline SOS:', err);
  }
};

/**
 * Automatically sync queued offline SOS to the backend with an in-flight mutex.
 * Never discards queued SOS on 401/403/429 or transient network errors; only clears on permanent 400/422 validation errors.
 */
export const syncOfflineQueue = async () => {
  if (!navigator.onLine) {
    return { synced: false, reason: 'offline' };
  }

  const queuedSos = getOfflineSos();
  if (!queuedSos) {
    return { synced: false, reason: 'empty' };
  }

  if (!getStoredAuthToken()) {
    return { synced: false, reason: 'unauthenticated' };
  }

  if (inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  inFlightSyncPromise = (async () => {
    try {
      // Re-read inside lock in case another sync just completed
      const currentSos = getOfflineSos();
      if (!currentSos) {
        return { synced: false, reason: 'empty' };
      }

      const res = await axios.post('/api/incidents', {
        type: currentSos.type || 'SOS Panic',
        description: `${currentSos.description} (Queued offline on device with ${currentSos.tapCount || 1} tap confirmation)`,
        location_lat: currentSos.location_lat,
        location_lng: currentSos.location_lng
      });

      clearOfflineSos();

      return {
        synced: true,
        incidentId: res.data?.incidentId,
        code: res.data?.code,
        tapCount: currentSos.tapCount || 1
      };
    } catch (err) {
      console.error('Auto-sync offline SOS error:', err);
      const status = err.response?.status;
      // Preserve SOS on 401/403/429/5xx/network errors; only discard on permanent payload validation errors (400/422)
      if (status === 400 || status === 422) {
        clearOfflineSos();
      }
      return { synced: false, reason: err.message, status };
    } finally {
      inFlightSyncPromise = null;
    }
  })();

  return inFlightSyncPromise;
};

// --- IndexedDB Offline Incident Draft Queue (shared between App.jsx and ReportIncident.jsx) ---

export const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.readAsDataURL(file);
  reader.onload = () => resolve(reader.result);
  reader.onerror = (error) => reject(error);
});

const dataURItoBlob = (dataURI) => {
  const parts = dataURI.split(',');
  const byteString = atob(parts[1]);
  const mimeString = parts[0].split(':')[1].split(';')[0];
  const ab = new ArrayBuffer(byteString.length);
  const ia = new Uint8Array(ab);
  for (let i = 0; i < byteString.length; i++) {
    ia[i] = byteString.charCodeAt(i);
  }
  return new Blob([ab], { type: mimeString });
};

const openOfflineDb = () => new Promise((resolve, reject) => {
  if (typeof indexedDB === 'undefined') {
    reject(new Error('IndexedDB unavailable'));
    return;
  }
  const request = indexedDB.open(OFFLINE_DB_NAME, 1);
  request.onupgradeneeded = (e) => {
    const db = e.target.result;
    if (!db.objectStoreNames.contains(OFFLINE_STORE_NAME)) {
      db.createObjectStore(OFFLINE_STORE_NAME, { keyPath: 'id' });
    }
  };
  request.onsuccess = (e) => resolve(e.target.result);
  request.onerror = (e) => reject(e);
});

export const saveOfflineIncidentDraft = async (payloadObj) => {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, 'readwrite');
    tx.objectStore(OFFLINE_STORE_NAME).put({ id: OFFLINE_DRAFT_ID, ...payloadObj });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = (e) => {
      db.close();
      reject(e);
    };
  });
};

export const getOfflineIncidentDraft = async () => {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, 'readonly');
    const getReq = tx.objectStore(OFFLINE_STORE_NAME).get(OFFLINE_DRAFT_ID);
    getReq.onsuccess = () => {
      db.close();
      resolve(getReq.result || null);
    };
    getReq.onerror = (e) => {
      db.close();
      reject(e);
    };
  });
};

export const clearOfflineIncidentDraft = async () => {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, 'readwrite');
    tx.objectStore(OFFLINE_STORE_NAME).delete(OFFLINE_DRAFT_ID);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = (e) => {
      db.close();
      reject(e);
    };
  });
};

/**
 * Replay queued offline incident form drafts (legacy localStorage or IndexedDB OfflineSyncDB)
 * with a single in-flight mutex so App.jsx and ReportIncident.jsx never double-submit.
 */
export const syncOfflineIncidentDraft = async () => {
  if (!navigator.onLine) {
    return { synced: false, reason: 'offline' };
  }
  if (!getStoredAuthToken()) {
    return { synced: false, reason: 'unauthenticated' };
  }
  if (inFlightDraftSyncPromise) {
    return inFlightDraftSyncPromise;
  }

  inFlightDraftSyncPromise = (async () => {
    try {
      // 1. Legacy localStorage payload
      let savedPayload = null;
      try {
        savedPayload = localStorage.getItem(LEGACY_OFFLINE_INCIDENT_KEY);
      } catch (e) {}

      if (savedPayload) {
        try {
          const payload = JSON.parse(savedPayload);
          const res = await axios.post('/api/incidents', payload);
          localStorage.removeItem(LEGACY_OFFLINE_INCIDENT_KEY);
          return {
            synced: true,
            source: 'legacy',
            incidentId: res.data?.incidentId,
            code: res.data?.code
          };
        } catch (err) {
          const status = err.response?.status;
          if (status === 400 || status === 422) {
            try { localStorage.removeItem(LEGACY_OFFLINE_INCIDENT_KEY); } catch (e) {}
          }
          console.error('Failed to sync legacy offline report:', err);
          return { synced: false, reason: err.message, status };
        }
      }

      // 2. IndexedDB OfflineSyncDB draft
      let savedData = null;
      try {
        savedData = await getOfflineIncidentDraft();
      } catch (idbErr) {
        return { synced: false, reason: 'idb_unavailable' };
      }

      if (!savedData) {
        return { synced: false, reason: 'empty' };
      }

      try {
        const formData = new FormData();
        formData.append('type', savedData.type);
        formData.append('description', savedData.description);
        formData.append('location_lat', savedData.location_lat);
        formData.append('location_lng', savedData.location_lng);
        formData.append('location_address', savedData.location_address || '');
        if (savedData.details) formData.append('details', savedData.details);

        if (savedData.photoBase64) {
          const blob = dataURItoBlob(savedData.photoBase64);
          formData.append('photo', blob, 'offline_photo.jpg');
        } else if (savedData.photo) {
          const fileName = savedData.photo.name || 'offline_photo.jpg';
          formData.append('photo', savedData.photo, fileName);
        }

        const res = await axios.post('/api/incidents', formData, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
        await clearOfflineIncidentDraft();
        return {
          synced: true,
          source: 'indexeddb',
          hasPhoto: Boolean(savedData.photoBase64 || savedData.photo),
          incidentId: res.data?.incidentId,
          code: res.data?.code
        };
      } catch (err) {
        const status = err.response?.status;
        if (status === 400 || status === 422) {
          await clearOfflineIncidentDraft().catch(() => {});
        }
        console.error('Failed to sync IndexedDB offline report:', err);
        return { synced: false, reason: err.message, status };
      }
    } finally {
      inFlightDraftSyncPromise = null;
    }
  })();

  return inFlightDraftSyncPromise;
};
