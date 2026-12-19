import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import {
  ASSETS,
  EUR_TO_XOF_RATE,
  PAYMENT_METHODS,
  canTransitionOrder,
  createQuote,
  createSellQuote,
  parseUnits,
  validateCryptoAddress,
  validateOrder,
  type OrderKind,
} from '@skalet/core';
import { pool, query, transaction } from './db';
import type { PoolClient } from 'pg';

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email?: string; phone?: string; status?: string; country?: string };
      sessionId?: string;
      sessionMfaVerified?: boolean;
      backofficeSession?: boolean;
      correlationId?: string;
      rawBody?: Buffer;
      internalRoles?: string[];
    }
  }
}

export const app = express();
// Render terminates TLS and forwards requests through one trusted proxy.
// Use the originating client IP for rate limits and audit hashing.
app.set('trust proxy', 1);
const port = Number(process.env.PORT || 4000);
const isProduction = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test';
const realOpsEnabled = process.env.REAL_OPERATIONS_ENABLED === 'true' && Boolean(pool);

// Ephemeral random secrets in development/test so no public static secret is ever hardcoded
const devEphemeralSecret = randomBytes(32).toString('hex');
const jwtSecret = process.env.JWT_SECRET || (isProduction ? '' : devEphemeralSecret);
const otpSecret = process.env.OTP_SECRET || (isProduction ? '' : devEphemeralSecret);
const ipHashSecret = process.env.IP_HASH_SECRET || (isProduction ? '' : devEphemeralSecret);

if (!jwtSecret) throw new Error('JWT_SECRET doit être configurée en production');
if (isProduction && (jwtSecret.length < 32 || otpSecret.length < 32 || ipHashSecret.length < 32)) {
  throw new Error('Les secrets JWT, OTP et IP doivent avoir au moins 32 caractères en production');
}
if (isProduction && !pool) throw new Error('DATABASE_URL obligatoire en production');
if (isProduction && !/^[a-fA-F0-9]{64}$/.test(process.env.MFA_ENCRYPTION_KEY || '')) {
  throw new Error('MFA_ENCRYPTION_KEY doit contenir 32 octets hexadécimaux en production');
}

const allowedCorsOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

function isHostedAppOrigin(origin?: string): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'web.telegram.org' || host === 'webk.telegram.org' ||
      host.endsWith('.vercel.app') || host.endsWith('.netlify.app');
  } catch {
    return false;
  }
}

if (isProduction && !allowedCorsOrigins.length) {
  console.warn('[SECURITY WARNING] CORS_ORIGIN est vide en production : toutes les requêtes navigateur cross-origin seront bloquées.');
}

app.disable('x-powered-by');
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);
app.use(rateLimit({ windowMs: 15 * 60_000, max: isProduction ? 300 : 1200, standardHeaders: true, legacyHeaders: false }));
const authRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  max: isProduction ? 15 : 120,
  skip: () => isTest,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(
  cors({
    origin: (origin, callback) => {
      const explicitlyAllowed = !origin || allowedCorsOrigins.includes(origin);
      const hostedAppAllowed = isProduction && isHostedAppOrigin(origin);
      const developmentAllowed = !isProduction;
      callback(null, explicitlyAllowed || hostedAppAllowed || developmentAllowed ? true : false);
    },
    credentials: true,
  })
);
app.use(
  express.json({
    limit: '64kb',
    verify: (req, _res, buf) => {
      (req as Request).rawBody = Buffer.from(buf);
    },
  })
);
app.use((req, res, next) => {
  req.correlationId = req.header('X-Correlation-ID')?.slice(0, 100) || randomUUID();
  res.setHeader('X-Correlation-ID', req.correlationId);
  next();
});

const ACCESS_TOKEN_TTL_SECONDS = 900; // 15 minutes
const REFRESH_TOKEN_TTL_SECONDS = 86400 * 30; // Sliding 30-day inactivity window

type User = {
  id: string;
  email?: string;
  pendingEmail?: string;
  emailVerifiedAt?: number;
  phone?: string;
  displayName?: string;
  country: string;
  status: string;
  passwordHash?: string;
  mfaEnabled?: boolean;
  mfaSecretCiphertext?: string;
};

type MemorySession = {
  id: string;
  userId: string;
  refreshTokenHash: string;
  mfaVerified: boolean;
  backoffice?: boolean;
  expiresAt: number;
  revokedAt?: number;
};

type MemoryReferralCode = { code: string; ownerId: string; status: string; createdAt: string };
type MemoryReferral = {
  id: string;
  code: string;
  ownerId: string;
  referredUserId: string;
  status: string;
  signupReward: number;
  operationReward: number;
  reward: number;
  eligibleAt?: string;
  qualifiedOrderId?: string;
  qualifiedAt?: string;
  country: string;
  createdAt: string;
};

// Ephemeral in-memory stores for local development/tests when DATABASE_URL is absent
const memoryOrders = new Map<string, Record<string, unknown>>();
const memoryQuotes = new Map<string, Record<string, unknown>>();
const memoryUsers = new Map<string, User>();
const memoryRoles = new Map<string, string[]>();
const memoryOtp = new Map<string, { code: string; expires: number; purpose: string; attempts: number }>();
const memorySessions = new Map<string, MemorySession>();
const memoryKeys = new Map<string, { id: string; requestHash: string }>();
const memoryReferralCodes = new Map<string, MemoryReferralCode>();
const memoryReferrals = new Map<string, MemoryReferral>();

const REFERRAL_SIGNUP_AFEX = 30;
const REFERRAL_QUALIFIED_OP_AFEX = 50;
const REFERRAL_MIN_ORDER_USD = 10;

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const asText = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const sendError = (res: Response, status: number, message: string, extra?: Record<string, unknown>) =>
  res.status(status).json({ error: message, correlationId: res.getHeader('X-Correlation-ID'), ...extra });
const asyncRoute =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch(next);
  };

function signToken(payload: Record<string, unknown>) {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${head}.${body}`;
  return `${data}.${createHmac('sha256', jwtSecret).update(data).digest('base64url')}`;
}

function readToken(token: string) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const data = `${parts[0]}.${parts[1]}`;
  const expected = createHmac('sha256', jwtSecret).update(data).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(parts[2], 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    return p.exp > Date.now() / 1000 ? (p as { sub: string; sid?: string; exp: number }) : null;
  } catch {
    return null;
  }
}

const hashIp = (ip?: string) => sha(`${ipHashSecret}:${ip || '127.0.0.1'}`);
const hashOtp = (destination: string, purpose: string, code: string) =>
  createHmac('sha256', otpSecret).update(`${destination}:${purpose}:${code}`).digest('hex');

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  try {
    const [salt, key] = stored.split(':');
    if (!salt || !key) return false;
    const keyBuffer = Buffer.from(key, 'hex');
    const derived = scryptSync(password, salt, 32);
    return keyBuffer.length === derived.length && timingSafeEqual(keyBuffer, derived);
  } catch {
    return false;
  }
}

const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(input: Buffer) {
  let bits = 0,
    value = 0,
    out = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += base32Alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
      value &= (1 << bits) - 1;
    }
  }
  if (bits) out += base32Alphabet[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(input: string) {
  let bits = 0,
    value = 0;
  const out: number[] = [];
  for (const char of input.toUpperCase().replace(/=+$/, '')) {
    const index = base32Alphabet.indexOf(char);
    if (index < 0) throw new Error('Secret TOTP invalide');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(out);
}

function encryptMfaSecret(secret: string) {
  const key = Buffer.from(process.env.MFA_ENCRYPTION_KEY || sha(jwtSecret).slice(0, 64), 'hex');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ciphertext.toString('hex')}`;
}

function decryptMfaSecret(value: string) {
  const [ivHex, tagHex, dataHex] = value.split(':');
  const key = Buffer.from(process.env.MFA_ENCRYPTION_KEY || sha(jwtSecret).slice(0, 64), 'hex');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

function kycDocumentEncryptionKey(): Buffer | null {
  const configured = process.env.KYC_DOCUMENT_ENCRYPTION_KEY || '';
  if (/^[a-fA-F0-9]{64}$/.test(configured)) return Buffer.from(configured, 'hex');
  return null;
}

function encryptKycDocument(data: Buffer) {
  const key = kycDocumentEncryptionKey();
  if (!key) throw new Error('KYC document encryption is not configured');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

function decryptKycDocument(ciphertext: Buffer, iv: Buffer, authTag: Buffer) {
  const key = kycDocumentEncryptionKey();
  if (!key) throw new Error('KYC document encryption is not configured');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function encryptKycPrivateData(value: string) {
  const key = kycDocumentEncryptionKey();
  if (!key) throw new Error('KYC private data encryption is not configured');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

function decryptKycPrivateData(ciphertext: Buffer, iv: Buffer, authTag: Buffer) {
  const key = kycDocumentEncryptionKey();
  if (!key) throw new Error('KYC private data encryption is not configured');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function verifyTotp(secret: string, code: string, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) return false;
  const key = base32Decode(secret);
  for (const step of [-1, 0, 1]) {
    const counter = BigInt(Math.floor(now / 30_000) + step);
    const counterBytes = Buffer.alloc(8);
    counterBytes.writeBigUInt64BE(counter);
    const digest = createHmac('sha1', key).update(counterBytes).digest();
    const offset = digest[digest.length - 1] & 15;
    const value = ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
    if (timingSafeEqual(Buffer.from(value), Buffer.from(code))) return true;
  }
  return false;
}

async function issueSessionTokens(userId: string, ip: string | undefined, mfaVerified: boolean, client?: import('pg').PoolClient, backoffice = false) {
  const sessionId = randomUUID();
  const nowSec = Math.floor(Date.now() / 1000);
  const accessExp = nowSec + ACCESS_TOKEN_TTL_SECONDS;
  const refreshExp = nowSec + REFRESH_TOKEN_TTL_SECONDS;
  const accessToken = signToken({ sub: userId, sid: sessionId, exp: accessExp });
  const refreshToken = randomBytes(32).toString('base64url');
  const refreshHash = sha(refreshToken);

  if (pool) {
    const insertSession = `INSERT INTO user_sessions(id, user_id, token_hash, refresh_token_hash, ip_hash, mfa_verified_at, expires_at, is_backoffice)
       VALUES($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() ELSE NULL END, to_timestamp($7), $8)`;
    const params =
      [sessionId, userId, sha(accessToken), refreshHash, hashIp(ip), mfaVerified, refreshExp, backoffice] as const;
    if (client) {
      await client.query(insertSession, [...params]);
    } else {
      await query(
        insertSession,
        [...params]
      );
    }
  } else {
    memorySessions.set(sessionId, {
      id: sessionId,
      userId,
      refreshTokenHash: refreshHash,
      mfaVerified,
      backoffice,
      expiresAt: refreshExp * 1000,
    });
  }

  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
}

const auth = asyncRoute(async (req, res, next) => {
  const raw = req.header('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  const payload = raw ? readToken(raw) : null;
  if (!payload || !payload.sid) return sendError(res, 401, 'Authentification requise');

  if (pool) {
    const result = await query<{
      id: string;
      status: string;
      email: string | null;
      phone: string | null;
      country: string;
      mfa_verified_at: Date | null;
      is_backoffice: boolean;
    }>(
      `SELECT u.id, u.status, u.email, u.phone, u.country, s.mfa_verified_at, s.is_backoffice
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [payload.sid, payload.sub]
    );
    if (!result.rowCount || result.rows[0].status !== 'ACTIVE') {
      return sendError(res, 401, 'Session expirée ou compte indisponible');
    }
    req.user = {
      id: result.rows[0].id,
      status: result.rows[0].status,
      email: result.rows[0].email || undefined,
      phone: result.rows[0].phone || undefined,
      country: result.rows[0].country,
    };
    req.sessionId = payload.sid;
    req.sessionMfaVerified = !!result.rows[0].mfa_verified_at;
    req.backofficeSession = result.rows[0].is_backoffice;
    return next();
  }

  const session = memorySessions.get(payload.sid);
  const user = memoryUsers.get(payload.sub);
  if (!session || session.revokedAt || session.expiresAt <= Date.now() || !user || user.status !== 'ACTIVE') {
    return sendError(res, 401, 'Session invalide ou expirée');
  }
  req.user = { id: user.id, email: user.email, phone: user.phone, country: user.country, status: user.status };
  req.sessionId = payload.sid;
  req.sessionMfaVerified = session.mfaVerified;
  req.backofficeSession = session.backoffice;
  next();
});

const optionalAuth = (req: Request, res: Response, next: NextFunction) =>
  req.header('Authorization') ? auth(req, res, next) : next();

const internal = asyncRoute(async (req, res, next) => {
  if (!req.user) return sendError(res, 401, 'Authentification requise');
  if (req.backofficeSession) {
    req.internalRoles = ['admin'];
    return next();
  }
  const allow = (
    process.env.INTERNAL_ROLES ||
    'supervisor,compliance,finance,marketing,support,payments,crypto,treasury,auditor,admin'
  ).split(',');

  let userRoles: string[] = [];
  if (pool) {
    const roles = await query<{ role: string }>(
      'SELECT role FROM user_roles WHERE user_id=$1 AND revoked_at IS NULL',
      [req.user.id]
    );
    userRoles = roles.rows.map(r => r.role);
  } else {
    userRoles = memoryRoles.get(req.user.id) || [];
  }

  if (!userRoles.some(r => allow.includes(r))) {
    return sendError(res, 403, 'Permission insuffisante');
  }
  if (userRoles.some(r => r !== 'client') && !req.sessionMfaVerified) {
    return sendError(
      res,
      403,
      'Activez la MFA puis reconnectez-vous avec un code TOTP avant d’utiliser le back-office'
    );
  }
  req.internalRoles = userRoles;
  next();
});

const requireRoles =
  (...allowed: string[]) =>
  (req: Request, res: Response, next: NextFunction) =>
    req.internalRoles?.some(r => allowed.includes(r))
      ? next()
      : sendError(res, 403, 'Permission insuffisante pour cette opération');

const apiKeyAuth = (scope: string) =>
  asyncRoute(async (req, res, next) => {
    if (!pool) return sendError(res, 503, 'API marchands non configurée');
    const raw = asText(req.header('X-AFRIBUILD-API-KEY') || req.header('X-SKALET-API-KEY'), 150);
    if (!raw) return sendError(res, 401, 'Clé API requise');
    const found = await query<{ id: string; owner_id: string; scopes: string[]; rate_limit: number }>(
      'SELECT id,owner_id,scopes,rate_limit FROM api_keys WHERE key_hash=$1 AND revoked_at IS NULL',
      [sha(raw)]
    );
    if (!found.rowCount || !found.rows[0].scopes.includes(scope)) {
      return sendError(res, 403, 'Clé API invalide ou portée manquante');
    }
    const key = found.rows[0];
    const count = await query<{ count: string }>(
      "SELECT count(*) FROM api_usage_logs WHERE api_key_id=$1 AND created_at>now()-interval '1 minute'",
      [key.id]
    );
    if (Number(count.rows[0].count) >= key.rate_limit) return sendError(res, 429, 'Quota API dépassé');
    await query('INSERT INTO api_usage_logs(id,api_key_id,route) VALUES($1,$2,$3)', [
      randomUUID(),
      key.id,
      req.path.slice(0, 160),
    ]);
    const owner = await query<{
      id: string;
      email: string | null;
      phone: string | null;
      status: string;
      country: string;
    }>("SELECT id,email,phone,status,country FROM users WHERE id=$1 AND status='ACTIVE'", [key.owner_id]);
    if (!owner.rowCount) return sendError(res, 401, 'Compte marchand indisponible');
    req.user = {
      id: owner.rows[0].id,
      email: owner.rows[0].email || undefined,
      phone: owner.rows[0].phone || undefined,
      status: owner.rows[0].status,
      country: owner.rows[0].country,
    };
    next();
  });

function checkAddress(address: unknown, network: unknown) {
  return validateCryptoAddress(asText(address, 160), asText(network, 40)).valid;
}

function findAssetForNetwork(symbol: unknown, network?: unknown) {
  const assetSymbol = asText(symbol, 12).toUpperCase();
  const candidates = ASSETS.filter(asset => asset.symbol === assetSymbol);
  const requestedNetwork = asText(network, 40).toLowerCase();
  return requestedNetwork
    ? candidates.find(asset => asset.network.toLowerCase() === requestedNetwork)
    : candidates[0];
}

function assetNetworkId(network: string): string {
  return network === 'BEP20' ? 'bsc' : network === 'TRON' ? 'tron' : network.toLowerCase();
}

async function dispatchOtpChallenge(destination: string, purpose: 'login' | 'register' | 'recovery' | 'email-verification') {
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination);
  const otpUrl = process.env.OTP_PROVIDER_URL;
  if (isProduction && (!otpUrl || !process.env.OTP_PROVIDER_TOKEN)) {
    throw Object.assign(new Error('Aucun adaptateur OTP opérationnel configuré'), { statusCode: 503 });
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const expires = new Date(Date.now() + 5 * 60_000);

  if (pool) {
    await query('INSERT INTO otp_challenges(id,destination,code_hash,purpose,expires_at) VALUES($1,$2,$3,$4,$5)', [
      randomUUID(),
      destination,
      hashOtp(destination, purpose, code),
      purpose,
      expires,
    ]);
  } else {
    memoryOtp.set(destination, { code, expires: expires.getTime(), purpose, attempts: 0 });
  }

  if (otpUrl) {
    try {
      const delivery = await fetch(otpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.OTP_PROVIDER_TOKEN}`,
        },
        body: JSON.stringify({
          to: destination,
          channel: email ? 'email' : 'sms',
          code,
          purpose,
          expiresAt: expires.toISOString(),
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!delivery.ok) throw new Error('OTP provider rejected delivery');
      return { expiresAt: expires.toISOString(), delivery: 'provider' as const };
    } catch {
      if (pool) {
        await query('UPDATE otp_challenges SET consumed_at=now() WHERE destination=$1 AND consumed_at IS NULL', [
          destination,
        ]);
      } else {
        memoryOtp.delete(destination);
      }
      throw Object.assign(new Error('Le fournisseur OTP ne répond pas'), { statusCode: 503 });
    }
  }

  if (!isTest) console.info(`[AFRIBUILD DEV OTP] ${destination}: ${code}`);
  return { expiresAt: expires.toISOString(), delivery: 'console-dev-only' as const, devCode: isTest ? code : undefined };
}

async function sendSupabaseSignupConfirmation(email: string, displayName: string, userId?: string): Promise<boolean> {
  const supabaseUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!supabaseUrl || !anonKey) {
    console.warn({ event: 'supabase_signup_confirmation_skipped', reason: 'Supabase Auth is not configured' });
    return false;
  }

  try {
    const redirectTo = process.env.SUPABASE_EMAIL_REDIRECT_URL?.trim() || 'https://afribuild-exchange.onrender.com/auth/confirm';
    const signupUrl = new URL(`${supabaseUrl}/auth/v1/signup`);
    signupUrl.searchParams.set('redirect_to', redirectTo);
    const response = await fetch(signupUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anonKey },
      body: JSON.stringify({ email, password: randomBytes(32).toString('base64url'), data: { display_name: displayName, ...(userId ? { afribuild_user_id: userId } : {}) } }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      // Supabase may already have created an unconfirmed user during an earlier attempt.
      // In that case, resend its signup confirmation instead of silently giving up.
      if (response.status === 400 || response.status === 422) {
        const resendUrl = new URL(`${supabaseUrl}/auth/v1/resend`);
        resendUrl.searchParams.set('redirect_to', redirectTo);
        const resend = await fetch(resendUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anonKey },
          body: JSON.stringify({ type: 'signup', email }),
          signal: AbortSignal.timeout(8000),
        });
        if (resend.ok) return true;
        console.warn({ event: 'supabase_signup_confirmation_failed', status: response.status, resendStatus: resend.status });
        return false;
      }
      console.warn({ event: 'supabase_signup_confirmation_failed', status: response.status });
      return false;
    }
    // The raw Supabase Auth REST endpoint returns the user fields at the top
    // level (including confirmation_sent_at); SDK wrappers instead return
    // { user, session }. Accept both response shapes.
    const result = await response.json() as {
      id?: string;
      email?: string;
      email_confirmed_at?: string | null;
      confirmed_at?: string | null;
      confirmation_sent_at?: string | null;
      access_token?: string;
      session?: unknown;
      user?: { email?: string; email_confirmed_at?: string | null; confirmed_at?: string | null; confirmation_sent_at?: string | null };
    };
    const authUser = result.user || result;
    const returnedEmail = authUser.email?.trim().toLowerCase();
    const confirmationWasSent = !!authUser.confirmation_sent_at;
    const hasSession = !!result.session || !!result.access_token;
    const pendingConfirmation = !hasSession && returnedEmail === email && !authUser.email_confirmed_at && !authUser.confirmed_at && confirmationWasSent;
    if (!pendingConfirmation) console.warn({ event: 'supabase_signup_confirmation_not_pending' });
    return pendingConfirmation;
  } catch {
    console.warn({ event: 'supabase_signup_confirmation_failed', reason: 'request failed' });
    return false;
  }
}

// ─── Public / Discovery ───────────────────────────────────────────────────────
function buildPaymentInstructions(methodId: unknown, amountXof: unknown, reference: unknown, live: boolean) {
  const method = PAYMENT_METHODS.find(item => item.id === methodId);
  if (!method) return null;
  const recipient = asText(process.env[`PAYMENT_RECEIVER_${method.id}`], 80) || null;
  const recipientName = asText(process.env[`PAYMENT_RECEIVER_NAME_${method.id}`], 100) || null;
  const amount = Number(amountXof) || 0;
  return {
    provider: method.name,
    ussd: method.ussdHint,
    recipient: live ? recipient : null,
    recipientName: live ? recipientName : null,
    amountXof: amount,
    reference: String(reference || ''),
    note: live
      ? `Envoyez exactement ${amount} XOF via ${method.name} au destinataire affiché et indiquez la référence.`
      : 'Mode simulation : aucun paiement réel ne doit être envoyé.',
  };
}

app.get('/', (_req, res) => {
  res.json({
    service: 'afribuild-exchange-api',
    status: 'running',
    version: '0.2.0',
    realOperations: realOpsEnabled,
    documentation: '/health',
  });
});

function sendEmailConfirmationPage(res: Response, status: number, title: string, message: string) {
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).type('html').send(`<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Afribuild</title>
<style>body{margin:0;background:#f3f7f5;color:#17251f;font:16px system-ui,sans-serif;min-height:100vh;display:grid;place-items:center}.card{box-sizing:border-box;width:min(92vw,460px);padding:32px;border-radius:20px;background:white;box-shadow:0 12px 36px #1232;text-align:center}h1{font-size:24px;margin:0 0 12px}p{line-height:1.55;color:#52645b}a{color:#0e684c;font-weight:700}</style></head>
<body><main class="card"><h1>${title}</h1><p>${message}</p><p><a href="mailto:afribuildexchange@gmail.com">afribuildexchange@gmail.com</a></p></main></body></html>`);
}

function sendEmailConfirmationPrompt(res: Response, tokenHash: string, type: string) {
  const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(`<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Confirmer votre adresse · Afribuild</title>
<style>body{margin:0;background:#f3f7f5;color:#17251f;font:16px system-ui,sans-serif;min-height:100vh;display:grid;place-items:center}.card{box-sizing:border-box;width:min(92vw,460px);padding:32px;border-radius:20px;background:white;box-shadow:0 12px 36px #1232;text-align:center}h1{font-size:24px;margin:0 0 12px}p{line-height:1.55;color:#52645b}button{border:0;border-radius:10px;padding:13px 20px;background:#0e684c;color:white;font-size:15px;font-weight:700;cursor:pointer}a{color:#0e684c;font-weight:700}</style></head>
<body><main class="card"><h1>Confirmer votre adresse e-mail</h1><p>Appuyez sur le bouton pour terminer la confirmation avec Supabase.</p><form method="post" action="/auth/confirm"><input type="hidden" name="token_hash" value="${escapeHtml(tokenHash)}"><input type="hidden" name="type" value="${escapeHtml(type)}"><button type="submit">Confirmer mon adresse</button></form><p><a href="mailto:afribuildexchange@gmail.com">afribuildexchange@gmail.com</a></p></main></body></html>`);
}

app.get('/auth/confirm', (req, res) => {
  const tokenHash = asText(req.query.token_hash || req.query.token, 2048);
  const type = asText(req.query.type, 32) || 'email';
  if (!tokenHash || !['email', 'signup', 'email_change'].includes(type)) {
    return sendEmailConfirmationPage(res, 400, 'Lien invalide', 'Ce lien de confirmation est incomplet ou ne correspond pas à une confirmation d’e-mail.');
  }
  if (!process.env.SUPABASE_URL?.trim() || !process.env.SUPABASE_ANON_KEY?.trim()) {
    return sendEmailConfirmationPage(res, 503, 'Configuration requise', 'La confirmation Supabase n’est pas encore configurée sur le serveur.');
  }
  return sendEmailConfirmationPrompt(res, tokenHash, type);
});

app.post('/auth/confirm', express.urlencoded({ extended: false, limit: '4kb' }), asyncRoute(async (req, res) => {
  const tokenHash = asText(req.body?.token_hash, 2048);
  const type = asText(req.body?.type, 32) || 'email';
  if (!tokenHash || !['email', 'signup', 'email_change'].includes(type)) {
    return sendEmailConfirmationPage(res, 400, 'Lien invalide', 'Ce lien de confirmation est incomplet ou ne correspond pas à une confirmation d’e-mail.');
  }
  const supabaseUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const supabaseKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!supabaseUrl || !supabaseKey) {
    return sendEmailConfirmationPage(res, 503, 'Configuration requise', 'La confirmation Supabase n’est pas encore configurée sur le serveur.');
  }
  try {
    const response = await fetch(`${supabaseUrl}/auth/v1/verify`, {
      method: 'POST',
      headers: { apikey: supabaseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token_hash: tokenHash, type }),
      signal: AbortSignal.timeout(10000),
    });
    const verificationPayload = await response.clone().json().catch(() => null) as { user?: { id?: string; email?: string; user_metadata?: { afribuild_user_id?: string } } } | null;
    const verifiedEmail = verificationPayload?.user?.email?.trim().toLowerCase();
    const afribuildUserId = verificationPayload?.user?.user_metadata?.afribuild_user_id;
    if (response.ok && pool && verifiedEmail) {
      const confirmed = await query<{ id: string }>(
        `UPDATE users SET
           email=CASE WHEN lower(pending_email)=lower($2) THEN pending_email ELSE email END,
           email_verified_at=now(),
           status=CASE WHEN status='PENDING_VERIFICATION' THEN 'ACTIVE' ELSE status END,
           pending_email=CASE WHEN lower(pending_email)=lower($2) THEN NULL ELSE pending_email END,
           updated_at=now()
         WHERE ($1::uuid IS NOT NULL AND id=$1::uuid AND (lower(email)=lower($2) OR lower(pending_email)=lower($2)))
            OR ($1::uuid IS NULL AND (lower(email)=lower($2) OR lower(pending_email)=lower($2)))
         RETURNING id`,
        [afribuildUserId || null, verifiedEmail]
      );
      for (const row of confirmed.rows) {
        await creditReferralSignupBonus(row.id);
      }
    } else if (response.ok && verifiedEmail && afribuildUserId) {
      const account = memoryUsers.get(afribuildUserId);
      if (account && (account.email?.toLowerCase() === verifiedEmail || account.pendingEmail?.toLowerCase() === verifiedEmail)) {
        account.email = verifiedEmail;
        account.emailVerifiedAt = Date.now();
        if (account.status === 'PENDING_VERIFICATION') account.status = 'ACTIVE';
        account.pendingEmail = undefined;
        await creditReferralSignupBonus(account.id);
      }
    }
    if (!response.ok) {
      return sendEmailConfirmationPage(res, 400, 'Confirmation impossible', 'Ce lien est invalide, a expiré ou a déjà été utilisé. Demandez un nouveau lien de confirmation.');
    }
    return sendEmailConfirmationPage(res, 200, 'Adresse e-mail confirmée', 'Votre adresse e-mail a été confirmée par Supabase. Vous pouvez revenir à Afribuild.');
  } catch {
    return sendEmailConfirmationPage(res, 503, 'Service indisponible', 'La confirmation ne peut pas être vérifiée pour le moment. Réessayez dans quelques instants.');
  }
}));

