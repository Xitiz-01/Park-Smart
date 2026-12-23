import { getDefaultRoute, postSignInRoute, safeRedirect } from './authRouting';

describe('getDefaultRoute', () => {
  test('waits at login without a domain user', () => {
    expect(getDefaultRoute(null)).toBe('/login');
  });

  test.each(['admin', 'super_admin'])('routes %s to the admin area', (role) => {
    expect(getDefaultRoute({ role })).toBe('/admin');
  });

  test('routes only approved active vendors to the vendor portal', () => {
    expect(getDefaultRoute({ role: 'vendor', vendorProfile: { vendorStatus: 'active' } })).toBe('/vendor');
    expect(getDefaultRoute({ role: 'customer', vendorProfile: { vendorStatus: 'pending' } })).toBe('/vendor/status');
  });

  test('routes a regular customer to the customer dashboard', () => {
    expect(getDefaultRoute({ role: 'customer' })).toBe('/dashboard');
  });
});

describe('safeRedirect', () => {
  test.each(['/dashboard', '/dashboard/parking/abc?from=map', '/vendor/locations'])('keeps in-app path %s', (path) => {
    expect(safeRedirect(path)).toBe(path);
  });

  test.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    'dashboard',
    '/dash\nboard',
    '/login',
    '/login?redirect=/x',
    '/register/verify',
    null,
    undefined,
  ])('rejects %s', (value) => {
    expect(safeRedirect(value)).toBeNull();
  });
});

describe('postSignInRoute', () => {
  test('goes back to the redirect target', () => {
    expect(postSignInRoute({ role: 'customer' }, '?redirect=%2Fdashboard%2Fbookings')).toBe('/dashboard/bookings');
  });

  test('falls back to the role home for a missing or unsafe target', () => {
    expect(postSignInRoute({ role: 'admin' }, '')).toBe('/admin');
    expect(postSignInRoute({ role: 'customer' }, '?redirect=https%3A%2F%2Fevil.example')).toBe('/dashboard');
  });
});
