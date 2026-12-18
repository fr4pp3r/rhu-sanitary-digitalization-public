const { getServerClient } = require('../_lib/supabase');
const { sendJson, methodNotAllowed, readString } = require('../_lib/http');
const { authorizeApplicationAccess } = require('../_lib/auth');
const { normalizeUploadMetadata, validateUploadCompletion } = require('../_lib/uploads');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
      .select('id, contact_info, email')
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
      .select('id, application_id, storage_path, file_name, file_type, file_size, status')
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

    sendJson(res, 200, { data: file });
  } catch (error) {
    sendJson(res, 500, { error: { message: 'Unable to complete upload.' } });
  }
};
