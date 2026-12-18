const { getServerClient } = require('../_lib/supabase');
const { sendJson, methodNotAllowed, readString } = require('../_lib/http');
const { authorizeApplicationAccess } = require('../_lib/auth');
const { createUploadPath, normalizeUploadMetadata, UUID_PATTERN } = require('../_lib/uploads');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    methodNotAllowed(res, ['POST']);
    return;
  }

  const metadata = normalizeUploadMetadata(req.body || {});
  if (!metadata.valid) {
    sendJson(res, 400, { error: { message: 'Invalid upload metadata.' } });
    return;
  }

  const inspectionId = readString(req.body?.inspectionId);
  if (inspectionId && !UUID_PATTERN.test(inspectionId)) {
    sendJson(res, 400, { error: { message: 'Invalid upload metadata.' } });
    return;
  }

  const { applicationId, fileName, fileType, fileSize } = metadata.value;

  try {
    const sb = getServerClient();
    const { data: appRow, error: appError } = await sb
      .from('applications')
      .select('id, contact_info, email')
      .eq('id', applicationId)
      .maybeSingle();

    if (appError) {
      sendJson(res, 500, { error: { message: 'Unable to authorize upload.' } });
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

    const path = createUploadPath(metadata.value);
    if (!path) {
      sendJson(res, 400, { error: { message: 'Invalid upload metadata.' } });
      return;
    }

    const { data: uploadData, error: uploadError } = await sb.storage
      .from('applications')
      .createSignedUploadUrl(path);

    if (uploadError || !uploadData) {
      sendJson(res, 500, { error: { message: 'Unable to create upload URL.' } });
      return;
    }

    const { data: session, error: sessionError } = await sb
      .from('upload_sessions')
      .insert({
        application_id: applicationId,
        storage_path: path,
        file_name: fileName,
        file_type: fileType,
        file_size: fileSize,
        inspection_id: inspectionId || null,
      })
      .select('id, storage_path')
      .single();

    if (sessionError || !session) {
      sendJson(res, 500, { error: { message: 'Unable to create upload session.' } });
      return;
    }

    const signedUploadUrl = uploadData.signedUrl.startsWith('http')
      ? uploadData.signedUrl
      : `${process.env.SUPABASE_URL}/storage/v1${uploadData.signedUrl}`;

    sendJson(res, 200, {
      data: {
        sessionId: session.id,
        path: session.storage_path,
        uploadUrl: signedUploadUrl,
        token: uploadData.token,
      },
    });
  } catch (error) {
    sendJson(res, 500, { error: { message: 'Unable to create upload URL.' } });
  }
};
