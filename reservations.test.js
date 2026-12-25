import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Worker } from 'node:worker_threads'
import { openInventory } from './inventory.js'
import { api } from './server.js'

const belt = { sku: 'AP-1015', quantity: 1 }
const remaining = db => db.list().find(item => item.sku === belt.sku).available
function fixture(t, clock) {
  const db = openInventory(':memory:', clock)
  t.after(() => db.close())
  return db
}

test('retry returns the same hold without reducing stock twice', t => {
  const db = fixture(t)
  const first = db.reserve('first', belt)
  const retry = db.reserve('first', belt)
  assert.equal(first.created, true)
  assert.equal(retry.created, false)
  assert.deepEqual(retry.hold, first.hold)
  assert.equal(remaining(db), 0)
  assert.equal(db.list().find(p => p.sku === 'AP-1035').available, 4)
})

test('a reused key with different details rolls back', t => {
  const db = fixture(t)
  db.reserve('once', belt)
  assert.throws(() => db.reserve('once', { ...belt, quantity: 2 }), /key_reused/)
  assert.throws(() => db.reserve('later', belt), /insufficient_stock/)
  assert.equal(remaining(db), 0)
})

test('holds expire exactly at 15 minutes and retries never revive them', t => {
  let now = 0
  const db = fixture(t, () => now)
  const { hold } = db.reserve('old', belt)
  now = 899999
  assert.equal(remaining(db), 0)
  now++
  assert.equal(remaining(db), 1)
  assert.equal(db.release(hold.id).status, 'expired')
  assert.equal(db.reserve('old', belt).hold.status, 'expired')
  assert.equal(db.reserve('fresh', belt).created, true)
})

test('releasing twice restores availability only once', t => {
  const db = fixture(t)
  const id = db.reserve('sample', belt).hold.id
  assert.equal(db.release(id).status, 'released')
  assert.equal(db.release(id).status, 'released')
  assert.equal(remaining(db), 1)
  assert.throws(() => db.release('missing'), /unknown_hold/)
})

test('invalid holds and unknown SKUs leave stock untouched', t => {
  const db = fixture(t)
  for (const quantity of [0, -1, '1', 1.5, 100, null]) {
    assert.throws(() => db.reserve('bad', { ...belt, quantity }), /invalid_hold/)
  }
  assert.throws(() => db.reserve('bad', { ...belt, price: 1 }), /invalid_hold/)
  assert.throws(() => db.reserve('bad', { ...belt, sku: 'AP-0000' }), /unknown_sku/)
  assert.throws(() => db.reserve(undefined, belt), /invalid_idempotency_key/)
  assert.equal(remaining(db), 1)
})

test('two independent SQLite connections compete for the last unit', { timeout: 10000 }, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'parts-test-'))
  const path = join(folder, 'test.sqlite')
  const db = openInventory(path)
  const workers = []
  t.after(async () => {
    await Promise.all(workers.map(worker => worker.terminate()))
    db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const ready = ['one', 'two'].map(key => {
    const worker = new Worker(new URL('./buyer.js', import.meta.url), { workerData: { path, key, belt } })
    workers.push(worker)
    return once(worker, 'message')
  })
  await Promise.all(ready)
  const results = workers.map(worker => once(worker, 'message'))
  for (const worker of workers) worker.postMessage('reserve')
  assert.deepEqual((await Promise.all(results)).flat().sort(), ['active', 'insufficient_stock'])
  assert.equal(remaining(db), 0)
})

async function start(t) {
  const server = api(fixture(t))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return (path, options) => fetch('http://127.0.0.1:' + server.address().port + path, options)
}
const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': 'demo' }

test('HTTP create, replay, conflict, release and list', async t => {
  const request = await start(t)
  const options = { method: 'POST', body: JSON.stringify(belt), headers }
  const first = await request('/holds', options)
  assert.equal(first.status, 201)
  const body = await first.json()
  assert.equal((await request('/holds', options)).status, 200)
  const conflict = await request('/holds', { ...options, headers: { ...headers, 'Idempotency-Key': 'next' } })
  assert.equal(conflict.status, 409)
  const release = await request('/holds/' + body.id, { method: 'DELETE' })
  assert.equal((await release.json()).status, 'released')
  const stock = await (await request('/stock')).json()
  assert.equal(stock.find(p => p.sku === belt.sku).available, 1)
})

test('HTTP rejects malformed, oversized and non-JSON bodies', async t => {
  const request = await start(t)
  const post = (body, h = headers) => request('/holds', { method: 'POST', headers: h, body })
  assert.equal((await post('{')).status, 400)
  assert.equal((await post('a'.repeat(1025))).status, 413)
  assert.equal((await post('abc', {})).status, 415)
})
