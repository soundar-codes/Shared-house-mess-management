const authService = require('../services/authService');
const webPushService = require('../services/webPush');
const {
    SESSION_COOKIE_NAME,
    getSessionCookieOptions,
    setNoStoreHeaders,
    extractSessionTokens,
    resolveAuthenticatedSession
} = require('../utils/authCookie');

async function login(req, res, next) {
    try {
        setNoStoreHeaders(res);
        const { userId, username, password } = req.body;
        const loginIdentifier = userId || username;

        if (!loginIdentifier || !password) {
            return res.status(400).json({ error: { message: 'userId and password are required', status: 400 } });
        }

        const user = await authService.authenticateUser(loginIdentifier, password);

        if (!user) {
            return res.status(401).json({ error: { message: 'Invalid user or password', status: 401 } });
        }

        // Revoke any prior session tokens sent on this login request so stale/other-user cookies cannot linger
        const priorTokens = extractSessionTokens(req);
        for (const oldToken of priorTokens) {
            await authService.revokeSession(oldToken);
        }

        const session = await authService.createSession(user.id);

        res.cookie(SESSION_COOKIE_NAME, session.token, getSessionCookieOptions(session.expiresAt));
        res.status(200).json({ user });
    } catch (err) {
        next(err);
    }
}

async function logout(req, res, next) {
    try {
        setNoStoreHeaders(res);
        const tokens = extractSessionTokens(req);
        const pushEndpoint = req.body?.pushEndpoint || null;

        for (const token of tokens) {
            const user = await authService.getSessionUser(token);
            if (user && pushEndpoint) {
                await webPushService.unregisterDevice(user.id, pushEndpoint);
            }
            await authService.revokeSession(token);
        }

        res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
        res.status(200).json({ status: 'ok' });
    } catch (err) {
        next(err);
    }
}

async function getMe(req, res, next) {
    try {
        setNoStoreHeaders(res);
        const { user, hadTokens } = await resolveAuthenticatedSession(req);

        if (!hadTokens) {
            return res.status(401).json({ error: { message: 'Unauthorized', status: 401 } });
        }

        if (!user) {
            res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
            return res.status(401).json({ error: { message: 'Session invalid or expired', status: 401 } });
        }

        res.status(200).json({ user });
    } catch (err) {
        next(err);
    }
}

module.exports = {
    login,
    logout,
    getMe
};
