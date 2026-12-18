/**
 * @fileoverview Authentication utilities for JWT creation, verification, and cookie management.
 *
 * This module is the single source of truth for all token-related operations.
 * Every function that needs to sign a token, verify a token, or touch the session
 * cookie imports from here. This means if the token strategy ever changes, only
 * this file needs to be updated.
 *
 * @module lib/auth
 * @requires jsonwebtoken
 * @requires next/headers
 */

import jwt from 'jsonwebtoken';
import { cookies } from 'next/headers';

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The name of the HTTP-only cookie that stores the session token.
 * Using a constant prevents typos when reading and writing the cookie.
 * @constant {string}
 */
export const SESSION_COOKIE_NAME = 'eventhub_student_session';

/**
 * The secret key used to sign and verify JWT tokens.
 * Read from the JWT_SECRET environment variable.
 * The application throws at startup if this variable is not set.
 * @constant {string}
 */
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
    // This error is intentionally thrown at module load time, not at request time.
    // It means the application will refuse to start without a secret,
    // rather than silently using an undefined key and creating invalid tokens.
    throw new Error('JWT_SECRET environment variable is not set. See .env.example for setup instructions.');
}

/**
 * How long a token remains valid after it is created.
 * Reads from JWT_EXPIRES_IN environment variable, defaults to 7 days.
 * @constant {string}
 */
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';


// ─────────────────────────────────────────────────────────────────────────────
// TOKEN OPERATIONS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Creates a signed JWT token containing the user's ID and email.
 *
 * The token payload is minimal : only the data needed to identify the user
 * on subsequent requests. Sensitive data (password, full profile) is never
 * included in the token.
 *
 * @function signToken
 * @param {Object} payload - Data to embed in the token
 * @param {string} payload.userId - The user's unique identifier
 * @param {string} payload.email - The user's email address
 * @returns {string} The signed JWT string
 *
 * @example
 * const token = signToken({ userId: 'abc-123', email: 'user@example.com' });
 */
export function signToken({ userId, email }) {
    return jwt.sign(
        { userId, email },   // Payload embedded in the token
        JWT_SECRET,          // Secret used to sign the payload
        { expiresIn: JWT_EXPIRES_IN }
    );
}

/**
 * Verifies a JWT token string and returns its decoded payload.
 *
 * This function checks both the signature (was this token created with our secret ?)
 * and the expiry (has the token expired ?). If either check fails, it returns null
 * instead of throwing, so callers can handle the invalid state gracefully.
 *
 * @function verifyToken
 * @param {string} token - The JWT string to verify
 * @returns {Object|null} The decoded payload if valid, or null if invalid/expired
 *
 * @example
 * const payload = verifyToken(tokenString);
 * if (!payload) {
 *     // Token is invalid or expired — redirect to login
 * }
 * console.log(payload.userId); // The ID embedded when the token was created
 */
export function verifyToken(token) {
    try {
        // The Edge runtime (middleware) does not expose the Node.js 'crypto'
        // module that 'jsonwebtoken' depends on, so the original
        // `jwt.verify(token, JWT_SECRET)` call threw at every request and
        // every valid session was treated as unauthenticated (307 redirect).
        //
        // This replacement is a small, pure-JS HS256 verifier: it works in
        // both Edge and Node without any runtime-specific module, keeps the
        // exact same contract (decoded payload on success, null on any
        // failure) and does not touch signToken or the callers.
        const result = verifyHs256(token);
        if (result) {
            console.error('[verifyToken-probe] OK userId=' + (result.userId ?? 'null'));
        } else {
            console.error('[verifyToken-probe] INVALID');
        }
        return result;
    } catch (err) {
        console.error('[verifyToken-probe] THROW err=' + (err && err.message) + ' name=' + (err && err.name));
        return null;
    }
}

