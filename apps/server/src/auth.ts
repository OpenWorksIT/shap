import { hash, verify } from '@node-rs/argon2';
import { inClient, inDemo } from './db/routing.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ACCOUNTANT_TASKS, LINK_PATHS, loginInput, passwordProblem, personAccess, TASK_KEYS, USAGE_PATHS, type Role, type Task } from '@shap/shared';
import { z } from 'zod';
import type { Ctx } from './context.js';
import type { Db, Sql } from './db/index.js';
import { audit } from './lib/audit.js';
import { badRequest, forbidden, HttpError, unauthorized } from './lib/errors.js';
import { newToken, sha256 } from './lib/tokens.js';
import { newRecoveryCodes, newTotpSecret, normaliseRecoveryCode, otpauthUrl, verifyTotp } from './lib/totp.js';
import { parse } from './lib/validate.js';

/**
 * The test server's sign-in for filling the books (modules/test-server.ts), as the sessions table
 * shows it: it doesn't slide like a person's, and any left from a restart go at start-up.
 */
export const FILLING_SESSION = 'Shap test server: filling the books';
/** The browser a person signs in from, as the sessions table keeps it: never passing for the filling's. */
export const browserName = (req: FastifyRequest) => {
  const ua = String(req.headers['user-agent'] ?? '').slice(0, 300);
  return ua.startsWith(FILLING_SESSION) ? `(a browser) ${ua}`.slice(0, 300) : ua;
};

export const SESSION_COOKIE = 'shap_session';
/** While showing the demo company, its own sign-in rides in a separate cookie; yours stays as it was. */
export const DEMO_SESSION_COOKIE = 'shap_demo_session';
/** A session in a practice client's own books (Shap Accountant, modules/practice.ts). */
export const CLIENT_SESSION_COOKIE = 'shap_client_session';
/** Which practice client's books this browser has open (Shap Accountant, modules/practice.ts). */
export const CLIENT_COOKIE = 'shap_client';
const sessionCookie = () => (inClient() ? CLIENT_SESSION_COOKIE : inDemo() ? DEMO_SESSION_COOKIE : SESSION_COOKIE);

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** What they may do (packages/shared/src/access.ts): all of it for the owner. */
  access: Task[];
  /** Staff: the profile they're on (its name), if any. */
  profile: string | null;
}

/** The tasks someone has: the owner all, the accountant the reading ones, staff their profile's changed for them. */
export function accessOf(u: { role: Role; profileAccess?: string[] | null; accessAdd?: string[] | null; accessRemove?: string[] | null }): Task[] {
  if (u.role === 'owner') return [...TASK_KEYS];
  if (u.role === 'accountant') return [...ACCOUNTANT_TASKS];
  return personAccess(u.profileAccess ?? [], u.accessAdd ?? [], u.accessRemove ?? []);
}

