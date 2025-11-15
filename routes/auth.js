const express = require('express');
const router = express.Router();
const Joi = require('joi');
const bcrypt = require('bcryptjs');
const TempRegistration = require('../models/TempRegistration');
const Lead = require('../models/Lead');
const generateLeadId = require('../utils/generateLeadId');
const { sendOtpEmail } = require('../utils/mailer');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

// Middleware to verify JWT token
const verifyToken = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ ok: false, message: 'Token required' });
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    res.status(401).json({ ok: false, message: 'Invalid token' });
  }
};

const otpLimiter = rateLimit({
  windowMs: 2 * 60 * 1000, // 2 minutes
  max: 5,
  message: { ok: false, message: 'Too many OTP attempts, try again later.' }
});

const signupSchema = Joi.object({
  fullName: Joi.string().min(2).max(120).required(),
  city: Joi.string().allow('', null),
  email: Joi.string().email().required(),
  phone: Joi.string().allow('', null),
  country: Joi.string().required(),
  admissionStatus: Joi.string().required(),
  intake: Joi.string().required(),
  university: Joi.string().required(),
  approachedBank: Joi.boolean().required()
});

// POST /api/auth/initiate-signup
router.post('/initiate-signup', otpLimiter, async (req, res, next) => {
  try {
    const { error, value } = signupSchema.validate(req.body);
    if (error) return res.status(400).json({ ok: false, message: error.details[0].message });

    // --- Prevent duplicate signup: normalize and check existing leads by email or phone ---
    const emailToCheck = value.email ? String(value.email).trim().toLowerCase() : '';
    const phoneToCheck = value.phone ? String(value.phone).replace(/\D/g, '') : '';
    const dupQuery = [];
    if (emailToCheck) dupQuery.push({ email: emailToCheck });
    if (phoneToCheck) dupQuery.push({ mobileNumbers: phoneToCheck });
    // debug log
    console.log('Signup duplicate-check:', { emailToCheck, phoneToCheck, dupQuery });

    if (dupQuery.length) {
      // find all matching leads so we can detect separate phone/email documents
      const matches = await Lead.find({ $or: dupQuery });
      console.log('📋 Found matching leads:', matches.map(m => ({ leadID: m.leadID, source: m.source, mobileNumbers: (m.mobileNumbers || []).join(','), email: m.email })));
      
      const phoneMatch = matches.find(m => Array.isArray(m.mobileNumbers) && m.mobileNumbers.includes(phoneToCheck));
      const emailMatch = matches.find(m => m.email === emailToCheck);

      console.log('🔍 Phone match:', phoneMatch ? { leadID: phoneMatch.leadID, source: phoneMatch.source, mobileNumbers: (phoneMatch.mobileNumbers||[]).join(',') } : 'none');
      console.log('🔍 Email match:', emailMatch ? { leadID: emailMatch.leadID, source: emailMatch.source } : 'none');

      // If any match has source 'signup', we must prevent signup and ask to sign in
      const phoneSignup = phoneMatch && phoneMatch.source === 'signup';
      const emailSignup = emailMatch && emailMatch.source === 'signup';

      if (phoneSignup || emailSignup) {
        if (phoneSignup && emailSignup) {
          return res.status(400).json({ ok: false, message: 'An existing account already uses this contact and email. Please sign in.' });
        }
        if (emailSignup) {
          return res.status(400).json({ ok: false, message: 'An existing account already uses this email. Please sign in.' });
        }
        if (phoneSignup) {
          return res.status(400).json({ ok: false, message: 'An existing account already uses this contact. Please sign in.' });
        }
      }

      // If phone matches an existing callback lead, ask user if they want to patch signup data into that lead
      if (phoneMatch && phoneMatch.source === 'callback') {
        console.log('✅ Offering patch for callback lead:', phoneMatch.leadID);
        return res.json({ ok: true, action: 'patch', message: 'You have already requested a callback using this contact. Would you like to proceed and patch this signup information to your existing callback request?', leadID: phoneMatch.leadID });
      }
      
      // Fallback: if phone matches but source is undefined/missing, treat as callback (for backward compat with old leads)
      if (phoneMatch && !phoneMatch.source) {
        console.log('⚠️ Phone match has no source, treating as callback:', phoneMatch.leadID);
        return res.json({ ok: true, action: 'patch', message: 'You have already requested a callback using this contact. Would you like to proceed and patch this signup information to your existing callback request?', leadID: phoneMatch.leadID });
      }
    }

    // Create OTP
    const otpLength = Number(process.env.OTP_LENGTH) || 6;
    const otp = (Math.floor(Math.random() * (10 ** otpLength))).toString().padStart(otpLength, '0');

    // Hash OTP before storing
    const otpHash = await bcrypt.hash(otp, 10);

    const ttlSeconds = Number(process.env.OTP_TTL_SECONDS) || 120;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

    // Remove previous temp registration for email (optional)
    await TempRegistration.deleteMany({ email: value.email });

    const temp = new TempRegistration({
      email: value.email,
      payload: value,
      otpHash,
      expiresAt
    });
    await temp.save();

    // Send OTP email (async) and handle failures gracefully
    try {
      const mailRes = await sendOtpEmail({ to: value.email, otp });
      if (!mailRes || mailRes.ok === false) {
        console.error('❌ initiate-signup: OTP send failed', mailRes);
        // cleanup temp registration to avoid dangling sessions
        await TempRegistration.findByIdAndDelete(temp._id);
        return res.status(502).json({ ok: false, message: 'Failed to send OTP email', details: mailRes });
      }
    } catch (mailErr) {
      console.error('❌ initiate-signup: sendOtpEmail threw', mailErr);
      await TempRegistration.findByIdAndDelete(temp._id);
      return res.status(502).json({ ok: false, message: 'Failed to send OTP email', error: String(mailErr) });
    }

    // Return a temporary id (use temp._id as reference). Frontend must include tempId for verify.
    res.json({ ok: true, message: 'OTP sent to email', tempId: temp._id, ttlSeconds });
  } catch (err) {
    next(err);
  }
});


