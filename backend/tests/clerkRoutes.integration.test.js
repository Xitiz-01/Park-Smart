const test = require('node:test');
const assert = require('node:assert/strict');

const TEST_DB_NAME = 'parksmart-clerk-routes-test';
const mongoBase = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27028';
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = `${mongoBase.replace(/\/$/, '')}/${TEST_DB_NAME}`;
process.env.BETTER_AUTH_SECRET = 'parksmart-better-auth-test-secret-32-characters-minimum';

const mongoose = require('mongoose');
const request = require('supertest');
const { parseEnv } = require('../src/config/env');
const { createApp } = require('../src/app');
const { createFakeAuthProvider } = require('../src/platform/auth/providers');
const { closeBetterAuth } = require('../auth/betterAuthBridge');
const { createSocketAuthenticator } = require('../middleware/authMiddleware');
const { grantRole } = require('../services/adminGrant');
const { migrateUsersToClerk, maskEmail } = require('../services/clerkMigration');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const VendorProfile = require('../models/VendorProfile');
const VendorVerification = require('../models/VendorVerification');
const { SIGNING_SECRET, clerkUser } = require('./helpers/clerk');

const config = parseEnv({
  NODE_ENV: 'test',
  MONGODB_URI: process.env.MONGODB_URI,
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  CLERK_ENABLED: 'true',
  AUTH_PROVIDER: 'fake',
  CLERK_WEBHOOK_SIGNING_SECRET: SIGNING_SECRET,
});
const healthChecks = { mongo: async () => true };
// bcrypt digests of no real password; the shape is all the migration checks.
const BCRYPT_A = `$2b$12$${'a'.repeat(53)}`;
const BCRYPT_B = `$2a$10$${'b'.repeat(53)}`;

let fake;
let app;
let tokens;
let users;

const as = (role, method, path) => {
  const call = request(app)[method](path);
  return role ? call.set('Authorization', `Bearer ${tokens[role]}`) : call;
};

const vendorProfileFor = (userId, status) =>
  VendorProfile.create({
    userId,
    businessName: 'Lot Co',
    businessType: 'parking',
    phone: '9800000000',
    address: '1 Main Road',
    city: 'Pune',
    state: 'MH',
    pincode: '411001',
    ...status,
  });

/** A Clerk user who has signed in once, with the role set in MongoDB. */
async function signedIn(role) {
  const id = `user_${role}`;
  fake.addUser(clerkUser(id));
  const token = fake.signIn(id);
  assert.equal((await request(app).get('/api/v1/me').set('Authorization', `Bearer ${token}`)).status, 200);
  const user = await User.findOneAndUpdate({ clerkId: id }, { role }, { returnDocument: 'after' });
  return { token, user };
}

test.before(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await mongoose.connection.dropDatabase();
  await mongoose.connection.syncIndexes();
});

test.beforeEach(async () => {
  await Promise.all([User, AuditLog, VendorProfile, VendorVerification].map((model) => model.deleteMany({})));
  await mongoose.connection.db.collection('user').deleteMany({});
  await mongoose.connection.db.collection('account').deleteMany({});
  fake = createFakeAuthProvider({ nodeEnv: 'test', webhookSigningSecret: SIGNING_SECRET });
  app = createApp({ config, healthChecks, redis: null, authProvider: fake });
  tokens = {};
  users = {};
  for (const role of ['customer', 'vendor', 'admin', 'super_admin']) {
    const { token, user } = await signedIn(role);
    tokens[role] = token;
    users[role] = user;
  }
  const profile = await vendorProfileFor(users.vendor._id, { verificationStatus: 'approved', vendorStatus: 'active' });
  await VendorVerification.create({ vendor: profile._id, overallStatus: 'VERIFIED', bankStatus: 'VERIFIED' });
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await closeBetterAuth();
});

