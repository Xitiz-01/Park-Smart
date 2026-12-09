#!/usr/bin/env node
// Link or import every ParkSmart account into Clerk (see services/clerkMigration.js).
//
//   npm run auth:migrate-better-auth                                   # dry run
//   npm run auth:migrate-better-auth -- --apply --confirm-db=<database>
//
// The dry run reads MongoDB and, when Clerk keys are set, looks up which
// emails Clerk already has; it writes nothing. Emails are printed masked.
const mongoose = require('mongoose');
const { getConfig } = require('../src/config/env');
const { migrateUsersToClerk } = require('../services/clerkMigration');
const { clerkForScripts, option } = require('./adminGrant');

async function main(argv = process.argv.slice(2)) {
  const config = getConfig();
  const apply = argv.includes('--apply');
  await mongoose.connect(config.mongodbUri, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
  const database = mongoose.connection.name;
  if (apply && option(argv, 'confirm-db') !== database) {
    throw new Error(`Refusing to write: pass --confirm-db=${database} after checking the target database`);
  }
  const clerk = clerkForScripts(config);
  console.log(
    `Better Auth -> Clerk: ${apply ? 'APPLY' : 'DRY RUN'} on "${database}"${clerk ? '' : ' (no Clerk keys: no lookups)'}`,
  );
  const summary = await migrateUsersToClerk({
    db: mongoose.connection.db,
    provider: clerk?.provider,
    apply,
    log: (line) => console.log(`  ${line}`),
  });
  console.log('Summary:', summary);
  if (!apply) console.log(`No data changed. Re-run with --apply --confirm-db=${database} after reviewing this.`);
  if (summary.failed) process.exitCode = 1;
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}