app.get(
  '/health',
  asyncRoute(async (_req, res) => {
    let database = 'memory-dev';
    let dbError: string | undefined;
    if (pool) {
      try {
        await pool.query('SELECT 1');
        database = 'connected';
      } catch (e) {
        database = 'error';
        dbError = e instanceof Error ? e.message : 'connection_failed';
      }
    }
    res.json({
      ok: true,
      service: 'afribuild-exchange-api',
      mode: realOpsEnabled ? 'live' : isProduction ? 'restricted' : 'demo',
      database,
      dbError,
      realOperations: realOpsEnabled,
    });
  })
);

type MarketSnapshot = {
  prices: Record<string, { priceXof: number; priceUsd?: number; change24h?: number }>;
  source: string;
  updatedAt: string;
  fetchedAtMs: number;
};

let cachedMarket: MarketSnapshot | null = null;

async function getReferralMinOrderXof(): Promise<number> {
  const snapshot = await getLiveMarketSnapshot();
  const usdt = snapshot.prices['USDT'];
  const usdXof =
    usdt && usdt.priceXof > 0
      ? usdt.priceXof
      : Object.values(snapshot.prices).find(p => p.priceUsd && p.priceUsd > 0 && p.priceXof > 0)
        ? (() => {
            const p = Object.values(snapshot.prices).find(item => item.priceUsd && item.priceUsd > 0 && item.priceXof > 0)!;
            return p.priceXof / p.priceUsd!;
          })()
        : 607;
  return Math.max(1, Math.round(usdXof * REFERRAL_MIN_ORDER_USD));
}

function buildReferralCode(): string {
  return `AB${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

async function getOrCreateReferralCode(userId: string): Promise<{ code: string; status: string; created_at: string }> {
  if (pool) {
    const existing = await query<{ code: string; status: string; created_at: Date }>(
      "SELECT code,status,created_at FROM referral_codes WHERE owner_id=$1 AND status='ACTIVE' ORDER BY created_at DESC LIMIT 1",
      [userId]
    );
    if (existing.rowCount) {
      const row = existing.rows[0];
      return { code: row.code, status: row.status, created_at: row.created_at.toISOString() };
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = buildReferralCode();
      try {
        const inserted = await query<{ code: string; status: string; created_at: Date }>(
          'INSERT INTO referral_codes(code,owner_id) VALUES($1,$2) RETURNING code,status,created_at',
          [code, userId]
        );
        const row = inserted.rows[0];
        return { code: row.code, status: row.status, created_at: row.created_at.toISOString() };
      } catch (err: any) {
        if (err?.code !== '23505') throw err;
      }
    }
    throw new Error('Impossible de générer un code de parrainage unique');
  }

  for (const item of memoryReferralCodes.values()) {
    if (item.ownerId === userId && item.status === 'ACTIVE') {
      return { code: item.code, status: item.status, created_at: item.createdAt };
    }
  }
  const code = buildReferralCode();
  const created = { code, ownerId: userId, status: 'ACTIVE', createdAt: new Date().toISOString() };
  memoryReferralCodes.set(code, created);
  return { code: created.code, status: created.status, created_at: created.createdAt };
}

async function linkReferralCode(referredUserId: string, rawCode: string, country: string, client?: PoolClient): Promise<'created' | 'already_linked'> {
  const code = rawCode.trim().toUpperCase();
  if (!code) return 'already_linked';
  if (pool) {
    const exec = client ? client.query.bind(client) : query;
    const found = await exec<{ owner_id: string; status: string }>(
      'SELECT owner_id,status FROM referral_codes WHERE code=$1',
      [code]
    );
    if (!found.rowCount || found.rows[0].status !== 'ACTIVE') {
      throw Object.assign(new Error('Code de parrainage invalide'), { statusCode: 404 });
    }
    if (found.rows[0].owner_id === referredUserId) {
      throw Object.assign(new Error('Auto-parrainage interdit'), { statusCode: 400 });
    }
    const inserted = await exec<{ id: string }>(
      `INSERT INTO referrals(id,code,referred_user_id,status,reward,signup_reward,operation_reward)
       VALUES($1,$2,$3,'PENDING',0,0,0)
       ON CONFLICT(referred_user_id) DO NOTHING
       RETURNING id`,
      [randomUUID(), code, referredUserId]
    );
    return inserted.rowCount ? 'created' : 'already_linked';
  }

  const found = memoryReferralCodes.get(code);
  if (!found || found.status !== 'ACTIVE') {
    throw Object.assign(new Error('Code de parrainage invalide'), { statusCode: 404 });
  }
  if (found.ownerId === referredUserId) {
    throw Object.assign(new Error('Auto-parrainage interdit'), { statusCode: 400 });
  }
  if (memoryReferrals.has(referredUserId)) return 'already_linked';
  memoryReferrals.set(referredUserId, {
    id: randomUUID(),
    code,
    ownerId: found.ownerId,
    referredUserId,
    status: 'PENDING',
    signupReward: 0,
    operationReward: 0,
    reward: 0,
    country,
    createdAt: new Date().toISOString(),
  });
  return 'created';
}

async function creditReferralSignupBonus(referredUserId: string, client?: PoolClient): Promise<void> {
  if (pool) {
    const exec = client ? client.query.bind(client) : query;
    await exec(
      `UPDATE referrals
       SET signup_reward = $2,
           reward = $2 + COALESCE(operation_reward, 0),
           status = CASE WHEN COALESCE(operation_reward, 0) > 0 THEN 'QUALIFIED' ELSE 'SIGNED_UP' END,
           eligible_at = COALESCE(eligible_at, now())
       WHERE referred_user_id = $1 AND COALESCE(signup_reward, 0) = 0`,
      [referredUserId, REFERRAL_SIGNUP_AFEX]
    );
    return;
  }
  const ref = memoryReferrals.get(referredUserId);
  if (ref && ref.signupReward === 0) {
    ref.signupReward = REFERRAL_SIGNUP_AFEX;
    ref.reward = ref.signupReward + ref.operationReward;
    ref.status = ref.operationReward > 0 ? 'QUALIFIED' : 'SIGNED_UP';
    ref.eligibleAt = ref.eligibleAt || new Date().toISOString();
  }
}

async function creditReferralOperationBonus(
  referredUserId: string | null | undefined,
  orderId: string,
  fiatAmount: number | string,
  client?: PoolClient
): Promise<boolean> {
  if (!referredUserId) return false;
  const minXof = await getReferralMinOrderXof();
  if (Number(fiatAmount) < minXof) return false;
  if (pool) {
    const exec = client ? client.query.bind(client) : query;
    const updated = await exec<{ id: string }>(
      `UPDATE referrals
       SET operation_reward = $2,
           reward = COALESCE(signup_reward, 0) + $2,
           status = 'QUALIFIED',
           qualified_order_id = $3,
           qualified_at = COALESCE(qualified_at, now()),
           eligible_at = COALESCE(eligible_at, now())
       WHERE referred_user_id = $1 AND COALESCE(operation_reward, 0) = 0
       RETURNING id`,
      [referredUserId, REFERRAL_QUALIFIED_OP_AFEX, orderId]
    );
    return Boolean(updated.rowCount);
  }
  const ref = memoryReferrals.get(referredUserId);
  if (ref && ref.operationReward === 0) {
    ref.operationReward = REFERRAL_QUALIFIED_OP_AFEX;
    ref.reward = ref.signupReward + ref.operationReward;
    ref.status = 'QUALIFIED';
    ref.qualifiedOrderId = orderId;
    const nowIso = new Date().toISOString();
    ref.qualifiedAt = ref.qualifiedAt || nowIso;
    ref.eligibleAt = ref.eligibleAt || nowIso;
    return true;
  }
  return false;
}

async function getLiveMarketSnapshot(): Promise<MarketSnapshot> {
  const now = Date.now();
  if (cachedMarket && now - cachedMarket.fetchedAtMs < 60_000) {
    return cachedMarket;
  }

  if (isTest) {
    const prices: Record<string, { priceXof: number; priceUsd?: number; change24h?: number }> = {};
    for (const a of ASSETS) prices[a.symbol] = { priceXof: a.priceXof };
    return { prices, source: 'test-reference', updatedAt: new Date(now).toISOString(), fetchedAtMs: now };
  }

  try {
    const ids = [...new Set(ASSETS.map(a => a.coingeckoId))].join(',');
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=eur%2Cusd&include_24hr_change=true`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (res.ok) {
      const data = (await res.json()) as Record<string, { eur?: number; usd?: number; eur_24h_change?: number }>;
      const prices: Record<string, { priceXof: number; priceUsd?: number; change24h?: number }> = {};
      for (const a of ASSETS) {
        const entry = data[a.coingeckoId];
        if (entry && typeof entry.eur === 'number' && entry.eur > 0) {
          prices[a.symbol] = {
            priceXof: Math.max(1, Math.round(entry.eur * EUR_TO_XOF_RATE)),
            priceUsd: typeof entry.usd === 'number' && entry.usd > 0 ? entry.usd : undefined,
            change24h: typeof entry.eur_24h_change === 'number' ? Number(entry.eur_24h_change.toFixed(2)) : undefined,
          };
        }
      }
      if (Object.keys(prices).length === 0) throw new Error('No live prices returned');
      cachedMarket = { prices, source: 'coingecko-live', updatedAt: new Date(now).toISOString(), fetchedAtMs: now };
      return cachedMarket;
    }
  } catch {}

  try {
    const fsyms = [...new Set(ASSETS.map(a => a.symbol))].join(',');
    const res = await fetch(
      `https://min-api.cryptocompare.com/data/pricemultifull?fsyms=${encodeURIComponent(fsyms)}&tsyms=EUR%2CUSD`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (res.ok) {
      const json = (await res.json()) as { RAW?: Record<string, { EUR?: { PRICE?: number; CHANGEPCT24HOUR?: number }; USD?: { PRICE?: number } }> };
      const raw = json.RAW || {};
      const prices: Record<string, { priceXof: number; priceUsd?: number; change24h?: number }> = {};
      for (const a of ASSETS) {
        const eur = raw[a.symbol]?.EUR;
        if (eur && typeof eur.PRICE === 'number' && eur.PRICE > 0) {
          prices[a.symbol] = {
            priceXof: Math.max(1, Math.round(eur.PRICE * EUR_TO_XOF_RATE)),
            priceUsd: typeof raw[a.symbol]?.USD?.PRICE === 'number' && raw[a.symbol]!.USD!.PRICE! > 0 ? raw[a.symbol]!.USD!.PRICE : undefined,
            change24h: typeof eur.CHANGEPCT24HOUR === 'number' ? Number(eur.CHANGEPCT24HOUR.toFixed(2)) : undefined,
          };
        }
      }
      if (Object.keys(prices).length === 0) throw new Error('No live prices returned');
      cachedMarket = { prices, source: 'cryptocompare-live', updatedAt: new Date(now).toISOString(), fetchedAtMs: now };
      return cachedMarket;
    }
  } catch {}

  // Binance public market data fallback. Prices are read in USDT then converted
  // to EUR through the EURUSDT spot pair before applying the fixed XOF rate.
  try {
    const symbols = ['EURUSDT', 'USDCUSDT', 'SOLUSDT', 'GRAMUSDT', 'BNBUSDT', 'TRXUSDT', 'XRPUSDT', 'DOGEUSDT'];
    const res = await fetch(
      `https://data-api.binance.vision/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(symbols))}`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (res.ok) {
      const rows = (await res.json()) as { symbol: string; price: string }[];
      const values = new Map(rows.map(row => [row.symbol, Number(row.price)]));
      const eurUsdt = values.get('EURUSDT');
      if (eurUsdt && eurUsdt > 0) {
        const prices: Record<string, { priceXof: number; priceUsd?: number }> = {};
        const pairs: Record<string, string> = {
          USDT: '', USDC: 'USDCUSDT', SOL: 'SOLUSDT', GRAM: 'GRAMUSDT',
          BNB: 'BNBUSDT', TRX: 'TRXUSDT', XRP: 'XRPUSDT', DOGE: 'DOGEUSDT',
        };
        for (const [symbol, pair] of Object.entries(pairs)) {
          const usdtPrice = pair ? values.get(pair) : 1;
          if (usdtPrice && usdtPrice > 0) {
            prices[symbol] = { priceXof: Math.max(1, Math.round((usdtPrice / eurUsdt) * EUR_TO_XOF_RATE)), priceUsd: usdtPrice };
          }
        }
        if (Object.keys(prices).length) {
          cachedMarket = { prices, source: 'binance-live', updatedAt: new Date(now).toISOString(), fetchedAtMs: now };
          return cachedMarket;
        }
      }
    }
  } catch {}

  return { prices: {}, source: 'unavailable', updatedAt: new Date(now).toISOString(), fetchedAtMs: now };
}

app.get(
  '/v1/assets',
  // Market quotes are public data; allow the hosted Telegram/Vercel webview
  // to read this endpoint even when its preview origin is not in CORS_ORIGIN.
  cors({ origin: '*' }),
  asyncRoute(async (_req, res) => {
    const market = await getLiveMarketSnapshot();
    const items = ASSETS.map(a => ({
      ...a,
      priceXof: market.prices[a.symbol]?.priceXof ?? null,
      priceUsd: market.prices[a.symbol]?.priceUsd ?? null,
      change24h: market.prices[a.symbol]?.change24h,
      enabled: realOpsEnabled,
    }));
    res.json({
      items,
      priceSource: market.source,
      updatedAt: market.updatedAt,
    });
  })
);

app.get('/v1/payment-methods', (_req, res) => {
  res.json({ items: PAYMENT_METHODS });
});

// ─── Auth & Sessions ──────────────────────────────────────────────────────────
app.post(
  '/v1/auth/challenges',
  authRateLimit,
  asyncRoute(async (req, res) => {
    const destination = asText(req.body?.destination, 254).toLowerCase();
    const purpose = asText(req.body?.purpose || 'login', 20) as 'login' | 'register' | 'recovery';
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination);
    const phone = /^\+[1-9]\d{7,14}$/.test(destination);
    if (!email && !phone) {
      return sendError(res, 400, 'Indiquez une adresse e-mail valide ou un téléphone au format international (+...)');
    }
    if (!['login', 'register', 'recovery'].includes(purpose)) return sendError(res, 400, 'Motif invalide');
    if (purpose === 'register') return sendError(res, 400, 'Créez votre compte avec le formulaire d’inscription et confirmez votre adresse e-mail.');

    if (pool) {
      const ipHash = hashIp(req.ip);
      const destinationHash = sha(destination);
      const rate = await query<{ count: string }>(
        `SELECT count(*) FROM login_attempts WHERE destination_hash=$1 AND ip_hash=$2 AND created_at>now()-interval '15 minutes' AND succeeded=false`,
        [destinationHash, ipHash]
      );
      if (Number(rate.rows[0].count) >= 8) return sendError(res, 429, 'Trop de tentatives. Réessayez plus tard.');
      const lookup = await query<{ id: string; status: string; email: string | null; email_verified_at: Date | null }>(
        `SELECT id,status,email,email_verified_at FROM users WHERE ${email ? 'email' : 'phone'}=$1`,
        [destination]
      );
      if (purpose === 'login' && !lookup.rowCount) return sendError(res, 404, 'Compte introuvable');
      if (purpose === 'recovery' && !lookup.rowCount) return sendError(res, 404, 'Compte introuvable');
      if (purpose === 'login' && lookup.rowCount && lookup.rows[0].email && !lookup.rows[0].email_verified_at) {
        return sendError(res, 403, 'Confirmez votre adresse e-mail avant de vous connecter.');
      }
      if (lookup.rowCount && lookup.rows[0].status !== 'ACTIVE' && lookup.rows[0].status !== 'PENDING_VERIFICATION') {
        return sendError(res, 403, 'Ce compte est suspendu ou fermé');
      }
      await query('INSERT INTO login_attempts(id,destination_hash,ip_hash) VALUES($1,$2,$3)', [
        randomUUID(),
        destinationHash,
        ipHash,
      ]);
    } else {
      const existing = memoryUsers.get(destination);
      if (purpose === 'login' && !existing) return sendError(res, 404, 'Compte introuvable');
      if (purpose === 'recovery' && !existing) return sendError(res, 404, 'Compte introuvable');
      if (purpose === 'login' && existing?.email && !existing.emailVerifiedAt) {
        return sendError(res, 403, 'Confirmez votre adresse e-mail avant de vous connecter.');
      }
    }

    try {
      const result = await dispatchOtpChallenge(destination, purpose);
      res.status(202).json({ accepted: true, ...result });
    } catch (err: any) {
      return sendError(res, err?.statusCode || 503, err?.message || 'Erreur OTP');
    }
  })
);

