const SIGNED_URL_TTL_SECONDS = 300;

function relatedRows(rows, applicationId) {
  return (Array.isArray(rows) ? rows : []).filter((row) => row?.application_id === applicationId);
}

function projectApplicationStatus(input, signedUrlsById = new Map()) {
  const application = input?.application;
  if (!application) throw new TypeError('Application is required.');

  const applicationId = application.id;
  const details = relatedRows(input.details, applicationId).map((row) => ({
    id: row.id,
    field_name: row.field_name,
    field_value: row.field_value,
  }));
  const files = relatedRows(input.files, applicationId).map((row) => ({
    id: row.id,
    file_name: row.file_name,
    file_type: row.file_type,
    file_size: row.file_size ?? null,
    file_url: signedUrlsById.get(row.id) || null,
    created_at: row.created_at,
  }));
  const feedback = relatedRows(input.feedback, applicationId).map((row) => ({
    id: row.id,
    message: row.message,
    created_at: row.created_at,
  }));
  const seminars = relatedRows(input.seminars, applicationId).map((row) => ({
    id: row.id,
    seminar_type: row.seminar_type,
    scheduled_at: row.scheduled_at,
    location: row.location,
    notes: row.notes,
  }));
  const seminarDetails = seminars[0] || null;
  const inspections = relatedRows(input.inspections, applicationId).map((row) => ({
    id: row.id,
    scheduled_at: row.scheduled_at,
    location: row.location,
    notes: row.notes,
    status: row.status,
    result: row.result ?? null,
    findings: row.findings,
  }));
  const inspectionDetails = inspections[0] || null;
  const permitRow = input.permitDocument && input.permitDocument.application_id === applicationId
    ? input.permitDocument
    : null;
  const permitDocument = permitRow
    ? {
        id: permitRow.id,
        file_name: permitRow.file_name,
        file_type: permitRow.file_type,
        file_size: permitRow.file_size ?? null,
        file_url: signedUrlsById.get(permitRow.id) || null,
        created_at: permitRow.created_at,
      }
    : null;

  return {
    id: application.id,
    reference_number: application.reference_number,
    applicant_name: application.applicant_name,
    application_type: application.application_type,
    fee_amount: application.fee_amount,
    fee_category: application.fee_category,
    status: application.status,
    created_at: application.created_at,
    updated_at: application.updated_at,
    application_details: details,
    uploaded_files: files,
    files,
    feedback,
    seminars,
    seminar_details: seminarDetails,
    seminar: seminarDetails,
    inspections,
    inspection_details: inspectionDetails,
    inspection: inspectionDetails,
    permit_document: permitDocument,
  };
}

function extractStoragePathFromFile(file) {
  const storedPath = typeof file?.storage_path === 'string' ? file.storage_path.trim() : '';
  if (storedPath) return storedPath;

  const fileUrl = typeof file?.file_url === 'string' ? file.file_url : '';
  if (!fileUrl || fileUrl.startsWith('data:')) return '';

  try {
    const pathname = decodeURIComponent(new URL(fileUrl, 'https://local.invalid').pathname);
    const marker = '/storage/v1/object/';
    const markerIndex = pathname.indexOf(marker);
    if (markerIndex === -1) return '';

    const remainder = pathname.slice(markerIndex + marker.length);
    const segments = remainder.split('/').filter(Boolean);
    if (segments.shift() !== 'public' && segments.shift() !== 'sign') return '';
    if (segments.shift() !== 'applications') return '';
    return segments.join('/');
  } catch {
    return '';
  }
}

async function createSignedUrlMap(sb, files, expiresIn = SIGNED_URL_TTL_SECONDS) {
  const signedUrlsById = new Map();
  const paths = new Set();

  for (const file of Array.isArray(files) ? files : []) {
    const path = extractStoragePathFromFile(file);
    if (path) paths.add(path);
  }

  const signedFiles = await Promise.all([...paths].map(async (path) => {
    const { data, error } = await sb.storage.from('applications').createSignedUrl(path, expiresIn);
    return error || !data?.signedUrl ? null : { path, signedUrl: data.signedUrl };
  }));

  const signedUrlsByPath = new Map(
    signedFiles.filter(Boolean).map((file) => [file.path, file.signedUrl]),
  );

  for (const file of Array.isArray(files) ? files : []) {
    const path = extractStoragePathFromFile(file);
    const signedUrl = path ? signedUrlsByPath.get(path) : null;
    if (file?.id && signedUrl) signedUrlsById.set(file.id, signedUrl);
  }

  return signedUrlsById;
}

module.exports = {
  SIGNED_URL_TTL_SECONDS,
  createSignedUrlMap,
  extractStoragePathFromFile,
  projectApplicationStatus,
};
