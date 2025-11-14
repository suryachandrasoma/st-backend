const mongoose = require('mongoose');

const LeadSchema = new mongoose.Schema({
  leadID: { type: String, required: true, unique: true }, // custom lead id (capital D)
  payload: { type: Object }, // full form data copy
  createdAt: { type: Date, default: Date.now }
}, { collection: 'leads' });

module.exports = mongoose.model('Lead', LeadSchema);
