const VALID_MEAL_OPTIONS = ['all', 'breakfast', 'lunch', 'dinner'];

const MEAL_LABELS = {
    all: 'All Meals (Breakfast, Lunch, Dinner)',
    breakfast: 'Breakfast',
    lunch: 'Lunch',
    dinner: 'Dinner'
};

/**
 * Normalizes and validates an Indian mobile phone number into +91XXXXXXXXXX format.
 * Returns null if input is null, undefined, or blank string.
 */
function normalizeIndianPhoneNumber(rawPhone) {
    if (rawPhone === null || rawPhone === undefined) {
        return null;
    }

    const trimmed = String(rawPhone).trim();
    if (trimmed === '') {
        return null;
    }

    const compact = trimmed.replace(/[\s\-().]/g, '');

    let match = compact.match(/^\+91([6-9]\d{9})$/);
    if (!match) match = compact.match(/^91([6-9]\d{9})$/);
    if (!match) match = compact.match(/^0?([6-9]\d{9})$/);

    if (!match) {
        const err = new Error('Invalid Indian WhatsApp phone number. Enter a valid 10-digit Indian mobile number starting with 6-9 (e.g. +91 98765 43210).');
        err.status = 400;
        throw err;
    }

    return `+91${match[1]}`;
}

/**
 * Validates an optional WhatsApp group invite URL.
 * Returns null if empty; otherwise verifies HTTPS WhatsApp host.
 */
function validateWhatsAppGroupLink(rawLink) {
    if (rawLink === null || rawLink === undefined) {
        return null;
    }

    const trimmed = String(rawLink).trim();
    if (trimmed === '') {
        return null;
    }

    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        const err = new Error('Invalid WhatsApp group link URL.');
        err.status = 400;
        throw err;
    }

    const allowedHosts = ['chat.whatsapp.com', 'wa.me', 'api.whatsapp.com'];
    if (parsed.protocol !== 'https:' || !allowedHosts.includes(parsed.hostname.toLowerCase()) || parsed.pathname.length <= 1) {
        const err = new Error('WhatsApp group link must be a valid https://chat.whatsapp.com/... invite URL.');
        err.status = 400;
        throw err;
    }

    return parsed.toString();
}

/**
 * Builds a free WhatsApp Click-to-Chat URL: https://wa.me/91XXXXXXXXXX?text=ENCODED_MESSAGE
 */
function buildWhatsAppClickToChatUrl(normalizedPhone, message) {
    const normalized = normalizeIndianPhoneNumber(normalizedPhone);
    if (!normalized) {
        const err = new Error('Cannot generate WhatsApp link: phone number is missing.');
        err.status = 400;
        throw err;
    }
    const digits = normalized.replace(/^\+/, '');
    const encodedMessage = encodeURIComponent(message || '');
    return `https://wa.me/${digits}?text=${encodedMessage}`;
}

/**
 * Normalizes affected meals input into canonical comma-separated string and display label.
 */
function normalizeAffectedMeals(mealsInput) {
    if (!mealsInput || (Array.isArray(mealsInput) && mealsInput.length === 0)) {
        return { storageValue: 'all', displayLabel: MEAL_LABELS.all };
    }

    const tokens = Array.isArray(mealsInput)
        ? mealsInput.map(m => String(m).trim().toLowerCase()).filter(Boolean)
        : String(mealsInput).split(',').map(m => m.trim().toLowerCase()).filter(Boolean);

    if (tokens.length === 0 || tokens.includes('all')) {
        return { storageValue: 'all', displayLabel: MEAL_LABELS.all };
    }

    const invalid = tokens.filter(t => !VALID_MEAL_OPTIONS.includes(t));
    if (invalid.length > 0) {
        const err = new Error(`Invalid meal selection: ${invalid.join(', ')}. Allowed: breakfast, lunch, dinner, all.`);
        err.status = 400;
        throw err;
    }

    const ordered = ['breakfast', 'lunch', 'dinner'].filter(m => tokens.includes(m));
    if (ordered.length === 3) {
        return { storageValue: 'all', displayLabel: MEAL_LABELS.all };
    }

    return {
        storageValue: ordered.join(','),
        displayLabel: ordered.map(m => MEAL_LABELS[m]).join(', ')
    };
}

/**
 * Extracts unique placeholder tokens like {member_name} from text.
 */
function extractPlaceholders(text = '') {
    const matches = String(text).match(/\{[a-zA-Z0-9_]+\}/g) || [];
    return Array.from(new Set(matches));
}

/**
 * Renders a template string by replacing {key} with provided values and reporting unresolved tokens.
 */
function renderTemplate(templateText = '', values = {}) {
    let rendered = String(templateText || '');

    for (const [key, val] of Object.entries(values || {})) {
        if (val !== undefined && val !== null && String(val).trim() !== '') {
            const pattern = new RegExp(`\\{${key}\\}`, 'g');
            rendered = rendered.replace(pattern, String(val));
        }
    }

    const unresolvedPlaceholders = extractPlaceholders(rendered);
    return {
        text: rendered,
        unresolvedPlaceholders
    };
}

/**
 * Formats a date or timestamp in Asia/Kolkata for readable WhatsApp messages.
 */
function formatKolkataDate(dateInput) {
    if (!dateInput) return '';
    if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
        const [y, m, d] = dateInput.split('-').map(Number);
        const utc = new Date(Date.UTC(y, m - 1, d));
        return new Intl.DateTimeFormat('en-IN', {
            timeZone: 'UTC',
            day: '2-digit',
            month: 'short',
            year: 'numeric'
        }).format(utc);
    }

    const parsed = new Date(dateInput);
    if (isNaN(parsed.getTime())) return String(dateInput);

    return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric'
    }).format(parsed);
}

/**
 * Formats YYYY-MM into Month Year (e.g. October 2026).
 */
function formatMonthDisplay(yearMonthStr) {
    if (!yearMonthStr || !/^\d{4}-\d{2}$/.test(yearMonthStr)) {
        return yearMonthStr || '';
    }
    const [y, m] = yearMonthStr.split('-').map(Number);
    const utc = new Date(Date.UTC(y, m - 1, 1));
    return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'UTC',
        month: 'long',
        year: 'numeric'
    }).format(utc);
}

function formatAmountRupees(paise = 0) {
    return (Number(paise || 0) / 100).toFixed(2);
}

module.exports = {
    VALID_MEAL_OPTIONS,
    normalizeIndianPhoneNumber,
    validateWhatsAppGroupLink,
    buildWhatsAppClickToChatUrl,
    normalizeAffectedMeals,
    extractPlaceholders,
    renderTemplate,
    formatKolkataDate,
    formatMonthDisplay,
    formatAmountRupees
};
