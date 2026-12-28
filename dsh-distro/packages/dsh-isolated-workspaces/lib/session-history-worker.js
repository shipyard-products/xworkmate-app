import { parentPort, workerData } from 'node:worker_threads'
import { runHistory } from './session-history.js'

if (parentPort) {
  try { parentPort.postMessage(runHistory(workerData)) }
  catch (e) { parentPort.postMessage({error:e.historyCode || 'HISTORY_FAILED'}) }
}
