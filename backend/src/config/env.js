// The only module that reads process.env. Everything else asks for a
// validated, typed config object, so a missing or malformed variable stops
// the process at boot with one readable list instead of failing later.
const path = require('path');
const dotenv = require('dotenv');
const { z } = require('zod');

const TEST_MONGODB_URI = 'mongodb://127.0.0.1:27028/parksmart-test';
const list = (value) =>
  String(value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
const flag = (fallback) => z.stringbool().default(fallback);
const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);
const optionalUrl = optionalString.pipe(z.url().optional());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  // The worker process serves only /health, on its own port.
  WORKER_PORT: z.coerce.number().int().min(1).max(65535).default(5002),
  // Defaults: debug in development, silent under test, info in production.
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  SLOW_REQUEST_MS: z.coerce.number().int().min(1).default(1500),

  // HTTP hardening. TRUST_PROXY is Express's "trust proxy" setting: a hop
  // count, true/false, or a named range such as "loopback". It defaults to
  // 1 in production (one load balancer in front, as on Render, Railway or
  // Fly) and to loopback elsewhere.
  TRUST_PROXY: optionalString,
  JSON_BODY_LIMIT: z
    .string()
    .trim()
    .regex(/^\d+(b|kb|mb)$/i, 'must look like 100kb or 1mb')
    .default('100kb'),
  RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(15 * 60 * 1000),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(600),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),

  // Required everywhere except NODE_ENV=test, where the suites that need a
  // database set their own and pure unit tests need none.
  MONGODB_URI: optionalString.pipe(
    z
      .string()
      .regex(/^mongodb(\+srv)?:\/\//, 'must be a mongodb:// or mongodb+srv:// URI')
      .optional(),
  ),

  // Optional. Without it the cache is bypassed and rate limits are counted
  // in memory (per instance). redis:// or rediss:// (TLS).
  REDIS_URL: optionalString.pipe(
    z
      .string()
      .regex(/^rediss?:\/\//, 'must be a redis:// or rediss:// URL')
      .optional(),
  ),
  // First segment of every Redis key: <prefix>:v<n>:<domain>:<id>.
  REDIS_KEY_PREFIX: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{1,20}$/, 'must be 1-20 lowercase letters, digits or dashes')
    .default('ps'),

  // Browser origins allowed to call the API with credentials. CLIENT_URL and
  // BETTER_AUTH_TRUSTED_ORIGINS are added to this list.
  CORS_ORIGINS: z.string().default('http://localhost:3000,https://park-smart-eight.vercel.app'),
  CLIENT_URL: optionalUrl,

  BETTER_AUTH_SECRET: optionalString,
  BETTER_AUTH_URL: optionalUrl,
  BETTER_AUTH_TRUSTED_ORIGINS: z.string().default(''),
  BETTER_AUTH_CROSS_SITE_COOKIES: flag(false),
  BETTER_AUTH_MONGO_TRANSACTIONS: flag(false),

  // Signs the address picked in the location form. JWT_SECRET is the legacy name.
  ADDRESS_SELECTION_SECRET: optionalString,
  JWT_SECRET: optionalString,

  EXTERNAL_PARKING_CACHE_TTL_MS: z.coerce.number().int().min(0).default(120000),
  GEOCODING_PROVIDER: z.string().trim().toLowerCase().default('geoapify'),
  GEOCODING_API_KEY: optionalString,
  API_NINJAS_API_KEY: optionalString,

  VERIFICATION_STORAGE_PROVIDER: z.string().trim().toLowerCase().default('local'),
  VERIFICATION_STORAGE_LOCAL_PATH: optionalString,

  CASHFREE_VERIFY_ENABLED: flag(false),
  CASHFREE_CLIENT_ID: optionalString,
  CASHFREE_CLIENT_SECRET: optionalString,
  CASHFREE_VERIFY_BASE_URL: z.url().default('https://sandbox.cashfree.com/verification'),

  // Password for the local seed accounts (scripts/seed.js). Never set in production.
  SEED_PASSWORD: optionalString.pipe(z.string().min(8, 'must be at least 8 characters').optional()),

  // Clerk (Phase 4). Off until CLERK_ENABLED=true; Better Auth keeps
  // signing people in until the frontend moves to Clerk (Phase 5).
  // AUTH_PROVIDER=fake swaps Clerk for an in-memory stand-in in tests and
  // CI; it refuses to run in production.
  AUTH_PROVIDER: z.enum(['clerk', 'fake']).default('clerk'),
  CLERK_SECRET_KEY: optionalString,
  CLERK_PUBLISHABLE_KEY: optionalString,
  // Optional PEM public key: verifies session tokens without fetching JWKS.
  CLERK_JWT_KEY: optionalString,
  CLERK_WEBHOOK_SIGNING_SECRET: optionalString,
  // Origins allowed to have issued a session token (the azp claim).
  // Defaults to the CORS origins.
  CLERK_AUTHORIZED_PARTIES: z.string().default(''),

  // Feature flags for work that lands in later phases. All off by default.
  CLERK_ENABLED: flag(false),
  PAYMENTS_ENABLED: flag(false),
  PASSES_ENABLED: flag(false),
});

