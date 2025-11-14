const mongoose = require('mongoose');

const callbackRequestSchema = new mongoose.Schema({
  phone: {
    type: String,
    required: [true, 'Phone number is required'],
    trim: true
  },
  status: {
    type: String,
    enum: ['pending', 'contacted', 'completed'],
    default: 'pending'
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

const CallbackRequest = mongoose.model('CallbackRequest', callbackRequestSchema);
module.exports = CallbackRequest;