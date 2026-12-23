import axios from 'axios';
import { API_URL } from '../lib/env';

const API = axios.create({
  baseURL: API_URL,
  withCredentials: true,
});

// The signed-in provider's token source. Clerk sessions are sent as a
// Bearer token; Better Auth needs none (its session is a cookie), so the
// provider stays null in that mode.
let tokenProvider = null;

/** @param {(() => Promise<string | null>) | null} provider */
export const setAuthTokenProvider = (provider) => {
  tokenProvider = provider;
};

/** A fresh session token, or null when signed out or not using Clerk. */
export const getAuthToken = async () => {
  if (!tokenProvider) return null;
  try {
    return (await tokenProvider()) || null;
  } catch {
    // Offline or signed out mid-request: send it without a token and let
    // the API answer 401.
    return null;
  }
};

API.interceptors.request.use(async (config) => {
  const token = await getAuthToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

const AUTH_PAGES = ['/login', '/register'];

/** Where a 401 sends the browser: sign-in, then back to where they were. */
export const signInRedirect = ({ pathname, search }) => {
  if (AUTH_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`))) return null;
  const back = `${pathname}${search || ''}`;
  return back === '/' ? '/login' : `/login?redirect=${encodeURIComponent(back)}`;
};

// Handle 401 globally
API.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      const target = signInRedirect(window.location);
      if (target) window.location.href = target;
    }
    return Promise.reject(err);
  },
);

// Auth
export const authAPI = {
  // The signed-in person as the API sees them (role, status, operator
  // state). Clerk sign-ins route on this.
  getMe: () => API.get('/v1/me'),
  getProfile: () => API.get('/account/profile'),
  updateProfile: (data) => API.put('/account/profile', data),
};

// Slots
export const slotsAPI = {
  getAll: (params) => API.get('/slots', { params }),
  getNearby: (params) => API.get('/slots/nearby', { params }),
  getExternalNearby: (params) => API.get('/slots/external-nearby', { params }),
  getById: (id) => API.get(`/slots/${id}`),
  create: (data) => API.post('/slots', data),
  update: (id, data) => API.put(`/slots/${id}`, data),
  delete: (id) => API.delete(`/slots/${id}`),
  seed: () => API.post('/slots/seed'),
};

// Bookings
export const bookingsAPI = {
  create: (data) => API.post('/bookings', data),
  getMyBookings: () => API.get('/bookings/my'),
  getAll: (params) => API.get('/bookings', { params }),
  getById: (id) => API.get(`/bookings/${id}`),
  cancel: (id) => API.put(`/bookings/${id}/cancel`),
  checkIn: (id) => API.put(`/bookings/${id}/checkin`),
  checkOut: (id) => API.put(`/bookings/${id}/checkout`),
};

export const parkingLocationsAPI = {
  getNearby: (params) => API.get('/parking-locations/nearby', { params }),
  getById: (id, params) => API.get(`/parking-locations/${id}`, { params }),
};

// Vehicles
export const vehiclesAPI = {
  getAll: () => API.get('/vehicles'),
  add: (data) => API.post('/vehicles', data),
  update: (id, data) => API.put(`/vehicles/${id}`, data),
  delete: (id) => API.delete(`/vehicles/${id}`),
};

export const vehicleCatalogAPI = {
  getBrands: (params) => API.get('/vehicle-catalog/brands', { params }),
  getModels: (params) => API.get('/vehicle-catalog/models', { params }),
  getYears: (params) => API.get('/vehicle-catalog/years', { params }),
  getDetails: (params) => API.get('/vehicle-catalog/details', { params }),
};

// Admin
export const adminAPI = {
  getDashboard: () => API.get('/admin/dashboard'),
  getUsers: () => API.get('/admin/users'),
  toggleUser: (id) => API.put(`/admin/users/${id}/toggle`),
  setUserRole: (id, role) => API.patch(`/admin/users/${id}/role`, { role }),
  getVendors: (params) => API.get('/admin/vendors', { params }),
  getVendor: (id) => API.get(`/admin/vendors/${id}`),
  approveVendor: (id) => API.patch(`/admin/vendors/${id}/approve`),
  rejectVendor: (id) => API.patch(`/admin/vendors/${id}/reject`),
  suspendVendor: (id) => API.patch(`/admin/vendors/${id}/suspend`),
  getVerificationCases: (params) => API.get('/admin/vendor-verifications', { params }),
  getVerificationCase: (vendorId) => API.get(`/admin/vendor-verifications/${vendorId}`),
  reviewVerificationEvidence: (type, id, action, reason) =>
    API.patch(`/admin/vendor-verifications/${type}/${id}/${action}`, { reason }),
  getVerificationDocument: (type, id) =>
    API.get(`/admin/vendor-verifications/${type}/${id}/content`, { responseType: 'blob' }),
};

// Vendors
export const vendorsAPI = {
  register: (data) => API.post('/vendors/register', data),
  getMyProfile: () => API.get('/vendors/me'),
  updateMyProfile: (data) => API.put('/vendors/me', data),
  getDashboard: () => API.get('/vendors/dashboard'),
  getLocations: () => API.get('/vendors/parking-locations'),
  getLocation: (id) => API.get(`/vendors/parking-locations/${id}`),
  createLocation: (data) => API.post('/vendors/parking-locations', data),
  updateLocation: (id, data) => API.patch(`/vendors/parking-locations/${id}`, data),
  deactivateLocation: (id) => API.delete(`/vendors/parking-locations/${id}`),
  publishLocation: (id) => API.post(`/vendors/parking-locations/${id}/publish`),
  getLocationSlots: (id) => API.get(`/vendors/parking-locations/${id}/slots`),
  createSlot: (id, data) => API.post(`/vendors/parking-locations/${id}/slots`, data),
  bulkCreateSlots: (id, data) => API.post(`/vendors/parking-locations/${id}/slots/bulk`, data),
  updateSlot: (slotId, data) => API.patch(`/vendors/slots/${slotId}`, data),
  getBookings: () => API.get('/vendors/bookings'),
  checkInBooking: (id) => API.put(`/vendors/bookings/${id}/checkin`),
  checkOutBooking: (id) => API.put(`/vendors/bookings/${id}/checkout`),
};

export const verificationAPI = {
  getMine: () => API.get('/vendor-verification'),
  submitDocument: (formData) => API.post('/vendor-verification/documents', formData),
  submitParkingAuthorization: (locationId, formData) =>
    API.post(`/vendor-verification/parking-authorizations/${locationId}`, formData),
  verifyExternal: (kind, data) => API.post(`/vendor-verification/external/${kind}`, data),
};

export const locationAPI = {
  autocomplete: (query) => API.get('/location/autocomplete', { params: { q: query } }),
};

export default API;
