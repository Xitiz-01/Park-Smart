const test = require('node:test');
const assert = require('node:assert/strict');

const TEST_DB_NAME = 'parksmart-slot-privacy-test';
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
const User = require('../models/User');
const Vehicle = require('../models/Vehicle');
const ParkingSlot = require('../models/ParkingSlot');
const Booking = require('../models/Booking');
const { SIGNING_SECRET, clerkUser } = require('./helpers/clerk');

const config = parseEnv({
  NODE_ENV: 'test',
  MONGODB_URI: process.env.MONGODB_URI,
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  CLERK_ENABLED: 'true',
  AUTH_PROVIDER: 'fake',
  CLERK_WEBHOOK_SIGNING_SECRET: SIGNING_SECRET,
});

// Booking fields that must never reach anyone but the booking's owner, its
// operator and admins.
const PRIVATE_BOOKING_FIELDS = ['bookingCode', 'reservationToken', 'totalAmount', 'user', 'vehicle', 'startTime'];

/** Records what the app sends, and to whom: `null` means every connected socket. */
function recordingIo() {
  const sent = [];
  const emitTo = (rooms) => ({
    to: (more) => emitTo([...rooms, ...[].concat(more)]),
    emit: (event, payload) => sent.push({ rooms, event, payload: JSON.parse(JSON.stringify(payload)) }),
  });
  return {
    sent,
    emit: (event, payload) => sent.push({ rooms: null, event, payload: JSON.parse(JSON.stringify(payload)) }),
    to: (rooms) => emitTo([].concat(rooms)),
  };
}

let app;
let io;
let tokens;
let users;

const as = (role, method, path) => request(app)[method](path).set('Authorization', `Bearer ${tokens[role]}`);

test.before(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await mongoose.connection.dropDatabase();
  await mongoose.connection.syncIndexes();
});

test.beforeEach(async () => {
  await Promise.all([User, Vehicle, ParkingSlot, Booking].map((model) => model.deleteMany({})));
  const fake = createFakeAuthProvider({ nodeEnv: 'test', webhookSigningSecret: SIGNING_SECRET });
  app = createApp({ config, healthChecks: { mongo: async () => true }, redis: null, authProvider: fake });
  io = recordingIo();
  app.set('io', io);
  tokens = {};
  users = {};
  for (const role of ['customer', 'other', 'admin']) {
    const id = `user_${role}`;
    fake.addUser(clerkUser(id));
    tokens[role] = fake.signIn(id);
    assert.equal((await request(app).get('/api/v1/me').set('Authorization', `Bearer ${tokens[role]}`)).status, 200);
    users[role] = await User.findOneAndUpdate(
      { clerkId: id },
      { role: role === 'admin' ? 'admin' : 'customer' },
      { returnDocument: 'after' },
    );
  }
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await closeBetterAuth();
});

/** A slot with the customer's booking on it, as the legacy booking flow leaves it. */
async function bookedSlot() {
  const vehicle = await Vehicle.create({
    user: users.customer._id,
    licensePlate: 'MH12AB1234',
    vehicleType: 'car',
    make: 'Test',
    model: 'Car',
  });
  const slot = await ParkingSlot.create({
    slotNumber: 'A-1',
    vehicleType: 'car',
    pricePerHour: 40,
    status: 'reserved',
  });
  const startTime = new Date(Date.now() + 60 * 60 * 1000);
  const booking = await Booking.create({
    user: users.customer._id,
    slot: slot._id,
    bookingType: 'legacy',
    vehicleType: 'car',
    vehicle: vehicle._id,
    startTime,
    expectedEndTime: new Date(startTime.getTime() + 2 * 60 * 60 * 1000),
    totalAmount: 80,
    status: 'upcoming',
    reservationToken: 'reservation-token-that-must-stay-private',
  });
  slot.currentBooking = booking._id;
  await slot.save();
  return { slot, booking };
}

const assertNoBooking = (slot, where) => {
  assert.ok(slot, `${where}: slot is returned`);
  assert.equal(slot.currentBooking, undefined, `${where}: no booking on the slot`);
  const text = JSON.stringify(slot);
  assert.ok(!text.includes('reservation-token-that-must-stay-private'), `${where}: reservation token stays private`);
};

test('slot endpoints never return the booking on a slot', async () => {
  const { slot } = await bookedSlot();

  const one = await as('other', 'get', `/api/v1/slots/${slot._id}`);
  assert.equal(one.status, 200);
  assertNoBooking(one.body.slot, 'GET /slots/:id');
  assert.equal(one.body.slot.status, 'reserved', 'availability is still shown');

  const all = await as('other', 'get', '/api/v1/slots');
  assert.equal(all.status, 200);
  assertNoBooking(
    all.body.slots.find((item) => item._id === String(slot._id)),
    'GET /slots',
  );

  const nearby = await as('other', 'get', '/api/v1/slots/nearby?lat=28.6139&lng=77.209');
  assert.equal(nearby.status, 200);
  assertNoBooking(
    nearby.body.slots.find((item) => item._id === String(slot._id)),
    'GET /slots/nearby',
  );

  // Admins see bookings through the bookings API, not through slots.
  assertNoBooking((await as('admin', 'get', `/api/v1/slots/${slot._id}`)).body.slot, 'GET /slots/:id as admin');
});

test('live events carry no booking details to other users', async () => {
  const { slot, booking } = await bookedSlot();

  const checkIn = await as('admin', 'put', `/api/v1/bookings/${booking._id}/checkin`);
  assert.equal(checkIn.status, 200);

  const broadcast = io.sent.filter((message) => message.rooms === null);
  for (const message of broadcast) {
    for (const field of PRIVATE_BOOKING_FIELDS) {
      assert.equal(JSON.stringify(message.payload).includes(`"${field}"`), false, `${message.event} carries ${field}`);
    }
    assert.ok(
      !JSON.stringify(message.payload).includes(String(booking._id)),
      `${message.event} carries the booking id`,
    );
  }

  const slotUpdate = broadcast.find((message) => message.event === 'slot:updated');
  assert.deepEqual(slotUpdate.payload, { slotId: String(slot._id), locationId: null, status: 'occupied' });

  // availability:changed is unchanged; it only names the location.
  assert.ok(
    broadcast.every((message) => message.event !== 'booking:changed'),
    'booking:changed is not broadcast',
  );
  const bookingChanged = io.sent.find((message) => message.event === 'booking:changed');
  assert.deepEqual(
    bookingChanged.rooms.sort(),
    [`user:${users.customer._id}`, 'role:admin', 'role:super_admin'].sort(),
  );
  assert.equal(bookingChanged.payload.status, 'active');
});
