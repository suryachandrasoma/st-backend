const crypto = require('crypto');
const Counter = require('../models/Counter');

function randomAlphaNum(len = 5) {
  return crypto.randomBytes(Math.ceil(len/2)).toString('hex').slice(0, len).toUpperCase();
}

// Uses atomic counter to avoid race condition
async function generateLeadId() {
  const doc = await Counter.findOneAndUpdate(
    { key: 'lead' },
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );
  const count = doc.seq; // integer
  const prefix = randomAlphaNum(5);
  return `${prefix}${String(count).padStart(4, '0')}`; // e.g. A1B2C0001
}

module.exports = generateLeadId;
