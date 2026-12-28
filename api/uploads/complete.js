const { getServerClient } = require('../_lib/supabase');
const { sendJson, methodNotAllowed, readString } = require('../_lib/http');
const { authorizeApplicationAccess } = require('../_lib/auth');
const { normalizeUploadMetadata, validateUploadCompletion } = require('../_lib/uploads');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Classify a completed upload into a logs-table event. Stored file names are
 * built as "{reference|id}-{fieldTag}-{timestamp}.{ext}", so the field tag is
 * the second-to-last dash segment. Staff uploads with an inspection are the
 * inspector's photos; other staff uploads are permit attachments (notified
 * to nobody — admins made them themselves).
 * @returns {{ action: string, actor_type: string }}
 */
function classifyUploadEvent({ isStaff, inspectionId, fileName }) {
  const segments = String(fileName || '').replace(/\.[^.]+$/, '').split('-');
  const fieldTag = segments.length >= 3 ? segments[segments.length - 2] : '';
  return {
    action: inspectionId ? 'Uploaded inspection photo'
      : isStaff ? 'Uploaded permit document'
      : fieldTag === 'receipt' ? 'Uploaded payment receipt'
      : 'Uploaded additional document',
    actor_type: isStaff ? (inspectionId ? 'inspector' : 'admin') : 'applicant',
  };
}

/**
 * Build the logs-table row for a completed upload from the pieces the handler
 * already holds. The caller MUST pass a session row that includes
 * `inspection_id` (it selects that column); a session without it would
 * misclassify inspector photos as permit documents.
 * @returns {{ actor_type: string, actor_identifier: string, reference_number: string|null, action: string, details: object }}
 */
function buildUploadLogRow(access, session, appRow) {
  const cls = classifyUploadEvent({
    isStaff: access.access === 'staff',
    inspectionId: session.inspection_id || null,
    fileName: session.file_name,
  });
  return {
    actor_type: cls.actor_type,
    actor_identifier: access.staffUser?.email || appRow.contact_info || 'unknown',
    reference_number: appRow.reference_number || null,
    action: cls.action,
    details: { application_id: session.application_id, file_name: session.file_name },
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return;
  }

  const sessionId = readString(req.body?.sessionId);
  const applicationId = readString(req.body?.applicationId);
  const filePath = readString(req.body?.filePath);
  const metadata = normalizeUploadMetadata({
    applicationId,
    fileName: req.body?.fileName,
    fileType: req.body?.fileType,
    fileSize: req.body?.fileSize,
  });

  if (!UUID_PATTERN.test(sessionId) || !metadata.valid || !filePath) {
    sendJson(res, 400, { error: { message: 'Invalid upload completion metadata.' } });
    return;
  }

  const requestValues = {
    sessionId,
    applicationId,
    filePath,
    fileName: metadata.value.fileName,
    fileType: metadata.value.fileType,
    fileSize: metadata.value.fileSize,
  };

  try {
    const sb = getServerClient();
    const { data: appRow, error: appError } = await sb
      .from('applications')
      .select('id, contact_info, email, reference_number')
      .eq('id', applicationId)
      .maybeSingle();

    if (appError) {
      sendJson(res, 500, { error: { message: 'Unable to authorize upload completion.' } });
      return;
    }
    if (!appRow) {
      sendJson(res, 404, { error: { message: 'Application not found.' } });
      return;
    }

    const access = await authorizeApplicationAccess(sb, req, appRow);
    if (!access) {
      sendJson(res, 404, { error: { message: 'Application not found.' } });
      return;
    }

    const { data: session, error: sessionError } = await sb
      .from('upload_sessions')
      .select('id, application_id, storage_path, file_name, file_type, file_size, status, inspection_id')
      .eq('id', sessionId)
      .maybeSingle();

    if (sessionError) {
      sendJson(res, 500, { error: { message: 'Unable to retrieve upload session.' } });
      return;
    }
    if (!session) {
      sendJson(res, 404, { error: { message: 'Upload session not found.' } });
      return;
    }

    if (!validateUploadCompletion(requestValues, session).valid) {
      sendJson(res, 400, { error: { message: 'Upload metadata does not match the session.' } });
      return;
    }

    const pathParts = filePath.split('/');
    if (pathParts.length !== 2 || pathParts[0] !== applicationId) {
      sendJson(res, 400, { error: { message: 'Invalid upload path.' } });
      return;
    }

    const folder = pathParts[0];
    const objectName = pathParts[1];
    const { data: objects, error: storageError } = await sb.storage
      .from('applications')
      .list(folder, { search: objectName, limit: 10 });

    if (storageError) {
      sendJson(res, 500, { error: { message: 'Unable to verify uploaded file.' } });
      return;
    }

    const object = (Array.isArray(objects) ? objects : []).find((item) => item?.name === objectName);
    const storedSize = Number(object?.size ?? object?.metadata?.size ?? object?.metadata?.contentLength);
    const storedMime = object?.metadata?.mimetype || object?.metadata?.contentType || object?.metadata?.content_type;
    if (!object || storedSize !== Number(session.file_size) || (storedMime && storedMime !== session.file_type)) {
      sendJson(res, 400, { error: { message: 'Uploaded file does not match the session.' } });
      return;
    }

    const { data: completedSession, error: completeError } = await sb
      .from('upload_sessions')
      .update({ status: 'completed', completed_at: new Date().toISOString() })
      .eq('id', session.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();

    if (completeError || !completedSession) {
      sendJson(res, 409, { error: { message: 'Upload session is no longer available.' } });
      return;
    }

    const { data: file, error: fileError } = await sb
      .from('uploaded_files')
      .insert({
        application_id: session.application_id,
        file_name: session.file_name,
        file_url: null,
        file_type: session.file_type,
        storage_path: session.storage_path,
        file_size: session.file_size,
        inspection_id: session.inspection_id || null,
      })
      .select('id, application_id, file_name, file_type, file_size, created_at')
      .single();

    if (fileError || !file) {
      await sb
        .from('upload_sessions')
        .update({ status: 'pending', completed_at: null })
        .eq('id', session.id)
        .eq('status', 'completed');
      sendJson(res, 500, { error: { message: 'Unable to save uploaded file metadata.' } });
      return;
    }

    // Best-effort audit/notification event: a failed log insert never fails the upload.
    const { error: logError } = await sb.from('logs').insert(buildUploadLogRow(access, session, appRow));
    if (logError) console.warn('Could not log upload event:', logError.message);

    sendJson(res, 200, { data: file });
  } catch (error) {
    sendJson(res, 500, { error: { message: 'Unable to complete upload.' } });
  }
};

module.exports.classifyUploadEvent = classifyUploadEvent;
module.exports.buildUploadLogRow = buildUploadLogRow;