const CallbackRequest = require('../models/CallbackRequest');

// POST /api/auth/request-callback
// Finds or creates a Lead with phone and records a CallbackRequest (no StudentUser)
router.post('/request-callback', async (req, res, next) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ ok: false, message: 'Phone number is required' });

    const normalizedPhone = String(phone).replace(/\D/g, '');

    // Check if a lead with this phone already exists (mobileNumbers array)
    let existingLead = await Lead.findOne({ mobileNumbers: normalizedPhone });
    
    if (existingLead) {
      const src = existingLead.source;
      if (src === 'signup') {
        return res.status(400).json({ ok: false, message: 'You have already registered using this contact. Please sign in.', leadID: existingLead.leadID, source: 'signup' });
      }
      if (src === 'callback') {
        return res.status(400).json({ ok: false, message: 'You have already requested a callback. Our FO will reach out to you shortly. Please wait.', leadID: existingLead.leadID, source: 'callback' });
      }
      // fallback: if source is undefined, treat as existing
      return res.status(400).json({ ok: false, message: 'A lead with this contact already exists.', leadID: existingLead.leadID });
    }

    // Create a new lead with flat fields (store phone inside mobileNumbers array)
    const leadID = await generateLeadId();
    const lead = new Lead({
      leadID,
      mobileNumbers: normalizedPhone ? [normalizedPhone] : [],
      source: 'callback'
    });
    await lead.save();

    // Also persist a CallbackRequest record for tracking (optional)
    const callbackRequest = await CallbackRequest.create({ phone: normalizedPhone });

    res.json({ ok: true, message: 'Callback request processed', leadID, callbackRequestId: callbackRequest._id, isExisting: false });
  } catch (err) {
    console.error('Callback request error:', err);
    res.status(500).json({ ok: false, message: 'Failed to process callback request', error: err.message });
  }
});