test('role matrix: every role signed in with Clerk gets exactly the access it had before', async () => {
  const routes = [
    ['get', '/api/v1/me', { customer: 200, vendor: 200, admin: 200, super_admin: 200 }],
    ['get', '/api/v1/account/profile', { customer: 200, vendor: 200, admin: 200, super_admin: 200 }],
    ['get', '/api/v1/bookings/my', { customer: 200, vendor: 200, admin: 200, super_admin: 200 }],
    ['get', '/api/v1/vehicles', { customer: 200, vendor: 200, admin: 200, super_admin: 200 }],
    ['get', '/api/v1/vendors/dashboard', { customer: 403, vendor: 200, admin: 403, super_admin: 403 }],
    ['get', '/api/v1/bookings', { customer: 403, vendor: 403, admin: 200, super_admin: 200 }],
    ['get', '/api/v1/admin/users', { customer: 403, vendor: 403, admin: 200, super_admin: 200 }],
    ['get', '/api/v1/admin/vendors', { customer: 403, vendor: 403, admin: 200, super_admin: 200 }],
    ['get', '/api/v1/admin/vendor-verifications', { customer: 403, vendor: 403, admin: 200, super_admin: 200 }],
  ];
  const actual = {};
  const expected = {};
  for (const [method, path, byRole] of routes) {
    expected[path] = { anonymous: 401, ...byRole };
    actual[path] = { anonymous: (await as(null, method, path)).status };
    for (const role of Object.keys(byRole)) actual[path][role] = (await as(role, method, path)).status;
  }
  assert.deepEqual(actual, expected);
});

test('/me is the authoritative profile: role, status, onboarding, permissions and payout eligibility', async () => {
  const vendor = await as('vendor', 'get', '/api/v1/me');
  assert.equal(vendor.status, 200);
  assert.equal(vendor.body.user.role, 'vendor');
  assert.equal(vendor.body.user.status, 'active');
  assert.equal(vendor.body.signedInWith, 'clerk');
  assert.ok(vendor.body.permissions.includes('slot:manage-own'));
  assert.deepEqual(vendor.body.vendor, {
    businessName: 'Lot Co',
    verificationStatus: 'approved',
    vendorStatus: 'active',
    approved: true,
    verification: { overallStatus: 'VERIFIED', bankStatus: 'VERIFIED', payoutEligible: true },
  });

  await VendorVerification.updateOne({}, { bankStatus: 'PENDING' });
  assert.equal((await as('vendor', 'get', '/api/v1/me')).body.vendor.verification.payoutEligible, false);

  const customer = await as('customer', 'get', '/api/v1/me');
  assert.equal(customer.body.vendor, null);
  assert.deepEqual(customer.body.user.onboarding, { intendedRole: 'customer', state: 'complete' });
  assert.ok(!customer.body.permissions.includes('user:list'));

  await User.updateOne({ _id: users.customer._id }, { isActive: false });
  const suspended = await as('customer', 'get', '/api/v1/me');
  assert.equal(suspended.status, 403);
  assert.equal(suspended.body.error.code, 'ACCOUNT_SUSPENDED', 'the website shows its Suspended screen on this code');
  // The deprecated /api alias serves it too, marked as such.
  const alias = await as('admin', 'get', '/api/me');
  assert.equal(alias.status, 200);
  assert.equal(alias.headers.deprecation, 'true');
});

test('admins signed in with Clerk change roles and approve vendors; Clerk metadata follows MongoDB', async () => {
  const promoted = await as('super_admin', 'patch', `/api/v1/admin/users/${users.customer._id}/role`).send({
    role: 'admin',
  });
  assert.equal(promoted.status, 200);
  assert.equal((await User.findById(users.customer._id)).role, 'admin');
  assert.deepEqual(fake.metadataUpdates.at(-1), {
    userId: 'user_customer',
    publicMetadata: { role: 'admin', onboardingState: 'complete', intendedRole: 'customer' },
  });

  // A Better Auth account changed by a Clerk-signed-in admin: Better Auth's
  // copy of the role is updated server-side, without the admin's cookie.
  const authUserId = new mongoose.Types.ObjectId();
  await mongoose.connection.db
    .collection('user')
    .insertOne({ _id: authUserId, email: 'legacy@example.com', role: 'user' });
  const legacy = await User.create({
    authUserId: String(authUserId),
    name: 'Legacy',
    email: 'legacy@example.com',
    phone: '9800000005',
  });
  const legacyPromoted = await as('super_admin', 'patch', `/api/v1/admin/users/${legacy._id}/role`).send({
    role: 'admin',
  });
  assert.equal(legacyPromoted.status, 200);
  assert.equal((await mongoose.connection.db.collection('user').findOne({ _id: authUserId })).role, 'admin');

  // A vendor applicant who signed up with Clerk is approved.
  fake.addUser(clerkUser('user_applicant', { intendedRole: 'vendor' }));
  const applicantToken = fake.signIn('user_applicant');
  await request(app).get('/api/v1/me').set('Authorization', `Bearer ${applicantToken}`);
  const applicant = await User.findOne({ clerkId: 'user_applicant' });
  const profile = await vendorProfileFor(applicant._id, { verificationStatus: 'pending', vendorStatus: 'pending' });
  const approved = await as('admin', 'patch', `/api/v1/admin/vendors/${profile._id}/approve`);
  assert.equal(approved.status, 200);
  const after = await User.findById(applicant._id).lean();
  assert.equal(after.role, 'vendor');
  assert.equal(after.onboarding.state, 'complete');
  assert.deepEqual(fake.metadataUpdates.at(-1).publicMetadata, {
    role: 'vendor',
    onboardingState: 'complete',
    intendedRole: 'vendor',
  });
  const dashboard = await request(app)
    .get('/api/v1/vendors/dashboard')
    .set('Authorization', `Bearer ${applicantToken}`);
  assert.equal(dashboard.status, 200);

  // A user who has never signed in has nothing to change yet.
  const stranger = await User.create({ name: 'S', email: 's@example.com', phone: '9800000006' });
  assert.equal(
    (await as('super_admin', 'patch', `/api/v1/admin/users/${stranger._id}/role`).send({ role: 'admin' })).status,
    409,
  );
});