type UserRow = Omit<AuthUser, 'access'> & { profileAccess: string[] | null; accessAdd: string[]; accessRemove: string[] };
const toAuthUser = ({ profileAccess, accessAdd, accessRemove, ...u }: UserRow): AuthUser => ({ ...u, access: accessOf({ role: u.role, profileAccess, accessAdd, accessRemove }) });
/** Someone who signs in, with what they may do. Only an active sign-in. */
export async function loadUser(db: Db, id: string): Promise<AuthUser | null> {
  const [row] = await db<UserRow[]>`
    select u.id, u.name, u.email, u.role, p.name as profile, p.access as profile_access, u.access_add, u.access_remove
    from users u left join profiles p on p.id = u.profile_id where u.id = ${id} and u.active`;
  return row ? toAuthUser(row) : null;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

/**
 * Guessing is limited per account as well as per address: someone trying passwords from many
 * addresses (a botnet) still gets only a handful of tries at any one account. Counted from the
 * audit log, so it holds across restarts.
 */
const LIMITS = { login: { tries: 8, minutes: 15 }, mfa: { tries: 6, minutes: 15 }, password: { tries: 6, minutes: 15 } };
const tooMany = (minutes: number) =>
  new HttpError(429, `Too many wrong tries. Wait ${minutes} minutes and try again, or ask the owner to reset it.`, 'too_many_attempts');

async function failures(db: Db, action: string, where: { email?: string; userId?: string }, minutes: number): Promise<number> {
  const [r] = where.email
    ? await db<{ n: number }[]>`select count(*)::int as n from audit_log where action = ${action} and details->>'email' = ${where.email} and at > now() - make_interval(mins => ${minutes})`
    : await db<{ n: number }[]>`select count(*)::int as n from audit_log where action = ${action} and entity_id = ${where.userId!} and at > now() - make_interval(mins => ${minutes})`;
  return r!.n;
}

/**
 * A short tag of the current password hash, embedded in the signed MFA challenges. Changing the
 * password changes the hash, so any challenge issued earlier (enrol secret or sign-in step 2) can
 * no longer be redeemed — it can't outrun a password change within its lifetime.
 */
const pwTag = (passwordHash: string): string => sha256(passwordHash).slice(0, 32);

/**
 * Re-checks the signed-in person's password before something that would let a stolen session
 * take over (changing your own email or password, a full backup, replacing everything). Wrong
 * tries are counted like sign-in failures.
 */
export async function confirmPassword(db: Sql, userId: string, password: string | undefined, ip: string): Promise<void> {
  // Count the recent failures, verify, and record a new failure all while holding a per-account
  // lock, so a burst of concurrent tries can't all read "under the limit" before any of their
  // failures is written (which would defeat the per-account limit). The failure is recorded inside
  // the transaction and committed; the rejection is thrown afterwards so it isn't rolled back.
  const outcome = await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`pw:${userId}`}))`;
    if ((await failures(tx, 'password_failed', { userId }, LIMITS.password.minutes)) >= LIMITS.password.tries) return 'too_many' as const;
    const [row] = await tx<{ passwordHash: string }[]>`select password_hash from users where id = ${userId} and active`;
    // Whatever was sent is checked against the hash, an empty password too (it never matches), so
    // nothing but the hash decides it (CodeQL's user-controlled bypass).
    const ok = !!row && (await verify(row.passwordHash, password ?? '').catch(() => false));
    if (!ok) {
      await audit(tx, { userId, action: 'password_failed', entity: 'user', entityId: userId, ip });
      return password ? ('wrong' as const) : ('empty' as const);
    }
    return 'ok' as const;
  });
  if (outcome === 'too_many') throw tooMany(LIMITS.password.minutes);
  if (outcome === 'wrong') throw badRequest('Your password is incorrect');
  if (outcome === 'empty') throw badRequest('Enter your password to confirm');
}

/** The new password, if it's acceptable. */
export function checkNewPassword(password: string, who: { email?: string; name?: string }): string {
  const problem = passwordProblem(password, who);
  if (problem) throw badRequest(problem);
  return password;
}

export function hashPassword(password: string): Promise<string> {
  return hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

/**
 * Sessions and sign-in (the same scheme as Sorted).
 * - Sessions are opaque tokens (stored hashed) in an httpOnly cookie, or a Bearer header for native apps.
 * - Two-factor sign-in (TOTP) is checked after the password, using a short-lived signed challenge.
 */
export function registerAuth(app: FastifyInstance, ctx: Ctx): void {
  const { sql, config, secrets } = ctx;
  app.decorateRequest('user', null);

  const tokenFrom = (req: FastifyRequest) => {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : req.cookies[sessionCookie()];
  };

  app.addHook('onRequest', async (req) => {
    await signIn(req);
    // A change from someone who isn't signed in is refused before its body is read (up to
    // UPLOAD_MB of it): only signing in itself, leaving the demo and the collector take one.
    if (!req.user && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const path = req.url.split('?')[0]!;
      // (A linked practice's server shows its link's credential, or the link's code, instead: links.ts;
      // a usage service, its source's key: usage.ts. On those routes alone, as Fastify matched them:
      // not a path with no route, or another method.)
      const matched = req.routeOptions?.url ?? '';
      if (path.startsWith('/api/') && !path.startsWith('/api/auth/') && !LINK_PATHS.includes(matched) && !USAGE_PATHS.includes(matched) && path !== '/api/demo/leave' && path !== '/api/practice/leave') throw unauthorized();
    }
  });

  const signIn = async (req: FastifyRequest) => {
    const token = tokenFrom(req);
    if (!token) return;

    // What they may do is read afresh each time: a change to their profile or their ticks counts at once.
    const rows = await sql<(UserRow & { lastSeenAt: Date; fromLink: boolean })[]>`
      select u.id, u.name, u.email, u.role, p.name as profile, p.access as profile_access, u.access_add, u.access_remove, s.last_seen_at,
        u.link_id is not null as from_link
      from sessions s join users u on u.id = s.user_id left join profiles p on p.id = u.profile_id
      where s.token_hash = ${sha256(token)} and s.expires_at > now() and u.active
    `;
    const row = rows[0];
    if (!row) return;
    const { lastSeenAt, fromLink, ...user } = row;
    req.user = toAuthUser(user);
    // Sliding expiry, but only touch the row once a minute. (The test server's filling, and someone
    // from a linked practice, keep the few hours they were given: links.ts.)
    if (Date.now() - lastSeenAt.getTime() > 60_000) {
      await sql`
        update sessions set last_seen_at = now(),
          expires_at = case when user_agent = ${FILLING_SESSION} or ${fromLink} then expires_at else now() + make_interval(hours => ${config.SESSION_TTL_HOURS}) end
        where token_hash = ${sha256(token)}
      `;
    }
  };

  /** Create a session and set the cookie. Returns the token too, for native clients. */
  const startSession = async (req: FastifyRequest, reply: FastifyReply, who: { id: string }, method: string) => {
    const user = await loadUser(sql, who.id);
    if (!user) throw unauthorized();
    const token = newToken();
    await sql`
      insert into sessions (token_hash, user_id, expires_at, user_agent, ip)
      values (${sha256(token)}, ${user.id}, now() + make_interval(hours => ${config.SESSION_TTL_HOURS}),
              ${browserName(req)}, ${req.ip})
    `;
    await sql`update users set last_login_at = now() where id = ${user.id}`;
    await audit(sql, { userId: user.id, action: 'login', entity: 'user', entityId: user.id, ip: req.ip, details: { method } });
    reply.setCookie(sessionCookie(), token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.COOKIE_SECURE,
      path: '/',
      maxAge: config.SESSION_TTL_HOURS * 3600,
    });
    return { user, token };
  };

  const enrolChallenge = (user: { id: string; email: string }, passwordHash: string) => {
    const secret = newTotpSecret();
    return {
      challenge: secrets.signToken('mfa-enrol', { uid: user.id, s: secrets.seal(secret), pw: pwTag(passwordHash) }, 15 * 60),
      secret,
      otpauthUrl: otpauthUrl(secret, user.email),
    };
  };

  // ---- Step 1: password ------------------------------------------------------
  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const input = parse(loginInput, req.body);
    // Count recent failures, verify, and record a new failure while holding a per-account lock, so
    // a burst of concurrent guesses can't all pass the window check before any failure lands (which
    // would make the per-account limit — the defence against a distributed/botnet attack on one
    // account — useless). The failure is committed inside the transaction; the result is acted on
    // after it commits. Same answer whether or not the email exists, so this reveals no accounts.
    const outcome = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`login:${input.email}`}))`;
      if ((await failures(tx, 'login_failed', { email: input.email }, LIMITS.login.minutes)) >= LIMITS.login.tries) {
        await verify(await getDummyHash(), input.password).catch(() => false);
        return { kind: 'too_many' as const };
      }
      const [row] = await tx<({ id: string; name: string; email: string; role: Role } & { passwordHash: string; active: boolean; totpEnabledAt: Date | null })[]>`
        select id, name, email, role, password_hash, active, totp_enabled_at from users where email = ${input.email}
      `;
      // Always run a verify so response time does not reveal whether the email exists.
      const ok = await verify(row?.passwordHash ?? (await getDummyHash()), input.password).catch(() => false);
      if (!row || !ok || !row.active) {
        await audit(tx, { action: 'login_failed', entity: 'user', entityId: row?.id ?? null, actor: 'user', ip: req.ip, details: { email: input.email } });
        return { kind: 'fail' as const };
      }
      return { kind: 'ok' as const, row };
    });
    if (outcome.kind === 'too_many') throw tooMany(LIMITS.login.minutes);
    if (outcome.kind === 'fail') throw unauthorized('Email or password is incorrect');
    const { passwordHash, active: _a, totpEnabledAt, ...user } = outcome.row;

    if (totpEnabledAt) {
      return { mfa: 'verify', challenge: secrets.signToken('mfa-verify', { uid: user.id, pw: pwTag(passwordHash) }, 5 * 60) };
    }
    if (config.mfaRequired) {
      return { mfa: 'enrol', ...enrolChallenge(user, passwordHash) };
    }
    return startSession(req, reply, user, 'password');
  });

  // ---- Step 2: authenticator code (or a recovery code) ------------------------
  app.post('/api/auth/mfa/verify', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { challenge, code } = parse(z.object({ challenge: z.string().min(10).max(2000), code: z.string().trim().min(6).max(20) }), req.body);
    const p = secrets.verifyToken<{ uid: string; pw?: string }>('mfa-verify', challenge);
    if (!p) throw unauthorized('That sign-in took too long. Please start again.');
    // The count, the code check, the single-use claim and the failure record all happen under a
    // per-account lock, so concurrent tries can't slip past the count and a code (TOTP or recovery)
    // can't be redeemed more than once by racing requests.
    const outcome = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`mfa:${p.uid}`}))`;
      const [row] = await tx<({ id: string; name: string; email: string; role: Role } & { passwordHash: string; totpSecretEnc: string | null; totpLastStep: string | null })[]>`
        select id, name, email, role, password_hash, totp_secret_enc, totp_last_step from users where id = ${p.uid} and active
      `;
      if (!row?.totpSecretEnc) return { kind: 'resignin' as const };
      const { passwordHash, totpSecretEnc, totpLastStep, ...user } = row;
      // A password change since the challenge was issued makes it stale.
      if (p.pw && p.pw !== pwTag(passwordHash)) return { kind: 'resignin' as const };
      // Six-digit codes can't be guessed in a handful of tries; they can in a million.
      if ((await failures(tx, 'mfa_failed', { userId: user.id }, LIMITS.mfa.minutes)) >= LIMITS.mfa.tries) return { kind: 'too_many' as const };

      if (/[a-z]/i.test(code)) {
        // Claim the code atomically: `used_at is null` is in the WHERE, so a second racing request
        // finds no row to update and is rejected.
        const [used] = await tx<{ id: string }[]>`
          update recovery_codes set used_at = now()
          where user_id = ${user.id} and code_hash = ${secrets.hash(normaliseRecoveryCode(code))} and used_at is null
          returning id
        `;
        if (!used) {
          await audit(tx, { userId: user.id, action: 'mfa_failed', entity: 'user', entityId: user.id, ip: req.ip, details: { kind: 'recovery' } });
          return { kind: 'bad_recovery' as const };
        }
        return { kind: 'ok' as const, user, method: 'recovery_code' as const };
      }

      const step = verifyTotp(secrets.open(totpSecretEnc), code, { afterStep: totpLastStep == null ? null : Number(totpLastStep) });
      if (step == null) {
        await audit(tx, { userId: user.id, action: 'mfa_failed', entity: 'user', entityId: user.id, ip: req.ip, details: { kind: 'totp' } });
        return { kind: 'bad_totp' as const };
      }
      // Advance the last-used step atomically: a replay of the same (or an older) code can't move
      // it forward, so the conditional update matches no row and the code is rejected.
      const [claimed] = await tx<{ id: string }[]>`
        update users set totp_last_step = ${step} where id = ${user.id} and (totp_last_step is null or totp_last_step < ${step}) returning id
      `;
      if (!claimed) {
        await audit(tx, { userId: user.id, action: 'mfa_failed', entity: 'user', entityId: user.id, ip: req.ip, details: { kind: 'totp' } });
        return { kind: 'bad_totp' as const };
      }
      return { kind: 'ok' as const, user, method: 'totp' as const };
    });
    if (outcome.kind === 'resignin') throw unauthorized('Please sign in again.');
    if (outcome.kind === 'too_many') throw tooMany(LIMITS.mfa.minutes);
    if (outcome.kind === 'bad_recovery') throw unauthorized('That recovery code isn’t valid or has been used.');
    if (outcome.kind === 'bad_totp') throw unauthorized('That code isn’t right. Check the time on your phone and try the newest code.');
    return startSession(req, reply, outcome.user, outcome.method);
  });

  // ---- Setting up an authenticator (at sign-in when required, or later from the account screen) ----
  app.post('/api/auth/mfa/setup', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    if (!req.user) throw unauthorized();
    // Setting up or replacing an authenticator always takes your password — so an open session
    // left on a phone can't move your two-factor to someone else's device, including right after
    // an owner resets it (when two-factor is briefly off, the old gate asked for nothing).
    await confirmPassword(sql, req.user.id, parse(z.object({ password: z.string().max(200).optional() }), req.body ?? {}).password, req.ip);
    const [row] = await sql<{ passwordHash: string }[]>`select password_hash from users where id = ${req.user.id} and active`;
    if (!row) throw unauthorized();
    return enrolChallenge(req.user, row.passwordHash);
  });

  app.post('/api/auth/mfa/enrol', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { challenge, code } = parse(z.object({ challenge: z.string().min(10).max(4000), code: z.string().trim().min(6).max(10) }), req.body);
    const p = secrets.verifyToken<{ uid: string; s: string; pw: string }>('mfa-enrol', challenge);
    if (!p) throw unauthorized('Setup took too long. Please start again.');
    if (req.user && req.user.id !== p.uid) throw forbidden();
    // Stale if the password changed after the challenge was issued, so a captured challenge can't
    // be redeemed later to seize 2FA and mint a session that outlives a password reset.
    const [pwRow] = await sql<{ passwordHash: string }[]>`select password_hash from users where id = ${p.uid} and active`;
    if (!pwRow || p.pw !== pwTag(pwRow.passwordHash)) throw unauthorized('Setup took too long. Please start again.');
    const secret = secrets.open(p.s);
    const step = verifyTotp(secret, code);
    if (step == null) throw badRequest('That code isn’t right. Make sure you scanned the code just shown, then try the newest code.');

    const codes = newRecoveryCodes();
    const user = await sql.begin(async (tx) => {
      const [u] = await tx<{ id: string }[]>`
        update users set totp_secret_enc = ${secrets.seal(secret)}, totp_enabled_at = now(), totp_last_step = ${step}
        where id = ${p.uid} and active returning id, name, email, role
      `;
      if (!u) throw unauthorized();
      await tx`delete from recovery_codes where user_id = ${u.id}`;
      for (const c of codes) await tx`insert into recovery_codes (user_id, code_hash) values (${u.id}, ${secrets.hash(normaliseRecoveryCode(c))})`;
      await audit(tx, { userId: u.id, action: 'mfa_enabled', entity: 'user', entityId: u.id, ip: req.ip });
      return u;
    });

    // Enrolling as part of sign-in completes the sign-in.
    if (!req.user) return { recoveryCodes: codes, ...(await startSession(req, reply, user, 'totp_enrol')) };
    return { recoveryCodes: codes };
  });

  app.get('/api/auth/mfa', async (req) => {
    if (!req.user) throw unauthorized();
    const [row] = await sql<{ enabled: boolean; left: number }[]>`
      select totp_enabled_at is not null as enabled,
        (select count(*)::int from recovery_codes r where r.user_id = u.id and r.used_at is null) as left
      from users u where id = ${req.user.id}
    `;
    return { enabled: row!.enabled, required: config.mfaRequired, recoveryCodesLeft: row!.left };
  });

  /**
   * New recovery codes. A stolen session mustn't be enough to swap them for the attacker's: it
   * takes the password and a fresh authenticator code, wrong codes count toward the same limit as
   * signing in, and a code can't be used twice.
   */
  app.post('/api/auth/mfa/recovery-codes', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    if (!req.user) throw unauthorized();
    const uid = req.user.id;
    const { code, password } = parse(z.object({ code: z.string().trim().min(6).max(10), password: z.string().max(200).optional() }), req.body);
    await confirmPassword(sql, uid, password, req.ip);
    const outcome = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`mfa:${uid}`}))`;
      if ((await failures(tx, 'mfa_failed', { userId: uid }, LIMITS.mfa.minutes)) >= LIMITS.mfa.tries) return 'too_many' as const;
      const [row] = await tx<{ totpSecretEnc: string | null; totpLastStep: string | null }[]>`select totp_secret_enc, totp_last_step from users where id = ${uid}`;
      if (!row?.totpSecretEnc) return 'off' as const;
      const step = verifyTotp(secrets.open(row.totpSecretEnc), code, { afterStep: row.totpLastStep == null ? null : Number(row.totpLastStep) });
      const [claimed] = step == null ? [] : await tx`update users set totp_last_step = ${step} where id = ${uid} and (totp_last_step is null or totp_last_step < ${step}) returning id`;
      if (!claimed) {
        await audit(tx, { userId: uid, action: 'mfa_failed', entity: 'user', entityId: uid, ip: req.ip, details: { kind: 'recovery_codes' } });
        return 'wrong' as const;
      }
      return 'ok' as const;
    });
    if (outcome === 'too_many') throw tooMany(LIMITS.mfa.minutes);
    if (outcome === 'off') throw badRequest('Two-factor sign-in isn’t on.');
    if (outcome === 'wrong') throw badRequest('That code isn’t right. Try the newest code from your app.');
    const codes = newRecoveryCodes();
    await sql.begin(async (tx) => {
      await tx`delete from recovery_codes where user_id = ${uid}`;
      for (const c of codes) await tx`insert into recovery_codes (user_id, code_hash) values (${uid}, ${secrets.hash(normaliseRecoveryCode(c))})`;
      await audit(tx, { userId: uid, action: 'mfa_recovery_codes', entity: 'user', entityId: uid, ip: req.ip });
    });
    return { recoveryCodes: codes };
  });

  app.post('/api/auth/mfa/disable', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    if (!req.user) throw unauthorized();
    if (config.mfaRequired) throw forbidden('Two-factor sign-in is required on this server.');
    const { password } = parse(z.object({ password: z.string().min(1) }), req.body);
    await confirmPassword(sql, req.user.id, password, req.ip);
    await sql`update users set totp_secret_enc = null, totp_enabled_at = null, totp_last_step = null where id = ${req.user.id}`;
    await sql`delete from recovery_codes where user_id = ${req.user.id}`;
    await audit(sql, { userId: req.user.id, action: 'mfa_disabled', entity: 'user', entityId: req.user.id, ip: req.ip });
    return { ok: true };
  });

  /** Change your own password: your current one first. Your other sign-ins are ended. */
  app.post('/api/auth/password', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    if (!req.user) throw unauthorized();
    const { currentPassword, newPassword } = parse(z.object({ currentPassword: z.string().max(200), newPassword: z.string().max(200) }), req.body);
    await confirmPassword(sql, req.user.id, currentPassword, req.ip);
    checkNewPassword(newPassword, req.user);
    await sql.begin(async (tx) => {
      await tx`update users set password_hash = ${await hashPassword(newPassword)} where id = ${req.user!.id}`;
      await endOtherSessions(tx, req.user!.id, tokenFrom(req));
      await audit(tx, { userId: req.user!.id, action: 'password_changed', entity: 'user', entityId: req.user!.id, ip: req.ip });
    });
    // In a practice (Shap Accountant): out of its clients' own Shaps too, as out of their other
    // sessions here (loaded when needed: practice.ts reads this file).
    if (!inDemo() && !inClient()) {
      const { linkedLevels, takeOutOfLinked } = await import('./modules/practice.js');
      await takeOutOfLinked(ctx, ctx.dbs.real, await linkedLevels(ctx.dbs.real, [req.user.id]), req.log, { all: true });
    }
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = tokenFrom(req);
    if (token) await sql`delete from sessions where token_hash = ${sha256(token)}`;
    reply.clearCookie(sessionCookie(), { path: '/' });
    // Signing out in a client's books (Shap Accountant) signs out of the practice too: on a shared
    // computer, the next person mustn't find the practice still signed in behind the client.
    if (inClient() || req.cookies?.[CLIENT_COOKIE]) {
      const practice = req.cookies?.[SESSION_COOKIE];
      const client = req.cookies?.[CLIENT_SESSION_COOKIE];
      if (practice) await ctx.dbs.real`delete from sessions where token_hash = ${sha256(practice)}`;
      if (client && inClient()) await sql`delete from sessions where token_hash = ${sha256(client)}`;
      for (const c of [SESSION_COOKIE, CLIENT_SESSION_COOKIE, CLIENT_COOKIE]) reply.clearCookie(c, { path: '/' });
    }
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    if (!req.user) throw unauthorized();
    // Someone from a linked accountant's practice (modules/links.ts): which practice, for the bar at the top.
    const [link] = await sql<{ practiceName: string | null }[]>`
      select a.practice_name from users u join accountant_links a on a.id = u.link_id where u.id = ${req.user.id}`;
    return { user: req.user, fromPractice: link?.practiceName ?? null };
  });
}

