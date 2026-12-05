import { createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sendRegistrationEmail } from './registration-email.js';
import { writeAuditEvent } from './admin-logs/audit-store.js';

const deriveKey = promisify(scrypt);

export function createWebsiteRegistration({ pool, secret, reserveAccount }) {
  function codeHash(challenge, code) {
    return createHmac('sha256', secret).update(challenge + ':' + code).digest('hex');
  }

  async function start(body) {
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body?.password;
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof password !== 'string' || password.length < 10 || password.length > 128 ||
        body.consent !== true) return [400, { error: 'invalid_registration' }];

    const salt = randomBytes(16).toString('hex');
    const hash = await deriveKey(password, salt, 64);
    const challenge = randomUUID();
    const code = String(randomInt(1000000)).padStart(6, '0');

    const pending = await pool.query(
      `INSERT INTO website_registrations (email, challenge_id, password_hash, code_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '10 minutes')
       ON CONFLICT (email) DO UPDATE SET
         challenge_id = EXCLUDED.challenge_id, password_hash = EXCLUDED.password_hash,
         code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at,
         requested_at = now(), failures = 0
       WHERE website_registrations.player_id IS NULL
       AND website_registrations.requested_at <= now() - interval '60 seconds'
       RETURNING challenge_id`,
      [email, challenge, salt + ':' + hash.toString('hex'), codeHash(challenge, code)]
    );
    if (!pending.rowCount) return [409, { error: 'email_unavailable' }];
    try {
      await sendRegistrationEmail(email, code);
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
      const result = await client.query(
        'SELECT player_id, code_hash, failures, expires_at > now() AS valid FROM website_registrations WHERE challenge_id = $1 FOR UPDATE',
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
      throw error;
    } finally {
      reserved?.release();
      client.release();
    }
  }

  return { start, verify };
}