function verifyTelegramInitData(initData: string): { id: string; first_name?: string } | null {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken || !initData) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    const authDate = Number(params.get('auth_date'));
    if (!hash || !authDate || Math.abs(Date.now() / 1000 - authDate) > 300) return null;
    const check = [...params.entries()]
      .filter(([key]) => key !== 'hash')
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => key + '=' + value)
      .join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
    const expected = createHmac('sha256', secret).update(check).digest();
    const actual = Buffer.from(hash, 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const user = JSON.parse(params.get('user') || '{}') as { id?: number | string; first_name?: string };
    return user.id ? { id: String(user.id), first_name: user.first_name } : null;
  } catch {
    return null;
  }
}

app.post(
  '/v1/auth/register',
  authRateLimit,
  asyncRoute(async (req, res) => {
    const nom = asText(req.body?.nom, 100);
    const prenom = asText(req.body?.prenom, 100);
    const email = asText(req.body?.email, 254).trim().toLowerCase();
    const phone = asText(req.body?.phone || req.body?.numero, 40).replace(/\s+/g, '');
    const country = asText(req.body?.country || req.body?.pays || 'TG', 2).toUpperCase();
    const password = asText(req.body?.password || req.body?.motDePasse, 100);
    const telegramInitData = asText(req.body?.telegramInitData, 4096);
    const referralCode = asText(req.body?.referralCode || req.body?.ref, 32).toUpperCase();
    const telegramUser = telegramInitData ? verifyTelegramInitData(telegramInitData) : null;
    if (telegramInitData && !telegramUser) return sendError(res, 401, 'Session Telegram invalide ou expiree');

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendError(res, 400, 'Adresse e-mail valide obligatoire');

    if (!nom || !prenom) return sendError(res, 400, 'Nom et prénom obligatoires');
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
      return sendError(res, 400, 'Numéro de téléphone au format international requis (+228...)');
    }
    if (!/^[A-Z]{2}$/.test(country)) return sendError(res, 400, 'Code pays invalide');
    if (!password || password.length < 8) {
      return sendError(res, 400, 'Mot de passe d’au moins 8 caractères requis');
    }

    const displayName = `${prenom.trim()} ${nom.trim()}`;
    const passwordHash = hashPassword(password);

    let userId: string;
    let user: User;
    if (pool) {
      try {
        const result = await transaction(async client => {
          const emailOwner = await client.query<{ id: string }>(
            'SELECT id FROM users WHERE lower(email)=lower($1) AND phone IS DISTINCT FROM $2 LIMIT 1', [email, phone]
          );
          if (emailOwner.rowCount) throw Object.assign(new Error('Cette adresse e-mail est déjà utilisée.'), { statusCode: 409 });
          const existing = await client.query<{ id: string; status: string }>(
            'SELECT id,status FROM users WHERE phone=$1 FOR UPDATE', [phone]
          );
          if (telegramUser) {
            const linked = await client.query<{ id: string }>(
              'SELECT id FROM users WHERE telegram_user_id=$1', [telegramUser.id]
            );
            if (linked.rowCount && (!existing.rowCount || linked.rows[0].id !== existing.rows[0].id)) {
              throw Object.assign(new Error('Ce compte Telegram est déjà associé à un autre compte.'), { statusCode: 409 });
            }
          }
          if (existing.rowCount && existing.rows[0].status === 'ACTIVE') {
            throw Object.assign(new Error('Un compte actif existe déjà avec ce numéro de téléphone'), { statusCode: 409 });
          }
          if (existing.rowCount && existing.rows[0].status !== 'PENDING_VERIFICATION') {
            throw Object.assign(new Error('Ce compte est suspendu ou fermé'), { statusCode: 403 });
          }
          const id = existing.rowCount ? existing.rows[0].id : randomUUID();
          if (existing.rowCount) {
            await client.query(
              "UPDATE users SET email=$2, email_verified_at=NULL, country=$3, display_name=$4, password_hash=$5, status='PENDING_VERIFICATION', phone_verified_at=NULL, telegram_user_id=COALESCE(telegram_user_id,$6), updated_at=now() WHERE id=$1",
              [id, email, country, displayName, passwordHash, telegramUser?.id || null]
            );
          } else {
            await client.query(
              "INSERT INTO users(id, phone, email, country, display_name, password_hash, status, phone_verified_at, telegram_user_id) VALUES($1, $2, $3, $4, $5, $6, 'PENDING_VERIFICATION', NULL, $7)",
              [id, phone, email, country, displayName, passwordHash, telegramUser?.id || null]
            );
          }
          if (referralCode) {
            await linkReferralCode(id, referralCode, country, client);
          }
          return { id };
        });
        userId = result.id;
        user = { id: userId, phone, email, displayName, country, status: 'PENDING_VERIFICATION' };
      } catch (err: any) {
        if (err?.statusCode) return sendError(res, err.statusCode, err.message);
        if (err?.code === '23505') {
          return sendError(res, 409, 'Un compte existe déjà avec ce numéro ou ce compte Telegram.');
        }
        throw err;
      }
    } else {
      const existing = memoryUsers.get(phone);
      const emailOwner = [...new Set(memoryUsers.values())].find(candidate => candidate.email?.toLowerCase() === email && candidate.phone !== phone);
      if (emailOwner) return sendError(res, 409, 'Cette adresse e-mail est déjà utilisée.');
      if (existing && existing.status === 'ACTIVE') {
        return sendError(res, 409, 'Un compte actif existe deja avec ce numero de telephone');
      }
      if (existing && existing.status !== 'PENDING_VERIFICATION') {
        return sendError(res, 403, 'Ce compte est suspendu ou ferme');
      }
      userId = existing?.id || randomUUID();
      if (referralCode) {
        try {
          await linkReferralCode(userId, referralCode, country);
        } catch (err: any) {
          if (err?.statusCode) return sendError(res, err.statusCode, err.message);
          throw err;
        }
      }
      user = {
        id: userId,
        phone,
        email,
        displayName,
        country,
        status: 'PENDING_VERIFICATION',
        passwordHash,
      };
      if (telegramUser) {
        const telegramKey = 'tg:' + telegramUser.id;
        const linked = memoryUsers.get(telegramKey);
        if (linked && linked.id !== userId) return sendError(res, 409, 'Ce compte Telegram est deja associe a un autre compte.');
        memoryUsers.set(telegramKey, user);
      }
      memoryUsers.set(phone, user);
      memoryUsers.set(userId, user);
    }

    const emailVerificationSent = await sendSupabaseSignupConfirmation(email, displayName, userId);
    if (!emailVerificationSent) return sendError(res, 503, 'Le compte est créé mais le courriel de confirmation n’a pas pu être envoyé. Réessayez dans quelques instants.');
    res.status(201).json({
      verificationRequired: true,
      emailVerificationSent: true,
      user: { id: user.id, phone: user.phone, email: user.email, displayName: user.displayName, country: user.country, status: user.status },
    });
  })
);

app.post(
  '/v1/auth/verify-otp',
  authRateLimit,
  asyncRoute(async (req, res) => {
    const destination = asText(req.body?.destination, 254).toLowerCase();
    const code = asText(req.body?.code, 6);
    const country = asText(req.body?.country || 'TG', 2).toUpperCase();
    if (!/^\d{6}$/.test(code)) return sendError(res, 400, 'Code invalide');

    let userId: string;
    let user: User;
    let mfaVerified = false;

    if (pool) {
      const challenge = await query<{
        id: string;
        code_hash: string;
        purpose: string;
        attempts: number;
        expires_at: Date;
      }>(
        "SELECT id,code_hash,purpose,attempts,expires_at FROM otp_challenges WHERE destination=$1 AND purpose IN ('login','register','recovery') AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1",
        [destination]
      );
      if (!challenge.rowCount) return sendError(res, 400, 'Code invalide ou expiré');
      const ch = challenge.rows[0];
      const match =
        ch.expires_at.getTime() > Date.now() &&
        ch.attempts < 5 &&
        ch.code_hash === hashOtp(destination, ch.purpose, code);
      if (!match) {
        await query('UPDATE otp_challenges SET attempts=attempts+1 WHERE id=$1', [ch.id]);
        await query('INSERT INTO login_attempts(id,destination_hash,ip_hash) VALUES($1,$2,$3)', [
          randomUUID(),
          sha(destination),
          hashIp(req.ip),
        ]);
        return sendError(res, 400, 'Code invalide ou expiré');
      }

      if (ch.purpose === 'register') {
        return sendError(res, 403, 'La création de compte se termine par la confirmation du lien envoyé par e-mail.');
      }

      const isEmail = destination.includes('@');
      const priorAccount = await query<{ mfa_enabled: boolean; mfa_secret_ciphertext: string | null; email: string | null; email_verified_at: Date | null; status: string }>(
        `SELECT mfa_enabled,mfa_secret_ciphertext,email,email_verified_at,status FROM users WHERE ${isEmail ? 'email' : 'phone'}=$1`,
        [destination]
      );
      if (priorAccount.rowCount && priorAccount.rows[0].email && !priorAccount.rows[0].email_verified_at) {
        return sendError(res, 403, 'Confirmez votre adresse e-mail avant de vous connecter.');
      }
      if (priorAccount.rowCount && priorAccount.rows[0].status === 'PENDING_VERIFICATION') {
        return sendError(res, 403, 'Compte en attente de confirmation par e-mail.');
      }
      if (priorAccount.rows[0]?.mfa_enabled) {
        try {
          mfaVerified =
            !!priorAccount.rows[0].mfa_secret_ciphertext &&
            verifyTotp(decryptMfaSecret(priorAccount.rows[0].mfa_secret_ciphertext), asText(req.body?.mfaCode, 6));
        } catch {
          mfaVerified = false;
        }
        if (!mfaVerified) {
          await query('UPDATE otp_challenges SET attempts=attempts+1 WHERE id=$1', [ch.id]);
          await query('INSERT INTO login_attempts(id,destination_hash,ip_hash) VALUES($1,$2,$3)', [
            randomUUID(),
            sha(destination),
            hashIp(req.ip),
          ]);
          return sendError(res, 401, 'Code MFA requis ou incorrect', { mfaRequired: true });
        }
      }

      userId = await transaction(async client => {
        await client.query('UPDATE otp_challenges SET consumed_at=now() WHERE id=$1', [ch.id]);
        const col = isEmail ? 'email' : 'phone';
        const verifiedCol = isEmail ? 'email_verified_at' : 'phone_verified_at';
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO users(id,${col},country,status,${verifiedCol})
           VALUES($1,$2,$3,'ACTIVE',now())
           ON CONFLICT (${col}) DO UPDATE SET
             status='ACTIVE',
             ${verifiedCol}=COALESCE(users.${verifiedCol},now()),
             updated_at=now()
           WHERE users.status IN ('ACTIVE','PENDING_VERIFICATION')
           RETURNING id`,
          [randomUUID(), destination, country]
        );
        if (!inserted.rowCount) throw new Error('Ce compte est suspendu ou fermé');
        await creditReferralSignupBonus(inserted.rows[0].id, client);
        return inserted.rows[0].id;
      });
      const u = (
        await query<{
          id: string;
          email: string | null;
          phone: string | null;
          display_name: string | null;
          status: string;
          country: string;
        }>('SELECT id,email,phone,display_name,status,country FROM users WHERE id=$1', [userId])
      ).rows[0];
      user = {
        id: u.id,
        email: u.email || undefined,
        phone: u.phone || undefined,
        displayName: u.display_name || undefined,
        status: u.status,
        country: u.country,
      };
      await query('INSERT INTO login_attempts(id,destination_hash,ip_hash,succeeded) VALUES($1,$2,$3,true)', [
        randomUUID(),
        sha(destination),
        hashIp(req.ip),
      ]);
    } else {
      const ch = memoryOtp.get(destination);
      if (!ch || !['login', 'register', 'recovery'].includes(ch.purpose) || ch.expires < Date.now() || ch.attempts >= 5 || ch.code !== code) {
        if (ch) ch.attempts++;
        return sendError(res, 400, 'Code invalide ou expiré');
      }
      const existing = memoryUsers.get(destination);
      if (ch.purpose === 'register') {
        return sendError(res, 403, 'La création de compte se termine par la confirmation du lien envoyé par e-mail.');
      }
      if (existing?.email && !existing.emailVerifiedAt) {
        return sendError(res, 403, 'Confirmez votre adresse e-mail avant de vous connecter.');
      }
      if (existing?.status === 'PENDING_VERIFICATION') return sendError(res, 403, 'Compte en attente de confirmation par e-mail.');
      if (existing?.mfaEnabled) {
        try {
          mfaVerified =
            !!existing.mfaSecretCiphertext &&
            verifyTotp(decryptMfaSecret(existing.mfaSecretCiphertext), asText(req.body?.mfaCode, 6));
        } catch {
          mfaVerified = false;
        }
        if (!mfaVerified) return sendError(res, 401, 'Code MFA requis ou incorrect', { mfaRequired: true });
      }
      memoryOtp.delete(destination);
      user =
        existing || {
          id: randomUUID(),
          email: destination.includes('@') ? destination : undefined,
          phone: destination.includes('@') ? undefined : destination,
          country,
          status: 'ACTIVE',
        };
      user.status = 'ACTIVE';
      memoryUsers.set(destination, user);
      memoryUsers.set(user.id, user);
      userId = user.id;
      await creditReferralSignupBonus(userId);
    }

    const tokens = await issueSessionTokens(userId, req.ip, mfaVerified);
    res.json({
      ...tokens,
      tokenType: 'Bearer',
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone,
        displayName: user.displayName,
        country: user.country,
      },
    });
  })
);

app.post(
  '/v1/auth/login',
  authRateLimit,
  asyncRoute(async (req, res) => {
    const identifier = asText(req.body?.phone || req.body?.numero || req.body?.destination, 254)
      .replace(/\s+/g, '')
      .toLowerCase();
    const password = asText(req.body?.password || req.body?.motDePasse, 100);
    const mfaCode = asText(req.body?.mfaCode, 6);

    if (!identifier || !password) {
      return sendError(res, 400, 'Identifiant et mot de passe requis');
    }

    let userId: string;
    let user: User;
    let mfaVerified = false;

    if (pool) {
      const ipHash = hashIp(req.ip);
      const destHash = sha(identifier);
      const rate = await query<{ count: string }>(
        `SELECT count(*) FROM login_attempts WHERE destination_hash=$1 AND ip_hash=$2 AND created_at>now()-interval '15 minutes' AND succeeded=false`,
        [destHash, ipHash]
      );
      if (Number(rate.rows[0].count) >= 8) return sendError(res, 429, 'Trop de tentatives. Réessayez plus tard.');

      const r = await query<{
        id: string;
        phone: string | null;
        email: string | null;
        country: string;
        status: string;
        display_name: string | null;
        password_hash: string | null;
        mfa_enabled: boolean;
        mfa_secret_ciphertext: string | null;
      }>(
        'SELECT id, phone, email, country, status, display_name, password_hash, mfa_enabled, mfa_secret_ciphertext FROM users WHERE phone=$1 OR lower(email)=$1',
        [identifier]
      );

      if (!r.rowCount || !r.rows[0].password_hash || !verifyPassword(password, r.rows[0].password_hash)) {
        await query('INSERT INTO login_attempts(id,destination_hash,ip_hash) VALUES($1,$2,$3)', [
          randomUUID(),
          destHash,
          ipHash,
        ]);
        return sendError(res, 401, 'Identifiants incorrects');
      }

      const u = r.rows[0];
      if (u.status === 'PENDING_VERIFICATION') {
        return sendError(res, 403, 'Adresse e-mail non vérifiée. Ouvrez le lien de confirmation reçu par e-mail avant de vous connecter.', {
          verificationRequired: true,
          destination: u.phone || u.email,
        });
      }
      if (u.status !== 'ACTIVE') {
        return sendError(res, 403, 'Ce compte est suspendu ou fermé');
      }

      if (u.mfa_enabled) {
        try {
          mfaVerified =
            !!u.mfa_secret_ciphertext && verifyTotp(decryptMfaSecret(u.mfa_secret_ciphertext), mfaCode);
        } catch {
          mfaVerified = false;
        }
        if (!mfaVerified) {
          await query('INSERT INTO login_attempts(id,destination_hash,ip_hash) VALUES($1,$2,$3)', [
            randomUUID(),
            destHash,
            ipHash,
          ]);
          return sendError(res, 401, 'Code d’authentification 2FA (TOTP) requis ou incorrect', {
            mfaRequired: true,
          });
        }
      }

      await query('INSERT INTO login_attempts(id,destination_hash,ip_hash,succeeded) VALUES($1,$2,$3,true)', [
        randomUUID(),
        destHash,
        ipHash,
      ]);

      userId = u.id;
      user = {
        id: u.id,
        phone: u.phone || undefined,
        email: u.email || undefined,
        country: u.country,
        status: u.status,
        displayName: u.display_name || undefined,
      };
    } else {
      const memoryAccount = memoryUsers.get(identifier);
      if (!memoryAccount || !memoryAccount.passwordHash || !verifyPassword(password, memoryAccount.passwordHash)) {
        return sendError(res, 401, 'Identifiants incorrects');
      }
      if (memoryAccount.status === 'PENDING_VERIFICATION') {
        return sendError(res, 403, 'Adresse e-mail non vérifiée. Ouvrez le lien de confirmation reçu par e-mail avant de vous connecter.', {
          verificationRequired: true,
          destination: memoryAccount.phone || memoryAccount.email,
        });
      }
      if (memoryAccount.status !== 'ACTIVE') {
        return sendError(res, 403, 'Ce compte est suspendu ou fermé');
      }
      if (memoryAccount.mfaEnabled) {
        try {
          mfaVerified =
            !!memoryAccount.mfaSecretCiphertext &&
            verifyTotp(decryptMfaSecret(memoryAccount.mfaSecretCiphertext), mfaCode);
        } catch {
          mfaVerified = false;
        }
        if (!mfaVerified) {
          return sendError(res, 401, 'Code d’authentification 2FA (TOTP) requis ou incorrect', {
            mfaRequired: true,
          });
        }
      }
      userId = memoryAccount.id;
      user = memoryAccount;
    }

    const tokens = await issueSessionTokens(userId, req.ip, mfaVerified);
    res.json({
      ...tokens,
      tokenType: 'Bearer',
      user: {
        id: user.id,
        phone: user.phone,
        email: user.email,
        displayName: user.displayName,
        country: user.country,
        status: user.status,
      },
    });
  })
);

app.post(
  '/v1/auth/refresh',
  authRateLimit,
  asyncRoute(async (req, res) => {
    const refreshToken = asText(req.body?.refreshToken, 200);
    if (!refreshToken) return sendError(res, 400, 'Refresh token requis');
    const refreshHash = sha(refreshToken);

    if (pool) {
      const session = await query<{
        id: string;
        user_id: string;
        mfa_verified_at: Date | null;
        is_backoffice: boolean;
        status: string;
      }>(
        `SELECT s.id, s.user_id, s.mfa_verified_at, s.is_backoffice, u.status
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.refresh_token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
        [refreshHash]
      );
      if (!session.rowCount || session.rows[0].status !== 'ACTIVE') {
        return sendError(res, 401, 'Session expirée ou révoquée');
      }
      const old = session.rows[0];
      await query('UPDATE user_sessions SET revoked_at=now() WHERE id=$1', [old.id]);
      const tokens = await issueSessionTokens(old.user_id, req.ip, !!old.mfa_verified_at, undefined, old.is_backoffice);
      return res.json({ ...tokens, tokenType: 'Bearer' });
    }

    const existing = [...memorySessions.values()].find(
      s => s.refreshTokenHash === refreshHash && !s.revokedAt && s.expiresAt > Date.now()
    );
    if (!existing) return sendError(res, 401, 'Session expirée ou révoquée');
    existing.revokedAt = Date.now();
    const tokens = await issueSessionTokens(existing.userId, req.ip, existing.mfaVerified, undefined, existing.backoffice);
    res.json({ ...tokens, tokenType: 'Bearer' });
  })
);

app.post(
  '/v1/auth/logout',
  auth,
  asyncRoute(async (req, res) => {
    if (pool && req.sessionId) {
      await query('UPDATE user_sessions SET revoked_at=now() WHERE id=$1', [req.sessionId]);
    } else if (req.sessionId) {
      const s = memorySessions.get(req.sessionId);
      if (s) s.revokedAt = Date.now();
    }
    res.status(204).end();
  })
);

app.post(
  '/v1/auth/logout-all',
  auth,
  asyncRoute(async (req, res) => {
    if (pool) {
      await query('UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [req.user!.id]);
    } else {
      for (const s of memorySessions.values()) {
        if (s.userId === req.user!.id && !s.revokedAt) s.revokedAt = Date.now();
      }
    }
    res.status(204).end();
  })
);

app.post(
  '/v1/me/email/request',
  authRateLimit,
  auth,
  asyncRoute(async (req, res) => {
    const email = asText(req.body?.email, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendError(res, 400, 'Adresse e-mail invalide');
    let displayName = '';

    if (pool) {
      const current = await query<{ email: string | null; email_verified_at: Date | null; display_name: string | null }>(
        'SELECT email,email_verified_at,display_name FROM users WHERE id=$1', [req.user!.id]
      );
      if (!current.rowCount) return sendError(res, 404, 'Compte introuvable');
      displayName = current.rows[0].display_name || '';
      if (current.rows[0].email?.toLowerCase() === email && current.rows[0].email_verified_at) {
        return sendError(res, 409, 'Cette adresse e-mail est déjà vérifiée');
      }
      const occupied = await query<{ id: string }>(
        'SELECT id FROM users WHERE id<>$2 AND (lower(email)=lower($1) OR lower(pending_email)=lower($1)) LIMIT 1',
        [email, req.user!.id]
      );
      if (occupied.rowCount) return sendError(res, 409, 'Cette adresse e-mail est déjà associée à un compte');
      try {
        await query('UPDATE users SET pending_email=$2,updated_at=now() WHERE id=$1', [req.user!.id, email]);
      } catch (error) {
        if ((error as { code?: string })?.code === '23505') return sendError(res, 409, 'Cette adresse e-mail est déjà associée à un compte');
        throw error;
      }
    } else {
      const user = memoryUsers.get(req.user!.id);
      if (!user) return sendError(res, 404, 'Compte introuvable');
      displayName = user.displayName || '';
      if (user.email?.toLowerCase() === email && user.emailVerifiedAt) return sendError(res, 409, 'Cette adresse e-mail est déjà vérifiée');
      const occupied = [...new Set(memoryUsers.values())].some(other =>
        other.id !== user.id && (other.email?.toLowerCase() === email || other.pendingEmail?.toLowerCase() === email)
      );
      if (occupied) return sendError(res, 409, 'Cette adresse e-mail est déjà associée à un compte');
      user.pendingEmail = email;
    }

    const sent = await sendSupabaseSignupConfirmation(email, displayName, req.user!.id);
    if (!sent) return sendError(res, 503, 'Supabase n’a pas pu envoyer le lien. Vérifiez la confirmation e-mail et le SMTP du projet.');
    res.status(202).json({ email, verificationRequired: true, delivery: 'supabase-confirmation-link' });
  })
);

app.post(
  '/v1/me/email/verify',
  authRateLimit,
  auth,
  asyncRoute(async (req, res) => {
    const email = asText(req.body?.email, 254).toLowerCase();
    const code = asText(req.body?.code, 6);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
      return sendError(res, 400, 'Adresse e-mail ou code invalide');
    }

    if (pool) {
      const pending = await query<{ pending_email: string | null }>(
        'SELECT pending_email FROM users WHERE id=$1', [req.user!.id]
      );
      if (!pending.rowCount || pending.rows[0].pending_email?.toLowerCase() !== email) {
        return sendError(res, 409, 'Demandez d’abord un code pour cette adresse e-mail');
      }
      const challenge = await query<{ id: string; code_hash: string; attempts: number; expires_at: Date }>(
        "SELECT id,code_hash,attempts,expires_at FROM otp_challenges WHERE destination=$1 AND purpose='email-verification' AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1",
        [email]
      );
      if (!challenge.rowCount) return sendError(res, 400, 'Code invalide ou expiré');
      const row = challenge.rows[0];
      if (row.expires_at.getTime() <= Date.now() || row.attempts >= 5 || row.code_hash !== hashOtp(email, 'email-verification', code)) {
        await query('UPDATE otp_challenges SET attempts=attempts+1 WHERE id=$1', [row.id]);
        return sendError(res, 400, 'Code invalide ou expiré');
      }
      try {
        await transaction(async client => {
          await client.query('UPDATE otp_challenges SET consumed_at=now() WHERE id=$1', [row.id]);
          const updated = await client.query(
            'UPDATE users SET email=pending_email,email_verified_at=now(),pending_email=NULL,updated_at=now() WHERE id=$1 AND lower(pending_email)=lower($2) RETURNING id',
            [req.user!.id, email]
          );
          if (!updated.rowCount) throw new Error('Adresse e-mail en attente introuvable');
          await client.query(
            "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,correlation_id) VALUES($1,$2,'EMAIL_VERIFIED','user',$2::text,$3)",
            [randomUUID(), req.user!.id, req.correlationId]
          );
        });
      } catch (error) {
        if ((error as { code?: string })?.code === '23505') return sendError(res, 409, 'Cette adresse e-mail est déjà associée à un compte');
        throw error;
      }
    } else {
      const user = memoryUsers.get(req.user!.id);
      const challenge = memoryOtp.get(email);
      if (!user || user.pendingEmail?.toLowerCase() !== email) return sendError(res, 409, 'Demandez d’abord un code pour cette adresse e-mail');
      if (!challenge || challenge.purpose !== 'email-verification' || challenge.expires <= Date.now() || challenge.attempts >= 5 || challenge.code !== code) {
        if (challenge) challenge.attempts++;
        return sendError(res, 400, 'Code invalide ou expiré');
      }
      memoryOtp.delete(email);
      user.email = email;
      user.pendingEmail = undefined;
      user.emailVerifiedAt = Date.now();
    }
    res.json({ verified: true, email });
  })
);

app.get(
  '/v1/me',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) {
      const u = memoryUsers.get(req.user!.id);
      const roles = memoryRoles.get(req.user!.id) || [];
      return res.json({
        user: {
          id: req.user!.id,
          email: req.user!.email,
          pending_email: u?.pendingEmail,
          email_verified: !!u?.emailVerifiedAt,
          phone: req.user!.phone,
          display_name: u?.displayName,
          country: req.user!.country,
        },
        mfaEnabled: !!u?.mfaEnabled,
        emailVerified: !!u?.emailVerifiedAt,
        pendingEmail: u?.pendingEmail || null,
        roles,
        isInternal: roles.some(r => r !== 'client'),
      });
    }
    const [uRes, rolesRes] = await Promise.all([
      query('SELECT id,email,email_verified_at,pending_email,phone,display_name,country,mfa_enabled,created_at FROM users WHERE id=$1', [req.user!.id]),
      query<{ role: string }>('SELECT role FROM user_roles WHERE user_id=$1 AND revoked_at IS NULL', [req.user!.id]),
    ]);
    const roles = rolesRes.rows.map(r => r.role);
    res.json({
      user: uRes.rows[0],
      mfaEnabled: !!uRes.rows[0]?.mfa_enabled,
      emailVerified: !!uRes.rows[0]?.email_verified_at,
      pendingEmail: uRes.rows[0]?.pending_email || null,
      roles,
      isInternal: roles.some(r => r !== 'client'),
    });
  })
);

