import {randomBytes, timingSafeEqual} from 'node:crypto';
import type {NextFunction, Request, Response} from 'express';
import {findSession} from '../repositories/authRepository.js';
import {createCookie, isGoogleEmailAllowed, parseCookies} from '../services/authService.js';

declare global {
  namespace Express {
    interface Request {
      auth?: Awaited<ReturnType<typeof findSession>>;
    }
  }
}

export async function loadSession(request: Request) {
  const raw = parseCookies(request.header('cookie')).casebee_session;
  if (!raw) return null;
  const session = await findSession(raw);
  return session && isGoogleEmailAllowed(session.email) ? session : null;
}

export async function requireSession(request: Request, response: Response, next: NextFunction) {
  if (request.method === 'OPTIONS') {
    next();
    return;
  }
  try {
    request.auth = await loadSession(request);
    if (!request.auth) {
      response.status(401).json({error: {message: 'Authentication required'}});
      return;
    }
    next();
  } catch {
    response.status(503).json({error: {message: 'Authentication unavailable'}});
  }
}

export function issueCsrfCookie(response: Response) {
  const token = randomBytes(32).toString('base64url');
  response.setHeader('Set-Cookie', createCookie('casebee_csrf', token, {maxAge: 8 * 60 * 60, httpOnly: false, sameSite: 'Lax'}));
  return token;
}

export function requireCsrf(request: Request, response: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    next();
    return;
  }
  const cookie = parseCookies(request.header('cookie')).casebee_csrf;
  const header = request.header('x-csrf-token');
  if (!cookie || !header) {
    response.status(403).json({error: {message: 'CSRF validation failed'}});
    return;
  }
  const left = Buffer.from(cookie);
  const right = Buffer.from(header);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    response.status(403).json({error: {message: 'CSRF validation failed'}});
    return;
  }
  next();
}
