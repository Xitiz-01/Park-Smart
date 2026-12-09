const express = require('express');
const { protect } = require('../middleware/authMiddleware');
const { getMe } = require('../controllers/meController');

const router = express.Router();

router.get('/', protect, getMe);

module.exports = router;