app.post(
  '/v1/me/mfa/enroll',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Stockage MFA non configuré');
    const current = await query<{ mfa_enabled: boolean; email: string | null; phone: string | null }>(
      'SELECT mfa_enabled,email,phone FROM users WHERE id=$1',
      [req.user!.id]
    );
    if (!current.rowCount) return sendError(res, 404, 'Compte introuvable');
    if (current.rows[0].mfa_enabled) {
      return sendError(res, 409, 'MFA déjà activée; contactez le support sécurisé pour la récupération');
    }
    const secret = base32Encode(randomBytes(20));
    await query('UPDATE users SET mfa_secret_ciphertext=$2 WHERE id=$1', [req.user!.id, encryptMfaSecret(secret)]);
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,correlation_id) VALUES($1,$2,'MFA_ENROLL_STARTED','user',$2::text,$3)",
      [randomUUID(), req.user!.id, req.correlationId]
    );
    const account = encodeURIComponent(current.rows[0].email || current.rows[0].phone || req.user!.id);
    res.status(201).json({
      secret,
      otpauthUri: `otpauth://totp/Afribuild:${account}?secret=${secret}&issuer=Afribuild-Exchange&algorithm=SHA1&digits=6&period=30`,
      message: 'Ajoutez la clé à une application TOTP puis confirmez avec un code récent.',
    });
  })
);

app.post(
  '/v1/me/mfa/confirm',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Stockage MFA non configuré');
    const row = await query<{ mfa_secret_ciphertext: string | null; mfa_enabled: boolean }>(
      'SELECT mfa_secret_ciphertext,mfa_enabled FROM users WHERE id=$1',
      [req.user!.id]
    );
    if (!row.rowCount || !row.rows[0].mfa_secret_ciphertext) {
      return sendError(res, 409, 'Commencez d’abord l’enrôlement MFA');
    }
    if (row.rows[0].mfa_enabled) return res.json({ enabled: true });
    let secret = '';
    try {
      secret = decryptMfaSecret(row.rows[0].mfa_secret_ciphertext);
    } catch {
      return sendError(res, 500, 'Impossible de déchiffrer la configuration MFA');
    }
    if (!verifyTotp(secret, asText(req.body?.code, 6))) return sendError(res, 400, 'Code TOTP invalide');
    await query('UPDATE users SET mfa_enabled=true,updated_at=now() WHERE id=$1', [req.user!.id]);
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,correlation_id) VALUES($1,$2,'MFA_ENABLED','user',$2::text,$3)",
      [randomUUID(), req.user!.id, req.correlationId]
    );
    res.json({ enabled: true, message: 'Déconnectez-vous et reconnectez-vous pour valider une session MFA.' });
  })
);

app.post(
  '/v1/developer/api-keys',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Clés API persistantes indisponibles');
    const label = asText(req.body?.label, 80);
    const requested = req.body?.scopes;
    const allowed = ['quotes:write', 'orders:read'];
    if (!label || !Array.isArray(requested) || !requested.length || requested.some((s: unknown) => !allowed.includes(String(s)))) {
      return sendError(res, 400, 'Libellé ou portée API invalide');
    }
    const secret = `ab_${realOpsEnabled ? 'live' : 'demo'}_${randomBytes(32).toString('base64url')}`;
    const id = randomUUID();
    await query('INSERT INTO api_keys(id,owner_id,key_hash,label,scopes,rate_limit) VALUES($1,$2,$3,$4,$5,60)', [
      id,
      req.user!.id,
      sha(secret),
      label,
      requested,
    ]);
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,correlation_id) VALUES($1,$2,'API_KEY_CREATED','api_key',$3,$4)",
      [randomUUID(), req.user!.id, id, req.correlationId]
    );
    res.status(201).json({
      id,
      label,
      scopes: requested,
      key: secret,
      warning: 'La clé est affichée une seule fois. Conservez-la en lieu sûr.',
    });
  })
);

app.get(
  '/v1/developer/api-keys',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return res.json({ items: [] });
    const r = await query(
      'SELECT id,label,scopes,rate_limit,created_at,revoked_at FROM api_keys WHERE owner_id=$1 ORDER BY created_at DESC',
      [req.user!.id]
    );
    res.json({ items: r.rows });
  })
);

app.delete(
  '/v1/developer/api-keys/:id',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Clés API persistantes indisponibles');
    const r = await query(
      'UPDATE api_keys SET revoked_at=now() WHERE id=$1 AND owner_id=$2 AND revoked_at IS NULL RETURNING id',
      [req.params.id, req.user!.id]
    );
    if (!r.rowCount) return sendError(res, 404, 'Clé introuvable');
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,correlation_id) VALUES($1,$2,'API_KEY_REVOKED','api_key',$3,$4)",
      [randomUUID(), req.user!.id, req.params.id, req.correlationId]
    );
    res.status(204).end();
  })
);

app.post(
  '/v1/merchant/quotes',
  apiKeyAuth('quotes:write'),
  asyncRoute(async (req, res) => {
    const { kind, amount, asset: symbol, network } = req.body || {};
    try {
      validateOrder({ kind, amount, asset: symbol });
    } catch (e) {
      return sendError(res, 400, e instanceof Error ? e.message : 'Demande invalide');
    }
    const asset = findAssetForNetwork(symbol, network)!;
    res.json({
      ...createQuote(kind as OrderKind, amount, asset),
      mode: 'demo',
      warning: 'Devis de démonstration uniquement. Aucune exécution réelle.',
    });
  })
);

app.get(
  '/v1/merchant/orders/:id',
  apiKeyAuth('orders:read'),
  asyncRoute(async (req, res) => {
    const r = await query(
      'SELECT id,kind,status,mode,fiat_amount,fiat_currency,crypto_asset,crypto_amount,created_at,updated_at FROM orders WHERE id=$1 AND user_id=$2',
      [req.params.id, req.user!.id]
    );
    if (!r.rowCount) return sendError(res, 404, 'Ordre introuvable');
    res.json(r.rows[0]);
  })
);

// ─── Telegram Mini App Auth (Fixed HMAC key order) ────────────────────────────
app.post(
  '/v1/telegram/auth',
  authRateLimit,
  asyncRoute(async (req, res) => {
    const initData = asText(req.body?.initData, 4096);
    if (!process.env.TELEGRAM_BOT_TOKEN || !initData) return sendError(res, 503, 'Authentification Telegram non configur?e');
    const telegramUser = verifyTelegramInitData(initData);
    if (!telegramUser) return sendError(res, 401, 'Donn?es Telegram invalides ou expir?es');

    let userId: string;
    let accountEmail: string | null = null;
    let emailVerified = false;
    if (pool) {
      const account = await query<{ id: string; email: string | null; email_verified_at: Date | null }>(
        "SELECT id,email,email_verified_at FROM users WHERE telegram_user_id=$1 AND status='ACTIVE'",
        [telegramUser.id]
      );
      if (!account.rowCount) return sendError(res, 404, "Creez d'abord votre compte avec le formulaire d'inscription.", { code: 'TELEGRAM_REGISTRATION_REQUIRED' });
      userId = account.rows[0].id;
      accountEmail = account.rows[0].email;
      emailVerified = !!account.rows[0].email_verified_at;
    } else {
      const linked = memoryUsers.get('tg:' + telegramUser.id);
      if (!linked || linked.status !== 'ACTIVE') return sendError(res, 404, "Creez d'abord votre compte avec le formulaire d'inscription.", { code: 'TELEGRAM_REGISTRATION_REQUIRED' });
      userId = linked.id;
      accountEmail = linked.email || null;
      emailVerified = !!linked.emailVerifiedAt;
    }

    const tokens = await issueSessionTokens(userId, req.ip, false);
    res.json({ ...tokens, tokenType: 'Bearer', user: { id: userId, email: accountEmail, emailVerified, telegram: true } });
  })
);

// ─── Addresses ────────────────────────────────────────────────────────────────
app.post('/v1/addresses/validate', (req, res) => {
  const address = asText(req.body?.address, 160);
  const network = asText(req.body?.network, 40);
  const result = validateCryptoAddress(address, network);
  res.json({
    valid: result.valid,
    network,
    warning: result.valid
      ? 'Adresse vérifiée (format et somme de contrôle). Confirmez toujours le réseau de destination.'
      : result.error || 'Format d’adresse ou réseau incompatible.',
  });
});

app.post(
  '/v1/addresses',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Stockage persistant requis pour enregistrer les adresses');
    const { address, asset, network, memo, label } = req.body || {};
    const checked = checkAddress(address, network);
    if (!checked) return sendError(res, 400, 'Adresse et réseau incompatibles');
    const assetId = asText(asset, 50);
    const id = randomUUID();
    try {
      await query(
        'INSERT INTO external_addresses(id,user_id,asset_id,address,memo,label) VALUES($1,$2,$3,$4,$5,$6)',
        [id, req.user!.id, assetId, asText(address, 160), asText(memo, 120) || null, asText(label, 80) || null]
      );
      res.status(201).json({ id, address, asset: assetId, network });
    } catch {
      sendError(res, 400, 'Adresse impossible à enregistrer : vérifiez l’actif et le réseau');
    }
  })
);

// ─── Quotes & Orders ──────────────────────────────────────────────────────────
app.post(
  '/v1/quotes',
  optionalAuth,
  asyncRoute(async (req, res) => {
    const { kind, amount, cryptoAmount, asset: symbol, network, paymentMethod: paymentMethodId } = req.body || {};
    if (!['buy', 'sell'].includes(String(kind))) {
      return sendError(res, 400, 'Type d’opération invalide (seuls Achat et Vente sont supportés)');
    }
    const asset = findAssetForNetwork(symbol, network);
    if (!asset) return sendError(res, 400, 'Actif source indisponible');

    const market = await getLiveMarketSnapshot();
    const livePriceXof = market.prices[asset.symbol]?.priceXof;
    if (!market.source.includes('live') || !livePriceXof) {
      return sendError(res, 503, 'Cours du marché temporairement indisponible. Réessayez dans un instant.');
    }
    const method = PAYMENT_METHODS.find(m => m.id === paymentMethodId) || PAYMENT_METHODS[0];
    let quote;
    let inputUnits: string;
    let fiatAmount: number;

    if (kind === 'buy') {
      try {
        validateOrder({ kind, amount, asset: symbol });
      } catch (e) {
        return sendError(res, 400, e instanceof Error ? e.message : 'Montant invalide');
      }
      quote = createQuote(kind, amount, asset, method.feePercent, realOpsEnabled ? 'live' : 'demo', livePriceXof);
      inputUnits = String(amount);
      fiatAmount = amount;
    } else {
      if (typeof cryptoAmount !== 'string') return sendError(res, 400, 'Montant crypto requis');
      const units = parseUnits(cryptoAmount, asset.decimals);
      if (units === null || units <= 0n) return sendError(res, 400, 'Montant crypto invalide ou trop précis');
      inputUnits = units.toString();
      quote = createSellQuote(cryptoAmount, asset, method.feePercent, realOpsEnabled ? 'live' : 'demo', livePriceXof);
      if (!quote) return sendError(res, 400, 'Devis crypto invalide');
      fiatAmount = quote.estimatedFiat!;
      if (fiatAmount > 1_000_000) return sendError(res, 400, 'Le montant net de vente dépasse le plafond de 1 000 000 XOF');
    }

    if (!pool) {
      const id = randomUUID();
      const stored = { id, userId: req.user?.id || null, ...quote, inputUnits, network: asset.network, priceSource: market.source, country: 'TG' };
      memoryQuotes.set(id, stored);
      return res.json({
        ...stored,
        source: market.source,
        realOperations: false,
      });
    }

    const enabled = await query<{ id: string }>(
      'SELECT id FROM assets WHERE symbol=$1 AND network_id=$2 AND enabled=true LIMIT 1',
      [symbol, assetNetworkId(asset.network)]
    );
    const country = asText(req.body?.country || 'TG', 2).toUpperCase();
    const countryRow = await query<{ enabled: boolean; legal_reviewed: boolean }>(
      'SELECT enabled,legal_reviewed FROM country_configs WHERE country=$1',
      [country]
    );
    const activeForReal =
      realOpsEnabled && !!enabled.rowCount && !!countryRow.rows[0]?.enabled && !!countryRow.rows[0]?.legal_reviewed;
    const id = randomUUID();
    const row = await query(
      'INSERT INTO quotes(id,user_id,kind,country,source_asset,source_network,target_asset,fiat_amount,rate,fee,estimated_crypto,network_fee_units,network_fee_asset,mode,input_amount,estimated_fiat,expires_at) VALUES($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *',
      [
        id,
        req.user?.id || null,
        kind,
        country,
        symbol,
        asset.network,
        fiatAmount,
        quote.indicativeRate.toFixed(18),
        quote.feeFiat,
        quote.estimatedAssetUnits,
        quote.networkFeeUnits || '0',
        quote.networkFeeAsset || null,
        activeForReal ? 'live' : 'demo',
        inputUnits,
        kind === 'sell' ? fiatAmount : null,
        quote.expiresAt,
      ]
    );
    res.json({
      ...row.rows[0],
      feePercent: quote.feePercent,
      spreadPercent: quote.spreadPercent,
      networkFeeUnits: quote.networkFeeUnits || '0',
      networkFeeAmount: quote.networkFeeAmount || 0,
      networkFeeAsset: quote.networkFeeAsset || null,
      networkFeePercent: quote.networkFeePercent || 0,
      network: asset.network,
      priceSource: market.source,
      realOperations: activeForReal,
    });
  })
);

