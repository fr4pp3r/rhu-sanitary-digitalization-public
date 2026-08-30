export const SEMINAR_STATUS = 'seminar_scheduled';

export const SEMINAR_REQUIRED_TYPES = new Set([
  'health_card_food_handlers_yellow',
  'health_card_non_food_handlers_green',
]);

const SEMINAR_REQUIREMENTS = {
  health_card_food_handlers_yellow: ['food_handlers_training', 'hiv_seminar'],
  health_card_non_food_handlers_green: ['hiv_seminar'],
};

export function isSeminarRequired(applicationType) {
  return Boolean(applicationType && SEMINAR_REQUIRED_TYPES.has(applicationType));
}

export function getRequiredSeminarTypes(applicationType) {
  if (!applicationType) return [];
  return [...(SEMINAR_REQUIREMENTS[applicationType] || [])];
}

export function canApplicationAttendSeminar(applicationType, seminarType) {
  if (!applicationType || !seminarType) return false;
  return getRequiredSeminarTypes(applicationType).includes(seminarType);
}

export function getSeminarLabel(applicationType, seminarType = null) {
  const typeLabelMap = {
    food_handlers_training: 'Food Handlers Training Seminar',
    hiv_seminar: 'HIV Seminar',
  };

  if (seminarType && typeLabelMap[seminarType]) {
    return typeLabelMap[seminarType];
  }

  if (applicationType === 'health_card_food_handlers_yellow') {
    return 'Food Handlers Training Seminar';
  }

  if (applicationType === 'health_card_non_food_handlers_green') {
    return 'HIV Seminar';
  }

  return 'Scheduled Seminar';
}

export function normalizeSeminarRecord(seminar) {
  if (!seminar || typeof seminar !== 'object') return null;

  return {
    id: seminar.id || null,
    application_id: seminar.application_id || seminar.applicationId || null,
    seminar_type: seminar.seminar_type || seminar.seminarType || seminar.type || null,
    scheduled_at: seminar.scheduled_at || seminar.scheduledAt || seminar.date || null,
    location: seminar.location || '',
    notes: seminar.notes || '',
    status: seminar.status || 'scheduled',
  };
}

export function buildSeminarNotice({ applicationType, seminarType, scheduledAt, location, notes = '' } = {}) {
  const label = getSeminarLabel(applicationType, seminarType);
  const formattedDate = scheduledAt ? new Date(scheduledAt).toLocaleString('en-PH', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }) : 'your scheduled date';
  const locationText = location ? ` at ${location}` : '';
  const noteText = notes ? ` Notes: ${notes}` : '';

  return `You have been scheduled for the ${label}${locationText} on ${formattedDate}.${noteText}`;
}

export function getSeminarStatusConfig(status = SEMINAR_STATUS) {
  return {
    label: 'Seminar Scheduled',
    class: 'badge-warning',
    icon: '📅',
    timelineClass: 'active',
    status,
  };
}

export function normalizeAttendanceStatus(value = 'pending') {
  const normalized = String(value || 'pending').trim().toLowerCase();

  if (['present', 'absent', 'pending'].includes(normalized)) {
    return normalized;
  }

  return 'pending';
}

export function getAttendanceBadgeClass(status = 'pending') {
  switch (normalizeAttendanceStatus(status)) {
    case 'present':
      return 'badge-approved';
    case 'absent':
      return 'badge-rejected';
    case 'pending':
    default:
      return 'badge-warning';
  }
}

export function summarizeAttendance(attendees = []) {
  const items = Array.isArray(attendees) ? attendees : [];
  const summary = { present: 0, absent: 0, pending: 0, total: items.length };

  for (const attendee of items) {
    const status = normalizeAttendanceStatus(attendee?.attendance_status ?? attendee?.status ?? 'pending');
    if (status === 'present') summary.present += 1;
    else if (status === 'absent') summary.absent += 1;
    else summary.pending += 1;
  }

  return summary;
}

export function buildSeminarAttendanceMessage(attendees = []) {
  const summary = summarizeAttendance(attendees);
  const parts = [
    `${summary.present} present`,
    `${summary.absent} absent`,
    `${summary.pending} pending`,
  ];

  return `Attendance tracking: ${parts.join(', ')}.`;
}
