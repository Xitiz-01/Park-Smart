// Moves existing ParkSmart accounts to Clerk. For each account without a
// clerkId: link it to the Clerk user with the same email, or create one.
// Passwords travel as their existing bcrypt digests (ParkSmart's Better
// Auth and the older accounts both hash with bcrypt), which Clerk verifies
// natively, so people keep their passwords. Accounts without a usable
// digest are created without a password and sign in with an email code.
//
// Dry run unless apply is set. Safe to re-run: linked accounts are skipped.
const { ObjectId } = require('mongodb');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { publicMetadataFor } = require('../src/platform/auth/provisioning');

const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** a***@example.com: enough to recognise an account in a log, no more. */
const maskEmail = (email) => {
  const [local, domain] = String(email).split('@');
  return `${local.slice(0, 1)}***@${domain || '?'}`;
};

const splitName = (name = '') => {
  const [firstName, ...rest] = String(name).trim().split(/\s+/);
  return { firstName: firstName || undefined, lastName: rest.join(' ') || undefined };
};

const idVariants = (id) => (ObjectId.isValid(id) ? [new ObjectId(id), String(id)] : [String(id)]);

/** The Better Auth record and credential digest behind a ParkSmart user. */
async function legacyIdentity(db, user) {
  if (!user.authUserId) return { authUser: null, digest: user.password || null };
  const ids = idVariants(user.authUserId);
  const [authUser, account] = await Promise.all([
    db.collection('user').findOne({ _id: { $in: ids } }),
    db.collection('account').findOne({ userId: { $in: ids }, providerId: 'credential' }),
  ]);
  return { authUser, digest: account?.password || user.password || null };
}

/**
 * @param {{ db: import('mongodb').Db, provider?: object | null, apply?: boolean,
 *   throttleMs?: number, actor?: string, log?: (line: string) => void }} options
 */
async function migrateUsersToClerk({
  db,
  provider = null,
  apply = false,
  throttleMs = 250,
  actor = 'script:auth:migrate-better-auth',
  log = () => {},
}) {
  if (apply && !provider) throw new Error('Applying needs Clerk keys (CLERK_SECRET_KEY, CLERK_PUBLISHABLE_KEY)');
  const summary = {
    alreadyLinked: await User.countDocuments({ clerkId: { $exists: true } }),
    considered: 0,
    linked: 0,
    created: 0,
    withPassword: 0,
    withoutPassword: 0,
    unsupportedHash: 0,
    failed: 0,
  };
  const users = await User.find({ clerkId: { $exists: false } })
    .select('+password')
    .sort({ _id: 1 });

  for (const user of users) {
    summary.considered += 1;
    const { authUser, digest } = await legacyIdentity(db, user);
    const bcrypt = typeof digest === 'string' && BCRYPT.test(digest);
    if (bcrypt) summary.withPassword += 1;
    else summary.withoutPassword += 1;
    if (digest && !bcrypt) summary.unsupportedHash += 1;

    try {
      const existingId = provider ? await provider.findUserIdByEmail(user.email) : null;
      const action = existingId ? 'link' : provider ? 'create' : 'create-or-link';
      log(
        `${apply ? 'apply' : 'plan '} ${action.padEnd(14)} ${maskEmail(user.email)} role=${user.role} password=${bcrypt ? 'bcrypt' : 'none'}`,
      );
      if (!apply) {
        if (action === 'link') summary.linked += 1;
        if (action === 'create') summary.created += 1;
        continue;
      }

      const clerkId =
        existingId ||
        (await provider.createUser({
          email: user.email,
          emailVerified: Boolean(authUser?.emailVerified || user.emailVerified),
          ...splitName(user.name),
          ...(bcrypt && { passwordDigest: digest, passwordHasher: 'bcrypt' }),
          externalId: String(user._id),
          publicMetadata: publicMetadataFor(user),
          banned: user.isActive === false,
        }));
      if (existingId) await provider.updatePublicMetadata(existingId, publicMetadataFor(user));
      await User.updateOne({ _id: user._id, clerkId: { $exists: false } }, { $set: { clerkId } });
      if (existingId) summary.linked += 1;
      else summary.created += 1;
    } catch (error) {
      summary.failed += 1;
      log(`failed         ${maskEmail(user.email)}: ${error.errors?.[0]?.message || error.message}`);
    }
    if (provider && throttleMs) await sleep(throttleMs);
  }

  if (apply) await AuditLog.create({ action: 'auth:migrate-better-auth', actor, details: summary });
  return summary;
}

module.exports = { migrateUsersToClerk, maskEmail, BCRYPT };
