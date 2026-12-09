#!/usr/bin/env node
// Grant admin or super_admin to an existing account.
//
//   npm run admin:grant -- --email someone@example.com --role admin
//   npm run admin:grant -- --email someone@example.com --role admin --apply --confirm-db=<database>
//
// Dry run by default. --apply needs --confirm-db naming the database the
// script connected to, so it can't write to the wrong one by accident.
// Updates MongoDB (the authority), then Better Auth and, when Clerk keys
// are set, Clerk's publicMetadata, and records an AuditLog entry.
const mongoose = require('mongoose');
const { getConfig } = require('../src/config/env');
const { createClerkAuthProvider } = require('../src/platform/auth/providers');
const { closeBetterAuth } = require('../auth/betterAuthBridge');
const { grantRole } = require('../services/adminGrant');

const option = (argv, name) => argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const valueAfter = (argv, name) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : option(argv, name);
};

/** Clerk for ops scripts: the keys are enough, CLERK_ENABLED isn't needed. */
const clerkForScripts = (config) =>
  config.clerk.secretKey && config.clerk.publishableKey ? { provider: createClerkAuthProvider(config.clerk) } : null;

async function main(argv = process.argv.slice(2)) {
  const config = getConfig();
  const apply = argv.includes('--apply');
  await mongoose.connect(config.mongodbUri, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
  const database = mongoose.connection.name;
  if (apply && option(argv, 'confirm-db') !== database) {
    throw new Error(`Refusing to write: pass --confirm-db=${database} after checking the target database`);
  }
  const result = await grantRole({
    email: valueAfter(argv, 'email'),
    role: valueAfter(argv, 'role'),
    apply,
    clerk: clerkForScripts(config),
  });
  console.log(`admin:grant ${apply ? 'APPLY' : 'DRY RUN'} on "${database}":`, result);
  if (!apply && result.changed) console.log(`No data changed. Re-run with --apply --confirm-db=${database}.`);
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await mongoose.disconnect();
      await closeBetterAuth();
    });
}

module.exports = { clerkForScripts, option, valueAfter };
