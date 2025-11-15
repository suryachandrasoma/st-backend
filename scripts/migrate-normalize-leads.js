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
      { email: { $exists: true, $ne: null } },
      [
        {
          $set: {
            email: {
              $toLower: '$email'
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
    // Fetch all documents with mobileNumbers array
    const docsWithMobile = await leadsCollection.find({
      mobileNumbers: { $exists: true, $ne: [] }
    }).toArray();
    
    let phoneUpdatedCount = 0;
    for (const doc of docsWithMobile) {
      if (Array.isArray(doc.mobileNumbers) && doc.mobileNumbers.length) {
        const normalizedArr = doc.mobileNumbers.map(m => String(m || '').replace(/\D/g, ''));
        const changed = normalizedArr.some((v, i) => v !== String(doc.mobileNumbers[i] || ''));
        if (changed) {
          await leadsCollection.updateOne({ _id: doc._id }, { $set: { mobileNumbers: normalizedArr } });
          phoneUpdatedCount++;
        }
      }
    }
    console.log(`✅ Updated ${phoneUpdatedCount} documents with normalized mobile numbers`);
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
    console.log(`  ${idx + 1}. leadID: ${doc.leadID}, email: ${doc.email}, mobileNumbers: ${Array.isArray(doc.mobileNumbers) ? doc.mobileNumbers.join(',') : ''}`);
  });
  
  console.log('\n✅ Migration complete! Signup duplicate checks should now work.');
  process.exit(0);
})
.catch(err => {
  console.error('❌ Connection failed:', err.message);
  process.exit(1);
});