/**
 * Verifies a HS256 JWT with a small pure-JS implementation.
 *
 * Works in both Edge (middleware) and Node runtimes because it uses no
 * runtime-specific modules (no Node 'crypto', no Web Crypto). It covers
 * exactly the token shape this app produces: header { alg: 'HS256' },
 * payload { userId, email, iat, exp } with an exp in seconds.
 *
 * @param {string} token - The JWT string (three base64url parts)
 * @returns {Object|null} Decoded payload or null
 */
function verifyHs256(token) {
    try {
        if (typeof token !== 'string') return null;

        const parts = token.split('.');
        if (parts.length !== 3) return null;

        const [headerB64, payloadB64, signatureB64] = parts;

        const header = safeJsonParse(base64urlDecode(headerB64));
        if (!header || header.alg !== 'HS256') return null;

        const payload = safeJsonParse(base64urlDecode(payloadB64));
        if (!payload || typeof payload.exp !== 'number') return null;

        if (Math.floor(Date.now() / 1000) >= payload.exp) return null;

        const signingInput = `${headerB64}.${payloadB64}`;
        const expected = hmacSha256Base64url(signingInput);
        if (!timingSafeEqual(expected, signatureB64)) return null;

        return payload;
    } catch {
        return null;
    }
}

/** Decode a base64url string (no padding) into a UTF-8 string. */
function base64urlDecode(value) {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/');
    const buffer = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(buffer);
}

/** Encode a Uint8Array as base64url without padding. */
function base64urlEncode(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Compute HMAC-SHA256 of a message with the app secret, pure JS (no crypto module). */
function hmacSha256Base64url(message) {
    // Minimal HMAC-SHA256 implementation for the fixed 256-bit secret.
    // This is intentionally small and self-contained: it only needs to
    // reproduce the HS256 signature that jsonwebtoken produced at sign time.
    const keyBytes = new TextEncoder().encode(JWT_SECRET);
    const msgBytes = new TextEncoder().encode(message);

    const blockSize = 64;
    const keyPadded = new Uint8Array(blockSize);
    if (keyBytes.length <= blockSize) {
        keyPadded.set(keyBytes);
    } else {
        const hashed = sha256Bytes(keyBytes);
        keyPadded.set(hashed);
    }

    const oKeyPad = new Uint8Array(blockSize);
    const iKeyPad = new Uint8Array(blockSize);
    for (let i = 0; i < blockSize; i++) {
        oKeyPad[i] = keyPadded[i] ^ 0x5c;
        iKeyPad[i] = keyPadded[i] ^ 0x36;
    }

    const inner = new Uint8Array(iKeyPad.length + msgBytes.length);
    inner.set(iKeyPad);
    inner.set(msgBytes, iKeyPad.length);
    const innerHash = sha256Bytes(inner);

    const outer = new Uint8Array(oKeyPad.length + innerHash.length);
    outer.set(oKeyPad);
    outer.set(innerHash, oKeyPad.length);
    const result = sha256Bytes(outer);

    return base64urlEncode(result);
}

/** SHA-256 of a byte array, returned as bytes (pure JS). */
function sha256Bytes(input) {
    // Pre-computed constants for SHA-256.
    const K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    const bytes = new Uint8Array(input);
    const bitLen = bytes.length * 8;
    const padded = new Uint8Array(((bytes.length + 9 + 63) & ~63) >>> 0);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296));
    view.setUint32(padded.length - 4, bitLen >>> 0);

    const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const w = new Array(64);

    for (let offset = 0; offset < padded.length; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = view.getUint32(offset + i * 4);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }

        let [a, b, c, d, e, f, g, h0] = h;
        for (let i = 0; i < 64; i++) {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h0 + S1 + ch + K[i] + w[i]) >>> 0;
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;
            h0 = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }

        h[0] = (h[0] + a) >>> 0;
        h[1] = (h[1] + b) >>> 0;
        h[2] = (h[2] + c) >>> 0;
        h[3] = (h[3] + d) >>> 0;
        h[4] = (h[4] + e) >>> 0;
        h[5] = (h[5] + f) >>> 0;
        h[6] = (h[6] + g) >>> 0;
        h[7] = (h[7] + h0) >>> 0;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]);
    return out;
}

