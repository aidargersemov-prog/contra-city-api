import { createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sendRegistrationEmail } from './registration-email.js';
import { writeAuditEvent } from './admin-logs/audit-store.js';
import {
  findRegistrationInvite, inviteCodeHash, normalizedEmail, readWebsiteSecurityPolicy,
  registrationError, securityPolicyError, validEmail, validInviteCode
} from './website-security.js';

const deriveKey = promisify(scrypt);

export function createWebsiteRegistration({ pool, secret, reserveAccount, sendCode = sendRegistrationEmail }) {
  function codeHash(challenge, code) {
    return createHmac('sha256', secret).update(challenge + ':' + code).digest('hex');
  }

  async function start(body) {
    const email = normalizedEmail(body?.email);
    const password = body?.password;
    if (!validEmail(email) ||
        typeof password !== 'string' || password.length < 10 || password.length > 128 ||
        body.consent !== true) return [400, { error: 'invalid_registration' }];
    const policy = await readWebsiteSecurityPolicy(pool);
    const blocked = registrationError(policy);
    if (blocked) return [403, { error: blocked }];
    const inviteHash = validInviteCode(body.inviteCode) ? inviteCodeHash(body.inviteCode) : null;
    if (policy.mode === 'invite' && !await findRegistrationInvite(pool, inviteHash, email)) {
      return [403, { error: 'invite_required' }];
    }

    const salt = randomBytes(16).toString('hex');
    const hash = await deriveKey(password, salt, 64);
    const challenge = randomUUID();
    const code = String(randomInt(1000000)).padStart(6, '0');

    const pending = await pool.query(
      `INSERT INTO website_registrations (email, challenge_id, password_hash, code_hash, expires_at, invite_hash)
       VALUES ($1, $2, $3, $4, now() + interval '10 minutes', $5)
       ON CONFLICT (email) DO UPDATE SET
         challenge_id = EXCLUDED.challenge_id, password_hash = EXCLUDED.password_hash,
         code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, invite_hash = EXCLUDED.invite_hash,
         requested_at = now(), failures = 0
       WHERE website_registrations.player_id IS NULL
       AND website_registrations.requested_at <= now() - interval '60 seconds'
       RETURNING challenge_id`,
      [email, challenge, salt + ':' + hash.toString('hex'), codeHash(challenge, code), policy.mode === 'invite' ? inviteHash : null]
    );
    if (!pending.rowCount) return [409, { error: 'email_unavailable' }];
    try {
      await sendCode(email, code);
    } catch (error) {
      console.error('[site-registration]', error.message);
      await pool.query('DELETE FROM website_registrations WHERE challenge_id = $1 AND player_id IS NULL', [challenge]);
      return [502, { error: 'email_delivery_failed' }];
    }
    return [201, { challenge }];
  }

  async function verify(body) {
    const { challenge, code } = body ?? {};
    if (typeof challenge !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(challenge) ||
        typeof code !== 'string' || !/^\d{6}$/.test(code)) return [400, { error: 'invalid_code' }];

    const client = await pool.connect();
    let reserved;
    try {
      await client.query('BEGIN');
      const policy = await readWebsiteSecurityPolicy(client, true);
      const blocked = registrationError(policy);
      if (blocked) {
        await client.query('ROLLBACK');
        return [403, { error: blocked }];
      }
      const result = await client.query(
        'SELECT player_id, email, invite_hash, code_hash, failures, expires_at > clock_timestamp() AS valid FROM website_registrations WHERE challenge_id = $1 FOR UPDATE',
        [challenge]
      );
      const pending = result.rows[0];
      if (!pending || !pending.valid || pending.player_id || pending.failures >= 5) {
        await client.query('ROLLBACK');
        return [410, { error: 'challenge_expired' }];
      }
      if (!timingSafeEqual(Buffer.from(pending.code_hash, 'hex'), Buffer.from(codeHash(challenge, code), 'hex'))) {
        await client.query('UPDATE website_registrations SET failures = failures + 1 WHERE challenge_id = $1', [challenge]);
        await client.query('COMMIT');
        return [400, { error: 'invalid_code' }];
      }

      if ((policy.mode === 'invite' || pending.invite_hash) &&
          !await findRegistrationInvite(client, pending.invite_hash, pending.email, true)) {
        await client.query('ROLLBACK');
        return [403, { error: 'invite_required' }];
      }
      reserved = reserveAccount();
      const account = reserved.account;
      await client.query(
        `INSERT INTO players (id, cckey, name, full_name, level, exp, exp_min, exp_max, money, view, weap, taun, stats, name_pending)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true)`,
        [account.id, account.key, account.name, account.fullName, account.level, account.exp, account.expMin,
          account.expMax, account.money, account.view, account.weap, account.taun, account.stats]
      );
      await client.query(
        "UPDATE website_registrations SET player_id = $1, verified_at = now(), code_hash = '' WHERE challenge_id = $2",
        [account.id, challenge]
      );
      if (pending.invite_hash) {
        await client.query(
          'UPDATE website_registration_invites SET used_at = now(), used_by = $2 WHERE code_hash = $1',
          [pending.invite_hash, account.id]
        );
      }
      await writeAuditEvent(client, {
        playerId: account.id,
        eventType: 'game_account_created',
        category: 'account',
        description: 'Создан игровой аккаунт после подтверждения почты',
        source: 'website_registration'
      });
      await client.query('COMMIT');
      reserved.publish();
      return [201, { nickname: 'None' }];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      const reason = securityPolicyError(error);
      if (reason) return [403, { error: reason }];
      throw error;
    } finally {
      reserved?.release();
      client.release();
    }
  }

  async function mode() {
    const policy = await readWebsiteSecurityPolicy(pool);
    return [200, { mode: policy.mode }];
  }

  return { start, verify, mode };
}
