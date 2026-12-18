/**
 * api/applications/resend-otp.js
 * Resend OTP for email verification.
 */

const { getServerClient } = require('../_lib/supabase');
const { sendJson, methodNotAllowed, readString } = require('../_lib/http');
const { generateOtp, hashOtp, getOtpExpiryTimestamp, buildOtpEmail } = require('../_lib/otp');
const { sendEmail } = require('../_lib/notify');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return;
  }

  const referenceNumber = readString(req.body?.reference_number);
  const email = readString(req.body?.email);

  if (!referenceNumber || !email) {
    sendJson(res, 400, { error: { message: 'reference_number and email are required.' } });
    return;
  }

  try {
    const sb = getServerClient();

    // Find the application by reference number
    const { data: app, error: appError } = await sb
      .from('applications')
      .select('id, email, email_verified')
      .eq('reference_number', referenceNumber)
      .single();

    if (appError || !app) {
      sendJson(res, 404, { error: { message: 'Application not found.' } });
      return;
    }

    // Check if already verified
    if (app.email_verified) {
      sendJson(res, 400, { error: { message: 'Email already verified.' } });
      return;
    }

    // Verify email matches
    if (app.email !== email) {
      sendJson(res, 403, { error: { message: 'Email does not match application.' } });
      return;
    }

    // Generate new OTP
    const otp = generateOtp();
    const otpHash = hashOtp(otp);
    const otpExpiresAt = getOtpExpiryTimestamp();

    // Update the application with new OTP
    const { error: updateError } = await sb
      .from('applications')
      .update({ otp_hash: otpHash, otp_expires_at: otpExpiresAt })
      .eq('id', app.id);

    if (updateError) {
      sendJson(res, 500, { error: { message: 'Failed to resend OTP.' } });
      return;
    }

    // Send new OTP via email (or console in demo mode)
    const otpSend = await sendEmail(buildOtpEmail({ to: email, otp, referenceNumber }));
    if (!otpSend.sent) {
      console.warn(`OTP resend email not sent (reason: ${otpSend.reason}) for ${referenceNumber}. Code printed below for demo mode:`);
      console.log(`[DEMO] OTP ${otp} for ${email} (ref: ${referenceNumber})`);
    }

    sendJson(res, 200, { 
      data: { sent: otpSend.sent, message: otpSend.sent ? 'OTP resent successfully.' : 'Email could not be sent — the code was printed to the server console instead.' } 
    });

  } catch (error) {
    sendJson(res, 500, { error: { message: 'Failed to resend OTP.' } });
  }
};