app.post(
  '/v1/orders',
  auth,
  asyncRoute(async (req, res) => {
    const {
      kind,
      mode: requestedMode,
      quoteId,
      address,
      receiveMemo,
      channel = 'web',
      paymentMethod,
      payoutPhone,
      payoutName,
      network,
    } = req.body || {};
    const symbol = asText(req.body?.asset, 12).toUpperCase();
    const orderAsset = findAssetForNetwork(symbol, network);
    const amount = kind === 'buy' ? req.body?.amount : 0;
    const cryptoAmount = asText(req.body?.cryptoAmount, 80);
    const cleanMemo = asText(receiveMemo, 120) || null;

    if (kind === 'buy') {
      try {
        validateOrder({ kind, amount, asset: symbol });
      } catch (e) {
        return sendError(res, 400, e instanceof Error ? e.message : 'Montant invalide');
      }
      const outputAsset = orderAsset;
      if (!outputAsset || !checkAddress(address, outputAsset.network)) {
        return sendError(res, 400, 'Adresse de réception invalide ou réseau incompatible');
      }
    } else if (kind === 'sell') {
      const source = orderAsset;
      const units = source ? parseUnits(cryptoAmount, source.decimals) : null;
      if (!source || !units || units <= 0n) return sendError(res, 400, 'Montant ou actif crypto invalide');
    } else {
      return sendError(res, 400, 'Type d’opération invalide (seuls Achat et Vente sont autorisés)');
    }

    const effectiveMode = realOpsEnabled ? 'live' : 'demo';
    if (requestedMode === 'live' && !realOpsEnabled) {
      return sendError(res, 403, 'Les opérations réelles ne sont pas activées sur cet environnement');
    }
    if (realOpsEnabled) {
      const kyc = await query<{ status: string }>(
        "SELECT status FROM kyc_cases WHERE user_id=$1 AND status='VERIFIED' AND (expires_at IS NULL OR expires_at>now()) ORDER BY reviewed_at DESC NULLS LAST LIMIT 1",
        [req.user!.id]
      );
      if (!kyc.rowCount) return sendError(res, 403, 'Vérification d’identité requise avant toute opération réelle', { kycRequired: true });
    }

    const key = asText(req.header('Idempotency-Key'), 200);
    if (!key) return sendError(res, 400, 'Idempotency-Key obligatoire');
    const requestHash = sha(
      JSON.stringify({ kind, amount, cryptoAmount, symbol, network: orderAsset?.network, quoteId, address: asText(address, 160), cleanMemo })
    );

    const networkSuffix = orderAsset?.network === 'BEP20' ? 'BEP20' : orderAsset?.network.toUpperCase();
    const configuredDeposit = realOpsEnabled && orderAsset
      ? asText(process.env[`DEPOSIT_ADDRESS_${symbol}_${networkSuffix}`], 160) ||
        (orderAsset.network === 'TRON' ? asText(process.env[`DEPOSIT_ADDRESS_${symbol}`], 160) : null) || null
      : null;
    if (kind === 'sell' && realOpsEnabled && !configuredDeposit) {
      return sendError(res, 503, `Adresse de dépôt ${symbol} sur ${orderAsset?.network || 'ce réseau'} non configurée`);
    }

    const method = PAYMENT_METHODS.find(m => m.id === paymentMethod) || PAYMENT_METHODS[0];
    const paymentReference = `AFB-${key.slice(-6).toUpperCase()}`;
    const paymentInstructions = kind === 'buy'
      ? buildPaymentInstructions(method.id, amount, paymentReference, realOpsEnabled)
      : null;
    if (kind === 'buy' && realOpsEnabled && !paymentInstructions?.recipient) {
      return sendError(res, 503, `Le numéro destinataire ${method.name} n’est pas configuré sur le serveur.`);
    }
    const initialStatus = kind === 'buy' ? 'AWAITING_PAYMENT' : 'AWAITING_CRYPTO';

    if (!pool) {
      if (isProduction) return sendError(res, 503, 'Base de données obligatoire');
      const localKey = `${req.user!.id}:${key}`;
      const existing = memoryKeys.get(localKey);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          return sendError(res, 409, 'Cette clé a déjà été utilisée pour un ordre différent');
        }
        return res.json(memoryOrders.get(existing.id));
      }
      const id = `ord_${randomUUID()}`;
      const quoteObj = quoteId ? memoryQuotes.get(quoteId) : null;
      if (quoteObj && quoteObj.network !== orderAsset?.network) {
        return sendError(res, 409, 'Le réseau du devis ne correspond pas au réseau choisi');
      }
      const sellUnits = kind === 'sell' && orderAsset ? parseUnits(cryptoAmount, orderAsset.decimals)?.toString() : null;
      if (quoteObj && kind === 'sell' && quoteObj.inputUnits !== sellUnits) {
        return sendError(res, 409, 'Le montant du devis ne correspond pas au montant à vendre');
      }
      const order = {
        id,
        kind,
        fiat_amount: kind === 'buy' ? amount : quoteObj?.estimatedFiat || 0,
        fiat_currency: 'XOF',
        amount,
        cryptoAmount,
        crypto_amount: quoteObj?.estimatedAssetUnits || cryptoAmount,
        crypto_asset: symbol,
        crypto_network: orderAsset?.network,
        source_crypto_amount: sellUnits,
        crypto_send_amount: kind === 'sell' ? cryptoAmount : null,
        asset: symbol,
        paymentMethod: method.id,
        payoutPhone: payoutPhone || null,
        payoutName: payoutName || null,
        receive_address: address || null,
        receive_memo: cleanMemo,
        deposit_address: configuredDeposit,
        payment_instructions: paymentInstructions,
        status: initialStatus,
        mode: effectiveMode,
        user_id: req.user!.id,
        created_at: new Date().toISOString(),
      };
      memoryOrders.set(id, order);
      memoryKeys.set(localKey, { id, requestHash });
      return res.status(201).json(order);
    }

    if (!quoteId) return sendError(res, 400, 'Devis requis');
    const id = randomUUID();
    const order = await transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${req.user!.id}:${key}`]);
      const prior = await client.query<{ response: Record<string, unknown>; request_hash: string }>(
        'SELECT response,request_hash FROM idempotency_keys WHERE key=$1 AND user_id=$2',
        [key, req.user!.id]
      );
      if (prior.rowCount) {
        if (prior.rows[0].request_hash !== requestHash) {
          throw new Error('Idempotency key reused with a different request');
        }
        return { value: prior.rows[0].response, reused: true };
      }
      const units =
        kind === 'buy'
          ? String(amount)
          : parseUnits(cryptoAmount, orderAsset!.decimals)!.toString();
      const q = await client.query(
        'SELECT * FROM quotes WHERE id=$1 AND (user_id=$2 OR user_id IS NULL) AND kind=$3 AND source_asset=$4 AND source_network=$5 AND input_amount=$6 AND expires_at>now()',
        [quoteId, req.user!.id, kind, symbol, orderAsset!.network, units]
      );
      if (!q.rowCount) throw new Error('Devis absent ou expiré');
      const quote = q.rows[0];
      const cappedFiatValue = kind === 'buy' ? Number(quote.fiat_amount) : Number(quote.estimated_fiat);
      if (!Number.isFinite(cappedFiatValue) || cappedFiatValue > 1_000_000) {
        throw new Error('Le plafond par opération est de 1 000 000 XOF');
      }
      const fiatAmount = String(quote.fiat_amount);
      const sourceUnits = kind === 'buy' ? null : units;
      const created = await client.query(
        'INSERT INTO orders(id,user_id,quote_id,kind,country,channel,status,mode,fiat_amount,crypto_asset,crypto_network,crypto_amount,source_crypto_amount,target_asset,receive_address,receive_memo,deposit_address,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NULL,$14,$15,$16,$17) RETURNING *',
        [
          id,
          req.user!.id,
          quoteId,
          kind,
          quote.country,
          asText(channel, 20),
          initialStatus,
          effectiveMode,
          fiatAmount,
          symbol,
          orderAsset!.network,
          quote.estimated_crypto,
          sourceUnits,
          asText(address, 160) || null,
          cleanMemo,
          configuredDeposit,
          quote.expires_at,
        ]
      );
      await client.query(
        'INSERT INTO order_events(id,order_id,event_type,new_status,actor_id,details) VALUES($1,$2,\'ORDER_CREATED\',$3,$4,$5)',
        [
          randomUUID(),
          id,
          initialStatus,
          req.user!.id,
          JSON.stringify({ mode: effectiveMode, paymentMethod: method.id, paymentReference, payoutPhone, payoutName, network: orderAsset!.network }),
        ]
      );
      const resultOrder = {
        ...created.rows[0],
        deposit_address: configuredDeposit,
        crypto_send_amount: kind === 'sell' ? cryptoAmount : null,
        payment_instructions: paymentInstructions,
      };
      await client.query('INSERT INTO idempotency_keys(key,user_id,request_hash,response) VALUES($1,$2,$3,$4)', [
        key,
        req.user!.id,
        requestHash,
        JSON.stringify(resultOrder),
      ]);
      return { value: resultOrder, reused: false };
    });
    res.status(order.reused ? 200 : 201).json(order.value);
  })
);

app.get(
  '/v1/orders',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) {
      const items = [...memoryOrders.values()]
        .filter(o => o.user_id === req.user!.id)
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      return res.json({ items, nextCursor: null });
    }
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));
    const r = await query(
      `SELECT o.id,o.kind,o.status,o.mode,o.fiat_currency,o.fiat_amount,o.crypto_asset,o.crypto_network,o.target_asset,o.crypto_amount,o.source_crypto_amount,o.receive_address,o.receive_memo,o.deposit_address,o.created_at,o.updated_at,
        (SELECT b.tx_hash FROM blockchain_events b WHERE b.order_id=o.id ORDER BY b.created_at DESC LIMIT 1) AS tx_hash,
        (SELECT e.details->>'paymentMethod' FROM order_events e WHERE e.order_id=o.id AND e.event_type='ORDER_CREATED' ORDER BY e.created_at LIMIT 1) AS payment_method,
        (SELECT e.details->>'paymentReference' FROM order_events e WHERE e.order_id=o.id AND e.event_type='ORDER_CREATED' ORDER BY e.created_at LIMIT 1) AS payment_reference
        ,EXISTS(SELECT 1 FROM buy_payment_proofs bp WHERE bp.order_id=o.id) AS payment_proof_submitted
       FROM orders o WHERE o.user_id=$1 ORDER BY o.created_at DESC LIMIT $2`,
      [req.user!.id, limit]
    );
    const items = r.rows.map(row => ({
      ...row,
      payment_instructions: row.kind === 'buy'
        ? buildPaymentInstructions(row.payment_method, row.fiat_amount, row.payment_reference || `AFB-${String(row.id).slice(0, 6).toUpperCase()}`, row.mode === 'live')
        : null,
    }));
    res.json({ items, nextCursor: null });
  })
);

app.get(
  '/v1/orders/:id',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) {
      const o = memoryOrders.get(req.params.id);
      return o && o.user_id === req.user!.id ? res.json(o) : sendError(res, 404, 'Ordre introuvable');
    }
    const r = await query(
      'SELECT o.*,q.rate,q.fee,q.expires_at AS quote_expires FROM orders o LEFT JOIN quotes q ON q.id=o.quote_id WHERE o.id=$1 AND o.user_id=$2',
      [req.params.id, req.user!.id]
    );
    if (!r.rowCount) return sendError(res, 404, 'Ordre introuvable');
    const [events, payments, chain, executions] = await Promise.all([
      query('SELECT event_type,old_status,new_status,details,created_at FROM order_events WHERE order_id=$1 ORDER BY created_at', [
        req.params.id,
      ]),
      query(
        'SELECT provider,provider_reference,currency,amount,status,occurred_at,received_at FROM payment_events WHERE order_id=$1 ORDER BY received_at',
        [req.params.id]
      ),
      query(
        'SELECT network_id,tx_hash,amount,confirmations,status,block_height,occurred_at FROM blockchain_events WHERE order_id=$1 ORDER BY created_at',
        [req.params.id]
      ),
      query('SELECT external_reference,executed_rate,fee,status,created_at FROM executions WHERE order_id=$1 ORDER BY created_at', [
        req.params.id,
      ]),
    ]);
    const createdEvent = events.rows.find((event: any) => event.event_type === 'ORDER_CREATED');
    res.json({
      ...r.rows[0],
      payment_instructions: r.rows[0].kind === 'buy'
        ? buildPaymentInstructions(
            createdEvent?.details?.paymentMethod,
            r.rows[0].fiat_amount,
            createdEvent?.details?.paymentReference || `AFB-${String(r.rows[0].id).slice(0, 6).toUpperCase()}`,
            r.rows[0].mode === 'live'
          )
        : null,
      events: events.rows,
      payments: payments.rows,
      blockchain: chain.rows,
      executions: executions.rows,
    });
  })
);

app.post(
  '/v1/orders/:id/transaction-hash',
  auth,
  asyncRoute(async (req, res) => {
    const txHash = asText(req.body?.txHash, 160);
    if (!/^(?:0x)?[A-Za-z0-9_-]{32,128}$/.test(txHash)) {
      return sendError(res, 400, 'Hash de transaction invalide');
    }

    if (!pool) {
      const order = memoryOrders.get(req.params.id);
      if (!order || order.user_id !== req.user!.id) return sendError(res, 404, 'Ordre introuvable');
      if (order.kind !== 'sell') return sendError(res, 400, 'Le hash est réservé aux ventes de crypto');
      if (order.tx_hash) return sendError(res, 409, 'Un hash a déjà été soumis pour cette vente');
      order.tx_hash = txHash;
      order.blockchain = [{ network_id: String(order.crypto_network || '').toLowerCase(), tx_hash: txHash, status: 'SUBMITTED', confirmations: 0 }];
      return res.status(201).json({ txHash, status: 'SUBMITTED' });
    }

    try {
      const result = await transaction(async client => {
        const found = await client.query(
          'SELECT id,kind,status,crypto_asset,crypto_network,source_crypto_amount,deposit_address FROM orders WHERE id=$1 AND user_id=$2 FOR UPDATE',
          [req.params.id, req.user!.id]
        );
        if (!found.rowCount) throw Object.assign(new Error('Ordre introuvable'), { statusCode: 404 });
        const order = found.rows[0];
        if (order.kind !== 'sell') throw Object.assign(new Error('Le hash est réservé aux ventes de crypto'), { statusCode: 400 });
        if (!['AWAITING_CRYPTO', 'UNDER_REVIEW'].includes(order.status)) {
          throw Object.assign(new Error('Cette vente n’accepte plus de hash de transaction'), { statusCode: 409 });
        }
        const networkIds: Record<string, string> = {
          tron: 'tron', bep20: 'bsc', bsc: 'bsc', ton: 'ton', solana: 'solana', ripple: 'ripple', dogecoin: 'dogecoin',
        };
        const networkId = networkIds[String(order.crypto_network).toLowerCase()];
        if (!networkId) throw Object.assign(new Error('Réseau non pris en charge pour la vérification'), { statusCode: 400 });
        const existing = await client.query('SELECT tx_hash FROM blockchain_events WHERE order_id=$1', [order.id]);
        if (existing.rowCount) throw Object.assign(new Error('Un hash a déjà été soumis pour cette vente'), { statusCode: 409 });
        await client.query(
          `INSERT INTO blockchain_events(id,order_id,network_id,tx_hash,address,amount,confirmations,status)
           VALUES($1,$2,$3,$4,$5,$6,0,'SUBMITTED')`,
          [randomUUID(), order.id, networkId, txHash, order.deposit_address, order.source_crypto_amount]
        );
        await client.query(
          `INSERT INTO order_events(id,order_id,event_type,old_status,new_status,actor_id,details)
           VALUES($1,$2,'CRYPTO_TX_HASH_SUBMITTED',$3,$3,$4,$5)`,
          [randomUUID(), order.id, order.status, req.user!.id, JSON.stringify({ txHash, networkId })]
        );
        return { txHash, status: 'SUBMITTED' };
      });
      return res.status(201).json(result);
    } catch (error) {
      const e = error as { statusCode?: number; code?: string; message?: string };
      if (e.code === '23505') return sendError(res, 409, 'Ce hash de transaction a déjà été soumis');
      if (e.statusCode) return sendError(res, e.statusCode, e.message || 'Impossible d’enregistrer le hash');
      throw error;
    }
  })
);

app.post(
  '/v1/orders/:id/payment-proof',
  auth,
  express.json({ type: 'application/vnd.afribuild.payment-proof', limit: '6mb' }),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const mimeType = asText(req.body?.mimeType, 40);
    const base64 = typeof req.body?.base64 === 'string' ? req.body.base64 : '';
    if (!['image/jpeg', 'image/png'].includes(mimeType) || !base64 || base64.length > 5_600_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      return sendError(res, 400, 'Capture invalide (JPEG ou PNG, 4 Mo maximum)');
    }
    const data = Buffer.from(base64, 'base64');
    if (!data.length || data.length > 4 * 1024 * 1024) return sendError(res, 400, 'Capture trop volumineuse');
    const owned = await query<{ kind: string; status: string }>('SELECT kind,status FROM orders WHERE id=$1 AND user_id=$2', [req.params.id, req.user!.id]);
    if (!owned.rowCount) return sendError(res, 404, 'Ordre introuvable');
    if (owned.rows[0].kind !== 'buy' || !['AWAITING_PAYMENT', 'UNDER_REVIEW'].includes(owned.rows[0].status)) return sendError(res, 409, 'Cette commande ne peut plus recevoir de capture de paiement');
    const encryptionKey = kycDocumentEncryptionKey();
    if (!encryptionKey) return sendError(res, 503, 'Chiffrement des justificatifs indisponible');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    try {
      await query('INSERT INTO buy_payment_proofs(id,order_id,user_id,mime_type,ciphertext,iv,auth_tag,content_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), req.params.id, req.user!.id, mimeType, ciphertext, iv, cipher.getAuthTag(), sha(data.toString('base64'))]);
    } catch (error: any) {
      if (error?.code === '23505') return sendError(res, 409, 'Une capture a déjà été soumise pour cette commande');
      throw error;
    }
    res.status(201).json({ submitted: true });
  })
);

app.get(
  '/v1/orders/:id/receipt',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 404, 'Reçu introuvable');
    const order = await query(
      'SELECT o.id,o.kind,o.status,o.country,o.fiat_amount,o.fiat_currency,o.crypto_asset,o.crypto_network,o.crypto_amount,o.created_at,q.rate,q.fee FROM orders o LEFT JOIN quotes q ON q.id=o.quote_id WHERE o.id=$1 AND o.user_id=$2',
      [req.params.id, req.user!.id]
    );
    if (!order.rowCount) return sendError(res, 404, 'Ordre introuvable');
    if (order.rows[0].status !== 'COMPLETED') {
      return sendError(res, 409, 'Le reçu sera disponible après confirmation de livraison et rapprochement');
    }
    const payments = await query(
      'SELECT provider_reference,currency,amount,status,occurred_at FROM payment_events WHERE order_id=$1 AND signature_verified=true',
      [req.params.id]
    );
    const blockchain = await query(
      "SELECT network_id,tx_hash,amount,confirmations,status,occurred_at FROM blockchain_events WHERE order_id=$1 AND status='CONFIRMED'",
      [req.params.id]
    );
    res.json({
      receiptId: `AB-${order.rows[0].id}`,
      order: order.rows[0],
      payments: payments.rows,
      blockchain: blockchain.rows,
      issuedAt: new Date().toISOString(),
    });
  })
);

// ─── KYC, Support, Referrals ──────────────────────────────────────────────────
app.get(
  '/v1/kyc',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return res.json({ status: 'NOT_CONFIGURED', level: 0 });
    const r = await query(
      `SELECT k.id,k.country,k.level,
        CASE WHEN k.status='VERIFIED' AND k.expires_at IS NOT NULL AND k.expires_at<=now() THEN 'EXPIRED' ELSE k.status END AS status,
        k.document_type,k.decision_reason,
        k.expires_at,k.created_at,k.reviewed_at,
        (SELECT count(*)::int FROM kyc_documents d WHERE d.case_id=k.id) AS documents_count
       FROM kyc_cases k WHERE k.user_id=$1 ORDER BY k.created_at DESC`,
      [req.user!.id]
    );
    res.json({ cases: r.rows });
  })
);

app.post(
  '/v1/kyc',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Stockage KYC non configuré');
    if (!kycDocumentEncryptionKey()) return sendError(res, 503, 'Stockage chiffré des justificatifs KYC non configuré');
    const country = asText(req.body?.country || req.user?.country || 'TG', 2).toUpperCase();
    const legalName = asText(req.body?.legalName, 120);
    const dateOfBirth = asText(req.body?.dateOfBirth, 10);
    const documentType = asText(req.body?.documentType, 30);
    const consent = req.body?.consent === true;
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) ? new Date(`${dateOfBirth}T00:00:00.000Z`) : null;
    if (!/^[A-Z]{2}$/.test(country) || !legalName || !dob || Number.isNaN(dob.getTime()) || dob.toISOString().slice(0, 10) !== dateOfBirth) {
      return sendError(res, 400, 'Nom légal, pays et date de naissance valides requis');
    }
    if (!['NATIONAL_ID', 'PASSPORT', 'DRIVER_LICENSE'].includes(documentType)) {
      return sendError(res, 400, 'Type de pièce d’identité invalide');
    }
    if (!consent) return sendError(res, 400, 'Votre consentement au traitement KYC est requis');
    const privateData = encryptKycPrivateData(JSON.stringify({ legalName, dateOfBirth }));
    const active = await query<{ id: string; status: string }>(
      "SELECT id,status FROM kyc_cases WHERE user_id=$1 AND (status IN ('PENDING','IN_REVIEW') OR (status='VERIFIED' AND (expires_at IS NULL OR expires_at>now()))) ORDER BY created_at DESC LIMIT 1",
      [req.user!.id]
    );
    if (active.rowCount) return res.status(409).json({ id: active.rows[0].id, status: active.rows[0].status, error: 'Un dossier KYC est déjà en cours ou validé' });
    const draft = await query<{ id: string }>("SELECT id FROM kyc_cases WHERE user_id=$1 AND status='DRAFT' ORDER BY created_at DESC LIMIT 1", [req.user!.id]);
    const id = draft.rows[0]?.id || randomUUID();
    if (draft.rowCount) {
      await query(
        'UPDATE kyc_cases SET country=$2,private_data_ciphertext=$3,private_data_iv=$4,private_data_auth_tag=$5,document_type=$6,consent_version=$7,consented_at=now() WHERE id=$1',
        [id, country, privateData.ciphertext, privateData.iv, privateData.authTag, documentType, 'kyc-consent-v1']
      );
    } else {
      await query(
        "INSERT INTO kyc_cases(id,user_id,country,level,status,private_data_ciphertext,private_data_iv,private_data_auth_tag,document_type,consent_version,consented_at) VALUES($1,$2,$3,1,'DRAFT',$4,$5,$6,$7,$8,now())",
        [id, req.user!.id, country, privateData.ciphertext, privateData.iv, privateData.authTag, documentType, 'kyc-consent-v1']
      );
    }
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'KYC_DRAFT_SAVED','kyc_case',$3,$4,$5)",
      [randomUUID(), req.user!.id, id, JSON.stringify({ country, documentType, consentVersion: 'kyc-consent-v1' }), req.correlationId]
    );
    res.status(201).json({ id, status: 'DRAFT', requiredDocuments: documentType === 'PASSPORT' ? ['ID_FRONT', 'SELFIE'] : ['ID_FRONT', 'ID_BACK', 'SELFIE'] });
  })
);

app.post(
  '/v1/kyc/:id/documents/:documentType',
  auth,
  express.json({ type: 'application/vnd.afribuild.kyc', limit: '6mb' }),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Stockage KYC non configuré');
    if (!kycDocumentEncryptionKey()) return sendError(res, 503, 'Clé de chiffrement KYC non configurée');
    const documentType = asText(req.params.documentType, 20);
    if (!['ID_FRONT', 'ID_BACK', 'SELFIE'].includes(documentType)) return sendError(res, 400, 'Type de justificatif invalide');
    const mimeType = asText(req.body?.mimeType, 40);
    const base64 = typeof req.body?.base64 === 'string' ? req.body.base64 : '';
    if (!['image/jpeg', 'image/png'].includes(mimeType) || !base64 || base64.length > 5_600_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      return sendError(res, 400, 'Image JPEG ou PNG requise (4 Mo maximum)');
    }
    const data = Buffer.from(base64, 'base64');
    const validMagic = mimeType === 'image/jpeg'
      ? data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
      : data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (!validMagic || data.length > 4 * 1024 * 1024) return sendError(res, 400, 'Image invalide ou supérieure à 4 Mo');
    const kycCase = await query<{ id: string }>("SELECT id FROM kyc_cases WHERE id=$1 AND user_id=$2 AND status='DRAFT'", [req.params.id, req.user!.id]);
    if (!kycCase.rowCount) return sendError(res, 404, 'Dossier KYC modifiable introuvable');
    const encrypted = encryptKycDocument(data);
    const digest = createHash('sha256').update(data).digest('hex');
    await query(
      `INSERT INTO kyc_documents(id,case_id,document_type,mime_type,ciphertext,iv,auth_tag,content_sha256)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT(case_id,document_type) DO UPDATE SET mime_type=EXCLUDED.mime_type,ciphertext=EXCLUDED.ciphertext,
         iv=EXCLUDED.iv,auth_tag=EXCLUDED.auth_tag,content_sha256=EXCLUDED.content_sha256,created_at=now()`,
      [randomUUID(), req.params.id, documentType, mimeType, encrypted.ciphertext, encrypted.iv, encrypted.authTag, digest]
    );
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'KYC_DOCUMENT_UPLOADED','kyc_case',$3,$4,$5)",
      [randomUUID(), req.user!.id, req.params.id, JSON.stringify({ documentType, mimeType, bytes: data.length, sha256: digest }), req.correlationId]
    );
    res.status(201).json({ documentType, uploaded: true });
  })
);

app.post(
  '/v1/kyc/:id/submit',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Stockage KYC non configuré');
    const draft = await query<{ document_type: string }>(
      "SELECT document_type FROM kyc_cases WHERE id=$1 AND user_id=$2 AND status='DRAFT'",
      [req.params.id, req.user!.id]
    );
    if (!draft.rowCount) return sendError(res, 404, 'Dossier KYC modifiable introuvable');
    const documents = await query<{ document_type: string }>(
      'SELECT document_type FROM kyc_documents WHERE case_id=$1',
      [req.params.id]
    );
    const submitted = new Set(documents.rows.map(d => d.document_type));
    const requiredDocuments = draft.rows[0].document_type === 'PASSPORT' ? ['ID_FRONT', 'SELFIE'] : ['ID_FRONT', 'ID_BACK', 'SELFIE'];
    if (!requiredDocuments.every(kind => submitted.has(kind))) {
      return sendError(res, 400, draft.rows[0].document_type === 'PASSPORT' ? 'Ajoutez la page d’identité du passeport et le selfie' : 'Ajoutez le recto, le verso et le selfie avant de soumettre le dossier');
    }
    const updated = await query(
      "UPDATE kyc_cases SET status='PENDING' WHERE id=$1 AND user_id=$2 AND status='DRAFT' RETURNING id",
      [req.params.id, req.user!.id]
    );
    if (!updated.rowCount) return sendError(res, 404, 'Dossier KYC modifiable introuvable');
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'KYC_SUBMITTED','kyc_case',$3,$4,$5)",
      [randomUUID(), req.user!.id, req.params.id, JSON.stringify({ requiredDocuments }), req.correlationId]
    );
    res.status(202).json({ id: req.params.id, status: 'PENDING', message: 'Dossier transmis pour vérification manuelle' });
  })
);

app.post(
  '/v1/support/tickets',
  auth,
  asyncRoute(async (req, res) => {
    const category = asText(req.body?.category, 60);
    const body = asText(req.body?.message, 4000);
    if (!category || !body) return sendError(res, 400, 'Catégorie et message requis');
    if (!pool) return res.status(202).json({ id: `tck_${randomUUID()}`, status: 'OPEN', mode: 'demo' });
    const id = randomUUID();
    const orderId = asText(req.body?.orderId, 40) || null;
    await transaction(async client => {
      await client.query(
        "INSERT INTO support_tickets(id,user_id,order_id,category,priority,sla_due_at) VALUES($1,$2,$3,$4,'NORMAL',now()+interval '24 hours')",
        [id, req.user!.id, orderId, category]
      );
      await client.query('INSERT INTO ticket_messages(id,ticket_id,author_id,body) VALUES($1,$2,$3,$4)', [
        randomUUID(),
        id,
        req.user!.id,
        body,
      ]);
    });
    res.status(201).json({ id, status: 'OPEN' });
  })
);

app.get(
  '/v1/support/tickets',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return res.json({ items: [] });
    const r = await query(
      'SELECT id,order_id,category,priority,status,sla_due_at,created_at,resolved_at FROM support_tickets WHERE user_id=$1 ORDER BY created_at DESC',
      [req.user!.id]
    );
    res.json({ items: r.rows });
  })
);

app.get(
  '/v1/support/tickets/:id',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 404, 'Ticket introuvable');
    const ticket = await query(
      'SELECT id,order_id,category,priority,status,sla_due_at,created_at,resolved_at FROM support_tickets WHERE id=$1 AND user_id=$2',
      [req.params.id, req.user!.id]
    );
    if (!ticket.rowCount) return sendError(res, 404, 'Ticket introuvable');
    const messages = await query(
      'SELECT id,author_id,body,attachment_refs,created_at FROM ticket_messages WHERE ticket_id=$1 AND internal_note=false ORDER BY created_at',
      [req.params.id]
    );
    res.json({ ticket: ticket.rows[0], messages: messages.rows });
  })
);

app.post(
  '/v1/support/tickets/:id/messages',
  auth,
  asyncRoute(async (req, res) => {
    const body = asText(req.body?.message, 4000);
    if (!body) return sendError(res, 400, 'Message vide');
    if (!pool) return sendError(res, 503, 'Stockage support non configuré');
    const id = randomUUID();
    const result = await query(
      "INSERT INTO ticket_messages(id,ticket_id,author_id,body) SELECT $1,id,$3,$4 FROM support_tickets WHERE id=$2 AND user_id=$3 AND status NOT IN ('RESOLVED','CLOSED') RETURNING id",
      [id, req.params.id, req.user!.id, body]
    );
    if (!result.rowCount) return sendError(res, 404, 'Ticket introuvable ou clôturé');
    res.status(201).json({ id });
  })
);

app.post(
  '/v1/referrals/claim',
  auth,
  asyncRoute(async (req, res) => {
    const code = asText(req.body?.code, 32).toUpperCase();
    if (!code) return sendError(res, 400, 'Code de parrainage requis');
    try {
      const outcome = await linkReferralCode(req.user!.id, code, req.user!.country || 'TG');
      if (outcome === 'already_linked') {
        return sendError(res, 409, 'Un code est déjà associé à ce compte');
      }
      await creditReferralSignupBonus(req.user!.id);
      return res.status(201).json({
        status: 'SIGNED_UP',
        code,
        signupAfex: REFERRAL_SIGNUP_AFEX,
        unit: 'AFEX',
      });
    } catch (err: any) {
      if (err?.statusCode) return sendError(res, err.statusCode, err.message);
      throw err;
    }
  })
);

// ─── Webhooks (with Timestamp & Proper Error Handling) ─────────────────────────
app.post(
  '/v1/webhooks/:provider/payments',
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Webhooks désactivés sans base persistante');
    const provider = asText(req.params.provider, 50)
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '');
    const secret = process.env[`PAYMENT_WEBHOOK_SECRET_${provider}`];
    const signature = asText(req.header('X-Provider-Signature'), 256).replace(/^sha256=/, '');
    const raw = req.rawBody || Buffer.alloc(0);
    if (!secret || !signature) return sendError(res, 401, 'Signature fournisseur absente');

    const expected = createHmac('sha256', secret).update(raw).digest();
    let supplied: Buffer;
    try {
      supplied = Buffer.from(signature, 'hex');
    } catch {
      return sendError(res, 401, 'Signature invalide');
    }
    if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) {
      return sendError(res, 401, 'Signature invalide');
    }

    const body = req.body || {};
    const timestampRaw = asText(req.header('X-Provider-Timestamp') || body.occurredAt, 64);
    const parsedTs = /^\d+$/.test(timestampRaw) ? Number(timestampRaw) * (timestampRaw.length <= 10 ? 1000 : 1) : Date.parse(timestampRaw);
    if (!timestampRaw || Number.isNaN(parsedTs) || Math.abs(Date.now() - parsedTs) > 5 * 60_000) {
      return sendError(res, 401, 'Horodatage webhook absent ou hors fenêtre de tolérance (5 min)');
    }

    const eventId = asText(body.eventId, 180);
    const orderId = asText(body.orderId, 40);
    const reference = asText(body.reference, 180);
    const amount = String(body.amount || '');
    const currency = asText(body.currency, 3).toUpperCase();
    if (!eventId || !orderId || !reference || !/^\d+$/.test(amount) || !currency) {
      return sendError(res, 400, 'Événement fournisseur incomplet');
    }

    try {
      await transaction(async client => {
        const order = await client.query('SELECT status,kind,fiat_currency,fiat_amount FROM orders WHERE id=$1 FOR UPDATE', [
          orderId,
        ]);
        if (!order.rowCount) throw Object.assign(new Error('Ordre introuvable'), { statusCode: 404 });

        const matches =
          order.rows[0].kind === 'buy' &&
          order.rows[0].fiat_currency === currency &&
          String(order.rows[0].fiat_amount) === amount;
        const settled = ['SETTLED', 'PAID', 'COMPLETED', 'CONFIRMED'].includes(asText(body.status, 30).toUpperCase());
        const eventStatus = matches ? (settled ? 'SETTLED' : 'DETECTED') : 'MISMATCH';

        await client.query(
          'INSERT INTO provider_events(id,provider,event_key,event_type,signature_verified,payload_digest,processed_at) VALUES($1,$2,$3,$4,true,$5,now())',
          [randomUUID(), provider, eventId, asText(body.type || 'payment', 60), sha(raw.toString('base64'))]
        );
        await client.query(
          'INSERT INTO payment_events(id,order_id,provider,provider_reference,currency,amount,status,signature_verified,raw_digest,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7,true,$8,$9)',
          [
            randomUUID(),
            orderId,
            provider,
            reference,
            currency,
            amount,
            eventStatus,
            sha(raw.toString('base64')),
            new Date(parsedTs).toISOString(),
          ]
        );
        if (!matches) {
          await client.query(
            "INSERT INTO risk_alerts(id,order_id,alert_type,score,reason,evidence) VALUES($1,$2,'PAYMENT_MISMATCH',80,'Paiement reçu différent de l’ordre',$3)",
            [
              randomUUID(),
              orderId,
              JSON.stringify({
                currency,
                amount,
                expectedCurrency: order.rows[0].fiat_currency,
                expectedAmount: String(order.rows[0].fiat_amount),
                provider,
              }),
            ]
          );
        } else {
          const next = 'PAYMENT_DETECTED';
          if (canTransitionOrder(order.rows[0].status, next)) {
            if (settled) {
              await client.query(
                "INSERT INTO order_proofs(id,order_id,proof_type,source,external_reference,proof_digest,verified_at) VALUES($1,$2,'FIAT_SETTLED',$3,$4,$5,now()) ON CONFLICT DO NOTHING",
                [randomUUID(), orderId, provider, reference, sha(raw.toString('base64'))]
              );
            }
            await client.query('UPDATE orders SET status=$2,updated_at=now() WHERE id=$1', [orderId, next]);
            await client.query(
              "INSERT INTO order_events(id,order_id,event_type,old_status,new_status,details) VALUES($1,$2,'PAYMENT_WEBHOOK',$3,$4,$5)",
              [randomUUID(), orderId, order.rows[0].status, next, JSON.stringify({ provider, reference, settled })]
            );
          } else {
            await client.query(
              "INSERT INTO risk_alerts(id,order_id,alert_type,score,reason,evidence) VALUES($1,$2,'PAYMENT_UNEXPECTED_STATUS',60,'Paiement reçu pour un ordre dans un état inattendu',$3)",
              [randomUUID(), orderId, JSON.stringify({ status: order.rows[0].status, provider, reference })]
            );
          }
        }
      });
    } catch (err: any) {
      if (err?.code === '23505') {
        return sendError(res, 409, 'Événement déjà traité');
      }
      if (err?.statusCode === 404) {
        return sendError(res, 404, 'Ordre introuvable');
      }
      throw err;
    }

    res.status(202).json({ accepted: true });
  })
);

// ─── Admin Console API (Real DB Queries Only, Ordered DESC + Paginated) ───────
function getPagination(req: Request) {
  const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  return { limit, offset };
}

app.get(
  '/v1/admin/orders',
  auth,
  internal,
  requireRoles('support', 'payments', 'crypto', 'compliance', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const status = asText(req.query.status, 30);
    const { limit, offset } = getPagination(req);
    const r = await query(
      `SELECT o.id,o.user_id,o.kind,o.country,o.status,o.mode,o.fiat_amount,o.fiat_currency,o.crypto_asset,o.crypto_network,o.crypto_amount,o.source_crypto_amount,o.receive_address,o.deposit_address,o.created_at,
        q.fee AS fee_fiat,q.network_fee_units,q.network_fee_asset,
        u.phone AS customer_phone,u.email AS customer_email,
        oe.details->>'payoutPhone' AS payout_phone,oe.details->>'payoutName' AS payout_name,
        (SELECT b.tx_hash FROM blockchain_events b WHERE b.order_id=o.id ORDER BY b.created_at DESC LIMIT 1) AS tx_hash,
        (SELECT b.status FROM blockchain_events b WHERE b.order_id=o.id ORDER BY b.created_at DESC LIMIT 1) AS blockchain_status,
        EXISTS(SELECT 1 FROM order_proofs p WHERE p.order_id=o.id AND p.proof_type='CRYPTO_RECEIVED') AS crypto_received,
        EXISTS(SELECT 1 FROM order_proofs p WHERE p.order_id=o.id AND p.proof_type='FIAT_PAID') AS fiat_paid,
        EXISTS(SELECT 1 FROM buy_payment_proofs bp WHERE bp.order_id=o.id) AS payment_proof_submitted,
        EXISTS(SELECT 1 FROM order_proofs p WHERE p.order_id=o.id AND p.proof_type='FIAT_SETTLED') AS fiat_settled,
        EXISTS(SELECT 1 FROM order_proofs p WHERE p.order_id=o.id AND p.proof_type='CRYPTO_DELIVERED') AS crypto_delivered,
        EXISTS(SELECT 1 FROM reconciliation_order_links l JOIN reconciliations r ON r.id=l.reconciliation_id WHERE l.order_id=o.id AND r.status='MATCHED') AS has_matched_reconciliation
       FROM orders o LEFT JOIN quotes q ON q.id=o.quote_id LEFT JOIN users u ON u.id=o.user_id
       LEFT JOIN LATERAL (SELECT details FROM order_events WHERE order_id=o.id AND event_type='ORDER_CREATED' ORDER BY created_at LIMIT 1) oe ON true
       WHERE ($1='' OR o.status=$1) ORDER BY o.created_at DESC LIMIT $2 OFFSET $3`,
      [status, limit, offset]
    );
    res.json({ items: r.rows, limit, offset });
  })
);

app.get(
  '/v1/admin/orders/:id/payment-proof',
  auth,
  internal,
  requireRoles('payments', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const result = await query<{ mime_type: string; ciphertext: Buffer; iv: Buffer; auth_tag: Buffer }>('SELECT bp.mime_type,bp.ciphertext,bp.iv,bp.auth_tag FROM buy_payment_proofs bp JOIN orders o ON o.id=bp.order_id WHERE bp.order_id=$1 AND o.kind=\'buy\'', [req.params.id]);
    if (!result.rowCount) return sendError(res, 404, 'Capture de paiement introuvable');
    try {
      const key = kycDocumentEncryptionKey();
      if (!key) throw new Error('missing key');
      const decipher = createDecipheriv('aes-256-gcm', key, result.rows[0].iv);
      decipher.setAuthTag(result.rows[0].auth_tag);
      const data = Buffer.concat([decipher.update(result.rows[0].ciphertext), decipher.final()]);
      res.json({ mimeType: result.rows[0].mime_type, base64: data.toString('base64') });
    } catch {
      return sendError(res, 503, 'Clé de déchiffrement des justificatifs indisponible');
    }
  })
);

app.post(
  '/v1/admin/orders/:id/buy-action',
  auth,
  internal,
  requireRoles('payments', 'crypto', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const action = asText(req.body?.action, 30);
    const reason = asText(req.body?.reason, 500);
    const txHash = asText(req.body?.externalReference, 160);
    if (!reason || !['payment_received', 'crypto_sent', 'finalize'].includes(action)) return sendError(res, 400, 'Action et motif requis');
    if (action === 'crypto_sent' && !/^(?:0x)?[A-Za-z0-9_-]{32,128}$/.test(txHash)) return sendError(res, 400, 'Hash de transaction blockchain requis');
    try {
      const result = await transaction(async client => {
        const found = await client.query('SELECT id,user_id,kind,status,fiat_amount,crypto_asset,crypto_network,receive_address FROM orders WHERE id=$1 FOR UPDATE', [req.params.id]);
        if (!found.rowCount || found.rows[0].kind !== 'buy') throw Object.assign(new Error('Commande d’achat introuvable'), { statusCode: 404 });
        const order = found.rows[0];
        const proofs = await client.query<{ proof_type: string }>('SELECT proof_type FROM order_proofs WHERE order_id=$1', [order.id]);
        const proofSet = new Set(proofs.rows.map(row => row.proof_type));
        let nextStatus = String(order.status);
        let ref = action === 'crypto_sent' ? txHash : `manual-${action}-${order.id}`;
        if (action === 'payment_received') {
          const image = await client.query('SELECT id FROM buy_payment_proofs WHERE order_id=$1', [order.id]);
          if (!image.rowCount) throw Object.assign(new Error('Consultez la capture soumise avant de confirmer le paiement'), { statusCode: 409 });
          if (proofSet.has('FIAT_SETTLED')) throw Object.assign(new Error('Paiement déjà confirmé'), { statusCode: 409 });
          await client.query("INSERT INTO order_proofs(id,order_id,proof_type,source,external_reference,proof_digest,verified_at) SELECT $1,$2,'FIAT_SETTLED','manual_admin',bp.id::text,bp.content_sha256,now() FROM buy_payment_proofs bp WHERE bp.order_id=$2", [randomUUID(), order.id]);
          nextStatus = 'UNDER_REVIEW';
        } else if (action === 'crypto_sent') {
          if (!proofSet.has('FIAT_SETTLED')) throw Object.assign(new Error('Confirmez le paiement après vérification de la capture'), { statusCode: 409 });
          if (proofSet.has('CRYPTO_DELIVERED')) throw Object.assign(new Error('Envoi crypto déjà enregistré'), { statusCode: 409 });
          if (!order.receive_address) throw Object.assign(new Error('Adresse de réception absente'), { statusCode: 409 });
          await client.query("INSERT INTO order_proofs(id,order_id,proof_type,source,external_reference,proof_digest,verified_at) VALUES($1,$2,'CRYPTO_DELIVERED','manual_admin',$3,$4,now())", [randomUUID(), order.id, txHash, sha(txHash)]);
          nextStatus = 'EXECUTING';
        } else {
          if (order.status !== 'EXECUTING') throw Object.assign(new Error('La commande doit être en exécution avant sa clôture'), { statusCode: 409 });
          if (!proofSet.has('FIAT_SETTLED') || !proofSet.has('CRYPTO_DELIVERED')) {
            throw Object.assign(new Error('Le paiement fiat et la livraison crypto doivent être prouvés avant la clôture'), { statusCode: 409 });
          }
          const reconciliation = await client.query(
            "SELECT 1 FROM reconciliation_order_links l JOIN reconciliations r ON r.id=l.reconciliation_id WHERE l.order_id=$1 AND r.status='MATCHED' LIMIT 1",
            [order.id]
          );
          if (!reconciliation.rowCount) throw Object.assign(new Error('Un rapprochement financier MATCHED est requis avant la clôture'), { statusCode: 409 });
          nextStatus = 'COMPLETED';
        }
        await client.query('UPDATE orders SET status=$2,updated_at=now() WHERE id=$1', [order.id, nextStatus]);
        if (nextStatus === 'COMPLETED' && order.status !== 'COMPLETED') {
          await creditReferralOperationBonus(order.user_id, order.id, order.fiat_amount, client);
        }
        await client.query('INSERT INTO order_events(id,order_id,event_type,old_status,new_status,actor_id,details) VALUES($1,$2,$3,$4,$5,$6,$7)', [randomUUID(), order.id, `BUY_${action.toUpperCase()}`, order.status, nextStatus, req.user!.id, JSON.stringify({ reason, externalReference: ref, asset: order.crypto_asset, network: order.crypto_network, receiveAddress: order.receive_address })]);
        await client.query('INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,correlation_id) VALUES($1,$2,$3,\'order\',$4,$5,$6)', [randomUUID(), req.user!.id, `BUY_${action.toUpperCase()}`, order.id, reason, req.correlationId]);
        return { id: order.id, status: nextStatus, fiatSettled: action === 'payment_received' || proofSet.has('FIAT_SETTLED'), cryptoDelivered: action === 'crypto_sent' || proofSet.has('CRYPTO_DELIVERED') };
      });
      return res.json(result);
    } catch (error: any) {
      if (error?.statusCode) return sendError(res, error.statusCode, error.message);
      if (error?.code === '23505') return sendError(res, 409, 'Cette preuve a déjà été enregistrée');
      throw error;
    }
  })
);

app.get(
  '/v1/admin/kyc',
  auth,
  internal,
  requireRoles('compliance', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const { limit, offset } = getPagination(req);
    const r = await query<{ id: string; user_id: string; country: string; level: number; status: string; document_type: string; created_at: Date; private_data_ciphertext: Buffer; private_data_iv: Buffer; private_data_auth_tag: Buffer; documents_count: number }>(
      `SELECT k.id,k.user_id,k.country,k.level,k.status,k.document_type,k.created_at,
        k.private_data_ciphertext,k.private_data_iv,k.private_data_auth_tag,
        (SELECT count(*)::int FROM kyc_documents d WHERE d.case_id=k.id) AS documents_count
       FROM kyc_cases k WHERE k.status IN ('PENDING','IN_REVIEW') ORDER BY k.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    try {
      const items = r.rows.map(row => {
        const identity = JSON.parse(decryptKycPrivateData(row.private_data_ciphertext, row.private_data_iv, row.private_data_auth_tag)) as { legalName: string; dateOfBirth: string };
        return {
          id: row.id,
          user_id: row.user_id,
          country: row.country,
          level: row.level,
          status: row.status,
          legal_name: identity.legalName,
          date_of_birth: identity.dateOfBirth,
          document_type: row.document_type,
          created_at: row.created_at,
          documents_count: row.documents_count,
        };
      });
      res.json({ items, limit, offset });
    } catch {
      return sendError(res, 503, 'Clé de déchiffrement KYC indisponible');
    }
  })
);

