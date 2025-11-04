const mongoose = require('mongoose');

const TempRegistrationSchema = new mongoose.Schema({
  email: { type: String, required: true, index: true },
  payload: { type: Object, required: true },
  otpHash: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true, index: { expires: 0 } } // TTL
}, { collection: 'temp_registrations' });

module.exports = mongoose.model('TempRegistration', TempRegistrationSchema);
