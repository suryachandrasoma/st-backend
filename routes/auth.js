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
    if (emailToCheck) dupQuery.push({ 'payload.email': emailToCheck });
    if (phoneToCheck) dupQuery.push({ 'payload.phone': phoneToCheck });
    // debug log
    console.log('Signup duplicate-check:', { emailToCheck, phoneToCheck, dupQuery });

    if (dupQuery.length) {
      // find all matching leads so we can detect separate phone/email documents
      const matches = await Lead.find({ $or: dupQuery });
      console.log('📋 Found matching leads:', matches.map(m => ({ leadID: m.leadID, source: m.payload?.source, phone: m.payload?.phone, email: m.payload?.email })));
      
      const phoneMatch = matches.find(m => m.payload && m.payload.phone === phoneToCheck);
      const emailMatch = matches.find(m => m.payload && m.payload.email === emailToCheck);

      console.log('🔍 Phone match:', phoneMatch ? { leadID: phoneMatch.leadID, source: phoneMatch.payload?.source } : 'none');
      console.log('🔍 Email match:', emailMatch ? { leadID: emailMatch.leadID, source: emailMatch.payload?.source } : 'none');

      // If any match has source 'signup', we must prevent signup and ask to sign in
      const phoneSignup = phoneMatch && phoneMatch.payload && phoneMatch.payload.source === 'signup';
      const emailSignup = emailMatch && emailMatch.payload && emailMatch.payload.source === 'signup';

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
      if (phoneMatch && phoneMatch.payload && phoneMatch.payload.source === 'callback') {
        console.log('✅ Offering patch for callback lead:', phoneMatch.leadID);
        return res.json({ ok: true, action: 'patch', message: 'You have already requested a callback using this contact. Would you like to proceed and patch this signup information to your existing callback request?', leadID: phoneMatch.leadID });
      }
      
      // Fallback: if phone matches but source is undefined/missing, treat as callback (for backward compat with old leads)
      if (phoneMatch && (!phoneMatch.payload || !phoneMatch.payload.source)) {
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

    // Send OTP email (async)
    await sendOtpEmail({ to: value.email, otp });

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

    // Check if a lead with this phone already exists
    let existingLead = await Lead.findOne({ 'payload.phone': normalizedPhone });
    
    if (existingLead) {
      const src = existingLead.payload && existingLead.payload.source;
      if (src === 'signup') {
        return res.status(400).json({ ok: false, message: 'You have already registered using this contact. Please sign in.', leadID: existingLead.leadID, source: 'signup' });
      }
      if (src === 'callback') {
        return res.status(400).json({ ok: false, message: 'You have already requested a callback. Our FO will reach out to you shortly. Please wait.', leadID: existingLead.leadID, source: 'callback' });
      }
      // fallback: if source is undefined, treat as existing
      return res.status(400).json({ ok: false, message: 'A lead with this contact already exists.', leadID: existingLead.leadID });
    }

    // Create a new lead using the same generator as signup
    const leadID = await generateLeadId();
    const lead = new Lead({
      leadID,
      payload: { phone: normalizedPhone, source: 'callback' }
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
    if (!lead.payload || lead.payload.source !== 'callback') {
      return res.status(400).json({ ok: false, message: 'Lead is not a callback lead or already converted' });
    }

    // Check conflicts: ensure no other signup lead already uses this email/phone
    const conflictQueries = [];
    if (normalizedEmail) conflictQueries.push({ 'payload.email': normalizedEmail, 'payload.source': 'signup' });
    if (normalizedPhone) conflictQueries.push({ 'payload.phone': normalizedPhone, 'payload.source': 'signup' });

    if (conflictQueries.length) {
      const conflict = await Lead.findOne({ $and: [ { leadID: { $ne: leadID } }, { $or: conflictQueries } ] });
      if (conflict) return res.status(400).json({ ok: false, message: 'Conflict with existing signup. Please sign in.' });
    }

    // Merge and update lead payload
    const merged = Object.assign({}, lead.payload || {}, payload);
    if (normalizedEmail) merged.email = normalizedEmail;
    if (normalizedPhone) merged.phone = normalizedPhone;
    merged.source = 'signup';

    lead.payload = merged;
    await lead.save();

    // generate JWT token for the lead
    const token = jwt.sign({ sub: lead._id, email: merged.email, role: 'student' }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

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

    // OTP valid -> Create a Lead (no StudentUser). Payload contains signup details.
    const payload = temp.payload;
    // normalize payload values for consistent storage
    const normalizedPayload = Object.assign({}, payload);
    if (normalizedPayload.email) normalizedPayload.email = String(normalizedPayload.email).trim().toLowerCase();
    if (normalizedPayload.phone) normalizedPayload.phone = String(normalizedPayload.phone).replace(/\D/g, '');
    // Add source to identify this as a signup
    normalizedPayload.source = 'signup';

    // Create lead with custom lead id
    const leadID = await generateLeadId();
    const lead = new Lead({
      leadID,
      payload: normalizedPayload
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

module.exports = router;
