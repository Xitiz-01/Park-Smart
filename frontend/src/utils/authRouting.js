export const getDefaultRoute = (user) => {
  if (!user) return '/login';
  if (['admin', 'super_admin'].includes(user.role)) return '/admin';
  if (user.role === 'vendor' && user.vendorProfile?.vendorStatus === 'active') return '/vendor';
  if (user.vendorProfile) return '/vendor/status';
  return '/dashboard';
};

/**
 * The in-app path from a `?redirect=` value, or null. Only same-site paths
 * pass, so a crafted sign-in link can't send someone to another site.
 */
export const safeRedirect = (value) => {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
  if (value.includes('\\') || [...value].some((char) => char.charCodeAt(0) < 32)) return null;
  if (/^\/(login|register)(\/|\?|$)/.test(value)) return null;
  return value;
};

/** Where someone lands after signing in: back where they were, or home. */
export const postSignInRoute = (user, search = '') =>
  safeRedirect(new URLSearchParams(search).get('redirect')) || getDefaultRoute(user);
