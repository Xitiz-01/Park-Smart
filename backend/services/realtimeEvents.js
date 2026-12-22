// Live events sent over Socket.IO. Anything broadcast to every connected
// socket must be safe for any signed-in user to see: no booking details, no
// one else's ids. Booking events go only to the person who booked and to
// admins.

const idOf = (value) => {
  const id = value?._id ?? value;
  return id ? String(id) : null;
};

/**
 * The `slot:updated` payload: which slot changed and its new status, nothing
 * about who booked it.
 * @param {{ _id: unknown, parkingLocation?: unknown, status: string }} slot
 */
const slotUpdate = (slot) => ({
  slotId: idOf(slot._id),
  locationId: idOf(slot.parkingLocation),
  status: slot.status,
});

/** Rooms that may hear about a booking: its owner and the admins. */
const bookingRooms = (booking) => [`user:${idOf(booking.user)}`, 'role:admin', 'role:super_admin'];

/**
 * Tell the booking's owner and admins that it changed.
 * @param {import('socket.io').Server} io
 * @param {{ _id: unknown, user: unknown, status: string }} booking
 * @param {unknown} locationId
 */
const emitBookingChanged = (io, booking, locationId) =>
  io.to(bookingRooms(booking)).emit('booking:changed', {
    bookingId: idOf(booking._id),
    locationId: idOf(locationId),
    status: booking.status,
  });

module.exports = { slotUpdate, bookingRooms, emitBookingChanged };