// Rules that depend on more than one variable. They read the raw strings so
// they're reported together with the per-variable problems above (zod skips
// refinements once a field has failed).
const crossFieldProblems = (source) => {
  const problems = [];
  const has = (key) => Boolean(String(source[key] ?? '').trim());
  const nodeEnv = String(source.NODE_ENV ?? '').trim() || 'development';
  if (!has('MONGODB_URI') && nodeEnv !== 'test') problems.push({ key: 'MONGODB_URI', message: 'is required' });
  if (nodeEnv === 'production') {
    if (String(source.BETTER_AUTH_SECRET ?? '').trim().length < 32) {
      problems.push({ key: 'BETTER_AUTH_SECRET', message: 'must be at least 32 characters in production' });
    }
    if (!has('ADDRESS_SELECTION_SECRET') && !has('JWT_SECRET')) {
      problems.push({ key: 'ADDRESS_SELECTION_SECRET', message: 'is required in production' });
    }
  }
  const authProvider = String(source.AUTH_PROVIDER ?? '').trim() || 'clerk';
  const clerkEnabled =
    String(source.CLERK_ENABLED ?? '')
      .trim()
      .toLowerCase() === 'true';
  if (authProvider === 'fake' && nodeEnv === 'production') {
    problems.push({ key: 'AUTH_PROVIDER', message: 'fake is for tests and CI only, never production' });
  }
  if (clerkEnabled && authProvider === 'clerk') {
    for (const key of ['CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY']) {
      if (!has(key)) problems.push({ key, message: 'is required when CLERK_ENABLED=true' });
    }
  }
  if (
    String(source.CASHFREE_VERIFY_ENABLED ?? '')
      .trim()
      .toLowerCase() === 'true'
  ) {
    for (const key of ['CASHFREE_CLIENT_ID', 'CASHFREE_CLIENT_SECRET']) {
      if (!has(key)) problems.push({ key, message: 'is required when CASHFREE_VERIFY_ENABLED=true' });
    }
  }
  return problems;
};

class EnvValidationError extends Error {
  /** @param {{ key: string, message: string }[]} problems */
  constructor(problems) {
    super(
      `Invalid environment configuration:\n${problems.map(({ key, message }) => `  - ${key}: ${message}`).join('\n')}`,
    );
    this.name = 'EnvValidationError';
    this.problems = problems;
  }
}

const parseTrustProxy = (value, nodeEnv) => {
  if (value === undefined) return nodeEnv === 'production' ? 1 : 'loopback';
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
};

const deepFreeze = (value) => {
  Object.values(value).forEach((child) => {
    if (child && typeof child === 'object') deepFreeze(child);
  });
  return Object.freeze(value);
};

/**
 * @typedef {object} Config
 * @property {'development'|'test'|'production'} nodeEnv
 * @property {boolean} isProduction
 * @property {boolean} isTest
 * @property {number} port
 * @property {number} workerPort
 * @property {{ level: string, pretty: boolean, slowRequestMs: number }} log
 * @property {string} mongodbUri
 * @property {{ url?: string, keyPrefix: string }} redis
 * @property {{ trustProxy: boolean|number|string, jsonBodyLimit: string, rateLimit: { windowMs: number, max: number, authMax: number } }} http
 * @property {string[]} allowedOrigins browser origins for CORS, Socket.IO and Better Auth
 * @property {{ secret?: string, url: string, crossSiteCookies: boolean, mongoTransactions: boolean }} auth
 * @property {string|undefined} addressSelectionSecret
 * @property {number} externalParkingCacheTtlMs
 * @property {{ provider: string, apiKey?: string }} geocoding
 * @property {{ apiNinjasApiKey?: string }} vehicleCatalog
 * @property {{ provider: string, localPath?: string }} verificationStorage
 * @property {{ enabled: boolean, clientId?: string, clientSecret?: string, baseUrl: string }} cashfree
 * @property {{ password?: string }} seed
 * @property {{ enabled: boolean, provider: 'clerk'|'fake', secretKey?: string, publishableKey?: string, jwtKey?: string, webhookSigningSecret?: string, authorizedParties: string[] }} clerk
 * @property {{ clerk: boolean, payments: boolean, passes: boolean }} features
 */

/**
 * Validate an environment object and return the typed config.
 * Error messages name the variable and the rule, never the value.
 *
 * @param {Record<string, string|undefined>} source
 * @returns {Config}
 * @throws {EnvValidationError}
 */
