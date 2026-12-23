// How the API's profile responses become the `user` AuthContext hands out.

/**
 * The signed-in person from GET /api/v1/me, in the shape the pages already
 * read: `_id` and `isActive` as on /account/profile, and `vendorProfile` as
 * the operator block (business name and statuses).
 */
export const userFromMe = ({ user, vendor, permissions, signedInWith }) => ({
  ...user,
  _id: user.id,
  isActive: user.status === 'active',
  vendorProfile: vendor ?? null,
  permissions,
  signedInWith,
});

/** The same shape from the older GET /account/profile. */
export const userFromProfile = ({ user, vendorProfile }) => ({
  ...user,
  id: String(user._id),
  status: user.isActive === false ? 'suspended' : 'active',
  vendorProfile: vendorProfile ?? null,
  permissions: null,
  signedInWith: 'better-auth',
});

export const isSuspendedError = (error) =>
  error?.response?.status === 403 && error.response.data?.error?.code === 'ACCOUNT_SUSPENDED';
