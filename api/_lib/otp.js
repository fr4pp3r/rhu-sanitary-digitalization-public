/**
 * otp.js
 * One-Time Password utilities for email verification.
 */

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { escapeHtml } = require('./notify');

// 6-digit OTP, valid for 10 minutes
const OTP_EXPIRY_MS = 10 * 60 * 1000;

/**
 * Generate a secure 6-digit OTP code.
 * @returns {string} 6-digit numeric string
 */
function generateOtp() {
  // Use crypto for cryptographically secure random number
  const bytes = randomBytes(3);
  const num = bytes[0] << 16 | bytes[1] << 8 | bytes[2];
  return String(num % 1000000).padStart(6, '0');
}

/**
 * Hash an OTP for storage.
 * @param {string} otp
 * @returns {string} SHA-256 hash hex
 */
function hashOtp(otp) {
  return createHash('sha256').update(String(otp), 'utf8').digest('hex');
}

/**
 * Check if an OTP matches a stored hash (timing-safe).
 * @param {string} otp
 * @param {string} storedHash
 * @returns {boolean}
 */
function otpMatches(otp, storedHash) {
  if (!otp || !storedHash) return false;
  try {
    const providedHash = hashOtp(otp);
    const expectedHash = String(storedHash);
    
    // Use timing-safe comparison
    const providedBuf = Buffer.from(providedHash, 'hex');
    const expectedBuf = Buffer.from(expectedHash, 'hex');
    
    if (providedBuf.length !== expectedBuf.length) return false;
    return require('node:crypto').timingSafeEqual(providedBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Check if a timestamp is within the OTP expiry window.
 * @param {string} expiresAt ISO timestamp string
 * @returns {boolean}
 */
function isOtpNotExpired(expiresAt) {
  if (!expiresAt) return false;
  const expiry = new Date(expiresAt);
  if (isNaN(expiry.getTime())) return false;
  return Date.now() < expiry.getTime();
}

/**
 * Get OTP expiry timestamp (10 minutes from now).
 * @returns {string} ISO timestamp
 */
function getOtpExpiryTimestamp() {
  return new Date(Date.now() + OTP_EXPIRY_MS).toISOString();
}

/**
 * Build the OTP verification email message for sendEmail() in ./notify.
 * @param {{ to: string, otp: string, referenceNumber: string }} input
 * @returns {{ to: string, subject: string, html: string }}
 */
function buildOtpEmail({ to, otp, referenceNumber }) {
  return {
    to,
    subject: `Verify your email — application ${referenceNumber}`,
    html: [
      `<h2>Email verification</h2>`,
      `<p>Your verification code for application <strong>${escapeHtml(referenceNumber)}</strong> is:</p>`,
      `<p style="font-size:28px;letter-spacing:8px;font-weight:bold;">${escapeHtml(otp)}</p>`,
      `<p>This code expires in 10 minutes. If you did not request this, you can ignore this email.</p>`,
    ].join(''),
  };
}

module.exports = {
  generateOtp,
  hashOtp,
  otpMatches,
  isOtpNotExpired,
  getOtpExpiryTimestamp,
  buildOtpEmail,
  OTP_EXPIRY_MS,
};