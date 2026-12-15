const User = require('../models/User');
const VendorProfile = require('../models/VendorProfile');
const { updateCurrentAuthUser } = require('../auth/betterAuthBridge');

const publicUser = (user) => ({
  _id: user._id,
  authUserId: user.authUserId,
  clerkId: user.clerkId,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  isActive: user.isActive,
});

const getVendorProfile = (userId) => VendorProfile.findOne({ userId });

const getProfile = async (req, res) => {
  try {
    const [user, vendorProfile] = await Promise.all([User.findById(req.user._id), getVendorProfile(req.user._id)]);
    res.json({ success: true, user: publicUser(user), vendorProfile });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load account profile' });
  }
};

const updateProfile = async (req, res) => {
  try {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
    if (!name || !phone) {
      return res.status(400).json({ success: false, message: 'Name and phone are required' });
    }

    // Better Auth keeps its own copy of name and phone; a Clerk sign-in has
    // no Better Auth session to update, and MongoDB is the profile of record.
    if (req.auth?.provider !== 'clerk') {
      await updateCurrentAuthUser({ headers: req.headers, data: { name, phone } });
    }
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { name, phone },
      { returnDocument: 'after', runValidators: true },
    );
    return res.json({ success: true, user: publicUser(user) });
  } catch {
    return res.status(500).json({ success: false, message: 'Unable to update account profile' });
  }
};

module.exports = { getProfile, updateProfile, publicUser };
