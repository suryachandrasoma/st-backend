const mongoose = require('mongoose');

const LeadSchema = new mongoose.Schema({
  leadId: { type: String, required: true, unique: true }, // custom lead id
  studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'StudentUser', required: true },
  payload: { type: Object }, // full form data copy
  createdAt: { type: Date, default: Date.now }
}, { collection: 'lead' });

module.exports = mongoose.model('Lead', LeadSchema);
