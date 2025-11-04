const express = require('express');
const router = express.Router();
const Joi = require('joi');
const bcrypt = require('bcryptjs');
const TempRegistration = require('../models/TempRegistration');
const StudentUser = require('../models/StudentUser');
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

    // OTP valid -> Create student_user
    const payload = temp.payload;

    // prevent duplicate email registration: optional check
    const existing = await StudentUser.findOne({ email: payload.email });
    if (existing) {
      // If existing, we may still create lead referencing existing student
      const leadId = await generateLeadId();
      const lead = new Lead({
        leadId,
        studentId: existing._id,
        payload
      });
      await lead.save();
      // delete temp
      await TempRegistration.findByIdAndDelete(tempId);

      // generate JWT
      const token = jwt.sign({ sub: existing._id, email: existing.email, role: 'student' }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

      return res.json({ ok: true, message: 'Existing student used. Lead created', studentId: existing._id, leadId, token });
    }

    // Create new student record
    const student = new StudentUser({
      fullName: payload.fullName,
      city: payload.city,
      email: payload.email,
      phone: payload.phone,
      country: payload.country,
      admissionStatus: payload.admissionStatus,
      intake: payload.intake,
      university: payload.university,
      approachedBank: payload.approachedBank
    });
    await student.save();

    // Create lead with custom lead id
    const leadId = await generateLeadId();
    const lead = new Lead({
      leadId,
      studentId: student._id,
      payload
    });
    await lead.save();

    // remove temp registration
    await TempRegistration.findByIdAndDelete(tempId);

    // generate JWT token
    const token = jwt.sign({ sub: student._id, email: student.email, role: 'student' }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

    res.json({ ok: true, message: 'Signup verified', studentId: student._id, leadId, token });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