/** Signs a person out everywhere except this browser (after a password change). */
export async function endOtherSessions(db: Db, userId: string, keepToken: string | undefined) {
  await db`delete from sessions where user_id = ${userId} and token_hash <> ${keepToken ? sha256(keepToken) : ''}`;
}

/** This request's session token (cookie or bearer), to keep it when ending the others. */
export function sessionToken(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7) : req.cookies[sessionCookie()];
}

// Hash of a random string, used to equalise timing for unknown emails.
let dummyHash: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(newToken());
  return dummyHash;
}

/**
 * Route guard for what's only some people's: `preHandler: requireRole('owner')` (the settings,
 * the people who sign in, the year end…). No roles = anyone signed in. What can be given to staff
 * is guarded by the task instead (requireAccess).
 */
export function requireRole(...roles: Role[]) {
  const guard = async (req: FastifyRequest, _reply: FastifyReply) => {
    if (!req.user) throw unauthorized();
    if (roles.length && !roles.includes(req.user.role)) throw forbidden();
  };
  return Object.assign(guard, { door: { roles } as Door });
}

/** May they do this task? The owner may do everything. */
export const can = (u: AuthUser, task: Task): boolean => u.role === 'owner' || u.access.includes(task);
export const canAny = (u: AuthUser, ...tasks: Task[]): boolean => tasks.some((t) => can(u, t));

