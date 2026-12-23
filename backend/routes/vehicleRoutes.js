const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { authRequired, requireRole } = require('../middleware/auth');

// Get all vehicles
router.get('/', authRequired, requireRole(['Admin', 'Responder']), async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM vehicles ORDER BY created_at DESC');
    return res.json({ vehicles: rows });
  } catch (error) {
    console.error('Fetch vehicles error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
});

// Add a new vehicle (Admin only)
router.post('/', authRequired, requireRole(['Admin']), async (req, res) => {
  const { name, type, agency } = req.body;
  if (!name || !type || !agency) {
    return res.status(400).json({ message: 'Name, type, and agency are required.' });
  }
  
  try {
    await db.query(
      'INSERT INTO vehicles (name, type, agency) VALUES (?, ?, ?)',
      [name, type, agency]
    );
    await db.logAudit(`Added new vehicle: ${name} (${type}) for ${agency}`, req.user.username, req.ip);
    return res.status(201).json({ message: 'Vehicle added successfully' });
  } catch (error) {
    console.error('Add vehicle error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
});

// Update vehicle status (Admin only)
router.put('/:id/status', authRequired, requireRole(['Admin']), async (req, res) => {
  const { status } = req.body;
  const { id } = req.params;
  
  if (!['Available', 'Dispatched', 'Maintenance'].includes(status)) {
    return res.status(400).json({ message: 'Invalid status.' });
  }

  try {
    const [result] = await db.query('UPDATE vehicles SET status = ? WHERE id = ?', [status, id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Vehicle not found' });
    }
    await db.logAudit(`Updated vehicle ID ${id} status to ${status}`, req.user.username, req.ip);
    return res.json({ message: 'Status updated successfully' });
  } catch (error) {
    console.error('Update vehicle status error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
});

// Delete a vehicle (Admin only)
router.delete('/:id', authRequired, requireRole(['Admin']), async (req, res) => {
  const { id } = req.params;
  try {
    const outcome = await db.transaction(async (conn) => {
      const [vehRows] = await conn.query('SELECT id, name, status FROM vehicles WHERE id = ? FOR UPDATE', [id]);
      const vehicle = vehRows[0];
      if (!vehicle) {
        return { status: 404, message: 'Vehicle not found' };
      }

      if (vehicle.status === 'Dispatched') {
        return {
          status: 409,
          message: `Cannot delete "${vehicle.name}" while it is currently Dispatched. Resolve or reassign the active incident first.`
        };
      }

      const [activeLinks] = await conn.query(
        `SELECT i.id AS incident_id
         FROM incidents i
         LEFT JOIN incident_vehicles iv ON iv.incident_id = i.id AND iv.vehicle_id = ?
         WHERE (iv.vehicle_id IS NOT NULL OR i.vehicle_id = ?)
           AND i.status NOT IN ('Resolved', 'False Alarm')
         LIMIT 1`,
        [id, id]
      );
      if (activeLinks.length > 0) {
        return {
          status: 409,
          message: `Cannot delete "${vehicle.name}" because it is assigned to an active incident.`
        };
      }

      await conn.execute('UPDATE incidents SET vehicle_id = NULL WHERE vehicle_id = ?', [id]);
      await conn.execute('DELETE FROM incident_vehicles WHERE vehicle_id = ?', [id]);
      await conn.execute('DELETE FROM vehicles WHERE id = ?', [id]);
      return { status: 200, vehicle };
    });

    if (outcome.status !== 200) {
      return res.status(outcome.status).json({ message: outcome.message });
    }

    await db.logAudit(`Deleted vehicle ID ${id} (${outcome.vehicle.name})`, req.user.username, req.ip);
    return res.json({ message: 'Vehicle deleted successfully' });
  } catch (error) {
    console.error('Delete vehicle error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