app.get(
  '/v1/admin/kyc/:id/documents',
  auth,
  internal,
  requireRoles('compliance', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const rows = await query<{ id: string; document_type: string; mime_type: string; ciphertext: Buffer; iv: Buffer; auth_tag: Buffer; created_at: Date }>(
      'SELECT d.id,d.document_type,d.mime_type,d.ciphertext,d.iv,d.auth_tag,d.created_at FROM kyc_documents d JOIN kyc_cases k ON k.id=d.case_id WHERE k.id=$1 ORDER BY d.document_type',
      [req.params.id]
    );
    if (!rows.rowCount) return sendError(res, 404, 'Dossier ou justificatifs introuvables');
    let documents: { id: string; documentType: string; mimeType: string; base64: string; createdAt: Date }[];
    try {
      documents = rows.rows.map(d => ({
        id: d.id,
        documentType: d.document_type,
        mimeType: d.mime_type,
        base64: decryptKycDocument(d.ciphertext, d.iv, d.auth_tag).toString('base64'),
        createdAt: d.created_at,
      }));
    } catch {
      return sendError(res, 503, 'Clé de déchiffrement des justificatifs indisponible');
    }
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'KYC_DOCUMENTS_VIEWED','kyc_case',$3,$4,$5)",
      [randomUUID(), req.user!.id, req.params.id, JSON.stringify({ count: documents.length }), req.correlationId]
    );
    res.setHeader('Cache-Control', 'no-store, private');
    res.json({ items: documents });
  })
);

