/**
 * Migration script: Normalize email and phone in leads collection
 * 
 * Purpose: Lowercase all emails and remove non-digit chars from phone numbers
 * so duplicate checks work correctly going forward.
 * 
 * Usage: node scripts/migrate-normalize-leads.js
 */

require('dotenv').config();
const mongoose = require('mongoose');

// Connect to MongoDB
mongoose.connect(process.env.MONGO_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true
})
.then(async () => {
  console.log('✅ Connected to MongoDB');
  
  const db = mongoose.connection.db;
  const leadsCollection = db.collection('leads');
  
  // Step 1: Normalize emails
  console.log('\n📧 Normalizing emails...');
  try {
    const emailResults = await leadsCollection.updateMany(
      { 'payload.email': { $exists: true, $ne: null } },
      [
        {
          $set: {
            'payload.email': {
              $toLower: '$payload.email'
            }
          }
        }
      ]
    );
    console.log(`✅ Updated ${emailResults.modifiedCount} documents with normalized emails`);
  } catch (err) {
    console.error('❌ Error normalizing emails:', err.message);
  }
  
  // Step 2: Normalize phones (remove non-digits)
  console.log('\n📱 Normalizing phones...');
  try {
    // Fetch all documents with phone
    const docsWithPhone = await leadsCollection.find({
      'payload.phone': { $exists: true, $ne: null }
    }).toArray();
    
    let phoneUpdatedCount = 0;
    for (const doc of docsWithPhone) {
      if (doc.payload && doc.payload.phone) {
        const normalized = String(doc.payload.phone).replace(/\D/g, '');
        if (normalized !== String(doc.payload.phone)) {
          await leadsCollection.updateOne(
            { _id: doc._id },
            { $set: { 'payload.phone': normalized } }
          );
          phoneUpdatedCount++;
        }
      }
    }
    console.log(`✅ Updated ${phoneUpdatedCount} documents with normalized phones`);
  } catch (err) {
    console.error('❌ Error normalizing phones:', err.message);
  }
  
  // Step 3: Summary
  console.log('\n📊 Migration Summary:');
  const totalLeads = await leadsCollection.countDocuments();
  console.log(`Total leads in collection: ${totalLeads}`);
  
  // Sample a few documents to verify
  const samples = await leadsCollection.find().limit(3).toArray();
  console.log('\nSample normalized documents:');
  samples.forEach((doc, idx) => {
    console.log(`  ${idx + 1}. leadID: ${doc.leadID}, email: ${doc.payload?.email}, phone: ${doc.payload?.phone}`);
  });
  
  console.log('\n✅ Migration complete! Signup duplicate checks should now work.');
  process.exit(0);
})
.catch(err => {
  console.error('❌ Connection failed:', err.message);
  process.exit(1);
});
