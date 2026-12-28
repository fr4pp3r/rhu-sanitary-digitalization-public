/**
 * inspections.js
 * Pure helpers for inspection records, badges, applicant notices and
 * offline-sync planning. No DOM, no storage, no imports — unit-testable
 * under node --test.
 */

export const INSPECTION_SCHEDULED_STATUS = 'inspection_scheduled';
export const INSPECTION_COMPLETED_STATUS = 'inspection_completed';

export const INSPECTION_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled'];
export const INSPECTION_RESULTS = ['pass', 'fail'];

/**
 * @param {string} value
 * @returns {string} One of INSPECTION_STATUSES; anything invalid becomes 'scheduled'.
 */
export function normalizeInspectionStatus(value) {
  const normalized = String(value || 'scheduled').trim().toLowerCase();
  return INSPECTION_STATUSES.includes(normalized) ? normalized : 'scheduled';
}

/**
 * @param {string|null} value
 * @returns {'pass'|'fail'|null}
 */
export function normalizeInspectionResult(value) {
  if (value === null || value === undefined || value === '') return null;
  const normalized = String(value).trim().toLowerCase();
  return INSPECTION_RESULTS.includes(normalized) ? normalized : null;
}

/**
 * @param {object|null} inspection
 * @returns {object|null}
 */
export function normalizeInspectionRecord(inspection) {
  if (!inspection || typeof inspection !== 'object') return null;

  return {
    id: inspection.id || null,
    application_id: inspection.application_id || null,
    inspector_id: inspection.inspector_id || null,
    scheduled_at: inspection.scheduled_at || null,
    location: inspection.location || '',
    notes: inspection.notes || '',
    status: normalizeInspectionStatus(inspection.status),
    result: normalizeInspectionResult(inspection.result),
    findings: inspection.findings || '',
    completed_at: inspection.completed_at || null,
    created_at: inspection.created_at || null,
  };
}

/**
 * Badge classes map to the existing css/styles.css palette.
 * @param {string} status
 * @returns {string}
 */
export function getInspectionStatusBadgeClass(status) {
  switch (normalizeInspectionStatus(status)) {
    case 'in_progress':
      return 'badge-revision';
    case 'completed':
      return 'badge-approved';
    case 'cancelled':
      return 'badge-rejected';
    case 'scheduled':
    default:
      return 'badge-warning';
  }
}

/**
 * @param {'pass'|'fail'|null} result
 * @returns {string}
 */
export function getResultBadgeClass(result) {
  switch (normalizeInspectionResult(result)) {
    case 'pass':
      return 'badge-approved';
    case 'fail':
      return 'badge-rejected';
    default:
      return 'badge-pending';
  }
}

/**
 * Applicant-facing schedule notice, same voice as buildSeminarNotice.
 * @param {{ scheduledAt?: string, location?: string, notes?: string }} input
 * @returns {string}
 */
export function buildInspectionNotice({ scheduledAt, location, notes = '' } = {}) {
  const formattedDate = scheduledAt
    ? new Date(scheduledAt).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
    : 'your scheduled date';
  const locationText = location ? ` at ${location}` : '';
  const noteText = notes ? ` Notes: ${notes}` : '';

  return `Your sanitary inspection is scheduled for ${formattedDate}${locationText}.${noteText}`;
}

/**
 * Decide what the offline sync queue must do for one local inspection record.
 * Pure function over the IndexedDB record shape used by inspector.html:
 *   record.local_status: 'synced' | 'draft' | 'pending_sync' | 'conflict'
 *   record.files: [{ file, fileName, fileType, uploaded }]
 * @param {object|null} localRecord
 * @returns {string[]} Ordered action names, possibly empty.
 */
export function planSyncActions(localRecord) {
  if (!localRecord || localRecord.local_status !== 'pending_sync') return [];

  const files = Array.isArray(localRecord.files) ? localRecord.files : [];
  const hasUnuploaded = files.some(entry => entry && entry.uploaded !== true);

  return hasUnuploaded
    ? ['upload-files', 'complete-inspection']
    : ['complete-inspection'];
}

/**
 * Reconcile the local IndexedDB cache against one server pull. Rows the
 * server no longer returns were deleted (application removed, cascade) or
 * reassigned to another inspector. Synced copies are safe to drop; records
 * holding unsent field work survive as 'conflict' so the inspector sees the
 * existing warning instead of silently losing findings.
 * @param {object[]|null} localRecords
 * @param {object[]|null} serverRecords
 * @returns {{ deleteIds: string[], conflictIds: string[] }}
 */
export function planLocalPrune(localRecords, serverRecords) {
  const serverIds = new Set((serverRecords || []).map(row => row && row.id).filter(Boolean));
  const deleteIds = [];
  const conflictIds = [];

  for (const record of localRecords || []) {
    if (!record || !record.id || serverIds.has(record.id)) continue;
    if (!record.local_status || record.local_status === 'synced') deleteIds.push(record.id);
    else if (record.local_status !== 'conflict') conflictIds.push(record.id);
  }

  return { deleteIds, conflictIds };
}
