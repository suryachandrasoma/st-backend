const mongoose = require('mongoose');

const LeadSchema = new mongoose.Schema({
  leadID: { type: String, required: true, unique: true },
  
  // User Info
  email: { type: String, index: true },
  mobileNumbers: [{ type: String }],
  fullName: { type: String },
  permanentLocation: { type: String },
  
  // Academic Info
  planningToStudy: { type: String },
  admittedUniversities: { type: String },
  courseStartMonth: { type: String },
  admissionStatus: { type: String },
  approachedBank: { type: Boolean, default: false },
  
  // Lead metadata
  source: { type: String, enum: ['callback', 'signup'], default: 'callback' },
  
  // Application status
  documentsUploaded: { type: Boolean, default: false },
  underReview: { type: Boolean, default: false },
  approved: { type: Boolean, default: false },
  
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, { collection: 'leads' });

// Update timestamps on save
LeadSchema.pre('save', function(next) {
  this.updatedAt = Date.now();
  next();
});

module.exports = mongoose.model('Lead', LeadSchema);
