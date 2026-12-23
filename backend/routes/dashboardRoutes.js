const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { authRequired, requireRole } = require('../middleware/auth');

router.use(authRequired);

const toMysqlUtc = (date) => date.toISOString().slice(0, 19).replace('T', ' ');

// Get Admin/Responder Dashboard Stats (parallelized & aggregated: 16 sequential -> 5 parallel SQL queries)
router.get('/stats', requireRole(['Admin', 'Responder']), async (req, res) => {
  try {
    // Exact Philippine Standard Time (+08:00) day boundaries converted to UTC timestamps
    const todayPst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
    const startOfTodayUtc = new Date(`${todayPst}T00:00:00+08:00`);
    const endOfTodayUtc = new Date(startOfTodayUtc.getTime() + 24 * 60 * 60 * 1000);

    // 7-day rolling window start (UTC midnight 6 days ago, matching prior ISO date buckets)
    const now = new Date();
    const dayDates = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      dayDates.push({
        date: d.toISOString().split('T')[0],
        day: d.toLocaleDateString('en-US', { weekday: 'short' })
      });
    }
    const trendStartStr = `${dayDates[0].date} 00:00:00`;

    // Recent incident reports (limit 5)
    let recentIncidentsQuery = `
      SELECT i.*, u.full_name as reporter_name, u.barangay as reporter_barangay
      FROM incidents i
      JOIN users u ON i.reporter_id = u.id
    `;
    const recentIncidentsParams = [];

    if (req.user.role === 'Responder') {
      if (req.user.agency_type) {
        const targetAgencies = [req.user.agency_type];
        if (req.user.agency_type === 'Fire') targetAgencies.push('BFP');
        if (req.user.agency_type === 'BFP') targetAgencies.push('Fire');
        if (req.user.agency_type === 'Medical') targetAgencies.push('RHU');
        if (req.user.agency_type === 'RHU') targetAgencies.push('Medical');

        recentIncidentsQuery += ` WHERE (
          i.responder_id = ?
          OR (i.lead_agency IN (?, ?) AND (i.responder_id IS NULL OR i.status NOT IN ('Resolved', 'False Alarm')))
          OR i.id IN (SELECT reference_id FROM notifications WHERE user_id = ? AND reference_type = 'incident')
        ) `;
        recentIncidentsParams.push(req.user.id, targetAgencies[0], targetAgencies[1] || targetAgencies[0], req.user.id);
      } else {
        recentIncidentsQuery += ` WHERE (
          i.responder_id = ?
          OR i.id IN (SELECT reference_id FROM notifications WHERE user_id = ? AND reference_type = 'incident')
        ) `;
        recentIncidentsParams.push(req.user.id, req.user.id);
      }
    }

    recentIncidentsQuery += ` ORDER BY CASE WHEN i.status IN ('Resolved', 'False Alarm') THEN 2 ELSE 1 END ASC, i.created_at DESC LIMIT 5`;

    const [
      [userStatsRows],
      [incidentStatsRows],
      [trendRows],
      [recentIncidents],
      recentCallLogs
    ] = await Promise.all([
      db.query(`
        SELECT
          COUNT(*) as totalUsers,
          SUM(CASE WHEN role = 'Responder' AND is_active = 1 AND is_on_duty = 1 THEN 1 ELSE 0 END) as respondersOnDuty
        FROM users
      `),
      db.query(`
        SELECT
          COUNT(*) as totalReports,
          SUM(CASE WHEN status NOT IN ('Pending', 'Resolved', 'False Alarm') THEN 1 ELSE 0 END) as activeIncidents,
          SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) as pendingReports,
          SUM(CASE WHEN status = 'Resolved' THEN 1 ELSE 0 END) as totalResolved,
          SUM(CASE WHEN status = 'Resolved' AND COALESCE(updated_at, created_at) >= ? AND COALESCE(updated_at, created_at) < ? THEN 1 ELSE 0 END) as resolvedToday
        FROM incidents
      `, [toMysqlUtc(startOfTodayUtc), toMysqlUtc(endOfTodayUtc)]),
      db.query(`
        SELECT DATE_FORMAT(created_at, '%Y-%m-%d') as day_key, COUNT(*) as count
        FROM incidents
        WHERE created_at >= ?
        GROUP BY day_key
      `, [trendStartStr]),
      db.query(recentIncidentsQuery, recentIncidentsParams),
      db.query(`
        SELECT c.*, u.full_name as caller_name 
        FROM call_logs c
        JOIN users u ON c.caller_id = u.id
        ORDER BY c.called_at DESC
        LIMIT 10
      `).then(([rows]) => rows).catch(() => [])
    ]);

    const userStats = userStatsRows[0] || {};
    const incStats = incidentStatsRows[0] || {};
    const trendMap = new Map(trendRows.map(r => [String(r.day_key), Number(r.count || 0)]));
    const weeklyTrends = dayDates.map(d => ({
      date: d.date,
      day: d.day,
      count: trendMap.get(d.date) || 0
    }));

    const resolvedToday = Number(incStats.resolvedToday || 0);
    return res.json({
      metrics: {
        totalUsers: Number(userStats.totalUsers || 0),
        totalReports: Number(incStats.totalReports || 0),
        activeIncidents: Number(incStats.activeIncidents || 0),
        respondersOnDuty: Number(userStats.respondersOnDuty || 0),
        pendingReports: Number(incStats.pendingReports || 0),
        resolvedReports: resolvedToday,
        resolvedToday,
        totalResolved: Number(incStats.totalResolved || 0)
      },
      weeklyTrends,
      recentIncidents,
      recentCallLogs
    });
  } catch (error) {
    console.error('Fetch dashboard stats error:', error);
    return res.status(500).json({ message: 'Server error while fetching dashboard stats' });
  }
});

