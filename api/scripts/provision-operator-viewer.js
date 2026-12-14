'use strict';

// Run inside the API deployment with OPERATOR_EMAIL. Never adopt a viewer
// found by email, copy a password or issue a registration reward.
const mongoose = require('mongoose');
const { randomBytes } = require('node:crypto');
const Admin = require('../models/Admin');
const User = require('../models/User');

async function provisionViewer(email) {
  if (!email || typeof email !== 'string') throw new Error('OPERATOR_EMAIL is required');
  const admin = await Admin.findOne({ email: email.trim().toLowerCase(), isActive: { $ne: false } })
    .select('email name').lean();
  if (!admin) throw new Error('Active administrator required');
  const existing = await User.findOne({ $or: [{ operatorId: admin._id }, { email: admin.email }] }).lean();
  if (existing) {
    if (String(existing.operatorId) === String(admin._id) && existing.email === admin.email) return 'already linked';
    throw new Error('Existing viewer cannot be linked automatically');
  }
  await User.create({
    operatorId: admin._id, email: admin.email, name: admin.name,
    emailVerified: false, referralCode: 'REF' + randomBytes(8).toString('hex'),
  });
  return 'created';
}

module.exports = { provisionViewer };

if (require.main === module) {
  mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
    .then(() => provisionViewer(process.env.OPERATOR_EMAIL))
    .then((result) => console.log('Operator viewer:', result))
    .catch(() => {
      console.error('Provisioning failed. Check deployment, active administrator and viewer conflicts.');
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}
