const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: Number(process.env.SMTP_PORT) === 465, // true for 465, false for other ports
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  }
});

// log transporter-level errors
transporter.on && transporter.on('error', (err) => {
  console.error('Transporter error event:', err && err.code ? `${err.code} - ${err.message}` : err);
});

// Verify transporter on startup so DNS/auth issues surface immediately
transporter.verify()
  .then(() => console.log('SMTP transporter verified and ready'))
  .catch(err => console.error('SMTP transporter verification failed:', err && err.code ? `${err.code} - ${err.message}` : err.message || err));

/**
 * sendOtpEmail({ to, otp })
 */
async function sendOtpEmail({ to, otp }) {
  const html = `
    <p>Your OTP for signup is <strong>${otp}</strong>. It will expire in ${Math.ceil((Number(process.env.OTP_TTL_SECONDS)||120)/60)} minutes.</p>
    <p>If you didn't request this, ignore this email.</p>
  `;
  try {
    console.log('📧 Sending OTP email to:', to);
    const info = await transporter.sendMail({
      from: process.env.FROM_EMAIL,
      to,
      subject: 'Your Signup OTP',
      html
    });
    console.log('OTP email sent:', info.messageId || info.response || info);
    return { ok: true, info };
  } catch (err) {
    console.error('Failed to send OTP email:', err && err.code ? `${err.code} - ${err.message}` : err.message || err);
    // Return structured failure so caller can decide how to proceed
    return { ok: false, error: err.message || String(err), code: err.code };
  }
}

module.exports = { sendOtpEmail, transporter };
