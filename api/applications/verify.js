/**
 * api/applications/verify.js
 * Verify email with OTP before application can be submitted.
 */

const { getServerClient } = require('../_lib/supabase');
const { sendJson, methodNotAllowed, readString } = require('../_lib/http');
const { hashOtp, otpMatches, isOtpNotExpired } = require('../_lib/otp');

/**
 * Send verification email with OTP (or log to console in demo mode).
 * @param {string} email - Recipient email
 * @param {string} otp - 6-digit OTP code
 * @param {string} referenceNumber - Application reference
 * @returns {Promise<boolean>} - True if email sent successfully
 */
async function sendVerificationEmail(email, otp, referenceNumber) {
  try {
    const sb = getServerClient();
    // Use Supabase's built-in email service or Edge Functions
    // For now, we'll use a simple approach - in production this would
    // integrate with an email service via Supabase Edge Functions
    
    // In demo/offline mode, log to console
    console.log(`[DEMO] Verification OTP for ${email}: ${otp} (ref: ${referenceNumber})`);
    return true;
  } catch (error) {
    console.error('Failed to send verification email:', error.message);
    return false;
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return;
  }

  const referenceNumber = readString(req.body?.reference_number);
  const otpCode = readString(req.body?.otp_code);
  const email = readString(req.body?.email);

  if (!referenceNumber || !otpCode || !email) {
    sendJson(res, 400, { error: { message: 'reference_number, otp_code, and email are required.' } });
    return;
  }

  // Validate OTP format (6 digits)
  if (!/^\d{6}$/.test(otpCode)) {
    sendJson(res, 400, { error: { message: 'Invalid OTP format.' } });
    return;
  }

  try {
    const sb = getServerClient();

    // Find the application by reference number
    const { data: app, error: appError } = await sb
      .from('applications')
      .select('id, email, otp_hash, otp_expires_at, email_verified')
      .eq('reference_number', referenceNumber)
      .single();

    if (appError || !app) {
      sendJson(res, 404, { error: { message: 'Application not found.' } });
      return;
    }

    // Check if already verified
    if (app.email_verified) {
      sendJson(res, 200, { 
        data: { verified: true, message: 'Email already verified.' } 
      });
      return;
    }

    // Verify email matches
    if (app.email !== email) {
      sendJson(res, 403, { error: { message: 'Email does not match application.' } });
      return;
    }

    // Check OTP expiry
    if (!isOtpNotExpired(app.otp_expires_at)) {
      sendJson(res, 400, { error: { message: 'OTP has expired. Please request a new one.' } });
      return;
    }

    // Verify OTP
    if (!otpMatches(otpCode, app.otp_hash)) {
      sendJson(res, 401, { error: { message: 'Invalid OTP code.' } });
      return;
    }

    // Mark email as verified
    const { error: updateError } = await sb
      .from('applications')
      .update({ email_verified: true })
      .eq('id', app.id);

    if (updateError) {
      sendJson(res, 500, { error: { message: 'Failed to verify email.' } });
      return;
    }

    sendJson(res, 200, { 
      data: { verified: true, message: 'Email verified successfully.' } 
    });

  } catch (error) {
    sendJson(res, 500, { error: { message: 'Verification failed.' } });
  }
};