function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
}

function safeJsonParse(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function timingSafeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}


// ─────────────────────────────────────────────────────────────────────────────
// COOKIE OPERATIONS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sets the session cookie with the given token.
 *
 * The cookie is configured with security flags that make it safe to use as
 * a session mechanism :
 * - httpOnly: JavaScript cannot read or modify this cookie
 * - secure: the cookie is only sent over HTTPS (enabled in production)
 * - sameSite: the cookie is not sent with cross-site requests (CSRF protection)
 * - path: the cookie is sent with every request to this domain
 * - maxAge: the browser will delete the cookie when it expires
 *
 * @async
 * @function setSessionCookie
 * @param {string} token - The signed JWT string to store
 * @returns {Promise<void>}
 *
 * @example
 * const token = signToken({ userId: user.id, email: user.email });
 * await setSessionCookie(token);
 */
export async function setSessionCookie(token) {
    const cookieStore = await cookies();
    const isProduction = process.env.NODE_ENV === 'production';

    // Parse the expiry string (e.g. "7d") into a number of seconds for the MaxAge flag.
    const maxAgeSeconds = parseExpiryToSeconds(JWT_EXPIRES_IN);

    cookieStore.set(SESSION_COOKIE_NAME, token, {
        httpOnly: true,                // Not accessible from JavaScript
        secure: isProduction,          // HTTPS only in production
        sameSite: 'strict',            // No cross-site requests
        path: '/',                     // Available on all routes
        maxAge: maxAgeSeconds,
    });
}

/**
 * Reads and verifies the session cookie from the current request.
 *
 * Returns the decoded JWT payload if the cookie is present and the token is valid.
 * Returns null in all other cases (no cookie, invalid token, expired token).
 *
 * @async
 * @function getSessionFromCookie
 * @returns {Promise<Object|null>} Decoded payload or null
 *
 * @example
 * const session = await getSessionFromCookie();
 * if (!session) {
 *     return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
 * }
 * const { userId } = session;
 */
export async function getSessionFromCookie() {
    const cookieStore = await cookies();
    const cookie = cookieStore.get(SESSION_COOKIE_NAME);

    // No cookie present — user is not logged in
    if (!cookie) return null;

    // Cookie present — verify the token inside it
    return verifyToken(cookie.value);
}

/**
 * Deletes the session cookie, effectively logging the user out.
 *
 * Setting maxAge to 0 tells the browser to delete the cookie immediately.
 * This is the correct way to log out in a cookie-based session system :
 * the server instructs the browser to discard the token, rather than just
 * removing it from client state.
 *
 * @async
 * @function clearSessionCookie
 * @returns {Promise<void>}
 */
export async function clearSessionCookie() {
    const cookieStore = await cookies();
    cookieStore.set(SESSION_COOKIE_NAME, '', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        maxAge: 0,  // Instructs the browser to delete the cookie immediately
    });
}


// ─────────────────────────────────────────────────────────────────────────────
// INTERNAL HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Converts a JWT expiry string (e.g. "7d", "24h", "60m") to a number of seconds.
 * Used to set the MaxAge attribute on the session cookie.
 *
 * @function parseExpiryToSeconds
 * @param {string} expiry - Expiry string in the format used by jsonwebtoken
 * @returns {number} Number of seconds
 *
 * @example
 * parseExpiryToSeconds('7d')  // -> 604800
 * parseExpiryToSeconds('24h') // -> 86400
 * parseExpiryToSeconds('30m') // -> 1800
 */
function parseExpiryToSeconds(expiry) {
    const unit = expiry.slice(-1);       // Last character : 'd', 'h', 'm', 's'
    const value = parseInt(expiry, 10);  // Numeric part

    const multipliers = { d: 86400, h: 3600, m: 60, s: 1 };
    return value * (multipliers[unit] || 86400);  // Default to days if unit is unknown
}
