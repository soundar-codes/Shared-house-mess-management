const {
    SESSION_COOKIE_NAME,
    getSessionCookieOptions,
    resolveAuthenticatedSession
} = require('../utils/authCookie');

async function requireAuth(req, res, next) {
    try {
        const { user, hadTokens } = await resolveAuthenticatedSession(req);

        if (!hadTokens) {
            return res.status(401).json({ error: { message: 'Unauthorized: Missing session', status: 401 } });
        }

        if (!user) {
            res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
            return res.status(401).json({ error: { message: 'Unauthorized: Invalid or expired session', status: 401 } });
        }

        req.user = user;
        next();
    } catch (err) {
        next(err);
    }
}

function requireRole(role) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ error: { message: 'Unauthorized: Authentication required', status: 401 } });
        }

        if (req.user.role !== role) {
            return res.status(403).json({ error: { message: 'Forbidden: Insufficient permissions', status: 403 } });
        }

        next();
    };
}

module.exports = {
    requireAuth,
    requireRole
};
