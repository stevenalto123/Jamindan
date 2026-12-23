const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { authRequired, requireRole, getJwtSecret, invalidateAuthCache } = require('../middleware/auth');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const rateLimit = require('express-rate-limit');
const { createImageUpload } = require('../config/cloudinary');

const escapeHtml = (str = '') => String(str)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const hashResetToken = (rawToken) =>
  crypto.createHash('sha256').update(String(rawToken)).digest('hex');

// Strict Authentication Rate Limiter (Max 15 requests per 15 minutes)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { message: 'SECURITY ALERT: Too many login/registration attempts. You have been temporarily blocked for 15 minutes to prevent brute-force attacks.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Generous Rate Limiter for Step 1 username/email availability check
const availabilityLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: { message: 'Too many availability checks. Please wait a moment and try again.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const upload = createImageUpload(10);

// Check Username & Email Availability before leaving Step 1
router.post('/check-availability', availabilityLimiter, async (req, res) => {
  try {
    const cleanUsername = (req.body.username || '').trim().toLowerCase();
    const cleanEmail = (req.body.email || '').trim().toLowerCase();

    if (!cleanUsername && !cleanEmail) {
      return res.json({ available: true });
    }

    const [existing] = await db.execute(
      'SELECT username, email FROM users WHERE username = ? OR email = ? LIMIT 1',
      [cleanUsername, cleanEmail]
    );

    if (existing.length > 0) {
      const match = existing[0];
      const field = match.username === cleanUsername ? 'username' : 'email';
      const message =
        field === 'username'
          ? 'That username is already taken. Please choose a different username.'
          : 'That email address is already registered. Try signing in or using a different email.';
      return res.status(409).json({ available: false, field, message });
    }

    return res.json({ available: true });
  } catch (err) {
    console.error('Availability check error:', err);
    return res.status(500).json({ message: 'Unable to verify username/email availability right now.' });
  }
});

// Resident Self-Registration Endpoint
router.post('/register', authLimiter, upload.fields([
  { name: 'id_photo', maxCount: 1 },
  { name: 'selfie_photo', maxCount: 1 }
]), async (req, res) => {
  try {
    const { username, email, password, full_name, phone, barangay, age, date_of_birth, id_type, purok_sitio, blood_type, allergies, medical_conditions, emergency_contact_name, emergency_contact_phone } = req.body;

    if (!username || !email || !password || !full_name || !phone || !barangay || !age || !id_type) {
      return res.status(400).json({ message: 'All fields including Email and ID Type are required' });
    }

    // Input Validation
    const usernameRegex = /^[a-zA-Z0-9_]{3,20}$/;
    if (!usernameRegex.test(username.trim())) {
      return res.status(400).json({ message: 'Username must be 3-20 characters long and contain only letters, numbers, or underscores' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      return res.status(400).json({ message: 'Please provide a valid email address' });
    }

    if (!/^(?=.*[A-Z])(?=.*\d).{8,}$/.test(password)) {
      return res.status(400).json({ message: 'Password must be at least 8 characters long and contain at least one uppercase letter and one number.' });
    }

    const parsedAge = Number(String(age).trim());
    if (!Number.isInteger(parsedAge) || parsedAge < 18 || parsedAge > 120) {
      return res.status(400).json({ message: 'Age must be a valid whole number between 18 and 120. Minors should ask a parent or guardian to report for them.' });
    }

    const id_photo_path = req.files && req.files['id_photo'] ? req.files['id_photo'][0].path : null;
    const selfie_photo_path = req.files && req.files['selfie_photo'] ? req.files['selfie_photo'][0].path : null;

    if (!id_photo_path || !selfie_photo_path) {
      return res.status(400).json({ message: 'Both ID and Selfie photos are required for verification.' });
    }

    let cleanPhone = phone ? phone.trim().replace(/[\s\-\(\)\+]/g, '') : '';
    if (cleanPhone.startsWith('639')) {
      cleanPhone = '09' + cleanPhone.slice(3);
    }

    const phoneRegex = /^09\d{9}$/;
    if (!phoneRegex.test(cleanPhone) || cleanPhone.length !== 11) {
      return res.status(400).json({ message: 'Phone number must be exactly 11 digits long and start with 09 (e.g., 09171234567)' });
    }

    // Check if username or email exists
    const [existing] = await db.execute('SELECT id FROM users WHERE username = ? OR email = ?', [username.trim().toLowerCase(), email.trim().toLowerCase()]);
    const existingUser = existing[0];
    if (existingUser) {
      return res.status(400).json({ message: 'Username or Email is already registered' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    await db.execute(`
      INSERT INTO users (
        username, email, password_hash, role, full_name, phone, barangay, age, date_of_birth, 
        id_type, id_photo_path, selfie_photo_path, is_verified,
        purok_sitio, blood_type, allergies, medical_conditions, emergency_contact_name, emergency_contact_phone
      )
      VALUES (?, ?, ?, 'Resident', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
    `, [
      username.trim().toLowerCase(), email.trim().toLowerCase(), password_hash, 
      full_name.trim(), cleanPhone, barangay.trim(), parsedAge, date_of_birth || null,
      id_type.trim(), id_photo_path, selfie_photo_path,
      purok_sitio || null, blood_type || null, allergies || null, medical_conditions || null,
      emergency_contact_name || null, emergency_contact_phone || null
    ]);

    await db.logAudit(`User account registered: ${username.trim().toLowerCase()}`, username.trim().toLowerCase(), req.ip);
    return res.status(201).json({ message: 'Registration successful! You can now log in.' });
  } catch (error) {
    console.error('Registration error:', error);
    return res.status(500).json({ message: 'Server error during registration' });
  }
});

// Login Route
router.post('/login', authLimiter, async (req, res) => {
  const { username, password } = req.body;

  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    return res.status(400).json({ message: 'Username and password are required' });
  }

  try {
    const [rows] = await db.execute('SELECT * FROM users WHERE username = ?', [username.trim().toLowerCase()]);
    const user = rows[0];
    if (!user || !user.password_hash) {
      return res.status(401).json({ message: 'Invalid username or password' });
    }

    // Verify password asynchronously (non-blocking event loop) BEFORE returning account status errors
    const passwordMatch = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatch) {
      await db.logAudit(`Failed login attempt`, username.trim().toLowerCase(), req.ip);
      return res.status(401).json({ message: 'Invalid username or password' });
    }

    if (!user.is_active) {
      await db.logAudit(`Login blocked (deactivated account)`, username.trim().toLowerCase(), req.ip);
      return res.status(403).json({ message: 'Account is deactivated. Please contact administrator.' });
    }

    if (user.role === 'Resident' && !user.is_verified) {
      await db.logAudit(`Login blocked (pending verification)`, username.trim().toLowerCase(), req.ip);
      return res.status(403).json({ message: 'Account pending verification. Please wait for an administrator to review your ID. You will receive an email (check your Spam folder) once approved.' });
    }

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      getJwtSecret(),
      { expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
    );

    await db.logAudit(`User authentication successful`, user.username, req.ip);
    return res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        agency_type: user.agency_type,
        full_name: user.full_name,
        age: user.age,
        date_of_birth: user.date_of_birth,
        phone: user.phone,
        barangay: user.barangay,
        purok_sitio: user.purok_sitio,
        blood_type: user.blood_type,
        allergies: user.allergies,
        medical_conditions: user.medical_conditions,
        emergency_contact_name: user.emergency_contact_name,
        emergency_contact_phone: user.emergency_contact_phone,
        avatar: user.avatar,
        is_on_duty: user.is_on_duty
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ message: 'Server error during login' });
  }
});

// Logout
router.post('/logout', authRequired, async (req, res) => {
  try {
    await db.logAudit(`User logged out`, req.user.username, req.ip);
    return res.json({ message: 'Logout logged successfully' });
  } catch (error) {
    console.error('Logout error:', error);
    return res.status(500).json({ message: 'Server error during logout' });
  }
});

// Get profile
router.get('/me', authRequired, async (req, res) => {
  try {
    const [rows] = await db.execute('SELECT id, username, email, role, agency_type, full_name, age, date_of_birth, phone, barangay, purok_sitio, blood_type, allergies, medical_conditions, emergency_contact_name, emergency_contact_phone, avatar, is_on_duty, created_at FROM users WHERE id = ?', [req.user.id]);
    const user = rows[0];
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    return res.json(user);
  } catch (error) {
    console.error('Fetch me error:', error);
    return res.status(500).json({ message: 'Server error while fetching profile' });
  }
});

// Toggle Duty Status (Responders & Admins)
router.put('/duty', authRequired, async (req, res) => {
  const { is_on_duty } = req.body;
  
  if (req.user.role !== 'Responder' && req.user.role !== 'Admin') {
    return res.status(403).json({ message: 'Only Responders or Admins can toggle duty status.' });
  }

  try {
    const dutyVal = is_on_duty ? 1 : 0;
    await db.execute('UPDATE users SET is_on_duty = ? WHERE id = ?', [dutyVal, req.user.id]);
    await db.logAudit(`Duty status changed to: ${dutyVal === 1 ? 'ON DUTY' : 'OFF DUTY'}`, req.user.username, req.ip);
    return res.json({ message: 'Duty status updated', is_on_duty: dutyVal });
  } catch (error) {
    console.error('Duty toggle error:', error);
    return res.status(500).json({ message: 'Server error while updating duty status' });
  }
});

// Update profile
router.put('/profile', authRequired, async (req, res) => {
  const { full_name, email, age, date_of_birth, phone, barangay, avatar, purok_sitio, blood_type, allergies, medical_conditions, emergency_contact_name, emergency_contact_phone } = req.body;

  try {
    const [existingRows] = await db.execute(
      'SELECT id, role, is_verified, full_name, email, age, date_of_birth, phone, barangay, avatar FROM users WHERE id = ?',
      [req.user.id]
    );
    const existing = existingRows[0];
    if (!existing) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Verified Residents cannot alter KYC-verified legal identity fields (full_name, dob, age) after ID approval
    const lockIdentity = existing.role === 'Resident' && Boolean(existing.is_verified);
    const nextFullName = lockIdentity
      ? existing.full_name
      : (typeof full_name === 'string' && full_name.trim() ? full_name.trim() : existing.full_name);

    let nextAge = existing.age;
    if (!lockIdentity && age !== undefined && age !== null && (typeof age === 'number' || (typeof age === 'string' && age.trim() !== ''))) {
      const parsedNextAge = Number(typeof age === 'string' ? age.trim() : age);
      if (!Number.isInteger(parsedNextAge) || parsedNextAge < 0 || parsedNextAge > 120) {
        return res.status(400).json({ message: 'Age must be a valid whole number between 0 and 120.' });
      }
      nextAge = parsedNextAge;
    } else if (!lockIdentity && age !== undefined && age !== null && typeof age !== 'string' && typeof age !== 'number') {
      return res.status(400).json({ message: 'Age must be a valid whole number between 0 and 120.' });
    }

    const nextDob = lockIdentity
      ? existing.date_of_birth
      : (date_of_birth !== undefined ? (date_of_birth || existing.date_of_birth) : existing.date_of_birth);

    if (!lockIdentity && date_of_birth) {
      const dobStr = typeof date_of_birth === 'string' ? date_of_birth.trim() : '';
      const dobDate = new Date(dobStr);
      const todayPst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
      const dobIso = /^\d{4}-\d{2}-\d{2}/.test(dobStr) ? dobStr.slice(0, 10) : null;
      if (Number.isNaN(dobDate.getTime()) || (dobIso ? dobIso > todayPst : dobDate > new Date())) {
        return res.status(400).json({ message: 'Date of birth cannot be in the future.' });
      }
    }

    let nextPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : existing.phone;
    if (nextPhone) {
      nextPhone = String(nextPhone).replace(/[\s\-\(\)\+]/g, '');
      if (nextPhone.startsWith('639')) {
        nextPhone = '09' + nextPhone.slice(3);
      }
    }
    const nextBarangay = typeof barangay === 'string' && barangay.trim() ? barangay.trim() : existing.barangay;
    const nextEmail = typeof email === 'string' && email.trim()
      ? email.trim().toLowerCase()
      : (existing.email ? String(existing.email).trim().toLowerCase() : null);
    const nextAvatar = avatar ? avatar : existing.avatar;

    if (!nextFullName || !nextPhone || !nextBarangay) {
      return res.status(400).json({ message: 'Full name, phone, and barangay are required' });
    }

    if (!/^09\d{9}$/.test(nextPhone)) {
      return res.status(400).json({ message: 'Phone number must be a valid 11-digit Philippine mobile number starting with 09.' });
    }

    let cleanEmergencyPhone = null;
    if (emergency_contact_phone && String(emergency_contact_phone).trim()) {
      cleanEmergencyPhone = String(emergency_contact_phone).trim().replace(/[\s\-\(\)\+]/g, '');
      if (cleanEmergencyPhone.startsWith('639')) {
        cleanEmergencyPhone = '09' + cleanEmergencyPhone.slice(3);
      }
      if (!/^09\d{9}$/.test(cleanEmergencyPhone)) {
        return res.status(400).json({ message: 'Emergency contact phone must be a valid 11-digit Philippine mobile number starting with 09.' });
      }
    }

    if (nextEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' });
    }

    if (nextEmail) {
      const [duplicateEmails] = await db.execute(
        'SELECT id FROM users WHERE email = ? AND id != ? LIMIT 1',
        [nextEmail, req.user.id]
      );
      if (duplicateEmails.length > 0) {
        return res.status(409).json({ message: 'That email address is already registered to another account.' });
      }
    }

    await db.execute(`
      UPDATE users 
      SET full_name = ?, email = ?, age = ?, date_of_birth = ?, phone = ?, barangay = ?, avatar = ?,
          purok_sitio = ?, blood_type = ?, allergies = ?, medical_conditions = ?,
          emergency_contact_name = ?, emergency_contact_phone = ?
      WHERE id = ?
    `, [
      nextFullName,
      nextEmail || null,
      nextAge ?? 18,
      nextDob || null,
      nextPhone,
      nextBarangay,
      nextAvatar || null,
      purok_sitio || null,
      blood_type || null,
      allergies || null,
      medical_conditions || null,
      emergency_contact_name || null,
      cleanEmergencyPhone,
      req.user.id
    ]);

    await db.logAudit(`Profile details updated`, req.user.username, req.ip);
    return res.json({ message: 'Profile updated successfully' });
  } catch (error) {
    if (error && error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'That email address is already registered to another account.' });
    }
    console.error('Profile update error:', error);
    return res.status(500).json({ message: 'Server error while updating profile' });
  }
});

