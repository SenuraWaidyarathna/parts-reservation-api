# Parts Reservation API

Two customers try to reserve the last timing belt. **Only one should succeed**, even when both requests arrive together. This small Node.js and SQLite project makes that behaviour reproducible with two worker threads and a temporary database.

An AI-assisted learning project inspired by [AutoParts Hub](https://github.com/SenuraWaidyarathna/Autoparts-hub). It uses three sample SKUs and runs independently of the public storefront. No real inventory, orders or customer information.

## Run locally

Use **Node.js 24.2 or later**. There are no third-party packages to install. Some versions print a warning about the built-in SQLite module.

```sh
npm test
npm start
```

The demo listens on `127.0.0.1:3000`. Restarting resets the in-memory database. To try a hold, open a second terminal and run this example in Bash.

```sh
curl -i http://127.0.0.1:3000/stock
curl -i http://127.0.0.1:3000/holds \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: buyer-one' \
  -d '{"sku":"AP-1015","quantity":1}'
```

| Try next | Expected result |
| --- | --- |
| Send that same request again | 200 and the original hold ID |
| Change the key to `buyer-two` | 409 because the only unit is reserved |
| Send `DELETE /holds/{id}` using the first hold ID | 200 and a released hold |
| Retry the second buyer's request | 201 and a new hold |

## Design choices

**One writer at a time.** [The inventory service](inventory.js) starts a SQLite immediate transaction before checking availability. A second writer waits or receives a busy response. This keeps the check and insert together. The trade-off is that unrelated SKUs also share that writer lock.

**Availability is derived.** The [schema](schema.sql) keeps physical stock separate from holds. Only unreleased holds with an expiry strictly later than the current time count against availability. The tests advance an injected clock to the exact 15-minute boundary.

**Retries keep their identity.** A successful request owns a unique key. Repeating it returns the same hold with its current status, including after release or expiry. A different payload under the same key produces a conflict. Failed attempts do not consume a key.

## Verification and limits

[The test suite](reservations.test.js) covers the HTTP contract, invalid input, retries, expiry and a two-connection race. [The HTTP layer](server.js) accepts JSON hold bodies up to 1 KiB. Quantities must be integers from 1 to 99.

This is a local exercise. Anyone with access can release a hold by ID. Before exposing such a service publicly, add authentication, ownership checks, per-user request keys, rate limits and a retention policy for old holds. The availability query scans a deliberately small sample catalogue.