function parseEnv(source) {
  const result = schema.safeParse(source);
  const problems = [
    ...(result.success
      ? []
      : result.error.issues.map((issue) => ({ key: issue.path.join('.') || '(root)', message: issue.message }))),
    ...crossFieldProblems(source),
  ];
  if (problems.length) throw new EnvValidationError(problems);
  const env = result.data;
  return deepFreeze({
    nodeEnv: env.NODE_ENV,
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    port: env.PORT,
    workerPort: env.WORKER_PORT,
    log: {
      level: env.LOG_LEVEL || { development: 'debug', test: 'silent', production: 'info' }[env.NODE_ENV],
      pretty: env.NODE_ENV === 'development',
      slowRequestMs: env.SLOW_REQUEST_MS,
    },
    mongodbUri: env.MONGODB_URI || TEST_MONGODB_URI,
    redis: { url: env.REDIS_URL, keyPrefix: env.REDIS_KEY_PREFIX },
    http: {
      trustProxy: parseTrustProxy(env.TRUST_PROXY, env.NODE_ENV),
      jsonBodyLimit: env.JSON_BODY_LIMIT.toLowerCase(),
      rateLimit: { windowMs: env.RATE_LIMIT_WINDOW_MS, max: env.RATE_LIMIT_MAX, authMax: env.AUTH_RATE_LIMIT_MAX },
    },
    allowedOrigins: [
      ...new Set([env.CLIENT_URL, ...list(env.CORS_ORIGINS), ...list(env.BETTER_AUTH_TRUSTED_ORIGINS)].filter(Boolean)),
    ],
    auth: {
      secret: env.BETTER_AUTH_SECRET,
      url: env.BETTER_AUTH_URL || `http://localhost:${env.PORT}`,
      crossSiteCookies: env.BETTER_AUTH_CROSS_SITE_COOKIES,
      mongoTransactions: env.BETTER_AUTH_MONGO_TRANSACTIONS,
    },
    addressSelectionSecret: env.ADDRESS_SELECTION_SECRET || env.JWT_SECRET,
    externalParkingCacheTtlMs: env.EXTERNAL_PARKING_CACHE_TTL_MS,
    geocoding: { provider: env.GEOCODING_PROVIDER, apiKey: env.GEOCODING_API_KEY },
    vehicleCatalog: { apiNinjasApiKey: env.API_NINJAS_API_KEY },
    verificationStorage: {
      provider: env.VERIFICATION_STORAGE_PROVIDER,
      localPath: env.VERIFICATION_STORAGE_LOCAL_PATH,
    },
    cashfree: {
      enabled: env.CASHFREE_VERIFY_ENABLED,
      clientId: env.CASHFREE_CLIENT_ID,
      clientSecret: env.CASHFREE_CLIENT_SECRET,
      baseUrl: env.CASHFREE_VERIFY_BASE_URL.replace(/\/$/, ''),
    },
    seed: { password: env.SEED_PASSWORD },
    clerk: {
      enabled: env.CLERK_ENABLED,
      provider: env.AUTH_PROVIDER,
      secretKey: env.CLERK_SECRET_KEY,
      publishableKey: env.CLERK_PUBLISHABLE_KEY,
      // Stored with literal \n in most dashboards' single-line fields.
      jwtKey: env.CLERK_JWT_KEY?.replace(/\\n/g, '\n'),
      webhookSigningSecret: env.CLERK_WEBHOOK_SIGNING_SECRET,
      authorizedParties: list(env.CLERK_AUTHORIZED_PARTIES).length
        ? list(env.CLERK_AUTHORIZED_PARTIES)
        : [
            ...new Set(
              [env.CLIENT_URL, ...list(env.CORS_ORIGINS), ...list(env.BETTER_AUTH_TRUSTED_ORIGINS)].filter(Boolean),
            ),
          ],
    },
    features: { clerk: env.CLERK_ENABLED, payments: env.PAYMENTS_ENABLED, passes: env.PASSES_ENABLED },
  });
}

let cached;

/**
 * Tests never read backend/.env: a developer's file can point at a real
 * database, and a test must not reach it.
 * @param {string | undefined} nodeEnv
 */
const readsDotenv = (nodeEnv) => nodeEnv !== 'test';

/**
 * The process config: backend/.env (if present, never overriding real
 * variables, and never under test) plus process.env, validated once and then
 * cached.
 * @returns {Config}
 */
function getConfig() {
  if (!cached) {
    if (readsDotenv(process.env.NODE_ENV)) dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
    cached = parseEnv(process.env);
  }
  return cached;
}

/**
 * Better Auth identities promoted to super admin on sign-in. Read on every
 * call, not cached, so the bootstrap list can be set after boot (the
 * end-to-end test does this). Removed with Better Auth in Phase 4.
 * @returns {Set<string>}
 */
function bootstrapSuperAdminIds() {
  return new Set(list(process.env.BETTER_AUTH_SUPER_ADMIN_USER_IDS || process.env.BETTER_AUTH_ADMIN_USER_IDS));
}

module.exports = { getConfig, parseEnv, bootstrapSuperAdminIds, EnvValidationError, readsDotenv };
