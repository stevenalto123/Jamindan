const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { authRequired, requireRole } = require('../middleware/auth');
const { webpush, PUBLIC_VAPID_KEY, isPushConfigured } = require('../config/push');

const isAllowedPushEndpoint = (endpoint) => {
  if (!endpoint || typeof endpoint !== 'string') return false;
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'fcm.googleapis.com' ||
      host === 'updates.push.services.mozilla.com' ||
      host === 'web.push.apple.com' ||
      host.endsWith('.push.apple.com') ||
      host.endsWith('.notify.windows.com')
    );
  } catch (e) {
    return false;
  }
};

// @route   GET /api/push/public-key
// @desc    Return active VAPID public key (if Web Push is configured)
// @access  Private
router.get('/public-key', authRequired, (req, res) => {
  return res.json({
    configured: Boolean(isPushConfigured && PUBLIC_VAPID_KEY),
    publicKey: isPushConfigured ? PUBLIC_VAPID_KEY : null
  });
});

// @route   POST /api/push/subscribe
// @desc    Save a user's web push subscription
// @access  Private
router.post('/subscribe', authRequired, async (req, res) => {
  const { subscription } = req.body;
  const userId = req.user.id;

  if (!subscription || typeof subscription !== 'object') {
    return res.status(400).json({ message: 'Subscription object required' });
  }

  if (!isAllowedPushEndpoint(subscription.endpoint)) {
    return res.status(400).json({ message: 'Invalid or unsupported push subscription endpoint.' });
  }

  try {
    const subscriptionString = JSON.stringify(subscription);
    
    // Prevent phantom notifications: Remove this device's token from any other accounts it was previously logged into
    await db.execute('UPDATE users SET push_subscription = NULL WHERE push_subscription = ?', [subscriptionString]);

    const [result] = await db.execute(
      'UPDATE users SET push_subscription = ? WHERE id = ?',
      [subscriptionString, userId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.status(200).json({ message: 'Push subscription saved successfully' });
  } catch (error) {
    console.error('Push subscribe error:', error);
    res.status(500).json({ message: 'Server error saving push subscription' });
  }
});

// @route   POST /api/push/unsubscribe
// @desc    Clear the authenticated user's stored web push subscription
// @access  Private
router.post('/unsubscribe', authRequired, async (req, res) => {
  try {
    await db.execute('UPDATE users SET push_subscription = NULL WHERE id = ?', [req.user.id]);
    return res.status(200).json({ message: 'Push subscription removed successfully' });
  } catch (error) {
    console.error('Push unsubscribe error:', error);
    return res.status(500).json({ message: 'Server error removing push subscription' });
  }
});

router.get('/test', authRequired, requireRole(['Admin']), async (req, res) => {
  try {
    if (!isPushConfigured) {
      return res.status(503).json({ message: 'Web Push is not configured on this server.' });
    }
    const [rows] = await db.query('SELECT push_subscription FROM users WHERE id = ?', [req.user.id]);
    if (!rows[0] || !rows[0].push_subscription) {
      return res.status(400).json({ message: 'No push subscription registered for this user.' });
    }
    await webpush.sendNotification(
      JSON.parse(rows[0].push_subscription),
      JSON.stringify({ title: 'Test', body: 'This is a test notification' })
    );
    res.json({ message: 'Sent' });
  } catch (e) {
    console.error('Push test error:', e);
    res.status(500).json({ message: 'Failed to send test push notification.' });
  }
});

module.exports = router;