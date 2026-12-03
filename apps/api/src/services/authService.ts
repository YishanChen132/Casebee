import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {google} from 'googleapis';
import {CodeChallengeMethod} from 'google-auth-library';
import {consumeOAuthState, createSession, hashAuthSecret, saveOAuthState, upsertUserWithPrivateWorkspace, type AuthSession, type AuthUser} from '../repositories/authRepository.js';

const oidcScope = ['openid', 'email', 'profile'];
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const oauthStateLifetimeMs = 10 * 60 * 1000;
export const loginOnly = process.env.CASEBEE_LOGIN_ONLY === 'true';
export const publicGoogleLogin = loginOnly && process.env.CASEBEE_GOOGLE_PUBLIC_LOGIN === 'true';
const allowedEmails = new Set((process.env.CASEBEE_GOOGLE_ALLOWED_EMAILS ?? '').split(',').map((email) => email.trim().toLowerCase()));

export function hasValidGoogleAllowlist() {
  return allowedEmails.size === 2 && [...allowedEmails].every((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
}

export function isGoogleEmailAllowed(email: string | null | undefined) {
  return !loginOnly || (typeof email === 'string' &&
    (publicGoogleLogin ? email.trim().length > 0 : allowedEmails.has(email.toLowerCase())));
}

export function authRequired() {
  if (process.env.CASEBEE_TEST_MODE === 'true') return false;
  return process.env.CASEBEE_AUTH_REQUIRED === 'true' || (process.env.NODE_ENV === 'production' && process.env.CASEBEE_AUTH_REQUIRED !== 'false');
}

export function privateDataAccessEnabled() {
  return !loginOnly && process.env.CASEBEE_DATA_ACCESS_ENABLED === 'true';
}

export function oidcConfigured() {
  return Boolean(process.env.GOOGLE_OIDC_CLIENT_ID && process.env.GOOGLE_OIDC_CLIENT_SECRET && process.env.GOOGLE_OIDC_REDIRECT_URI);
}

function oidcClient() {
  const clientId = process.env.GOOGLE_OIDC_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OIDC_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_OIDC_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) throw new Error('Google OIDC is not configured');
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

function base64Url(bytes: Buffer) {
  return bytes.toString('base64url');
}

function equalHash(expected: string, actual: string) {
  const left = Buffer.from(expected, 'hex');
  const right = Buffer.from(actual, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createCookie(name: string, value: string, options: {maxAge?: number; httpOnly?: boolean; secure?: boolean; sameSite?: 'Lax' | 'Strict'} = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', `SameSite=${options.sameSite ?? 'Lax'}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure ?? (process.env.NODE_ENV === 'production' || process.env.CASEBEE_COOKIE_SECURE === 'true')) parts.push('Secure');
  return parts.join('; ');
}

export function parseCookies(header: string | undefined) {
  return Object.fromEntries((header ?? '').split(';').flatMap((part) => {
    const index = part.indexOf('=');
    if (index < 0) return [];
    return [[part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())]];
  }));
}

export async function beginGoogleLogin() {
  if (!oidcConfigured()) throw new Error('Google OIDC is not configured');
  const state = base64Url(randomBytes(32));
  const nonce = base64Url(randomBytes(32));
  const codeVerifier = base64Url(randomBytes(32));
  const challenge = createHash('sha256').update(codeVerifier).digest('base64url');
  await saveOAuthState({state, nonce, codeVerifier, expiresAt: new Date(Date.now() + oauthStateLifetimeMs)});
  const url = oidcClient().generateAuthUrl({
    access_type: 'online',
    prompt: 'select_account',
    scope: oidcScope,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: CodeChallengeMethod.S256,
  });
  return {url, state, codeVerifier};
}

export async function completeGoogleLogin(input: {code: string; state: string; codeVerifier: string}) {
  const saved = await consumeOAuthState(input.state);
  if (!saved || !equalHash(saved.codeVerifierHash, hashAuthSecret(input.codeVerifier))) throw new Error('Invalid or expired Google login state');
  const client = oidcClient();
  const {tokens} = await client.getToken({code: input.code, codeVerifier: input.codeVerifier});
  if (!tokens.id_token) throw new Error('Google OIDC response did not contain an ID token');
  const ticket = await client.verifyIdToken({idToken: tokens.id_token, audience: process.env.GOOGLE_OIDC_CLIENT_ID});
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.nonce || !equalHash(saved.nonceHash, hashAuthSecret(payload.nonce))) throw new Error('Invalid Google OIDC identity');
  // An email allowlist additionally needs a mailbox for which Google is authoritative.
  if (loginOnly && (!isGoogleEmailAllowed(payload.email) || payload.email_verified !== true ||
    (!publicGoogleLogin && !(payload.email?.toLowerCase().endsWith('@gmail.com') || payload.hd)))) {
    throw new Error('Google account is not allowed');
  }
  const user = await upsertUserWithPrivateWorkspace({provider: 'google', providerSubject: payload.sub, email: payload.email ?? null, displayName: payload.name ?? payload.email ?? 'CaseBee 使用者'});
  const rawSessionId = base64Url(randomBytes(32));
  const expiresAt = new Date(Date.now() + sessionLifetimeMs);
  await createSession(user.id, rawSessionId, expiresAt);
  return {user, rawSessionId, expiresAt};
}

export function sessionCookie(rawSessionId: string, maxAgeSeconds = Math.floor(sessionLifetimeMs / 1000)) {
  return createCookie('casebee_session', rawSessionId, {maxAge: maxAgeSeconds, httpOnly: true, sameSite: 'Lax'});
}

export function clearOidcCookies() {
  return [
    createCookie('casebee_oidc_state', '', {maxAge: 0, httpOnly: true, sameSite: 'Lax'}),
    createCookie('casebee_oidc_verifier', '', {maxAge: 0, httpOnly: true, sameSite: 'Lax'}),
  ];
}

export function clearAuthCookies() {
  return [
    createCookie('casebee_session', '', {maxAge: 0, httpOnly: true, sameSite: 'Lax'}),
    ...clearOidcCookies(),
    createCookie('casebee_csrf', '', {maxAge: 0, httpOnly: false, sameSite: 'Lax'}),
  ];
}

export function oidcCookies(state: string, codeVerifier: string) {
  return [
    createCookie('casebee_oidc_state', state, {maxAge: oauthStateLifetimeMs / 1000, httpOnly: true, sameSite: 'Lax'}),
    createCookie('casebee_oidc_verifier', codeVerifier, {maxAge: oauthStateLifetimeMs / 1000, httpOnly: true, sameSite: 'Lax'}),
  ];
}

export function publicUser(session: AuthSession | AuthUser) {
  return {id: session.id, email: session.email, displayName: session.displayName, workspaceId: session.workspaceId, provider: session.provider, expiresAt: 'expiresAt' in session ? session.expiresAt : null};
}

export {sessionLifetimeMs};
