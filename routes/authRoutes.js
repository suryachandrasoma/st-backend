const express = require('express');
const router = express.Router();
const { requestCallback } = require('../controllers/authController');

// Callback request route
router.post('/request-callback', requestCallback);

// ... other routes ...

module.exports = router;