// POST /api/auth/patch-signup-to-lead
// Patch signup info into an existing callback lead (case 2D). Returns token on success.
router.post('/patch-signup-to-lead', async (req, res, next) => {
  try {
    const { leadID, payload } = req.body;
    if (!leadID || !payload) return res.status(400).json({ ok: false, message: 'leadID and payload required' });

    // normalize incoming data
    const normalizedEmail = payload.email ? String(payload.email).trim().toLowerCase() : null;
    const normalizedPhone = payload.phone ? String(payload.phone).replace(/\D/g, '') : null;

    const lead = await Lead.findOne({ leadID });
    if (!lead) return res.status(404).json({ ok: false, message: 'Lead not found' });
    if (lead.source !== 'callback') {
      return res.status(400).json({ ok: false, message: 'Lead is not a callback lead or already converted' });
    }

    // Check conflicts: ensure no other signup lead already uses this email/phone
    const conflictQueries = [];
    if (normalizedEmail) conflictQueries.push({ email: normalizedEmail, source: 'signup' });
    if (normalizedPhone) conflictQueries.push({ mobileNumbers: normalizedPhone, source: 'signup' });

    if (conflictQueries.length) {
      const conflict = await Lead.findOne({ $and: [ { leadID: { $ne: leadID } }, { $or: conflictQueries } ] });
      if (conflict) return res.status(400).json({ ok: false, message: 'Conflict with existing signup. Please sign in.' });
    }

    // Merge flat fields into lead using CRM mapping
    if (normalizedEmail) lead.email = normalizedEmail;
    if (normalizedPhone) {
      // ensure mobileNumbers array exists and contains the normalizedPhone
      lead.mobileNumbers = Array.isArray(lead.mobileNumbers) ? lead.mobileNumbers.slice() : [];
      if (normalizedPhone && !lead.mobileNumbers.includes(normalizedPhone)) lead.mobileNumbers.push(normalizedPhone);
    }
    if (payload.fullName) lead.fullName = payload.fullName;
    if (payload.city) lead.permanentLocation = payload.city;
    if (payload.country) lead.planningToStudy = payload.country;
    if (payload.university) lead.admittedUniversities = payload.university;
    if (payload.intake) lead.courseStartMonth = payload.intake;
    lead.source = 'signup';
    
    await lead.save();

    // generate JWT token for the lead
    const token = jwt.sign({ sub: lead._id, email: lead.email, role: 'student' }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

    return res.json({ ok: true, message: 'Lead updated with signup info', leadID: lead.leadID, token });
  } catch (err) {
    next(err);
  }
});


// POST /api/auth/verify-otp
router.post('/verify-otp', otpLimiter, async (req, res, next) => {
  try {
    const { tempId, otp } = req.body;
    if (!tempId || !otp) return res.status(400).json({ ok: false, message: 'tempId and otp are required' });

    const temp = await TempRegistration.findById(tempId);
    if (!temp) return res.status(400).json({ ok: false, message: 'OTP session not found or expired' });

    // check expiry explicitly (TTL also clears it eventually)
    if (new Date() > temp.expiresAt) {
      await TempRegistration.findByIdAndDelete(tempId);
      return res.status(400).json({ ok: false, message: 'OTP expired' });
    }

    const match = await bcrypt.compare(String(otp), temp.otpHash);
    if (!match) {
      return res.status(400).json({ ok: false, message: 'Invalid OTP' });
    }

    // OTP valid -> Create a Lead with flat fields. temp.payload contains signup details.
    const payload = temp.payload;
    // Normalize payload values for consistent storage
    const normalizedEmail = payload.email ? String(payload.email).trim().toLowerCase() : '';
    const normalizedPhone = payload.phone ? String(payload.phone).replace(/\D/g, '') : '';

    // Create lead with custom lead id and flat fields
    const leadID = await generateLeadId();
    const lead = new Lead({
      leadID,
      email: normalizedEmail,
      mobileNumbers: normalizedPhone ? [normalizedPhone] : [],
      fullName: payload.fullName || '',
      permanentLocation: payload.city || '',
      planningToStudy: payload.country || '',
      admittedUniversities: payload.university || '',
      courseStartMonth: payload.intake || '',
      source: 'signup'
    });
    await lead.save();

    // remove temp registration
    await TempRegistration.findByIdAndDelete(tempId);

    // generate JWT token for the lead
    const token = jwt.sign({ sub: lead._id, email: payload.email, role: 'student' }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

    res.json({ ok: true, message: 'Signup verified', leadID, token });
  } catch (err) {
    next(err);
  }
});

// --- Sign-in (Email OTP) ---
// POST /api/auth/initiate-signin
// Accepts { email } and sends an OTP to the email if request allowed.
router.post('/initiate-signin', otpLimiter, async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ ok: false, message: 'Email is required' });

    const normalizedEmail = String(email).trim().toLowerCase();
    // Ensure an existing lead exists for this email (any source: callback or signup) before sending OTP
    const existingLead = await Lead.findOne({ email: normalizedEmail });
    console.log('🔐 [initiate-signin] Email:', normalizedEmail, '| Found lead:', !!existingLead, existingLead ? `(source: ${existingLead.source})` : '');
    if (!existingLead) {
      console.log('❌ [initiate-signin] No lead found for this email, rejecting OTP request');
      return res.status(404).json({ ok: false, code: 'no-lead', message: 'No account found for this email. Please sign up.' });
    }
    console.log('✅ [initiate-signin] Lead found, proceeding to send OTP');

    // Create OTP
    const otpLength = Number(process.env.OTP_LENGTH) || 6;
    const otp = (Math.floor(Math.random() * (10 ** otpLength))).toString().padStart(otpLength, '0');
    const otpHash = await bcrypt.hash(otp, 10);
    const ttlSeconds = Number(process.env.OTP_TTL_SECONDS) || 120;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

    // Remove previous temp registration for this email
    await TempRegistration.deleteMany({ email: normalizedEmail });

    const temp = new TempRegistration({ email: normalizedEmail, payload: { email: normalizedEmail, intent: 'signin' }, otpHash, expiresAt });
    await temp.save();

    try {
      const mailRes = await sendOtpEmail({ to: normalizedEmail, otp });
      if (!mailRes || mailRes.ok === false) {
        console.error('❌ initiate-signin: OTP send failed', mailRes);
        await TempRegistration.findByIdAndDelete(temp._id);
        return res.status(502).json({ ok: false, message: 'Failed to send OTP email', details: mailRes });
      }
    } catch (mailErr) {
      console.error('❌ initiate-signin: sendOtpEmail threw', mailErr);
      await TempRegistration.findByIdAndDelete(temp._id);
      return res.status(502).json({ ok: false, message: 'Failed to send OTP email', error: String(mailErr) });
    }

    res.json({ ok: true, message: 'OTP sent to email', tempId: temp._id, ttlSeconds });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/verify-signin
// Accepts { tempId, otp } and issues JWT if an existing Lead with this email is found.
router.post('/verify-signin', otpLimiter, async (req, res, next) => {
  try {
    const { tempId, otp } = req.body;
    if (!tempId || !otp) return res.status(400).json({ ok: false, message: 'tempId and otp are required' });

    const temp = await TempRegistration.findById(tempId);
    if (!temp) return res.status(400).json({ ok: false, message: 'OTP session not found or expired' });

    if (new Date() > temp.expiresAt) {
      await TempRegistration.findByIdAndDelete(tempId);
      return res.status(400).json({ ok: false, message: 'OTP expired' });
    }

    const match = await bcrypt.compare(String(otp), temp.otpHash);
    if (!match) return res.status(400).json({ ok: false, message: 'Invalid OTP' });

    const normalizedEmail = String(temp.email || temp.payload?.email).trim().toLowerCase();

    // Find an existing lead by email
    const lead = await Lead.findOne({ email: normalizedEmail });
    if (!lead) {
      // remove temp too
      await TempRegistration.findByIdAndDelete(tempId);
      return res.status(404).json({ ok: false, code: 'no-lead', message: 'No account found for this email. Please sign up.' });
    }

    // remove temp registration
    await TempRegistration.findByIdAndDelete(tempId);

    // issue JWT for the lead
    const token = jwt.sign({ sub: lead._id, email: normalizedEmail, role: 'student' }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

    return res.json({ ok: true, message: 'Signin verified', leadID: lead.leadID, token });
  } catch (err) {
    next(err);
  }
});

// --- Protected Route: Get Student Profile ---
// GET /api/auth/profile
// Requires: Authorization Bearer <token>
router.get('/profile', verifyToken, async (req, res, next) => {
  try {
    // req.user.sub contains the lead._id from JWT
    const leadId = req.user.sub;
    const lead = await Lead.findById(leadId);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Profile not found' });
    }
    return res.json({ ok: true, profile: lead });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

// --- DEBUG: check lead by email (temporary) ---
// GET /api/auth/debug/lead?email=...
router.get('/debug/lead', async (req, res, next) => {
  try {
    const email = req.query.email;
    if (!email) return res.status(400).json({ ok: false, message: 'email query required' });
    const normalizedEmail = String(email).trim().toLowerCase();
    const lead = await Lead.findOne({ 'payload.email': normalizedEmail });
    if (!lead) return res.json({ ok: true, found: false });
    return res.json({ ok: true, found: true, lead: { leadID: lead.leadID, source: lead.payload?.source, payload: lead.payload } });
  } catch (err) {
    next(err);
  }
});
