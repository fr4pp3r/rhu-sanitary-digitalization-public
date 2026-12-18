const { randomBytes } = require('node:crypto');
const { readString } = require('./http');
const { sanitizeFileName } = require('./supabase');

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIME_EXTENSIONS = new Map([
  ['application/pdf', 'pdf'],
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['application/msword', 'doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
]);

function normalizeUploadMetadata(input = {}) {
  const applicationId = readString(input.applicationId);
  const fileName = sanitizeFileName(readString(input.fileName));
  const fileType = readString(input.fileType).toLowerCase();
  const fileSize = Number(input.fileSize);

  if (!UUID_PATTERN.test(applicationId) || !fileName || !MIME_EXTENSIONS.has(fileType)) {
    return { valid: false };
  }
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > MAX_FILE_BYTES) {
    return { valid: false };
  }

  return {
    valid: true,
    value: { applicationId, fileName, fileType, fileSize },
  };
}

function createUploadPath(input = {}) {
  const metadata = normalizeUploadMetadata(input);
  if (!metadata.valid) return null;

  const randomId = /^[a-f0-9]{32}$/i.test(String(input.randomId || ''))
    ? String(input.randomId).toLowerCase()
    : randomBytes(16).toString('hex');
  const extension = MIME_EXTENSIONS.get(metadata.value.fileType);

  return `${metadata.value.applicationId}/${randomId}.${extension}`;
}

function validateUploadCompletion(request = {}, session = {}) {
  const requestValues = {
    sessionId: readString(request.sessionId),
    applicationId: readString(request.applicationId),
    filePath: readString(request.filePath),
    fileName: sanitizeFileName(readString(request.fileName)),
    fileType: readString(request.fileType).toLowerCase(),
    fileSize: Number(request.fileSize),
  };
  const matches = session?.status === 'pending'
    && requestValues.sessionId === session.id
    && requestValues.applicationId === session.application_id
    && requestValues.filePath === session.storage_path
    && requestValues.fileName === session.file_name
    && requestValues.fileType === session.file_type
    && requestValues.fileSize === Number(session.file_size);

  return { valid: matches };
}

module.exports = {
  MAX_FILE_BYTES,
  UUID_PATTERN,
  createUploadPath,
  normalizeUploadMetadata,
  validateUploadCompletion,
};
