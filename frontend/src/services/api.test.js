import API, { getAuthToken, setAuthTokenProvider, signInRedirect } from './api';

// Answer every request locally with the Authorization header it carried.
const echoAuthorization = async (config) => ({
  data: config.headers.Authorization ?? null,
  status: 200,
  statusText: 'OK',
  headers: {},
  config,
});

const originalAdapter = API.defaults.adapter;
beforeEach(() => {
  API.defaults.adapter = echoAuthorization;
});
afterEach(() => {
  API.defaults.adapter = originalAdapter;
  setAuthTokenProvider(null);
});

describe('auth token', () => {
  test('sends no Authorization header without a token provider (Better Auth cookies)', async () => {
    const res = await API.get('/v1/me');
    expect(res.data).toBeNull();
  });

  test('sends the provider token as a Bearer token on every request', async () => {
    let n = 0;
    setAuthTokenProvider(async () => `token-${++n}`);
    expect((await API.get('/v1/me')).data).toBe('Bearer token-1');
    expect((await API.get('/bookings/my')).data).toBe('Bearer token-2');
  });

  test('sends the request without a token when the provider has none or fails', async () => {
    setAuthTokenProvider(async () => null);
    expect((await API.get('/v1/me')).data).toBeNull();
    setAuthTokenProvider(async () => {
      throw new Error('offline');
    });
    expect((await API.get('/v1/me')).data).toBeNull();
    expect(await getAuthToken()).toBeNull();
  });
});

describe('signInRedirect', () => {
  test('returns to the page that needed sign-in, query included', () => {
    expect(signInRedirect({ pathname: '/dashboard/bookings', search: '?tab=past' })).toBe(
      '/login?redirect=%2Fdashboard%2Fbookings%3Ftab%3Dpast',
    );
  });

  test('plain /login from the home page', () => {
    expect(signInRedirect({ pathname: '/', search: '' })).toBe('/login');
  });

  test('does nothing on the sign-in and sign-up pages, including Clerk steps', () => {
    expect(signInRedirect({ pathname: '/login', search: '' })).toBeNull();
    expect(signInRedirect({ pathname: '/login/factor-two', search: '' })).toBeNull();
    expect(signInRedirect({ pathname: '/register/verify-email-address', search: '' })).toBeNull();
  });
});
