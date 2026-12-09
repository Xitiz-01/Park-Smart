const mongoose = require('mongoose');

// Append-only record of privileged operations run outside the request path
// (ops scripts such as admin:grant and the Clerk migration). Never updated.
const auditLogSchema = new mongoose.Schema(
  {
    action: { type: String, required: true, index: true },
    actor: { type: String, required: true },
    targetUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

module.exports = mongoose.model('AuditLog', auditLogSchema);