// Get Resident Dashboard Stats (5 sequential -> 3 parallel SQL queries)
router.get('/resident', requireRole(['Resident']), async (req, res) => {
  try {
    const reporterId = req.user.id;

    const [
      [metricRows],
      [recentReports],
      [latestAdvisories]
    ] = await Promise.all([
      db.query(`
        SELECT
          COUNT(*) as totalReported,
          SUM(CASE WHEN status NOT IN ('Resolved', 'False Alarm') THEN 1 ELSE 0 END) as activeReported,
          SUM(CASE WHEN status = 'Resolved' THEN 1 ELSE 0 END) as resolvedReported
        FROM incidents
        WHERE reporter_id = ?
      `, [reporterId]),
      db.query(`
        SELECT id, code, type, status, location_address, created_at, updated_at
        FROM incidents
        WHERE reporter_id = ?
        ORDER BY created_at DESC
        LIMIT 5
      `, [reporterId]),
      db.query(`
        SELECT n.*, u.full_name as author_name
        FROM news n
        JOIN users u ON n.author_id = u.id
        WHERE n.category IN ('Announcements', 'Advisories')
        ORDER BY n.created_at DESC
        LIMIT 3
      `)
    ]);

    const m = metricRows[0] || {};
    return res.json({
      metrics: {
        totalReported: Number(m.totalReported || 0),
        activeReported: Number(m.activeReported || 0),
        resolvedReported: Number(m.resolvedReported || 0)
      },
      recentReports,
      latestAdvisories
    });

  } catch (error) {
    console.error('Fetch resident dashboard stats error:', error);
    return res.status(500).json({ message: 'Server error while fetching resident stats' });
  }
});

// Get System Audit Logs (Admin only)
router.get('/logs', requireRole(['Admin']), async (req, res) => {
  try {
    const [logs] = await db.query(`
      SELECT id, action, username, ip, created_at FROM audit_logs
      ORDER BY created_at DESC
      LIMIT 100
    `);
    return res.json(logs);
  } catch (error) {
    console.error('Fetch audit logs error:', error);
    return res.status(500).json({ message: 'Server error while fetching audit logs' });
  }
});

module.exports = router;
