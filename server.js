require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const authRoutes = require('./routes/auth');
const uniRoutes = require('./routes/universities');
const nodemailer = require('nodemailer');

const app = express();

// --------------------
// 🛡️ Middleware Setup
// --------------------
app.use(helmet());
app.use(express.json());

// ✅ Proper CORS Configuration
app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:3000",
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));

// ✅ Basic rate limiter for all requests
const apiLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000,
  max: Number(process.env.RATE_LIMIT_MAX) || 200,
});
app.use(apiLimiter);

// --------------------
// 🚀 Routes
// --------------------
app.use('/api/auth', authRoutes);
app.use('/api/universities', uniRoutes);

// --------------------
// 🧠 Global Error Handler
// --------------------
app.use((err, req, res, next) => {
  console.error("Global Error:", err);
  res.status(err.status || 500).json({
    ok: false,
    message: err.message || 'Server error',
  });
});

// --------------------
// 💌 SMTP Verification (Nodemailer)
// --------------------
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT),
  secure: false, // true if port is 465
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

transporter.verify((error, success) => {
  if (error) {
    console.error('SMTP connection failed:', error.message);
  } else {
    console.log('✅ SMTP connected successfully');
  }
});

// --------------------
// 🧩 Mongo + Server Init
// --------------------
const PORT = process.env.PORT || 4000;

mongoose.connect(process.env.MONGO_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true
})
.then(() => {
  console.log('✅ Mongo connected');
  app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
})
.catch(err => {
  console.error('❌ Mongo connection error', err);
  process.exit(1);
});

