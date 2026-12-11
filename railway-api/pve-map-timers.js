import { writeAuditEvent } from './admin-logs/audit-store.js';

export async function readPveMapTimers(db) {
  const { rows } = await db.query('SELECT map_key, opens_at FROM pve_map_timers');
  return Object.fromEntries(rows.map(row => [row.map_key, row.opens_at]));
}

export async function setPveMapTimer(pool, { map, opensAt }, actorPlayerId) {
  if (!['collector', 'research'].includes(map)) return [400, { error: 'invalid_pve_map_timer' }];
  if (opensAt !== null) {
    if (typeof opensAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(opensAt)) {
      return [400, { error: 'invalid_pve_map_timer' }];
    }
    const date = new Date(opensAt);
    if (!Number.isFinite(+date) || date.toISOString() !== opensAt || date.getUTCFullYear() < 2000) {
      return [400, { error: 'invalid_pve_map_timer' }];
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [previous] } = await client.query(
      'SELECT opens_at FROM pve_map_timers WHERE map_key = $1 FOR UPDATE', [map]
    );
    await client.query('UPDATE pve_map_timers SET opens_at = $2 WHERE map_key = $1', [map, opensAt]);
    await writeAuditEvent(client, {
      source: 'website_admin', eventType: 'pve_map_timer', category: 'settings',
      description: 'Изменён таймер карты PvE', oldValue: { opensAt: previous.opens_at },
      newValue: { opensAt }, metadata: { actorPlayerId, map }
    });
    const pveMapTimers = await readPveMapTimers(client);
    await client.query('COMMIT');
    return [200, { pveMapTimers }];
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