// Change Password
router.put('/change-password', authRequired, async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ message: 'Current password and new password are required' });
  }

  if (!/^(?=.*[A-Z])(?=.*\d).{8,}$/.test(newPassword)) {
    return res.status(400).json({ message: 'New password must be at least 8 characters long and contain at least one uppercase letter and one number.' });
  }

  try {
    const [rows] = await db.execute('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    const user = rows[0];
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const passwordMatch = await bcrypt.compare(currentPassword, user.password_hash);
    if (!passwordMatch) {
      return res.status(400).json({ message: 'Incorrect current password' });
    }

    const salt = await bcrypt.genSalt(10);
    const newHash = await bcrypt.hash(newPassword, salt);

    await db.execute('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, req.user.id]);
    await db.logAudit(`Password changed successfully`, req.user.username, req.ip);
    return res.json({ message: 'Password changed successfully' });
  } catch (error) {
    console.error('Change password error:', error);
    return res.status(500).json({ message: 'Server error while updating password' });
  }
});

// Update user live location coordinates (responders)
router.put('/location', authRequired, async (req, res) => {
  const { latitude, longitude } = req.body;
  const isValidCoordInput = (v) =>
    typeof v === 'number' || (typeof v === 'string' && v.trim() !== '');

  if (!isValidCoordInput(latitude) || !isValidCoordInput(longitude)) {
    return res.status(400).json({ message: 'Latitude and longitude are required' });
  }

  const parsedLat = Number(typeof latitude === 'string' ? latitude.trim() : latitude);
  const parsedLng = Number(typeof longitude === 'string' ? longitude.trim() : longitude);
  if (
    !Number.isFinite(parsedLat) || !Number.isFinite(parsedLng) ||
    parsedLat < -90 || parsedLat > 90 ||
    parsedLng < -180 || parsedLng > 180
  ) {
    return res.status(400).json({
      message: 'Invalid coordinates. Latitude must be between -90 and 90, and longitude between -180 and 180.'
    });
  }

  try {
    await db.execute('UPDATE users SET current_lat = ?, current_lng = ? WHERE id = ?', [
      parsedLat,
      parsedLng,
      req.user.id
    ]);
    return res.json({ message: 'Location updated successfully', latitude: parsedLat, longitude: parsedLng });
  } catch (error) {
    console.error('Update location error:', error);
    return res.status(500).json({ message: 'Server error while updating location' });
  }
});

