import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readProgressionSettings, changeProgressionSettings } from './player-progression.js';
import { readShopSeasonState, setShopSeason } from './shop-seasons.js';
import { readPveMapTimers, setPveMapTimer } from './pve-map-timers.js';
import { promisify } from 'node:util';
import { isRevokedGameKey, websiteSecurityAdmin } from './website-security.js';
import { administerVipStatus } from './vip-status.js';
import { grantWeaponSkin, RYK_TEST_SKIN } from './weapon-skins.js';

const deriveKey = promisify(scrypt);
const launcherAdminEmail = 'rodrigobratk@gmail.com';
const sessionSeconds = 7 * 24 * 60 * 60;
const shopTicketSeconds = 90;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function playerProfile(player) {
  return { nickname: player.name_pending ? 'None' : player.name, level: player.level, balance: player.money };
}

export function createWebsiteAccount(pool, { loginLink, activePlayerBan, launcherGame, launcherTelegramCheck, keyActions, levelExpStep, shopSeasonCatalog, grantAdminHoodie } = {}) {
  async function createSession(executor, playerId, adminAllowed) {
    const token = randomBytes(32).toString('base64url');
    await executor.query(
      `INSERT INTO website_account_sessions (token_hash, player_id, expires_at, admin_allowed)
       VALUES ($1, $2, now() + $3 * interval '1 second', $4)`,
      [tokenHash(token), playerId, sessionSeconds, adminAllowed]
    );
    return { token, maxAge: sessionSeconds };
  }

  async function issueGameShopTicket(body) {
    const id = typeof body?.ccid === 'string' && /^[1-9]\d{0,9}$/.test(body.ccid) ? Number(body.ccid) : 0;
    const key = body?.cckey;
    if (!id || id > 2147483647 || typeof key !== 'string' || !key.length || key.length > 256 ||
        key === 'contra-revive-key' || isRevokedGameKey(key)) {
      return [401, { error: 'invalid_game_session' }];
    }

    const result = await pool.query(
      `SELECT p.id FROM players p
       JOIN website_registrations r ON r.player_id = p.id AND r.verified_at IS NOT NULL
       WHERE p.id = $1 AND p.cckey = $2`, [id, key]);
    const player = result.rows[0];
    if (!player || await activePlayerBan(id)) return [401, { error: 'invalid_game_session' }];

    const ticket = randomBytes(32).toString('base64url');
    await pool.query('DELETE FROM website_game_shop_tickets WHERE expires_at <= now()');
    await pool.query(
      `INSERT INTO website_game_shop_tickets (token_hash, player_id, game_key_hash, expires_at)
       VALUES ($1, $2, $3, now() + $4 * interval '1 second')`,
      [tokenHash(ticket), player.id, tokenHash(key), shopTicketSeconds]);
    return [200, { ticket }];
  }

  async function redeemGameShopTicket(body) {
    if (typeof body?.ticket !== 'string' || !tokenPattern.test(body.ticket)) {
      return [401, { error: 'invalid_shop_ticket' }];
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const redeemed = await client.query(
        `DELETE FROM website_game_shop_tickets WHERE token_hash = $1 AND expires_at > now()
         RETURNING player_id, game_key_hash`, [tokenHash(body.ticket)]);
      const ticket = redeemed.rows[0];
      if (ticket) {
        const result = await client.query(
          `SELECT p.id, p.cckey FROM players p
           JOIN website_registrations r ON r.player_id = p.id AND r.verified_at IS NOT NULL
           WHERE p.id = $1 FOR SHARE OF p`, [ticket.player_id]);
        const player = result.rows[0];
        if (player?.cckey && !isRevokedGameKey(player.cckey) &&
            tokenHash(player.cckey) === ticket.game_key_hash && !await activePlayerBan(player.id, client)) {
          const session = await createSession(client, player.id, false);
          await client.query('COMMIT');
          return [200, session];
        }
      }
      await client.query('COMMIT');
      return [401, { error: 'invalid_shop_ticket' }];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function login(body) {
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = body?.password;
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof password !== 'string' || !password.length || password.length > 128) {
      return [401, { error: 'invalid_credentials' }];
    }

    const result = await pool.query(
      `SELECT p.id, p.name, p.name_pending, p.level, p.money, r.password_hash, r.email
       FROM website_registrations r JOIN players p ON p.id = r.player_id
       WHERE r.email = $1 AND r.verified_at IS NOT NULL`,
      [email]
    );
    const player = result.rows[0];
    const stored = player?.password_hash?.match(/^([a-f0-9]{32}):([a-f0-9]{128})$/);
    const actual = await deriveKey(password, stored?.[1] ?? '0'.repeat(32), 64);
    const expected = stored ? Buffer.from(stored[2], 'hex') : Buffer.alloc(64);
    if (!timingSafeEqual(actual, expected) || !stored) return [401, { error: 'invalid_credentials' }];

    const adminAllowed = body.browserSession === true && player.email === launcherAdminEmail;
    await pool.query('DELETE FROM website_account_sessions WHERE expires_at <= now()');
    const session = await createSession(pool, player.id, adminAllowed);
    return [200, { ...session, profile: { ...playerProfile(player), launcherAdmin: adminAllowed } }];
  }

  async function session(body) {
    if (typeof body?.token !== 'string' || !tokenPattern.test(body.token)) return [401, { error: 'login_required' }];
    const result = await pool.query(
      `SELECT p.name, p.name_pending, p.level, p.money, s.admin_allowed, r.email
       FROM website_account_sessions s JOIN players p ON p.id = s.player_id
       LEFT JOIN website_registrations r ON r.player_id = p.id AND r.verified_at IS NOT NULL
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [tokenHash(body.token)]
    );
    const player = result.rows[0];
    if (!player) return [401, { error: 'login_required' }];
    const launcherAdmin = player.admin_allowed === true && player.email === launcherAdminEmail;
    return [200, { profile: { ...playerProfile(player), launcherAdmin } }];
  }

  async function logout(body) {
    if (typeof body?.token === 'string' && tokenPattern.test(body.token)) {
      await pool.query('DELETE FROM website_account_sessions WHERE token_hash = $1', [tokenHash(body.token)]);
    }
    return [200, { ok: true }];
  }

  async function gameLink(body) {
    if (typeof body?.token !== 'string' || !tokenPattern.test(body.token)) {
      return [401, { error: 'login_required' }];
    }

    const result = await pool.query(
      `SELECT p.id, p.cckey
       FROM website_account_sessions s
       JOIN players p ON p.id = s.player_id
       JOIN website_registrations r ON r.player_id = p.id AND r.verified_at IS NOT NULL
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [tokenHash(body.token)]
    );
    const player = result.rows[0];
    if (!player || !player.cckey) return [401, { error: 'login_required' }];
    if (isRevokedGameKey(player.cckey) || await activePlayerBan(player.id)) return [403, { error: 'game_access_denied' }];

    return [200, { loginLink: loginLink({ id: player.id, key: player.cckey }) }];
  }

  async function launcherActor(body) {
    if (typeof body?.token !== 'string' || !tokenPattern.test(body.token)) return null;
    const result = await pool.query(
      `SELECT p.id, p.cckey, r.email, s.admin_allowed
       FROM website_account_sessions s
       JOIN players p ON p.id = s.player_id
       JOIN website_registrations r ON r.player_id = p.id AND r.verified_at IS NOT NULL
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [tokenHash(body.token)]
    );
    return result.rows[0] || null;
  }

  async function devicePolicy() {
    const result = await pool.query('SELECT required FROM website_launcher_device_policy WHERE singleton = TRUE');
    return result.rows[0]?.required !== false;
  }

  async function canAdminister(actor) {
    return actor.admin_allowed === true && actor.email === launcherAdminEmail && !await activePlayerBan(actor.id);
  }

  async function launcherHardware(body) {
    const actor = await launcherActor(body);
    if (!actor) return [401, { error: 'login_required' }];
    if (!await canAdminister(actor)) {
      return [403, { error: 'forbidden' }];
    }
    if (Object.hasOwn(body, 'required')) {
      if (typeof body.required !== 'boolean') return [400, { error: 'invalid_policy' }];
      const [status, result] = await websiteSecurityAdmin(pool,
        { action: 'policy', field: 'required', value: body.required }, actor, keyActions);
      return status === 200 ? [200, { required: result.policy.required }] : [status, result];
    }
    return [200, { required: await devicePolicy() }];
  }

  async function launcherSecurity(body) {
    const actor = await launcherActor(body);
    if (!actor) return [401, { error: 'login_required' }];
    if (!await canAdminister(actor)) {
      return [403, { error: 'forbidden' }];
    }
    if (['vip_read', 'vip_set', 'titan_vip_read', 'titan_vip_set'].includes(body.action)) {
      return administerVipStatus(pool, body, actor.id);
    }
    if (body.action === 'shop_season') {
      const { status, error, state } = await setShopSeason(pool, body, actor.id, shopSeasonCatalog);
      return [status, { ...(error ? { error } : {}), shopSeasons: state }];
    }
    if (body.action === 'grant_admin_hoodie') return grantAdminHoodie(body, actor.id);
    if (body.action === 'grant_weapon_skin') return grantWeaponSkin(pool, body.ccid, body.skinId, actor.id);
    if (body.action === 'grant_ryk_skin') return grantWeaponSkin(pool, body.ccid, RYK_TEST_SKIN, actor.id);
    if (body.action === 'pve_map_timer') return setPveMapTimer(pool, body, actor.id);
    if (body.action === 'season_toggle' || body.action === 'season_advance') {
      const change = await changeProgressionSettings(pool, {
        ...body, action: body.action === 'season_toggle' ? 'toggle' : 'advance'
      }, actor.id, levelExpStep);
      if (change.error) return [change.status, { error: change.error, seasonSettings: await readProgressionSettings(pool) }];
      return [200, { seasonSettings: change.settings }];
    }
    const result = await websiteSecurityAdmin(pool, body, actor, keyActions);
    if (body.action === 'read' && result[0] === 200) {
      result[1].seasonSettings = await readProgressionSettings(pool);
      result[1].shopSeasons = await readShopSeasonState(pool);
      result[1].shopSeasonCatalog = shopSeasonCatalog;
      result[1].pveMapTimers = await readPveMapTimers(pool);
    }
    return result;
  }

  async function prepareLauncherGame(body, req) {
    const actor = await launcherActor(body);
    if (!actor) return [401, { error: 'login_required' }];
    return launcherGame(actor.id, body, req, await devicePolicy());
  }

  async function readLauncherTelegramStatus(body, req) {
    const actor = await launcherActor(body);
    if (!actor) return [401, { error: 'login_required' }];
    if (isRevokedGameKey(actor.cckey)) return [403, { error: 'game_access_denied' }];
    return launcherTelegramCheck({ id: actor.id, key: actor.cckey }, req);
  }

  return { login, session, logout, 'game-link': gameLink, 'launcher-hardware': launcherHardware,
    'launcher-game': prepareLauncherGame, 'launcher-telegram-status': readLauncherTelegramStatus,
    'launcher-security': launcherSecurity, 'game-shop-ticket': issueGameShopTicket,
    'game-shop-redeem': redeemGameShopTicket };
}
