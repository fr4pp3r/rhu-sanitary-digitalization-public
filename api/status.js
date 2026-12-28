const { getServerClient } = require('./_lib/supabase');
const { sendJson, methodNotAllowed, readString } = require('./_lib/http');
const { authorizeApplicationAccess } = require('./_lib/auth');
const { createSignedUrlMap, projectApplicationStatus } = require('./_lib/status');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    methodNotAllowed(res, ['GET']);
    return;
  }

  const reference = readString(req.query?.reference).toUpperCase();
  if (!reference) {
    sendJson(res, 400, { error: { message: 'Reference number is required.' } });
    return;
  }

  try {
    const sb = getServerClient();
    const { data, error } = await sb
      .from('applications')
      .select('id, reference_number, applicant_name, contact_info, email, application_type, fee_amount, fee_category, status, permit_document_id, created_at, updated_at, application_details(id, application_id, field_name, field_value), uploaded_files!uploaded_files_application_id_fkey(id, application_id, file_name, file_type, file_size, file_url, storage_path, created_at), feedback(id, application_id, message, created_at), seminars(id, application_id, seminar_type, scheduled_at, location, notes), inspections(id, application_id, scheduled_at, location, notes, status, result, findings)')
      .eq('reference_number', reference)
      .maybeSingle();

    if (error) {
      sendJson(res, 500, { error: { message: 'Unable to retrieve application status.' } });
      return;
    }
    if (!data) {
      sendJson(res, 404, { error: { message: 'Application not found.' } });
      return;
    }

    const access = await authorizeApplicationAccess(sb, req, data);
    if (!access) {
      sendJson(res, 404, { error: { message: 'Application not found.' } });
      return;
    }

    const files = Array.isArray(data.uploaded_files) ? data.uploaded_files : [];
    const signedUrlsById = await createSignedUrlMap(sb, files);

    // Digital copy of the issued permit, viewable by the applicant on the
    // Track Application page (regardless of permit format).
    let permitDocument = null;
    if (data.permit_document_id) {
      const { data: docRow } = await sb
        .from('uploaded_files')
        .select('id, application_id, file_name, file_type, file_size, storage_path, created_at')
        .eq('id', data.permit_document_id)
        .maybeSingle();
      if (docRow) {
        const docSigned = await createSignedUrlMap(sb, [docRow]);
        permitDocument = { ...docRow, file_url: docSigned.get(docRow.id) || null };
      }
    }

    const normalized = projectApplicationStatus({
      application: data,
      details: data.application_details,
      files,
      feedback: data.feedback,
      seminars: data.seminars,
      inspections: data.inspections,
      permitDocument,
    }, signedUrlsById);

    sendJson(res, 200, { data: normalized });
  } catch (error) {
    sendJson(res, 500, { error: { message: 'Unable to retrieve application status.' } });
  }
};
