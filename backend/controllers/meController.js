const VendorProfile = require('../models/VendorProfile');
const VendorVerification = require('../models/VendorVerification');
const { permissionsFor } = require('../auth/permissions');

/**
 * GET /api/v1/me: the signed-in person as ParkSmart sees them. This is the
 * authoritative profile the frontend routes on (Phase 5): role and status
 * come from MongoDB, never from the identity provider's metadata.
 */
const getMe = async (req, res) => {
  const { user } = req;
  const vendorProfile = await VendorProfile.findOne({ userId: user._id }).lean();
  const verification = vendorProfile
    ? await VendorVerification.findOne({ vendor: vendorProfile._id }).select('overallStatus bankStatus')
    : null;

  res.json({
    success: true,
    user: {
      id: String(user._id),
      email: user.email,
      name: user.name,
      phone: user.phone || null,
      role: user.role,
      status: user.isActive === false ? 'suspended' : 'active',
      emailVerified: Boolean(user.emailVerified),
      onboarding: {
        intendedRole: user.onboarding?.intendedRole || 'customer',
        state: user.onboarding?.state || 'complete',
      },
    },
    signedInWith: req.auth?.provider === 'clerk' ? 'clerk' : 'better-auth',
    permissions: permissionsFor(user.role),
    vendor: vendorProfile
      ? {
          businessName: vendorProfile.businessName,
          verificationStatus: vendorProfile.verificationStatus,
          vendorStatus: vendorProfile.vendorStatus,
          approved: vendorProfile.verificationStatus === 'approved' && vendorProfile.vendorStatus === 'active',
          verification: verification
            ? {
                overallStatus: verification.overallStatus,
                bankStatus: verification.bankStatus,
                payoutEligible: verification.payoutEligible,
              }
            : null,
        }
      : null,
  });
};

module.exports = { getMe };
