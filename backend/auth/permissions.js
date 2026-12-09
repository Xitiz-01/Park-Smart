const ROLE_PERMISSIONS = Object.freeze({
  customer: Object.freeze([
    'parking:read',
    'booking:create',
    'booking:read-own',
    'booking:cancel-own',
    'vehicle:manage-own',
    'vendor:apply',
  ]),
  vendor: Object.freeze([
    'parking:read',
    'booking:create',
    'booking:read-own',
    'booking:cancel-own',
    'vehicle:manage-own',
    'parking:create',
    'parking:update-own',
    'slot:manage-own',
    'booking:read-vendor',
    'booking:manage-vendor',
    'verification:manage-own',
  ]),
  admin: Object.freeze([
    'parking:read',
    'vendor:approve',
    'user:list',
    'user:set-status',
    'booking:read-all',
    'booking:manage-all',
    'parking:manage-all',
    'verification:review',
  ]),
  super_admin: Object.freeze([
    'parking:read',
    'vendor:approve',
    'user:list',
    'user:set-status',
    'user:set-admin-role',
    'booking:read-all',
    'booking:manage-all',
    'parking:manage-all',
    'admin:create',
    'admin:remove',
    'verification:review',
  ]),
});

const hasPermission = (userOrRole, permission) => {
  const role = typeof userOrRole === 'string' ? userOrRole : userOrRole?.role;
  return Boolean(role && ROLE_PERMISSIONS[role]?.includes(permission));
};

/**
 * Route guard by role and/or permission: the signed-in user must hold one
 * of `roles` (when given) and every one of `permissions` (when given).
 * Roles come from MongoDB, never from the identity provider's metadata.
 *
 * @param {{ roles?: string[], permissions?: string[] }} rule
 */
const authorize =
  ({ roles, permissions = [] } = {}) =>
  (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (roles && !roles.includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Your role does not have access to this' });
    }
    const missing = permissions.find((permission) => !hasPermission(req.user, permission));
    if (missing) {
      return res.status(403).json({ success: false, message: `Missing permission: ${missing}` });
    }
    return next();
  };

const permissionsFor = (role) => [...(ROLE_PERMISSIONS[role] || [])];

const requirePermission = (permission) => authorize({ permissions: [permission] });

module.exports = { ROLE_PERMISSIONS, hasPermission, requirePermission, authorize, permissionsFor };
