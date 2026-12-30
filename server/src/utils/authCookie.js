const authService = require('../services/authService');

const SESSION_COOKIE_NAME = 'session_token';

function getSessionCookieOptions(expiresAt) {
    const isProduction = process.env.NODE_ENV === 'production';
    const sameSite = process.env.COOKIE_SAME_SITE || 'lax';
    const secure = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProduction;

    // Host-only cookie (no Domain attribute, no Partitioned attribute)
    const options = {
        httpOnly: true,
        sameSite,
        secure,
        path: '/'
    };

    if (expiresAt) {
        options.expires = expiresAt;
    }

    return options;
}

function setNoStoreHeaders(res) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Vary', 'Cookie');
}

function extractSessionTokens(req) {
    const tokens = [];
    const rawCookieHeader = req.headers && req.headers.cookie;

    if (typeof rawCookieHeader === 'string' && rawCookieHeader.length > 0) {
        const parts = rawCookieHeader.split(';');
        for (const part of parts) {
            const eqIdx = part.indexOf('=');
            if (eqIdx === -1) continue;
            const name = part.slice(0, eqIdx).trim();
            if (name === SESSION_COOKIE_NAME) {
                let val = part.slice(eqIdx + 1).trim();
                try {
                    val = decodeURIComponent(val);
                } catch {
                    // keep raw value if malformed URI encoding
                }
                if (val) tokens.push(val);
            }
        }
    }

    if (req.cookies && req.cookies[SESSION_COOKIE_NAME]) {
        tokens.push(req.cookies[SESSION_COOKIE_NAME]);
    }

    if (req.headers && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
        const bearer = req.headers.authorization.slice(7).trim();
        if (bearer) tokens.push(bearer);
    }

    // Deduplicate while preferring later cookies first (newer cookie overrides stale earlier cookie)
    return Array.from(new Set(tokens.reverse()));
}

async function resolveAuthenticatedSession(req) {
    const tokens = extractSessionTokens(req);
    if (tokens.length === 0) {
        return { user: null, token: null, hadTokens: false };
    }

    for (const token of tokens) {
        const user = await authService.getSessionUser(token);
        if (user) {
            return { user, token, hadTokens: true };
        }
    }

    return { user: null, token: null, hadTokens: true };
}

module.exports = {
    SESSION_COOKIE_NAME,
    getSessionCookieOptions,
    setNoStoreHeaders,
    extractSessionTokens,
    resolveAuthenticatedSession
};
