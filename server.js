import { createServer } from 'node:http'
import { openInventory, RequestError } from './inventory.js'

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'expected_json')
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > 1024) throw new RequestError(413, 'body_too_large')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError(400, 'invalid_json')
  }
}

export function api(inventory) {
  return createServer({ requestTimeout: 10000 }, async (req, res) => {
    const reply = (status, data) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(JSON.stringify(data))
    }
    try {
      if (req.method === 'GET' && req.url === '/stock') {
        return reply(200, inventory.list())
      }
      if (req.method === 'POST' && req.url === '/holds') {
        const result = inventory.reserve(req.headers['idempotency-key'], await readJson(req))
        return reply(result.created ? 201 : 200, result.hold)
      }
      const match = /^\/holds\/([a-f0-9-]{36})$/.exec(req.url)
      if (req.method === 'DELETE' && match) return reply(200, inventory.release(match[1]))
      reply(404, { error: 'not_found' })
    } catch (error) {
      if (error instanceof RequestError) return reply(error.status, { error: error.message })
      if (error.errcode === 5) return reply(503, { error: 'busy_retry_later' })
      reply(500, { error: 'internal_error' })
    }
  })
}

if (import.meta.main) {
  const inventory = openInventory()
  const server = api(inventory)
  server.listen(3000, '127.0.0.1', () => console.log('Local demo at http://127.0.0.1:3000/stock'))
  server.on('close', () => inventory.close())
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
}