// Admin: Get Pending Users
router.get('/pending-users', authRequired, requireRole('Admin'), async (req, res) => {
  try {
    const [rows] = await db.execute(`
      SELECT id, username, full_name, age, phone, barangay, id_type, id_photo_path, selfie_photo_path, created_at 
      FROM users 
      WHERE is_verified = 0 AND role = 'Resident'
      ORDER BY created_at ASC
    `);
    return res.json(rows);
  } catch (error) {
    console.error('Fetch pending users error:', error);
    return res.status(500).json({ message: 'Server error while fetching pending users' });
  }
});

// Admin: Verify User
router.put('/verify-user/:userId', authRequired, requireRole('Admin'), async (req, res) => {
  try {
    const { action } = req.body; // 'approve' or 'reject'
    const userId = req.params.userId;

    // Fetch user details first to verify role/pending status and get email and name for notification
    const [rows] = await db.execute('SELECT id, role, is_verified, full_name, email FROM users WHERE id = ?', [userId]);
    const targetUser = rows[0];

    if (!targetUser) {
      return res.status(404).json({ message: 'User not found.' });
    }

    if (action !== 'approve' && action !== 'reject') {
      return res.status(400).json({ message: 'Invalid verification action.' });
    }

    if (action === 'approve') {
      await db.execute('UPDATE users SET is_verified = 1 WHERE id = ?', [userId]);
      invalidateAuthCache(userId);
      await db.logAudit(`Verified user account ID: ${userId}`, req.user.username, req.ip);

      // Send Approval Email
      if (targetUser.email) {
        try {
          await sendEmail({
            to: targetUser.email,
            subject: 'Account Approved - Jamindan Emergency Response',
            html: `
              <h3>Welcome to Jamindan Emergency Response!</h3>
              <p>Hello ${escapeHtml(targetUser.full_name)},</p>
              <p>Great news! Your account registration has been officially verified and approved by our administrators.</p>
              <p>You can now log into the mobile app to access emergency services, view responder locations, and receive community alerts.</p>
              <br>
              <p>Stay safe!</p>
              <p><strong>- Jamindan Emergency IT Team</strong></p>
            `
          });
          console.log(`Approval email sent to ${targetUser.email}`);
        } catch (emailErr) {
          console.error('Failed to send approval email:', emailErr);
        }
      }

      return res.json({ message: 'User approved successfully.' });
    } else if (action === 'reject') {
      if (targetUser.role !== 'Resident' || Boolean(targetUser.is_verified)) {
        return res.status(400).json({ message: 'Only pending Resident accounts can be rejected.' });
      }
      await db.execute('DELETE FROM users WHERE id = ? AND role = ? AND is_verified = 0', [userId, 'Resident']);
      invalidateAuthCache(userId);
      await db.logAudit(`Rejected and deleted user account ID: ${userId}`, req.user.username, req.ip);

      // Send Rejection Email
      if (targetUser.email) {
        try {
          await sendEmail({
            to: targetUser.email,
            subject: 'Registration Update - Jamindan Emergency Response',
            html: `
              <h3>Registration Update</h3>
              <p>Hello ${escapeHtml(targetUser.full_name)},</p>
              <p>We are writing to inform you that your recent account registration was unable to be verified and has been rejected by our administrators.</p>
              <p>This is usually due to one of the following reasons:</p>
              <ul>
                <li>The ID photo uploaded was blurry or unreadable.</li>
                <li>The Selfie photo did not clearly match the provided ID.</li>
                <li>The personal information provided was incomplete or invalid.</li>
              </ul>
              <p>Please return to the app and submit a new registration with clear, well-lit photos.</p>
              <br>
              <p>Thank you,</p>
              <p><strong>- Jamindan Emergency IT Team</strong></p>
            `
          });
          console.log(`Rejection email sent to ${targetUser.email}`);
        } catch (emailErr) {
          console.error('Failed to send rejection email:', emailErr);
        }
      }

      return res.json({ message: 'User rejected and removed from system.' });
    } else {
      return res.status(400).json({ message: 'Invalid action.' });
    }
  } catch (error) {
    console.error('Verify user error:', error);
    return res.status(500).json({ message: 'Server error while verifying user.' });
  }
});

