// MongoDB decides roles and status; the identity providers only mirror them.
// Call this after any role or onboarding change so Better Auth (until it is
// removed) and Clerk's publicMetadata catch up. Both writes are server-side:
// neither needs the acting admin's own sign-in cookie or token.
const { syncAuthIdentityRole } = require('./betterAuthBridge');
const { publicMetadataFor } = require('../src/platform/auth/provisioning');

/**
 * @param {import('mongoose').Document} user the ParkSmart user, already saved
 * @param {{ clerk?: { provider: object } | null, logger?: import('pino').Logger }} [deps]
 */
async function syncIdentityRole(user, { clerk, logger } = {}) {
  if (user.authUserId) await syncAuthIdentityRole(user.authUserId, user.role);
  if (user.clerkId && clerk?.provider) {
    try {
      await clerk.provider.updatePublicMetadata(user.clerkId, publicMetadataFor(user));
    } catch (error) {
      // MongoDB already holds the change; the mirror is best effort.
      logger?.warn({ err: error, userId: String(user._id) }, 'clerk: publicMetadata mirror failed');
    }
  }
}

module.exports = { syncIdentityRole };
