// Grants admin or super_admin. Admin roles are never self-service: they come
// from this script (run by an operator against a confirmed database) or
// from an existing super_admin in the admin UI. Dry run unless apply is set.
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { syncIdentityRole } = require('../auth/identitySync');

const GRANTABLE = ['admin', 'super_admin'];

/**
 * @param {{ email: string, role: string, apply?: boolean, actor?: string,
 *   clerk?: { provider: object } | null, logger?: import('pino').Logger }} options
 * @returns {Promise<{ email: string, from: string, to: string, changed: boolean, applied: boolean }>}
 */
async function grantRole({ email, role, apply = false, actor = 'script:admin:grant', clerk = null, logger }) {
  if (!GRANTABLE.includes(role)) throw new Error(`--role must be one of ${GRANTABLE.join(', ')}`);
  const address = String(email || '')
    .trim()
    .toLowerCase();
  if (!address) throw new Error('--email is required');
  const user = await User.findOne({ email: address });
  if (!user) throw new Error(`No ParkSmart account uses ${address}`);
  if (user.role === 'vendor') {
    throw new Error('This account is a vendor; suspend or reject the vendor first, then grant the admin role');
  }

  const plan = { email: address, from: user.role, to: role, changed: user.role !== role, applied: false };
  if (!plan.changed || !apply) return plan;

  user.role = role;
  await user.save();
  await AuditLog.create({
    action: 'admin:grant',
    actor,
    targetUserId: user._id,
    details: { from: plan.from, to: role },
  });
  await syncIdentityRole(user, { clerk, logger });
  return { ...plan, applied: true };
}

module.exports = { grantRole, GRANTABLE };
