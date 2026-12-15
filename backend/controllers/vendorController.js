const VendorProfile = require('../models/VendorProfile');
const ParkingLocation = require('../models/ParkingLocation');
const ParkingSlot = require('../models/ParkingSlot');
const Booking = require('../models/Booking');
const { getAvailability, regularCapacityFor } = require('../services/parkingAvailabilityService');
const { physicalVehicleType } = require('../utils/vehicleClassification');
const GeocodingService = require('../services/geocodingService');
const { isIndianState, normalizeIndianState } = require('../constants/indianStates');

const PROFILE_FIELDS = ['businessName', 'businessType', 'phone', 'address', 'city', 'state', 'pincode'];
const EDITABLE_PROFILE_FIELDS = ['businessName', 'businessType', 'phone'];

const pickProfileFields = (body) =>
  PROFILE_FIELDS.reduce((result, field) => {
    if (body[field] !== undefined) result[field] = String(body[field]).trim();
    return result;
  }, {});

const validateProfile = (profile, requireAll = true) => {
  const missing = PROFILE_FIELDS.filter((field) => requireAll && !profile[field]);
  if (missing.length) return `Missing required fields: ${missing.join(', ')}`;
  const empty = Object.entries(profile).find(([, value]) => !value);
  if (empty) return `${empty[0]} cannot be empty`;
  const limits = { businessName: 120, businessType: 80, phone: 30, address: 250, city: 80, state: 80, pincode: 12 };
  const tooLong = Object.entries(profile).find(([field, value]) => value.length > limits[field]);
  if (tooLong) return `${tooLong[0]} is too long`;
  if (profile.pincode !== undefined && !/^[A-Za-z0-9 -]{3,12}$/.test(profile.pincode)) {
    return 'Pincode must contain exactly 6 digits';
  }
  if (profile.pincode !== undefined && !/^\d{6}$/.test(profile.pincode)) return 'Pincode must contain exactly 6 digits';
  if (profile.phone !== undefined && !/^(?:\+91[ -]?)?[6-9]\d{9}$/.test(profile.phone.replace(/\s/g, '')))
    return 'Enter a valid Indian phone number';
  if (profile.state !== undefined && !isIndianState(normalizeIndianState(profile.state)))
    return 'Select a valid Indian state';
  return null;
};

const registerVendor = async (req, res) => {
  try {
    const existing = await VendorProfile.findOne({ userId: req.user._id });
    if (existing) {
      return res.status(409).json({ success: false, message: 'A vendor application already exists for this account' });
    }

    const data = pickProfileFields(req.body);
    const validationError = validateProfile(data);
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    const selectedAddress = GeocodingService.validateSelectedLocation({
      selectionToken: req.body.selectionToken,
      latitude: req.body.latitude,
      longitude: req.body.longitude,
    });
    if (!selectedAddress) {
      return res.status(400).json({ success: false, message: 'Select and confirm a valid business address' });
    }
    const selectedState = normalizeIndianState(selectedAddress.state);
    const suppliedState = normalizeIndianState(data.state);
    if (selectedState !== suppliedState) {
      return res.status(400).json({ success: false, message: 'State must match the selected address' });
    }

    const vendorProfile = await VendorProfile.create({
      ...data,
      state: suppliedState,
      businessAddress: {
        formattedAddress: selectedAddress.formattedAddress,
        addressLine1: selectedAddress.addressLine1,
        city: data.city,
        district: selectedAddress.district,
        state: suppliedState,
        pincode: data.pincode,
        country: selectedAddress.country || 'India',
        provider: selectedAddress.provider,
        providerPlaceId: selectedAddress.providerPlaceId,
        verified: true,
      },
      businessLocation: {
        type: 'Point',
        coordinates: [selectedAddress.longitude, selectedAddress.latitude],
      },
      userId: req.user._id,
      verificationStatus: 'pending',
      vendorStatus: 'pending',
    });
    res.status(201).json({ success: true, message: 'Vendor application submitted', vendorProfile });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'A vendor application already exists for this account' });
    }
    res.status(500).json({ success: false, message: 'Unable to submit vendor application' });
  }
};

const getMyVendorProfile = async (req, res) => {
  try {
    const vendorProfile = await VendorProfile.findOne({ userId: req.user._id }).populate('approvedBy', 'name email');
    if (!vendorProfile) return res.status(404).json({ success: false, message: 'Vendor profile not found' });
    res.json({ success: true, vendorProfile });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load vendor profile' });
  }
};

const updateMyVendorProfile = async (req, res) => {
  try {
    const updates = EDITABLE_PROFILE_FIELDS.reduce((result, field) => {
      if (req.body[field] !== undefined) result[field] = String(req.body[field]).trim();
      return result;
    }, {});
    if (!Object.keys(updates).length) {
      return res.status(400).json({ success: false, message: 'No editable profile fields were provided' });
    }
    const validationError = validateProfile(updates, false);
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    const vendorProfile = await VendorProfile.findOneAndUpdate(
      { userId: req.user._id },
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    );
    if (!vendorProfile) return res.status(404).json({ success: false, message: 'Vendor profile not found' });
    res.json({ success: true, message: 'Vendor profile updated', vendorProfile });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to update vendor profile' });
  }
};

const getVendorDashboard = async (req, res) => {
  try {
    const locations = await ParkingLocation.find({ vendorId: req.vendorProfile._id });
    const locationIds = locations.map((location) => location._id);
    const now = new Date();
    const oneHourLater = new Date(now.getTime() + 3600000);
    let totalSlots = 0;
    let availableSlots = 0;
    for (const location of locations.filter((item) => item.status === 'active')) {
      const vehicleTypes = [
        ...new Set(
          location.vehicleTypes.map((type) => (type === 'ev' ? 'ev' : physicalVehicleType({ vehicleType: type }))),
        ),
      ];
      for (const vehicleType of vehicleTypes) {
        const availability = await getAvailability(location, vehicleType, now, oneHourLater);
        totalSlots +=
          vehicleType === 'ev'
            ? await ParkingSlot.countDocuments({ parkingLocation: location._id, vehicleType: 'ev', evCompatible: true })
            : regularCapacityFor(location, vehicleType);
        availableSlots += availability.available;
      }
    }
    const activeBookings = await Booking.countDocuments({
      parkingLocation: { $in: locationIds },
      status: { $in: ['active', 'upcoming'] },
    });
    const earnings = await Booking.aggregate([
      { $match: { parkingLocation: { $in: locationIds }, status: 'completed' } },
      { $group: { _id: null, total: { $sum: '$totalAmount' } } },
    ]);
    res.json({
      success: true,
      stats: {
        parkingLocations: locationIds.length,
        totalSlots,
        availableSlots,
        occupiedSlots: Math.max(0, totalSlots - availableSlots),
        activeBookings,
        totalEarnings: earnings[0]?.total || 0,
      },
      vendorStatus: req.vendorProfile.vendorStatus,
    });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load vendor dashboard' });
  }
};

module.exports = { registerVendor, getMyVendorProfile, updateMyVendorProfile, getVendorDashboard };