app.get(
  '/v1/admin/tickets',
  auth,
  internal,
  requireRoles('support', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const { limit, offset } = getPagination(req);
    const r = await query(
      "SELECT t.id,t.user_id,t.order_id,t.category,t.priority,t.status,t.assigned_to,t.sla_due_at,t.created_at,u.country FROM support_tickets t JOIN users u ON u.id=t.user_id WHERE t.status NOT IN ('RESOLVED','CLOSED') ORDER BY t.sla_due_at NULLS LAST, t.created_at DESC LIMIT $1 OFFSET $2",
      [limit, offset]
    );
    res.json({ items: r.rows, limit, offset });
  })
);

app.get(
  '/v1/admin/tickets/:id/messages',
  auth,
  internal,
  requireRoles('support', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const ticket = await query<{ id: string }>('SELECT id FROM support_tickets WHERE id=$1', [req.params.id]);
    if (!ticket.rowCount) return sendError(res, 404, 'Ticket introuvable');
    const messages = await query(
      `SELECT m.id,m.author_id,u.display_name AS author_name,m.body,m.attachment_refs,m.internal_note,m.created_at
       FROM ticket_messages m LEFT JOIN users u ON u.id=m.author_id
       WHERE m.ticket_id=$1 ORDER BY m.created_at ASC`,
      [req.params.id]
    );
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'TICKET_MESSAGES_VIEWED','support_ticket',$3,$4,$5)",
      [randomUUID(), req.user!.id, req.params.id, JSON.stringify({ count: messages.rowCount }), req.correlationId]
    );
    res.setHeader('Cache-Control', 'no-store, private');
    res.json({ items: messages.rows });
  })
);

app.get(
  '/v1/admin/partners',
  auth,
  internal,
  requireRoles('admin', 'supervisor', 'treasury'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const { limit, offset } = getPagination(req);
    const r = await query(
      'SELECT id,name,country,services,assets,status,licensed,limits,sla FROM partners ORDER BY country,name LIMIT $1 OFFSET $2',
      [limit, offset]
    );
    res.json({ items: r.rows, limit, offset });
  })
);

app.post(
  '/v1/admin/partners',
  auth,
  internal,
  requireRoles('admin', 'supervisor', 'treasury'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const name = asText(req.body?.name, 100);
    const country = asText(req.body?.country, 2).toUpperCase();
    const normalizeList = (value: unknown) => Array.isArray(value)
      ? [...new Set(value.map(item => asText(item, 60)).filter(Boolean))].slice(0, 20)
      : [];
    const services = normalizeList(req.body?.services);
    const assets = normalizeList(req.body?.assets);
    if (!name || !/^[A-Z]{2}$/.test(country)) return sendError(res, 400, 'Nom et code pays ISO requis');
    const id = randomUUID();
    await transaction(async client => {
      await client.query(
        "INSERT INTO partners(id,name,country,services,assets,status,licensed) VALUES($1,$2,$3,$4,$5,'DISABLED',false)",
        [id, name, country, services, assets]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'PARTNER_REGISTERED','partner',$3,$4,$5)",
        [randomUUID(), req.user!.id, id, JSON.stringify({ name, country, services, assets, status: 'DISABLED' }), req.correlationId]
      );
    });
    res.status(201).json({ id, status: 'DISABLED' });
  })
);

app.get(
  '/v1/admin/reconciliations',
  auth,
  internal,
  requireRoles('finance', 'treasury', 'supervisor', 'auditor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const { limit, offset } = getPagination(req);
    const r = await query('SELECT * FROM reconciliations ORDER BY created_at DESC LIMIT $1 OFFSET $2', [limit, offset]);
    res.json({ items: r.rows, limit, offset });
  })
);

app.post(
  '/v1/admin/reconciliations',
  auth,
  internal,
  requireRoles('finance', 'treasury', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const source = asText(req.body?.source, 80);
    const start = new Date(req.body?.periodStart);
    const end = new Date(req.body?.periodEnd);
    const expected = String(req.body?.expected || '0');
    const actual = String(req.body?.actual || '0');
    const orderId = asText(req.body?.orderId, 40);
    if (!source || isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start || !/^\d+$/.test(expected) || !/^\d+$/.test(actual)) {
      return sendError(res, 400, 'Période ou montants invalides');
    }
    const diff = (BigInt(actual) - BigInt(expected)).toString();
    const id = randomUUID();
    await transaction(async client => {
      await client.query(
        'INSERT INTO reconciliations(id,source,period_start,period_end,expected,actual,difference,status,assigned_to) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [id, source, start, end, expected, actual, diff, diff === '0' ? 'MATCHED' : 'OPEN', req.user!.id]
      );
      if (orderId) await client.query('INSERT INTO reconciliation_order_links(reconciliation_id,order_id) VALUES($1,$2)', [id, orderId]);
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'RECONCILIATION_CREATED','reconciliation',$3,$4,$5)",
        [randomUUID(), req.user!.id, id, JSON.stringify({ expected, actual, difference: diff, orderId: orderId || null }), req.correlationId]
      );
    });
    res.status(201).json({ id, status: diff === '0' ? 'MATCHED' : 'OPEN', difference: diff });
  })
);

app.post(
  '/v1/admin/reconciliations/:id/resolve',
  auth,
  internal,
  requireRoles('finance', 'treasury', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const reason = asText(req.body?.reason, 500);
    if (!reason) return sendError(res, 400, 'Motif de résolution requis');
    const result = await transaction(async client => {
      const prior = await client.query('SELECT status,difference FROM reconciliations WHERE id=$1 FOR UPDATE', [req.params.id]);
      if (!prior.rowCount || prior.rows[0].status !== 'OPEN') return null;
      const updated = await client.query(
        "UPDATE reconciliations SET status='RESOLVED',resolution=$2,resolved_at=now() WHERE id=$1 RETURNING id,status,difference",
        [req.params.id, reason]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,old_value,new_value,correlation_id) VALUES($1,$2,'RECONCILIATION_RESOLVED','reconciliation',$3,$4,$5,$6,$7)",
        [randomUUID(), req.user!.id, req.params.id, reason, JSON.stringify(prior.rows[0]), JSON.stringify(updated.rows[0]), req.correlationId]
      );
      return updated.rows[0];
    });
    if (!result) return sendError(res, 409, 'Rapprochement introuvable ou déjà traité');
    res.json(result);
  })
);

app.get(
  '/v1/admin/audit',
  auth,
  internal,
  requireRoles('supervisor', 'auditor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const { limit, offset } = getPagination(req);
    const r = await query(
      'SELECT id,actor_id,action,resource_type,resource_id,reason,old_value,new_value,approval_by,created_at FROM audit_logs ORDER BY created_at DESC LIMIT $1 OFFSET $2',
      [limit, offset]
    );
    res.json({ items: r.rows, limit, offset });
  })
);

app.get(
  '/v1/admin/risk-alerts',
  auth,
  internal,
  requireRoles('compliance', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const status = asText(req.query.status, 20) || 'OPEN';
    const { limit, offset } = getPagination(req);
    const r = await query(
      'SELECT id,user_id,order_id,alert_type,score,reason,evidence,status,assigned_to,created_at FROM risk_alerts WHERE status=$1 ORDER BY score DESC, created_at DESC LIMIT $2 OFFSET $3',
      [status, limit, offset]
    );
    res.json({ items: r.rows, limit, offset });
  })
);

app.post(
  '/v1/admin/risk-alerts/:id/decision',
  auth,
  internal,
  requireRoles('compliance', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const decision = asText(req.body?.decision, 30);
    const reason = asText(req.body?.reason, 500);
    if (!['CLEARED', 'ESCALATED', 'BLOCKED'].includes(decision) || !reason) {
      return sendError(res, 400, 'Décision et motif requis');
    }
    const r = await query(
      "UPDATE risk_alerts SET status=$2,decision=$3,closed_at=CASE WHEN $2='CLEARED' THEN now() ELSE NULL END,assigned_to=$4 WHERE id=$1 AND status='OPEN' RETURNING id,order_id,user_id",
      [req.params.id, decision, reason, req.user!.id]
    );
    if (!r.rowCount) return sendError(res, 404, 'Alerte déjà traitée ou introuvable');
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,new_value,correlation_id) VALUES($1,$2,'RISK_DECISION','risk_alert',$3,$4,$5,$6)",
      [randomUUID(), req.user!.id, req.params.id, reason, JSON.stringify({ decision }), req.correlationId]
    );
    if (decision === 'BLOCKED' && r.rows[0].user_id) {
      await query("UPDATE users SET status='FROZEN',updated_at=now() WHERE id=$1", [r.rows[0].user_id]);
    }
    res.json({ id: req.params.id, status: decision });
  })
);

app.get(
  '/v1/me/notifications',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return res.json({ items: [] });
    const r = await query(
      'SELECT channel,category,enabled,consent_at,updated_at FROM notification_preferences WHERE user_id=$1 ORDER BY channel,category',
      [req.user!.id]
    );
    res.json({ items: r.rows });
  })
);

app.put(
  '/v1/me/notifications',
  auth,
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Stockage des préférences non configuré');
    const items = req.body?.items;
    if (!Array.isArray(items) || items.length > 30) return sendError(res, 400, 'Préférences invalides');
    for (const item of items) {
      const channel = asText(item.channel, 20);
      const category = asText(item.category, 30);
      if (
        !['push', 'email', 'sms', 'telegram'].includes(channel) ||
        !['orders', 'security', 'marketing', 'support'].includes(category) ||
        typeof item.enabled !== 'boolean'
      ) {
        return sendError(res, 400, 'Canal ou catégorie invalide');
      }
      await query(
        'INSERT INTO notification_preferences(user_id,channel,category,enabled,consent_at,consent_withdrawn_at,updated_at) VALUES($1,$2,$3,$4,CASE WHEN $4 THEN now() ELSE NULL END,CASE WHEN $4 THEN NULL ELSE now() END,now()) ON CONFLICT(user_id,channel,category) DO UPDATE SET enabled=EXCLUDED.enabled,consent_at=CASE WHEN EXCLUDED.enabled THEN COALESCE(notification_preferences.consent_at,now()) ELSE notification_preferences.consent_at END,consent_withdrawn_at=CASE WHEN EXCLUDED.enabled THEN NULL ELSE now() END,updated_at=now()',
        [req.user!.id, channel, category, item.enabled]
      );
    }
    res.json({ saved: items.length });
  })
);

app.post(
  '/v1/referrals/code',
  auth,
  asyncRoute(async (req, res) => {
    const created = await getOrCreateReferralCode(req.user!.id);
    res.status(201).json(created);
  })
);

app.get(
  '/v1/referrals',
  auth,
  asyncRoute(async (req, res) => {
    const primary = await getOrCreateReferralCode(req.user!.id);
    const minOrderXof = await getReferralMinOrderXof();

    if (!pool) {
      const codes = [...memoryReferralCodes.values()]
        .filter(item => item.ownerId === req.user!.id)
        .map(item => ({ code: item.code, status: item.status, created_at: item.createdAt }));
      const refs = [...memoryReferrals.values()]
        .filter(item => item.ownerId === req.user!.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(item => {
          const u = memoryUsers.get(item.referredUserId);
          return {
            id: item.id,
            status: item.status,
            reward: item.reward,
            signupReward: item.signupReward,
            operationReward: item.operationReward,
            eligible_at: item.eligibleAt || null,
            qualified_at: item.qualifiedAt || null,
            created_at: item.createdAt,
            country: item.country,
            displayName: u?.displayName || null,
          };
        });
      const signupAfex = refs.reduce((sum, r) => sum + r.signupReward, 0);
      const operationAfex = refs.reduce((sum, r) => sum + r.operationReward, 0);
      return res.json({
        unit: 'AFEX',
        code: primary.code,
        codes,
        totalAfex: signupAfex + operationAfex,
        signupAfex,
        operationAfex,
        signupBonusAfex: REFERRAL_SIGNUP_AFEX,
        operationBonusAfex: REFERRAL_QUALIFIED_OP_AFEX,
        minOrderUsd: REFERRAL_MIN_ORDER_USD,
        minOrderXof,
        valueDisplay: null,
        valueStatus: 'UNAVAILABLE',
        claimedCode: memoryReferrals.get(req.user!.id)?.code || null,
        referrals: refs,
      });
    }

    const [codes, refs, claimed] = await Promise.all([
      query<{ code: string; status: string; created_at: Date }>(
        'SELECT code,status,created_at FROM referral_codes WHERE owner_id=$1 ORDER BY created_at DESC',
        [req.user!.id]
      ),
      query<{
        id: string;
        status: string;
        reward: string;
        signup_reward: string;
        operation_reward: string;
        eligible_at: Date | null;
        qualified_at: Date | null;
        created_at: Date;
        country: string;
        display_name: string | null;
      }>(
        `SELECT r.id,r.status,r.reward,COALESCE(r.signup_reward,0) AS signup_reward,COALESCE(r.operation_reward,0) AS operation_reward,
                r.eligible_at,r.qualified_at,r.created_at,u.country,u.display_name
         FROM referrals r
         JOIN users u ON u.id=r.referred_user_id
         JOIN referral_codes c ON c.code=r.code
         WHERE c.owner_id=$1
         ORDER BY r.created_at DESC`,
        [req.user!.id]
      ),
      query<{ code: string; status: string }>('SELECT code,status FROM referrals WHERE referred_user_id=$1 LIMIT 1', [req.user!.id]),
    ]);

    const mappedRefs = refs.rows.map(row => ({
      id: row.id,
      status: row.status,
      reward: Number(row.reward || 0),
      signupReward: Number(row.signup_reward || 0),
      operationReward: Number(row.operation_reward || 0),
      eligible_at: row.eligible_at,
      qualified_at: row.qualified_at,
      created_at: row.created_at,
      country: row.country,
      displayName: row.display_name,
    }));
    const signupAfex = mappedRefs.reduce((sum, r) => sum + r.signupReward, 0);
    const operationAfex = mappedRefs.reduce((sum, r) => sum + r.operationReward, 0);

    res.json({
      unit: 'AFEX',
      code: primary.code,
      codes: codes.rows,
      totalAfex: signupAfex + operationAfex,
      signupAfex,
      operationAfex,
      signupBonusAfex: REFERRAL_SIGNUP_AFEX,
      operationBonusAfex: REFERRAL_QUALIFIED_OP_AFEX,
      minOrderUsd: REFERRAL_MIN_ORDER_USD,
      minOrderXof,
      valueDisplay: null,
      valueStatus: 'UNAVAILABLE',
      claimedCode: claimed.rowCount ? claimed.rows[0].code : null,
      referrals: mappedRefs,
    });
  })
);

app.post(
  '/v1/admin/campaigns',
  auth,
  internal,
  requireRoles('admin', 'supervisor', 'marketing'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const name = asText(req.body?.name, 100);
    const country = asText(req.body?.country, 2).toUpperCase();
    const start = new Date(req.body?.startsAt);
    const end = new Date(req.body?.endsAt);
    const budget = String(req.body?.budget || '');
    if (!name || !/^[A-Z]{2}$/.test(country) || isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start || !/^\d+$/.test(budget)) {
      return sendError(res, 400, 'Paramètres de campagne invalides');
    }
    const id = randomUUID();
    await query("INSERT INTO campaigns(id,name,country,starts_at,ends_at,budget,rules,status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,'DRAFT',$8)", [
      id,
      name,
      country,
      start,
      end,
      budget,
      JSON.stringify(req.body?.rules || {}),
      req.user!.id,
    ]);
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'CAMPAIGN_CREATED','campaign',$3,$4,$5)",
      [randomUUID(), req.user!.id, id, JSON.stringify({ name, country, budget }), req.correlationId]
    );
    res.status(201).json({ id, status: 'DRAFT' });
  })
);

