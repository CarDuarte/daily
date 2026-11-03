import crypto from 'node:crypto';
import { HttpError } from './storage/records.js';

const COOKIE = 'daily_session';
const MAX_AGE_S = 60 * 60 * 24 * 30;
const RENEW_AFTER_S = 60 * 60 * 24 * 7;
const MIN_PASSWORD = 12;
const MIN_SECRET = 32;

export function createAuthFromEnv(env = process.env) {
  return createAuth({
    password: env.APP_PASSWORD ?? '',
    secret: env.SESSION_SECRET ?? '',
    publicDeployment: Boolean(env.VERCEL),
  });
}

/**
 * Single-user password sign-in with an HMAC-signed cookie. On a public deployment it is
 * mandatory and fails closed when misconfigured; locally it is off unless APP_PASSWORD is set.
 */
export function createAuth({ password, secret, publicDeployment, failureDelayMs = 800 }) {
  let configError = null;
  if (publicDeployment) {
    if (!password) {
      configError = 'Sign-in is not set up: add APP_PASSWORD in Vercel (Settings > Environment Variables) and deploy again.';
    } else if (password.length < MIN_PASSWORD) {
      configError = `APP_PASSWORD must be at least ${MIN_PASSWORD} characters long.`;
    } else if (secret.length < MIN_SECRET) {
      configError = `SESSION_SECRET must be a random string of at least ${MIN_SECRET} characters.`;
    }
  }
  const required = publicDeployment || Boolean(password);
  // Locally a password may be set without a secret; sessions then end when the server restarts.
  const signingSecret = secret || crypto.randomBytes(32).toString('hex');
  // Keyed on the password too, so changing APP_PASSWORD signs every device out.
  const key = crypto.createHmac('sha256', signingSecret).update(`daily-session:${sha256(password).toString('hex')}`).digest();

  const mac = (body) => crypto.createHmac('sha256', key).update(body).digest('base64url');

  function sign(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${mac(body)}`;
  }

  function verify(token) {
    if (!token) return null;
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const expected = Buffer.from(mac(body));
    const given = Buffer.from(sig);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return typeof payload.exp === 'number' && payload.exp > nowSeconds() ? payload : null;
    } catch {
      return null;
    }
  }

  function setCookie(req, res, value, maxAge) {
    const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
    if (publicDeployment || req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https') parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  function issue(req, res) {
    const iat = nowSeconds();
    setCookie(req, res, sign({ v: 1, iat, exp: iat + MAX_AGE_S }), MAX_AGE_S);
  }

  const session = (req) => verify(readCookie(req, COOKIE));

  return {
    required,
    configError,

    status(req) {
      return {
        authRequired: required,
        authenticated: !configError && (!required || Boolean(session(req))),
        configError,
      };
    },

    async login(req, res) {
      if (configError) throw new HttpError(503, configError);
      if (!required) return;
      const input = req.body?.password;
      const ok = typeof input === 'string' && password && crypto.timingSafeEqual(sha256(input), sha256(password));
      if (!ok) {
        await new Promise((resolve) => setTimeout(resolve, failureDelayMs));
        throw new HttpError(401, 'Wrong password');
      }
      issue(req, res);
    },

    logout(req, res) {
      setCookie(req, res, '', 0);
    },

    middleware(req, res, next) {
      if (configError) return next(new HttpError(503, configError));
      if (!required) return next();
      const current = session(req);
      if (!current) return next(new HttpError(401, 'Please sign in'));
      if (nowSeconds() - current.iat > RENEW_AFTER_S) issue(req, res);
      next();
    },
  };
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest();
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}
