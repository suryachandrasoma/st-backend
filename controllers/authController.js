const CallbackRequest = require('../models/CallbackRequest');

// ... other controller functions ...

const requestCallback = async (req, res) => {
  try {
    const { phone } = req.body;
    
    // Validate phone number
    if (!phone) {
      return res.status(400).json({
        ok: false,
        message: 'Phone number is required'
      });
    }

    // Create new callback request
    const callbackRequest = await CallbackRequest.create({
      phone: phone
    });

    res.status(201).json({
      ok: true,
      message: 'Callback request received successfully',
      data: callbackRequest
    });
  } catch (error) {
    console.error('Callback request error:', error);
    res.status(500).json({
      ok: false,
      message: 'Failed to process callback request',
      error: error.message
    });
  }
};

module.exports = {
  requestCallback
  // ... other exports ...
};