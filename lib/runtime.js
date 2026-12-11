import { randomUUID } from 'node:crypto'
import { RuntimeClient } from './respire-runtime-client.mjs'
import { containsSecret, validId } from './memory.js'

export const createRuntime = (signal, expectedScope) => new RuntimeClient({ signal, expectedScope })

export async function readMemory(runtime, prefix) {
  if (!validId(prefix)) throw new Error('A literal memory ID is required')
  const { id } = await runtime.resolve(prefix)
  if (!validId(id) || !id.toLowerCase().startsWith(prefix.toLowerCase())) throw new Error('Invalid resolved memory ID')
  const memory = await runtime.request('GET', `/v1/memories/${encodeURIComponent(id)}`)
  if (memory?.id !== id || typeof memory.content !== 'string') throw new Error('Invalid Runtime memory response')
  return memory
}

export async function mutateMemory(runtime, method, path, payload, target, onWriteStart) {
  if (containsSecret(payload)) throw new Error('Remove credentials before saving memory')
  const health = await runtime.health()
  if (health.status !== 'ready' || health.store_ready !== true || health.workspace_mode !== 'normal') {
    throw new Error('Runtime is not ready for writes or the workspace is readonly/off')
  }
  const parent = payload.parent_id ?? target?.parent_id
  if (payload.importance === 'important' || (Object.hasOwn(payload, 'parent_id') && target?.importance === 'important') || path === '/v1/memories/merge') {
    if (!parent) throw new Error('Important records and merges require a verified parent')
  }
  if (parent) {
    const shown = await readMemory(runtime, parent)
    if (shown.id !== parent || shown.id === target?.id) throw new Error('Use a full parent ID distinct from the target')
  }
  const operation_id = payload.operation_id ?? randomUUID()
  try {
    const result = await runtime.request(method, path, { ...payload, operation_id }, onWriteStart)
    if (method === 'DELETE') return { deleted: target.id, operation_id }
    if (!validId(result?.id)) throw new Error('Invalid Runtime write response')
    const readback = await readMemory(runtime, result.id)
    for (const key of ['content', 'title', 'parent_id', 'importance']) {
      if (Object.hasOwn(payload, key) && readback[key] !== payload[key]) throw new Error('Memory readback did not match the write')
    }
    return { ...readback, operation_id }
  } catch (error) {
    throw new Error(`Memory write unconfirmed (${operation_id}); check respire_memory_receipt and the store before retrying. ${error.message}`, { cause: error })
  }
}
