export const NOTIFICATION_TYPE_OPTIONS = [
  { value: 'PAYMENT_RECEIVED', label: 'Payment Received', icon: '💰' },
  { value: 'MESS_UNAVAILABLE', label: 'Mess Unavailable', icon: '🚫' },
  { value: 'MESS_UNAVAILABLE_REVOKED', label: 'Mess Resumed (Revoked)', icon: '✅' },
  { value: 'LEAVE_CREATED', label: 'Leave Created', icon: '✈️' },
  { value: 'LEAVE_UPDATED', label: 'Leave Updated', icon: '📝' },
  { value: 'LEAVE_CANCELLED', label: 'Leave Cancelled', icon: '↩️' },
  { value: 'CUSTOM_ANNOUNCEMENT', label: 'Custom Announcement', icon: '📢' }
];

export const RECIPIENT_MODE_OPTIONS = [
  { value: 'GROUP', label: 'Common WhatsApp Group' },
  { value: 'INDIVIDUAL', label: 'One Individual Member' },
  { value: 'MULTIPLE', label: 'Multiple Selected Members' },
  { value: 'ALL', label: 'All Active Members' },
  { value: 'GROUP_AND_INDIVIDUALS', label: 'Common Group + Selected Members' }
];

export const STATUS_LABELS = {
  DRAFT: 'Draft',
  PREPARED: 'Prepared',
  WHATSAPP_OPENED: 'WhatsApp Opened',
  MANUALLY_CONFIRMED: 'Manually Confirmed',
  CANCELLED: 'Cancelled'
};

export const STATUS_VARIANTS = {
  DRAFT: 'default',
  PREPARED: 'warning',
  WHATSAPP_OPENED: 'primary',
  MANUALLY_CONFIRMED: 'success',
  CANCELLED: 'danger'
};

export const AFFECTED_MEAL_OPTIONS = [
  { value: 'all', label: 'All Meals (Breakfast, Lunch, Dinner)' },
  { value: 'breakfast', label: 'Breakfast Only' },
  { value: 'lunch', label: 'Lunch Only' },
  { value: 'dinner', label: 'Dinner Only' },
  { value: 'breakfast,lunch', label: 'Breakfast & Lunch' },
  { value: 'lunch,dinner', label: 'Lunch & Dinner' },
  { value: 'breakfast,dinner', label: 'Breakfast & Dinner' }
];

export const TEMPLATE_PLACEHOLDERS = {
  PAYMENT_RECEIVED: ['{member_name}', '{amount}', '{payment_date}', '{month}'],
  MESS_UNAVAILABLE: ['{date}', '{meals}', '{reason}'],
  MESS_UNAVAILABLE_REVOKED: ['{date}', '{meals}', '{reason}'],
  LEAVE_CREATED: ['{member_name}', '{start_date}', '{end_date}', '{meals}', '{reason}'],
  LEAVE_UPDATED: ['{member_name}', '{start_date}', '{end_date}', '{meals}'],
  LEAVE_CANCELLED: ['{member_name}', '{start_date}', '{end_date}'],
  CUSTOM_ANNOUNCEMENT: ['{message}']
};

export function extractUnresolvedPlaceholders(text = '') {
  const matches = String(text || '').match(/\{[a-zA-Z0-9_]+\}/g) || [];
  return Array.from(new Set(matches));
}

export function formatKolkataTimestamp(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return String(isoString);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(date);
}

export async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error('Copy to clipboard failed');
  }
  return true;
}

export function getTypeLabel(type) {
  const found = NOTIFICATION_TYPE_OPTIONS.find(o => o.value === type);
  return found ? `${found.icon} ${found.label}` : type;
}

export function normalizePhoneDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  return digits.length === 10 ? `91${digits}` : digits;
}

export function buildClientClickToChatUrl(phone, message) {
  const normalizedDigits = normalizePhoneDigits(phone);
  if (!normalizedDigits) return null;
  return `https://wa.me/${normalizedDigits}?text=${encodeURIComponent(message || '')}`;
}

export function buildWhatsAppShareUrl(message) {
  return `https://wa.me/?text=${encodeURIComponent(message || '')}`;
}

export function buildSmsDraftUrl(phone, message) {
  const normalizedDigits = normalizePhoneDigits(phone);
  if (!normalizedDigits) return null;
  return `sms:+${normalizedDigits}?body=${encodeURIComponent(message || '')}`;
}

export function deduplicateSmsMembers(members = []) {
  const seenPhones = new Set();
  const eligible = [];
  for (const m of members) {
    if (!m || !m.isActive || m.smsOptedOut) continue;
    const normalized = normalizePhoneDigits(m.whatsappPhone || m.phone);
    if (!normalized || seenPhones.has(normalized)) continue;
    seenPhones.add(normalized);
    eligible.push({ ...m, normalizedPhone: normalized });
  }
  return eligible;
}
