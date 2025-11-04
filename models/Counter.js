const mongoose = require('mongoose');

const CounterSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  seq: { type: Number, default: 0 }
}, { collection: 'counters' });

module.exports = mongoose.model('Counter', CounterSchema);
