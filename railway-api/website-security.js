import { createHash, randomBytes } from 'node:crypto';
import { writeAuditEvent } from './admin-logs/audit-store.js';

const policyColumns = `required, registration_mode, account_creation_locked,
  game_key_issuance_enabled, device_changes_enabled`;
const policyFields = {
  required: 'required',
  mode: 'registration_mode',
  accountCreationLocked: 'account_creation_locked',
  gameKeyIssuanceEnabled: 'game_key_issuance_enabled',
  deviceChangesEnabled: 'device_changes_enabled'
};
const policyErrors = new Set(['account_creation_locked', 'game_key_issuance_disabled', 'device_changes_disabled']);

export const revokedGameKeyPrefix = '!revoked:';
export const isRevokedGameKey = key => typeof key === 'string' && key.startsWith(revokedGameKeyPrefix);
export const inviteCodeHash = code => createHash('sha256').update(code).digest('hex');
export const validInviteCode = code => typeof code === 'string' && /^[\w-]{32}$/.test(code);
export const normalizedEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
export const validEmail = email => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
export const securityPolicyError = error => error?.code === 'P0001' && policyErrors.has(error.message) ? error.message : null;

export async function readWebsiteSecurityPolicy(db, lock = false) {
  const result = await db.query(
    `SELECT ${policyColumns} FROM website_launcher_device_policy WHERE singleton = TRUE${lock ? ' FOR SHARE' : ''}`
  );
  const row = result.rows[0];
  if (!row) throw new Error('website_security_policy_missing');
  return policyDto(row);
}

function policyDto(row) {
  return Object.fromEntries(Object.entries(policyFields).map(([key, column]) => [key, row[column]]));
}

export function registrationError(policy) {
  if (policy.accountCreationLocked) return 'account_creation_locked';
  if (!policy.gameKeyIssuanceEnabled) return 'game_key_issuance_disabled';
  return null;
}

export async function findRegistrationInvite(db, hash, email, lock = false) {
  if (!hash) return false;
  const result = await db.query(
    `SELECT code_hash FROM website_registration_invites
     WHERE code_hash = $1 AND used_at IS NULL AND expires_at > clock_timestamp()
       AND (email IS NULL OR email = $2)${lock ? ' FOR UPDATE' : ''}`,
    [hash, email]
  );
  return result.rowCount > 0;
}

export async function websiteSecurityAdmin(pool, body, actor, keyActions) {
  if (body.action === 'read') return [200, { policy: await readWebsiteSecurityPolicy(pool) }];
  if (body.action === 'policy') {
    const field = body.field;
    const column = typeof field === 'string' && Object.hasOwn(policyFields, field) ? policyFields[field] : null;
    const value = body.value;
    if (!column || (field === 'mode' ? !['invite', 'open'].includes(value) : typeof value !== 'boolean')) {
      return [400, { error: 'invalid_policy' }];
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `UPDATE website_launcher_device_policy SET ${column} = $1, updated_by = $2, updated_at = now()
         WHERE singleton = TRUE RETURNING ${policyColumns}`, [value, actor.id]
      );
      const policy = policyDto(result.rows[0]);
      await writeAuditEvent(client, {
        eventType: 'website_security_policy_updated', category: 'security', source: 'website_admin',
        description: 'Изменена политика безопасности сайта', metadata: { actorPlayerId: actor.id, field, value }
      });
      await client.query('COMMIT');
      return [200, { policy }];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  if (body.action === 'invite') {
    const email = normalizedEmail(body.email);
    const hours = body.hours;
    if ((body.email !== undefined && typeof body.email !== 'string') || (email && !validEmail(email)) ||
        !Number.isInteger(hours) || hours < 1 || hours > 168) return [400, { error: 'invalid_invite' }];
    const code = randomBytes(24).toString('base64url');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const blocked = registrationError(await readWebsiteSecurityPolicy(client, true));
      if (blocked) {
        await client.query('ROLLBACK');
        return [403, { error: blocked }];
      }
      const inserted = await client.query(
        `INSERT INTO website_registration_invites (code_hash, email, created_by, expires_at)
         VALUES ($1, $2, $3, now() + $4::int * interval '1 hour') RETURNING expires_at`,
        [inviteCodeHash(code), email || null, actor.id, hours]
      );
      await writeAuditEvent(client, {
        eventType: 'website_registration_invite_created', category: 'security', source: 'website_admin',
        description: 'Создано приглашение на регистрацию',
        metadata: { actorPlayerId: actor.id, emailBound: Boolean(email), hours }
      });
      await client.query('COMMIT');
      return [201, { code, expiresAt: inserted.rows[0].expires_at }];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  if (body.action === 'revoke_key' || body.action === 'reissue_key') {
    const id = body.ccid;
    if (!Number.isSafeInteger(id) || id <= 0) return [400, { error: 'invalid_target_ccid' }];
    const revoke = body.action === 'revoke_key';
    try {
      const result = await keyActions(id, { revoke, actorPlayerId: actor.id });
      return result?.account ? [200, { ok: true }] : [404, { error: 'player_not_found' }];
    } catch (error) {
      const reason = securityPolicyError(error);
      if (reason) return [403, { error: reason }];
      throw error;
    }
  }
  return [400, { error: 'invalid_action' }];
}
