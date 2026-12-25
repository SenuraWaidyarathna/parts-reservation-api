import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

export class RequestError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
  }
}

const ttl = 15 * 60 * 1000

function describe(row, now) {
  const status = row.released_at !== null ? 'released'
    : row.expires_at <= now ? 'expired' : 'active'
  return {
    id: row.id, sku: row.sku, quantity: row.quantity, status,
    expiresAt: new Date(row.expires_at).toISOString()
  }
}

export function openInventory(path = ':memory:', clock = Date.now) {
  const db = new DatabaseSync(path)
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))

  // Compute available stock from live holds. Expiry needs no background task.
  const availability = db.prepare(`
    SELECT s.sku, s.name, s.on_hand - COALESCE(SUM(h.quantity), 0) AS available
    FROM stock s
    LEFT JOIN holds h ON h.sku = s.sku AND h.released_at IS NULL AND h.expires_at > ?
    GROUP BY s.sku, s.name, s.on_hand
    ORDER BY s.sku
  `)
  const byKey = db.prepare('SELECT * FROM holds WHERE request_key = ?')
  const byId = db.prepare('SELECT * FROM holds WHERE id = ?')
  const insert = db.prepare(`
    INSERT INTO holds (id, request_key, sku, quantity, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const cancel = db.prepare('UPDATE holds SET released_at = ? WHERE id = ?')

  // Obtain the writer lock before reading stock, even with multiple connections.
  function write(operation) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation(clock())
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function reserve(key, body) {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(key)) {
      throw new RequestError(400, 'invalid_idempotency_key')
    }
    const { sku, quantity } = body ?? {}
    if (typeof sku !== 'string' || !/^AP-[0-9]{4}$/.test(sku) ||
        !Number.isInteger(quantity) || quantity < 1 || quantity > 99 ||
        Object.keys(body).length !== 2) {
      throw new RequestError(400, 'invalid_hold')
    }
    return write(now => {
      const prior = byKey.get(key)
      if (prior) {
        if (prior.sku !== sku || prior.quantity !== quantity) {
          throw new RequestError(409, 'key_reused_with_different_details')
        }
        return { created: false, hold: describe(prior, now) }
      }
      const item = availability.all(now).find(row => row.sku === sku)
      if (!item) throw new RequestError(404, 'unknown_sku')
      if (item.available < quantity) throw new RequestError(409, 'insufficient_stock')
      const id = randomUUID()
      insert.run(id, key, sku, quantity, now, now + ttl)
      return { created: true, hold: describe(byId.get(id), now) }
    })
  }

  function release(id) {
    return write(now => {
      const row = byId.get(id)
      if (!row) throw new RequestError(404, 'unknown_hold')
      if (describe(row, now).status === 'active') cancel.run(now, id)
      return describe(byId.get(id), now)
    })
  }

  return { list: () => availability.all(clock()), reserve, release, close: () => db.close() }
}
