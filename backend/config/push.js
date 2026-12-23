const webpush = require('web-push');

const PUBLIC_VAPID_KEY = process.env.VAPID_PUBLIC_KEY || null;
const PRIVATE_VAPID_KEY = process.env.VAPID_PRIVATE_KEY || null;
const VAPID_EMAIL = process.env.VAPID_EMAIL || 'mailto:admin@jamindan.gov.ph';

let isPushConfigured = false;

if (PUBLIC_VAPID_KEY && PRIVATE_VAPID_KEY) {
  try {
    webpush.setVapidDetails(VAPID_EMAIL, PUBLIC_VAPID_KEY, PRIVATE_VAPID_KEY);
    isPushConfigured = true;
  } catch (err) {
    console.error('Failed to initialize webpush:', err.message);
  }
} else {
  console.warn('[PUSH WARNING] VAPID_PUBLIC_KEY and/or VAPID_PRIVATE_KEY env vars are not set; Web Push notifications are disabled.');
}

const pushClient = {
  ...webpush,
  sendNotification: (...args) => {
    if (!isPushConfigured) {
      return Promise.resolve(null);
    }
    return webpush.sendNotification(...args);
  }
};

module.exports = { webpush: pushClient, PUBLIC_VAPID_KEY, isPushConfigured };