test('a Clerk user updates their profile without a Better Auth sign-in', async () => {
  const response = await as('customer', 'put', '/api/v1/account/profile').send({
    name: 'Renamed',
    phone: '9811111111',
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.user.name, 'Renamed');
  assert.equal(response.body.user.clerkId, 'user_customer');
});

test('socket handshake: a Clerk token joins the user and role rooms; anything else is refused', async () => {
  const authenticate = createSocketAuthenticator(() => app.get('clerk'));
  const socketWith = (auth, headers = {}) => {
    const socket = { handshake: { auth }, request: { headers }, rooms: [] };
    socket.join = (rooms) => socket.rooms.push(...rooms);
    return socket;
  };
  const run = (socket, guard = authenticate) =>
    new Promise((resolve) => {
      guard(socket, (error) => resolve(error || null));
    });

  const vendor = socketWith({ token: tokens.vendor });
  assert.equal(await run(vendor), null);
  assert.deepEqual(vendor.rooms, [`user:${users.vendor._id}`, 'role:vendor']);
  assert.equal(vendor.user.role, 'vendor');
  assert.equal(vendor.auth.provider, 'clerk');

  assert.match((await run(socketWith({ token: 'fake_forged' }))).message, /Authentication required/);
  assert.match((await run(socketWith({}))).message, /Authentication required/);
  await User.updateOne({ _id: users.customer._id }, { isActive: false });
  assert.match((await run(socketWith({ token: tokens.customer }))).message, /Authentication required/);
  // With Clerk off the token is ignored and only a Better Auth cookie counts.
  const clerkOff = createSocketAuthenticator(() => null);
  assert.match((await run(socketWith({ token: tokens.vendor }), clerkOff)).message, /Authentication required/);
});

test('admin:grant is a dry run until applied, refuses vendors, and is audited', async () => {
  const clerk = app.get('clerk');
  const dry = await grantRole({ email: 'USER_customer@example.com', role: 'admin', clerk });
  assert.deepEqual(dry, {
    email: 'user_customer@example.com',
    from: 'customer',
    to: 'admin',
    changed: true,
    applied: false,
  });
  assert.equal((await User.findById(users.customer._id)).role, 'customer');
  assert.equal(await AuditLog.countDocuments(), 0);

  const applied = await grantRole({ email: 'user_customer@example.com', role: 'super_admin', apply: true, clerk });
  assert.equal(applied.applied, true);
  assert.equal((await User.findById(users.customer._id)).role, 'super_admin');
  const audit = await AuditLog.findOne({ action: 'admin:grant' }).lean();
  assert.deepEqual(audit.details, { from: 'customer', to: 'super_admin' });
  assert.equal(String(audit.targetUserId), String(users.customer._id));
  assert.equal(fake.metadataUpdates.at(-1).publicMetadata.role, 'super_admin');

  await assert.rejects(grantRole({ email: 'user_vendor@example.com', role: 'admin', apply: true }), /is a vendor/);
  await assert.rejects(grantRole({ email: 'user_admin@example.com', role: 'vendor' }), /--role must be one of/);
  await assert.rejects(grantRole({ email: 'nobody@example.com', role: 'admin' }), /No ParkSmart account/);
  const again = await grantRole({ email: 'user_customer@example.com', role: 'super_admin', apply: true, clerk });
  assert.equal(again.changed, false);
  assert.equal(await AuditLog.countDocuments(), 1);
});

test('migration: links or imports every account, keeps bcrypt passwords, and is safe to re-run', async () => {
  const { db } = mongoose.connection;
  // A Better Auth account with its bcrypt credential.
  const baId = new mongoose.Types.ObjectId();
  await db.collection('user').insertOne({ _id: baId, email: 'ba@example.com', emailVerified: true });
  await db.collection('account').insertOne({ userId: baId, providerId: 'credential', password: BCRYPT_A });
  await User.create({ authUserId: String(baId), name: 'Bea Ali Khan', email: 'ba@example.com', phone: '9800000010' });
  // An older account: the bcrypt digest is on the ParkSmart user itself.
  await User.create({
    name: 'Old',
    email: 'old@example.com',
    phone: '9800000011',
    password: BCRYPT_B,
    isActive: false,
  });
  // No usable password, and an unrecognised hash.
  await User.create({ name: 'None', email: 'none@example.com', phone: '9800000012' });
  await User.create({ name: 'Odd', email: 'odd@example.com', phone: '9800000013', password: 'salt:abcdef' });
  // Someone who already has a Clerk user with this email: linked, not duplicated.
  fake.addUser(clerkUser('user_existing', { email: 'linked@example.com' }));
  const linkedUser = await User.create({
    name: 'Link',
    email: 'linked@example.com',
    phone: '9800000014',
    role: 'admin',
  });

  const lines = [];
  const dry = await migrateUsersToClerk({ db, provider: fake, throttleMs: 0, log: (line) => lines.push(line) });
  assert.deepEqual(dry, {
    alreadyLinked: 4,
    considered: 5,
    linked: 1,
    created: 4,
    withPassword: 2,
    withoutPassword: 3,
    unsupportedHash: 1,
    failed: 0,
  });
  assert.equal(await User.countDocuments({ clerkId: { $exists: false } }), 5, 'a dry run writes nothing');
  assert.equal(fake.createdUsers.length, 0);
  assert.ok(
    lines.every((line) => !line.includes('ba@example.com')),
    'emails are printed masked',
  );
  assert.ok(lines.some((line) => line.includes(maskEmail('ba@example.com'))));

  const applied = await migrateUsersToClerk({ db, provider: fake, apply: true, throttleMs: 0 });
  assert.equal(applied.created, 4);
  assert.equal(applied.linked, 1);
  assert.equal(await User.countDocuments({ clerkId: { $exists: false } }), 0);
  assert.equal((await User.findById(linkedUser._id)).clerkId, 'user_existing');
  assert.deepEqual(fake.metadataUpdates.at(-1), {
    userId: 'user_existing',
    publicMetadata: { role: 'admin', onboardingState: 'complete', intendedRole: 'customer' },
  });

  const byEmail = Object.fromEntries(fake.createdUsers.map(({ params }) => [params.emailAddress[0], params]));
  assert.equal(byEmail['ba@example.com'].passwordDigest, BCRYPT_A);
  assert.equal(byEmail['ba@example.com'].passwordHasher, 'bcrypt');
  assert.deepEqual(byEmail['ba@example.com'].emailAddressIdentificationStatus, ['verified']);
  assert.equal(byEmail['ba@example.com'].firstName, 'Bea');
  assert.equal(byEmail['ba@example.com'].lastName, 'Ali Khan');
  assert.equal(byEmail['old@example.com'].passwordDigest, BCRYPT_B);
  assert.equal(byEmail['old@example.com'].banned, true, 'a deactivated account stays blocked');
  assert.deepEqual(byEmail['old@example.com'].emailAddressIdentificationStatus, ['reserved']);
  assert.equal(byEmail['none@example.com'].skipPasswordRequirement, true);
  assert.equal(byEmail['none@example.com'].passwordDigest, undefined);
  assert.equal(byEmail['odd@example.com'].passwordDigest, undefined, 'an unknown hash is never sent as bcrypt');
  assert.ok(Object.values(byEmail).every((params) => params.externalId && params.publicMetadata.role));

  const audit = await AuditLog.findOne({ action: 'auth:migrate-better-auth' }).lean();
  assert.equal(audit.details.created, 4);
  const rerun = await migrateUsersToClerk({ db, provider: fake, apply: true, throttleMs: 0 });
  assert.equal(rerun.considered, 0);
  assert.equal(fake.createdUsers.length, 4);

  // The imported accounts sign in through Clerk as themselves.
  const imported = fake.createdUsers.find(({ params }) => params.emailAddress[0] === 'ba@example.com');
  const me = await request(app)
    .get('/api/v1/me')
    .set('Authorization', `Bearer ${fake.signIn(imported.id)}`);
  assert.equal(me.body.user.email, 'ba@example.com');

  await assert.rejects(migrateUsersToClerk({ db, apply: true }), /needs Clerk keys/);
});