// ==========================================
// PASSWORD RESET ROUTES
// ==========================================

// Send Email (Uses Brevo API if available, otherwise Ethereal)
async function sendEmail({ to, subject, html, text }) {
  if (process.env.BREVO_API_KEY) {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'accept': 'application/json',
        'api-key': process.env.BREVO_API_KEY,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        sender: {
          name: 'Jamindan Emergency IT',
          email: process.env.SENDER_EMAIL || process.env.SMTP_USER || 'steven.alto05@gmail.com'
        },
        to: [{ email: to }],
        subject: subject,
        htmlContent: html,
        textContent: text
      })
    });
    
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Brevo API Error: ${response.status} - ${errorText}`);
    }
    return { messageId: 'brevo' };
  } else {
    // Fallback to Ethereal Email (fake testing inbox)
    const testAccount = await nodemailer.createTestAccount();
    console.log('Created Ethereal Email test account for testing Password Reset!');
    const transporter = nodemailer.createTransport({
      host: 'smtp.ethereal.email',
      port: 587,
      secure: false,
      auth: {
        user: testAccount.user,
        pass: testAccount.pass
      }
    });
    const info = await transporter.sendMail({
      from: `"Jamindan Emergency IT" <${process.env.SENDER_EMAIL || process.env.SMTP_USER || 'steven.alto05@gmail.com'}>`,
      to: to,
      subject: subject,
      text: text,
      html: html
    });
    const previewUrl = nodemailer.getTestMessageUrl(info);
    if (previewUrl) {
      console.log('-------------------------------------------');
      console.log('PREVIEW FAKE EMAIL HERE: %s', previewUrl);
      console.log('-------------------------------------------');
    }
    return info;
  }
};

router.post('/forgot-password', authLimiter, async (req, res) => {
  const identifier = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!identifier) return res.status(400).json({ message: 'Email or username is required.' });

  const genericMessage = 'If an account with that email or username exists, a password reset link has been sent.';

  try {
    const [users] = await db.query(
      'SELECT id, full_name, username, email FROM users WHERE LOWER(username) = ? OR LOWER(email) = ? LIMIT 1',
      [identifier, identifier]
    );
    const user = users[0];

    // Always return generic 200 to prevent account/email enumeration
    if (!user || !user.email) {
      return res.status(200).json({ message: genericMessage });
    }

    // Generate cryptographically secure token and store only its SHA-256 hash in DB
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashResetToken(token);
    const expiresAt = new Date(Date.now() + 3600000); // 1 hour

    await db.execute(
      'INSERT INTO password_resets (email, token, expires_at) VALUES (?, ?, ?)',
      [String(user.email).trim().toLowerCase(), tokenHash, expiresAt]
    );

    // Securely determine client URL against strict allowlist to avoid Host/Origin header injection
    const defaultOrigin = process.env.CLIENT_ORIGIN || 'https://jamindan-flax.vercel.app';
    let clientUrl = defaultOrigin;
    if (req.headers.origin) {
      try {
        const originUrl = new URL(req.headers.origin);
        const allowedHosts = new Set(['localhost', '127.0.0.1', 'jamindan-flax.vercel.app']);
        if (
          allowedHosts.has(originUrl.hostname) ||
          (process.env.CLIENT_ORIGIN && originUrl.origin === new URL(process.env.CLIENT_ORIGIN).origin)
        ) {
          clientUrl = originUrl.origin;
        }
      } catch (e) {
        // Fallback to defaultOrigin on malformed origin
      }
    }
    const resetLink = `${clientUrl}/reset-password/${token}`;

    try {
      const info = await sendEmail({
        to: user.email,
        subject: 'Password Reset Request',
        text: `Hello ${user.full_name},\n\nYou requested a password reset. Click the link below to reset it:\n\n${resetLink}\n\nThis link is valid for 1 hour.\n\nIf you did not request this, please ignore this email.`,
        html: `
          <h3>Password Reset</h3>
          <p>Hello ${escapeHtml(user.full_name)},</p>
          <p>You requested a password reset. Click the button below to reset it:</p>
          <a href="${resetLink}" style="display:inline-block;padding:10px 20px;background:#c0392b;color:#fff;text-decoration:none;border-radius:5px;">Reset Password</a>
          <p><br>If the button doesn't work (or if this email is in your Spam folder), copy and paste the following link into your browser:</p>
          <p style="word-break: break-all; color: #3498db;">${resetLink}</p>
          <p><br>This link is valid for 1 hour.</p>
          <p>If you did not request this, please ignore this email.</p>
        `
      });
      console.log('Password Reset Email sent: %s', info.messageId);
    } catch (mailErr) {
      // Log internally without exposing account existence or provider errors to unauthenticated callers
      console.error('Forgot password email dispatch failed:', mailErr);
    }

    return res.status(200).json({ message: genericMessage });
  } catch (error) {
    console.error('Forgot password error:', error);
    return res.status(500).json({ message: 'Unable to process password reset request right now.' });
  }
});

router.post('/reset-password', authLimiter, async (req, res) => {
  const { token, newPassword } = req.body;
  
  if (!token || !newPassword) {
    return res.status(400).json({ message: 'Token and new password are required.' });
  }

  if (!/^(?=.*[A-Z])(?=.*\d).{8,}$/.test(newPassword)) {
    return res.status(400).json({ message: 'Password must be at least 8 characters long and contain at least one uppercase letter and one number.' });
  }

  try {
    // 1. Verify token exists (SHA-256 hashed, with backward-safe fallback for any pre-migration token) and is not expired
    const rawToken = String(token).trim();
    const tokenHash = hashResetToken(rawToken);
    const [rows] = await db.query(
      'SELECT email FROM password_resets WHERE (token = ? OR token = ?) AND expires_at > NOW() ORDER BY id DESC LIMIT 1',
      [tokenHash, rawToken]
    );
    
    if (rows.length === 0) {
      return res.status(400).json({ message: 'Invalid or expired reset token. Please request a new one.' });
    }

    const email = rows[0].email;

    // 2. Hash new password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    // 3. Update User
    const [updateResult] = await db.execute(
      'UPDATE users SET password_hash = ? WHERE LOWER(username) = ? OR LOWER(email) = ?',
      [hashedPassword, String(email).trim().toLowerCase(), String(email).trim().toLowerCase()]
    );

    if (updateResult.affectedRows === 0) {
      return res.status(404).json({ message: 'User not found to update.' });
    }

    // 4. Delete the used token(s)
    await db.execute('DELETE FROM password_resets WHERE LOWER(email) = ?', [String(email).trim().toLowerCase()]);

    await db.logAudit(`Password reset via email for: ${email}`, 'System', req.ip);

    return res.json({ message: 'Password successfully reset. You can now log in.' });

  } catch (error) {
    console.error('Reset password error:', error);
    return res.status(500).json({ message: 'Server error while resetting password.' });
  }
});

module.exports = router;