/** Route guard for a task: `preHandler: requireAccess('sales.sell')`. Any of the tasks opens it. */
export function requireAccess(...tasks: Task[]) {
  if (!tasks.length) throw new Error('requireAccess needs at least one task');
  const guard = async (req: FastifyRequest, _reply: FastifyReply) => {
    if (!req.user) throw unauthorized();
    if (!canAny(req.user, ...tasks)) throw forbidden();
  };
  return Object.assign(guard, { door: { tasks } as Door });
}

/**
 * Who a route lets in, as its guard says: the roles (none: anyone signed in), or the tasks. A route
 * with no guard checks inside (signing in, the health check). The security tests try each door.
 */
export type Door = { roles?: Role[]; tasks?: Task[] } | null;
export function doorOf(preHandler: unknown): Door {
  const guards = [preHandler].flat().filter(Boolean) as { door?: Door }[];
  return guards.find((g) => g.door)?.door ?? null;
}

export function userOrThrow(req: FastifyRequest): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export async function createUser(
  db: Db,
  u: { name: string; email: string; password: string; role: Role; profileId?: string | null; accessAdd?: string[]; accessRemove?: string[] },
): Promise<{ id: string }> {
  const passwordHash = await hashPassword(u.password);
  const staff = u.role === 'staff';
  const [row] = await db<{ id: string }[]>`
    insert into users (name, email, password_hash, role, profile_id, access_add, access_remove)
    values (${u.name}, ${u.email}, ${passwordHash}, ${u.role}, ${staff ? (u.profileId ?? null) : null}, ${staff ? (u.accessAdd ?? []) : []}, ${staff ? (u.accessRemove ?? []) : []})
    returning id
  `;
  return row!;
}

/** Sees the books: the owner, the accountant, and staff who read the reports. */
export const seesBooks = (u: AuthUser) => u.role !== 'staff' || can(u, 'reports.view');
