/**
 * api/applications/resend-otp.js
 * Resend the OTP for a pending email verification (pre-application staging row).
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

    // Find the pending application by reference number
    const { data: pending, error: pendingError } = await sb
      .from('pending_applications')
      .select('id, email')
      .eq('reference_number', referenceNumber)
      .single();

    if (pendingError || !pending) {
      sendJson(res, 404, { error: { message: 'No pending verification found for this reference number. Please submit a new application.' } });
      return;
    }

    // Verify email matches
    if (pending.email !== email) {
      sendJson(res, 403, { error: { message: 'Email does not match application.' } });
      return;
    }

    // Generate new OTP
    const otp = generateOtp();
    const otpHash = hashOtp(otp);
    const otpExpiresAt = getOtpExpiryTimestamp();

    // Update the pending application with new OTP
    const { error: updateError } = await sb
      .from('pending_applications')
      .update({ otp_hash: otpHash, otp_expires_at: otpExpiresAt })
      .eq('id', pending.id);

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