app.get(
  '/v1/admin/campaigns',
  auth,
  internal,
  requireRoles('admin', 'supervisor', 'marketing', 'finance'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const { limit, offset } = getPagination(req);
    const rows = await query(
      `SELECT c.id,c.name,c.country,c.starts_at,c.ends_at,c.budget::text,c.rules,c.status,c.created_by,c.approved_by,c.created_at,
        creator.display_name AS creator_name,approver.display_name AS approver_name
       FROM campaigns c LEFT JOIN users creator ON creator.id=c.created_by LEFT JOIN users approver ON approver.id=c.approved_by
       ORDER BY c.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json({ items: rows.rows, limit, offset });
  })
);

app.post(
  '/v1/admin/campaigns/:id/approve',
  auth,
  internal,
  requireRoles('admin', 'supervisor', 'finance'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const r = await query(
      "UPDATE campaigns SET status='ACTIVE',approved_by=$2 WHERE id=$1 AND status='DRAFT' AND starts_at<=now() AND ends_at>now() AND created_by<>$2 RETURNING id,name,country,budget",
      [req.params.id, req.user!.id]
    );
    if (!r.rowCount) return sendError(res, 409, 'Campagne indisponible, hors période ou double approbation interdite');
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,approval_by,new_value,correlation_id) VALUES($1,$2,'CAMPAIGN_APPROVED','campaign',$3,$2,$4,$5)",
      [randomUUID(), req.user!.id, req.params.id, JSON.stringify(r.rows[0]), req.correlationId]
    );
    res.json({ id: req.params.id, status: 'ACTIVE' });
  })
);

app.post(
  '/v1/admin/session',
  authRateLimit,
  asyncRoute(async (req, res) => {
    const expectedUsername = process.env.BACKOFFICE_USERNAME?.trim();
    const expectedPassword = process.env.BACKOFFICE_PASSWORD;
    if (!expectedUsername || !expectedPassword) {
      return sendError(res, 503, 'Identifiants du backoffice non configurés dans Render');
    }
    const suppliedUsername = asText(req.body?.username, 100);
    const suppliedPassword = typeof req.body?.password === 'string' ? req.body.password : '';
    const usernameMatches = suppliedUsername.length === expectedUsername.length && timingSafeEqual(Buffer.from(suppliedUsername), Buffer.from(expectedUsername));
    const passwordMatches = suppliedPassword.length === expectedPassword.length && timingSafeEqual(Buffer.from(suppliedPassword), Buffer.from(expectedPassword));
    if (!usernameMatches || !passwordMatches) return sendError(res, 401, 'Nom d’utilisateur ou mot de passe incorrect');
    if (!pool) return sendError(res, 503, 'Base de données requise pour ouvrir le backoffice');
    const account = await query<{ id: string }>(
      "SELECT id FROM users WHERE status='ACTIVE' ORDER BY created_at ASC LIMIT 1"
    );
    if (!account.rowCount) return sendError(res, 503, 'Aucun compte utilisateur actif n’est disponible dans la base');
    const tokens = await issueSessionTokens(account.rows[0].id, req.ip, true, undefined, true);
    res.json({ ...tokens, tokenType: 'Bearer' });
  })
);

app.post(
  '/v1/admin/orders/:id/review',
  auth,
  internal,
  requireRoles('payments', 'compliance', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const decision = asText(req.body?.decision, 20);
    const reason = asText(req.body?.reason, 500);
    if (!['approve', 'reject'].includes(decision) || !reason) return sendError(res, 400, 'Décision et motif requis');
    const updated = await transaction(async client => {
      const prev = await client.query('SELECT status FROM orders WHERE id=$1 FOR UPDATE', [req.params.id]);
      if (!prev.rowCount) throw new Error('Ordre introuvable');
      const old = String(prev.rows[0].status);
      const next = decision === 'approve' ? 'UNDER_REVIEW' : 'FAILED';
      if (decision === 'approve' && old === 'UNDER_REVIEW') {
        // already in UNDER_REVIEW
      } else if (!canTransitionOrder(old, next)) {
        throw new Error('Transition d’ordre invalide');
      } else {
        await client.query('UPDATE orders SET status=$2,updated_at=now() WHERE id=$1', [req.params.id, next]);
      }
      await client.query('INSERT INTO order_events(id,order_id,event_type,old_status,new_status,actor_id,details) VALUES($1,$2,$3,$4,$5,$6,$7)', [
        randomUUID(),
        req.params.id,
        decision === 'approve' ? 'MANUAL_REVIEW_APPROVED' : 'MANUAL_REVIEW_REJECTED',
        old,
        next,
        req.user!.id,
        JSON.stringify({ reason, execution: 'not-started' }),
      ]);
      await client.query('INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,correlation_id) VALUES($1,$2,$3,\'order\',$4,$5,$6)', [
        randomUUID(),
        req.user!.id,
        `ORDER_${decision.toUpperCase()}`,
        req.params.id,
        reason,
        req.correlationId,
      ]);
      return next;
    });
    res.json({ id: req.params.id, status: updated, realExecution: realOpsEnabled });
  })
);

app.post(
  '/v1/admin/orders/:id/sale-action',
  auth,
  internal,
  requireRoles('payments', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const action = asText(req.body?.action, 30);
    const reason = asText(req.body?.reason, 500);
    const externalReference = asText(req.body?.externalReference, 160);
    if (!['crypto_received', 'fiat_paid', 'finalize'].includes(action) || !reason) {
      return sendError(res, 400, 'Action et motif détaillé requis');
    }
    if (action === 'fiat_paid' && !externalReference) {
      return sendError(res, 400, 'Référence du transfert Mobile Money requise');
    }

    try {
      const result = await transaction(async client => {
        const found = await client.query(
          'SELECT id,user_id,kind,status,fiat_amount FROM orders WHERE id=$1 FOR UPDATE',
          [req.params.id]
        );
        if (!found.rowCount) throw Object.assign(new Error('Ordre introuvable'), { statusCode: 404 });
        const order = found.rows[0];
        if (order.kind !== 'sell') throw Object.assign(new Error('Ces actions sont réservées aux ventes crypto'), { statusCode: 400 });

        const proofTypes = await client.query<{ proof_type: string }>(
          'SELECT proof_type FROM order_proofs WHERE order_id=$1', [order.id]
        );
        const proofSet = new Set(proofTypes.rows.map(row => row.proof_type));
        let oldStatus = String(order.status);
        let newStatus = oldStatus;
        let recordedReference = externalReference;

        if (action === 'crypto_received') {
          if (!['AWAITING_CRYPTO', 'CRYPTO_DETECTED', 'UNDER_REVIEW'].includes(oldStatus)) {
            throw Object.assign(new Error('Le statut de cette vente ne permet plus de confirmer la réception crypto'), { statusCode: 409 });
          }
          if (proofSet.has('CRYPTO_RECEIVED')) throw Object.assign(new Error('La réception crypto a déjà été confirmée'), { statusCode: 409 });
          const chain = await client.query<{ tx_hash: string; status: string }>(
            "SELECT tx_hash,status FROM blockchain_events WHERE order_id=$1 AND status IN ('SUBMITTED','CONFIRMED') ORDER BY created_at DESC LIMIT 1",
            [order.id]
          );
          if (!chain.rowCount) throw Object.assign(new Error('Aucun hash de transaction soumis à vérifier'), { statusCode: 409 });
          recordedReference = chain.rows[0].tx_hash;
          await client.query(
            "UPDATE blockchain_events SET status='CONFIRMED',confirmations=GREATEST(confirmations,1),occurred_at=COALESCE(occurred_at,now()) WHERE order_id=$1 AND tx_hash=$2",
            [order.id, recordedReference]
          );
          await client.query(
            "INSERT INTO order_proofs(id,order_id,proof_type,source,external_reference,proof_digest,verified_at) VALUES($1,$2,'CRYPTO_RECEIVED','manual_admin',$3,$4,now())",
            [randomUUID(), order.id, recordedReference, sha(recordedReference)]
          );
          if (oldStatus === 'AWAITING_CRYPTO') newStatus = 'CRYPTO_DETECTED';
        } else if (action === 'fiat_paid') {
          if (!['CRYPTO_DETECTED', 'UNDER_REVIEW', 'EXECUTING'].includes(oldStatus)) {
            throw Object.assign(new Error('La vente doit être en vérification ou en exécution avant d’enregistrer le paiement'), { statusCode: 409 });
          }
          if (!proofSet.has('CRYPTO_RECEIVED')) throw Object.assign(new Error('Confirmez d’abord la réception crypto après vérification du hash'), { statusCode: 409 });
          if (proofSet.has('FIAT_PAID')) throw Object.assign(new Error('Le paiement fiat a déjà été enregistré'), { statusCode: 409 });
          await client.query(
            "INSERT INTO order_proofs(id,order_id,proof_type,source,external_reference,proof_digest,verified_at) VALUES($1,$2,'FIAT_PAID','manual_admin',$3,$4,now())",
            [randomUUID(), order.id, externalReference, sha(externalReference)]
          );
          if (['CRYPTO_DETECTED', 'UNDER_REVIEW'].includes(oldStatus)) newStatus = 'EXECUTING';
        } else {
          if (oldStatus !== 'EXECUTING') throw Object.assign(new Error('La vente doit être en exécution avant sa clôture'), { statusCode: 409 });
          if (!proofSet.has('CRYPTO_RECEIVED') || !proofSet.has('FIAT_PAID')) {
            throw Object.assign(new Error('La réception crypto et le paiement fiat doivent être prouvés avant la clôture'), { statusCode: 409 });
          }
          const reconciliation = await client.query(
            "SELECT 1 FROM reconciliation_order_links l JOIN reconciliations r ON r.id=l.reconciliation_id WHERE l.order_id=$1 AND r.status='MATCHED' LIMIT 1",
            [order.id]
          );
          if (!reconciliation.rowCount) throw Object.assign(new Error('Un rapprochement financier MATCHED est requis avant la clôture'), { statusCode: 409 });
          newStatus = 'COMPLETED';
        }

        if (newStatus !== oldStatus) {
          await client.query('UPDATE orders SET status=$2,updated_at=now() WHERE id=$1', [order.id, newStatus]);
          if (newStatus === 'COMPLETED') {
            await creditReferralOperationBonus(order.user_id, order.id, order.fiat_amount, client);
          }
        }
        const eventDetails = { action, externalReference: recordedReference, reason };
        await client.query(
          'INSERT INTO order_events(id,order_id,event_type,old_status,new_status,actor_id,details) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [randomUUID(), order.id, `SALE_${action.toUpperCase()}`, oldStatus, newStatus, req.user!.id, JSON.stringify(eventDetails)]
        );
        await client.query(
          'INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,old_value,new_value,correlation_id) VALUES($1,$2,$3,\'order\',$4,$5,$6,$7,$8)',
          [randomUUID(), req.user!.id, `SALE_${action.toUpperCase()}`, order.id, reason, JSON.stringify({ status: oldStatus }), JSON.stringify({ status: newStatus, ...eventDetails }), req.correlationId]
        );
        const fiatPaid = proofSet.has('FIAT_PAID') || action === 'fiat_paid';
        const cryptoReceived = proofSet.has('CRYPTO_RECEIVED') || action === 'crypto_received';
        return { id: order.id, status: newStatus, cryptoReceived, fiatPaid, reconciliationRequired: cryptoReceived && fiatPaid && newStatus !== 'COMPLETED' };
      });
      return res.json(result);
    } catch (error) {
      const e = error as { statusCode?: number; code?: string; message?: string };
      if (e.statusCode) return sendError(res, e.statusCode, e.message || 'Action impossible');
      if (e.code === '23505') return sendError(res, 409, 'Cette preuve a déjà été enregistrée');
      throw error;
    }
  })
);

app.post(
  '/v1/admin/kyc/:id/decision',
  auth,
  internal,
  requireRoles('compliance', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const decision = asText(req.body?.decision, 20);
    const reason = asText(req.body?.reason, 500);
    if (!['VERIFIED', 'REJECTED', 'IN_REVIEW'].includes(decision) || !reason) {
      return sendError(res, 400, 'Décision et motif requis');
    }
    const checks = req.body?.checks;
    if (decision === 'VERIFIED') {
      const requiredChecks = ['documentReadable', 'identityMatches', 'selfieMatches', 'screeningCompleted'];
      if (!checks || typeof checks !== 'object' || requiredChecks.some(key => checks[key] !== true)) {
        return sendError(res, 400, 'Confirmez chaque contrôle manuel avant de valider le dossier');
      }
      const evidence = await query<{ complete: boolean }>(
        `SELECT (bool_or(d.document_type='ID_FRONT') AND bool_or(d.document_type='SELFIE')
          AND (k.document_type='PASSPORT' OR bool_or(d.document_type='ID_BACK'))) AS complete
         FROM kyc_cases k LEFT JOIN kyc_documents d ON d.case_id=k.id WHERE k.id=$1 GROUP BY k.document_type`,
        [req.params.id]
      );
      if (!evidence.rows[0]?.complete) return sendError(res, 409, 'Les justificatifs requis doivent être joints avant validation');
    }
    const r = await query(
      "UPDATE kyc_cases SET status=$2,decision_reason=$3,reviewed_at=now() WHERE id=$1 AND status IN ('PENDING','IN_REVIEW') RETURNING id,user_id",
      [req.params.id, decision, reason]
    );
    if (!r.rowCount) return sendError(res, 404, 'Dossier KYC introuvable');
    await query(
      'INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,new_value,correlation_id) VALUES($1,$2,$3,\'kyc_case\',$4,$5,$6,$7)',
      [randomUUID(), req.user!.id, `KYC_${decision}`, req.params.id, reason, JSON.stringify({ status: decision, checks: decision === 'VERIFIED' ? checks : undefined }), req.correlationId]
    );
    res.json({ id: req.params.id, status: decision });
  })
);

app.post(
  '/v1/admin/tickets/:id/assign',
  auth,
  internal,
  requireRoles('support', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const assignedRaw = asText(req.body?.assignedTo, 40);
    const assigned = assignedRaw === 'me' ? req.user!.id : assignedRaw || null;
    const status = asText(req.body?.status, 20) || 'OPEN';
    if (!['OPEN', 'IN_PROGRESS', 'WAITING_USER', 'RESOLVED', 'CLOSED'].includes(status)) {
      return sendError(res, 400, 'Statut de ticket invalide');
    }
    if (assigned && !/^[0-9a-f-]{36}$/i.test(assigned)) return sendError(res, 400, 'Identifiant d’assignation invalide');
    const result = await transaction(async client => {
      const prior = await client.query('SELECT status,assigned_to FROM support_tickets WHERE id=$1 FOR UPDATE', [req.params.id]);
      if (!prior.rowCount) return null;
      const updated = await client.query(
        `UPDATE support_tickets SET assigned_to=$2,status=$3,
         resolved_at=CASE WHEN $3 IN ('RESOLVED','CLOSED') THEN COALESCE(resolved_at,now()) ELSE NULL END
         WHERE id=$1 RETURNING id,status,assigned_to,sla_due_at,resolved_at`,
        [req.params.id, assigned, status]
      );
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,old_value,new_value,correlation_id) VALUES($1,$2,'TICKET_UPDATED','support_ticket',$3,$4,$5,$6)",
        [randomUUID(), req.user!.id, req.params.id, JSON.stringify(prior.rows[0]), JSON.stringify(updated.rows[0]), req.correlationId]
      );
      return updated.rows[0];
    });
    if (!result) return sendError(res, 404, 'Ticket introuvable');
    res.json(result);
  })
);

app.post(
  '/v1/admin/tickets/:id/messages',
  auth,
  internal,
  requireRoles('support', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const body = asText(req.body?.message, 4000);
    const internalNote = req.body?.internal === true;
    if (!body) return sendError(res, 400, 'Message requis');
    const id = randomUUID();
    const r = await query(
      'INSERT INTO ticket_messages(id,ticket_id,author_id,body,internal_note) SELECT $1,id,$3,$4,$5 FROM support_tickets WHERE id=$2 RETURNING id',
      [id, req.params.id, req.user!.id, body, internalNote]
    );
    if (!r.rowCount) return sendError(res, 404, 'Ticket introuvable');
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,new_value,correlation_id) VALUES($1,$2,'TICKET_MESSAGE_ADDED','support_ticket',$3,$4,$5)",
      [randomUUID(), req.user!.id, req.params.id, JSON.stringify({ messageId: id, internalNote }), req.correlationId]
    );
    res.status(201).json({ id });
  })
);

app.post(
  '/v1/admin/config-changes',
  auth,
  internal,
  requireRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const key = asText(req.body?.key, 100);
    const reason = asText(req.body?.reason, 500);
    if (!key || !reason || req.body?.value === undefined) return sendError(res, 400, 'Clé, valeur et motif requis');
    const id = randomUUID();
    await query('INSERT INTO config_changes(id,config_key,proposed_value,proposed_by,reason) VALUES($1,$2,$3,$4,$5)', [
      id,
      key,
      JSON.stringify(req.body.value),
      req.user!.id,
      reason,
    ]);
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,new_value,correlation_id) VALUES($1,$2,'CONFIG_CHANGE_PROPOSED','config_change',$3,$4,$5,$6)",
      [randomUUID(), req.user!.id, id, reason, JSON.stringify({ key, value: req.body.value }), req.correlationId]
    );
    res.status(202).json({ id, status: 'PENDING_APPROVAL' });
  })
);

app.get(
  '/v1/admin/config-changes',
  auth,
  internal,
  requireRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const { limit, offset } = getPagination(req);
    const rows = await query(
      `SELECT c.id,c.config_key,c.old_value,c.proposed_value,c.proposed_by,c.approved_by,c.reason,c.status,c.expires_at,c.created_at,
        proposer.display_name AS proposer_name,approver.display_name AS approver_name
       FROM config_changes c LEFT JOIN users proposer ON proposer.id=c.proposed_by LEFT JOIN users approver ON approver.id=c.approved_by
       ORDER BY c.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json({ items: rows.rows, limit, offset });
  })
);

app.post(
  '/v1/admin/config-changes/:id/approve',
  auth,
  internal,
  requireRoles('admin', 'supervisor'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const reason = asText(req.body?.reason, 500);
    if (!reason) return sendError(res, 400, 'Motif d’approbation requis');
    const r = await query(
      "UPDATE config_changes SET status='APPROVED',approved_by=$2 WHERE id=$1 AND status='PENDING' AND proposed_by<>$2 RETURNING config_key,proposed_value",
      [req.params.id, req.user!.id]
    );
    if (!r.rowCount) return sendError(res, 409, 'Approbation impossible (double approbation interdite)');
    await query(
      "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,approval_by,new_value,correlation_id) VALUES($1,$2,'CONFIG_CHANGE_APPROVED','config_change',$3,$4,$2,$5,$6)",
      [randomUUID(), req.user!.id, req.params.id, reason, JSON.stringify(r.rows[0]), req.correlationId]
    );
    res.json({ id: req.params.id, status: 'APPROVED', configurationApplied: false });
  })
);

app.post(
  '/v1/admin/ledger/transactions',
  auth,
  internal,
  requireRoles('finance', 'treasury', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const currency = asText(req.body?.currency, 8).toUpperCase();
    const reason = asText(req.body?.reason, 300);
    const entries = req.body?.entries;
    if (!currency || !reason || !Array.isArray(entries) || entries.length < 2 || entries.length > 100) {
      return sendError(res, 400, 'Transaction comptable invalide');
    }
    let debits = 0n,
      credits = 0n;
    for (const e of entries) {
      if (!asText(e.accountCode, 50) || !/^\d+$/.test(String(e.debit ?? '0')) || !/^\d+$/.test(String(e.credit ?? '0'))) {
        return sendError(res, 400, 'Montants comptables invalides');
      }
      const d = BigInt(String(e.debit ?? '0')),
        c = BigInt(String(e.credit ?? '0'));
      if ((d === 0n) === (c === 0n)) return sendError(res, 400, 'Chaque ligne doit être soit au débit, soit au crédit');
      debits += d;
      credits += c;
    }
    if (debits !== credits) return sendError(res, 400, 'Écriture non équilibrée');
    const txid = randomUUID();
    await transaction(async client => {
      for (const e of entries) {
        const account = await client.query('SELECT id,currency FROM ledger_accounts WHERE code=$1 AND active=true FOR SHARE', [
          e.accountCode,
        ]);
        if (!account.rowCount) throw new Error('Compte comptable indisponible');
        if (account.rows[0].currency !== currency) throw new Error('Currency mismatch');
        await client.query(
          'INSERT INTO ledger_entries(id,transaction_id,account_id,order_id,currency,debit,credit,reference) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [randomUUID(), txid, account.rows[0].id, asText(req.body?.orderId, 40) || null, currency, String(e.debit ?? '0'), String(e.credit ?? '0'), reason]
        );
      }
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,resource_type,resource_id,reason,new_value,correlation_id) VALUES($1,$2,'LEDGER_POSTED','ledger_transaction',$3,$4,$5,$6)",
        [randomUUID(), req.user!.id, txid, reason, JSON.stringify({ currency, entries }), req.correlationId]
      );
    });
    res.status(201).json({ transactionId: txid, status: 'POSTED' });
  })
);

app.get(
  '/v1/admin/ledger/accounts',
  auth,
  internal,
  requireRoles('finance', 'treasury', 'supervisor', 'admin'),
  asyncRoute(async (_req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const rows = await query('SELECT code,name,currency,account_type,active FROM ledger_accounts ORDER BY currency,code');
    res.json({ items: rows.rows });
  })
);

app.get(
  '/v1/admin/ledger/transactions',
  auth,
  internal,
  requireRoles('finance', 'treasury', 'supervisor', 'admin'),
  asyncRoute(async (req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const { limit, offset } = getPagination(req);
    const rows = await query(
      `SELECT e.transaction_id,e.currency,min(e.reference) AS reference,min(e.created_at) AS created_at,
        sum(e.debit)::text AS total_debit,sum(e.credit)::text AS total_credit,
        json_agg(json_build_object('accountCode',a.code,'accountName',a.name,'debit',e.debit::text,'credit',e.credit::text,'orderId',e.order_id)) AS entries
       FROM ledger_entries e JOIN ledger_accounts a ON a.id=e.account_id
       GROUP BY e.transaction_id,e.currency ORDER BY min(e.created_at) DESC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    res.json({ items: rows.rows, limit, offset });
  })
);

app.get(
  '/v1/admin/reports/summary',
  auth,
  internal,
  requireRoles('finance', 'supervisor', 'admin'),
  asyncRoute(async (_req, res) => {
    if (!pool) return sendError(res, 503, 'Base de données requise');
    const [orders, kyc, tickets, reconciliations, risk] = await Promise.all([
      query('SELECT country,kind,status,count(*)::int AS count,COALESCE(sum(fiat_amount),0)::text AS volume FROM orders GROUP BY country,kind,status'),
      query('SELECT status,count(*)::int AS count FROM kyc_cases GROUP BY status'),
      query('SELECT status,count(*)::int AS count FROM support_tickets GROUP BY status'),
      query('SELECT status,count(*)::int AS count,COALESCE(sum(abs(difference)),0)::text AS difference FROM reconciliations GROUP BY status'),
      query('SELECT status,count(*)::int AS count FROM risk_alerts GROUP BY status'),
    ]);
    res.json({
      generatedAt: new Date().toISOString(),
      orders: orders.rows,
      kyc: kyc.rows,
      tickets: tickets.rows,
      reconciliations: reconciliations.rows,
      risk: risk.rows,
    });
  })
);

app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const pgError = typeof err === 'object' && err !== null
    ? err as { code?: unknown; table?: unknown; column?: unknown; constraint?: unknown }
    : undefined;
  console.error({
    message: err instanceof Error ? err.message : 'unknown',
    stack: err instanceof Error ? err.stack : undefined,
    code: pgError?.code,
    table: pgError?.table,
    column: pgError?.column,
    constraint: pgError?.constraint,
    path: req.path,
    correlationId: req.correlationId,
  });
  const databaseErrorCode = typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code?: unknown }).code)
    : '';
  if (req.path === '/v1/auth/register' && ['42703', '42P01'].includes(databaseErrorCode)) {
    return sendError(res, 503, 'Le schéma Supabase est incomplet. Exécutez les migrations SQL de l’API puis réessayez.', { code: 'DATABASE_MIGRATION_REQUIRED' });
  }
  if ((req.path === '/v1/telegram/auth' || req.path.startsWith('/v1/me/email/')) && ['42703', '42P01'].includes(databaseErrorCode)) {
    return sendError(res, 503, 'Base de données incomplète pour les comptes Telegram/e-mail. Exécutez toutes les migrations avec npm run migrate.', { code: 'DATABASE_MIGRATION_REQUIRED' });
  }
  if (err instanceof Error && (err.message === 'Devis absent ou expiré' || err.message === 'Ordre introuvable')) {
    return sendError(res, 404, err.message);
  }
  if (err instanceof Error && err.message === 'Idempotency key reused with a different request') {
    return sendError(res, 409, 'Cette clé a déjà été utilisée pour un ordre différent');
  }
  if (err instanceof Error && err.message === 'Transition d’ordre invalide') {
    return sendError(res, 409, 'Transition d’ordre refusée');
  }
  if (err instanceof Error && (err.message === 'Currency mismatch' || err.message === 'Ce compte est suspendu ou fermé')) {
    return sendError(res, 403, err.message);
  }
  return sendError(res, 500, 'Erreur interne');
});

export const __testing = {
  memoryUsers,
  memoryRoles,
  memoryOtp,
  memorySessions,
  memoryOrders,
  memoryQuotes,
  memoryReferralCodes,
  memoryReferrals,
  creditReferralSignupBonus,
  creditReferralOperationBonus,
};

if (!isTest) {
  app.listen(port, () =>
    console.log(
      `Afribuild-Exchange API listening on port ${port}; mode=${realOpsEnabled ? 'live' : isProduction ? 'restricted' : 'demo'}; database=${pool ? 'configured' : 'memory'}`
    )
  );
}
