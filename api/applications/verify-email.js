/**
 * api/applications/verify-email.js
 * Verify an applicant's email with the OTP issued at submission, then create
 * the application from its pending_applications staging row.
 */

const { getServerClient } = require('../_lib/supabase');
const { sendJson, methodNotAllowed, readString } = require('../_lib/http');
const { otpMatches, isOtpNotExpired } = require('../_lib/otp');

function expandPendingApplication(pendingRow) {
  const payload = pendingRow.payload && typeof pendingRow.payload === 'object' ? pendingRow.payload : {};

  const applicationInsert = {
    reference_number: pendingRow.reference_number,
    applicant_name: payload.applicant_name,
    contact_info: payload.contact_info,
    application_type: payload.application_type,
    fee_amount: payload.fee_amount ?? null,
    fee_category: payload.fee_category ?? null,
    status: 'pending',
    email: pendingRow.email,
    email_verified: true,
  };

  const details = payload.details && typeof payload.details === 'object' ? payload.details : {};
  const detailRows = Object.entries(details).map(([fieldName, fieldValue]) => ({
    application_id: pendingRow.id,
    field_name: String(fieldName || '').slice(0, 120),
    field_value: String(fieldValue ?? '').slice(0, 2000),
  }));

  return { applicationInsert, detailRows };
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

    // Find the pending application by reference number
    const { data: pending, error: pendingError } = await sb
      .from('pending_applications')
      .select('id, reference_number, email, otp_hash, otp_expires_at, payload')
      .eq('reference_number', referenceNumber)
      .single();

    if (pendingError || !pending) {
      sendJson(res, 404, { error: { message: 'Application not found or already verified.' } });
      return;
    }

    // Verify email matches
    if (pending.email !== email) {
      sendJson(res, 403, { error: { message: 'Email does not match application.' } });
      return;
    }

    // Check OTP expiry
    if (!isOtpNotExpired(pending.otp_expires_at)) {
      sendJson(res, 400, { error: { message: 'OTP has expired. Please request a new one.' } });
      return;
    }

    // Verify OTP
    if (!otpMatches(otpCode, pending.otp_hash)) {
      sendJson(res, 401, { error: { message: 'Invalid OTP code.' } });
      return;
    }

    const { applicationInsert, detailRows } = expandPendingApplication(pending);

    // Promote the staging row into a real application. A duplicate reference
    // means a previous attempt already promoted it (retry after a partial
    // failure, or a double verify) — finish the remaining steps instead of 500ing.
    let created = null;
    const { data: inserted, error: insertError } = await sb
      .from('applications')
      .insert(applicationInsert)
      .select('id, reference_number, applicant_name, application_type, fee_amount, fee_category, status, email, created_at')
      .single();

    if (insertError && insertError.code === '23505') {
      const { data: existing, error: fetchError } = await sb
        .from('applications')
        .select('id, reference_number, applicant_name, application_type, fee_amount, fee_category, status, email, created_at')
        .eq('reference_number', applicationInsert.reference_number)
        .single();
      if (fetchError || !existing) {
        sendJson(res, 500, { error: { message: 'Failed to create application.' } });
        return;
      }
      created = existing;
    } else if (insertError || !inserted) {
      sendJson(res, 500, { error: { message: 'Failed to create application.' } });
      return;
    } else {
      created = inserted;
    }

    if (detailRows.length > 0) {
      const { error: detailsError } = await sb
        .from('application_details')
        .insert(detailRows.map((row) => ({ ...row, application_id: created.id })));
      if (detailsError) {
        sendJson(res, 500, { error: { message: 'Failed to save application details.' } });
        return;
      }
    }

    // Remove the staging row: verification is complete
    await sb.from('pending_applications').delete().eq('id', pending.id);

    // The application now exists — this is the moment admins get notified.
    // Best-effort: a failed log insert never fails verification.
    const { error: logError } = await sb.from('logs').insert({
      actor_type: 'applicant',
      actor_identifier: created.applicant_name,
      reference_number: created.reference_number,
      action: 'Submitted application',
      details: { application_id: created.id, application_type: created.application_type },
    });
    if (logError) console.warn('Could not log application submission:', logError.message);

    sendJson(res, 200, {
      data: { verified: true, message: 'Email verified successfully.', application: created },
    });

  } catch (error) {
    sendJson(res, 500, { error: { message: 'Verification failed.' } });
  }
};

module.exports.expandPendingApplication = expandPendingApplication;
