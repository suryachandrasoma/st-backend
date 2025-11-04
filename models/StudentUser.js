const mongoose = require('mongoose');

const StudentUserSchema = new mongoose.Schema({
  fullName: { type: String, required: true },
  city: String,
  email: { type: String, required: true, index: true, unique: true },
  phone: String,
  country: String,
  admissionStatus: String,
  intake: String,
  university: String,
  approachedBank: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
}, { collection: 'student_user' });

module.exports = mongoose.model('StudentUser', StudentUserSchema);
