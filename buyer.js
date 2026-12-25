// Test helper. Each worker has a separate connection to the same temporary database.
import { parentPort, workerData } from 'node:worker_threads'
import { openInventory } from './inventory.js'

const { path, key, belt } = workerData
const db = openInventory(path)
parentPort.once('message', () => {
  try {
    parentPort.postMessage(db.reserve(key, belt).hold.status)
  } catch (error) {
    parentPort.postMessage(error.message)
  } finally {
    db.close()
  }
})
parentPort.postMessage('ready')
