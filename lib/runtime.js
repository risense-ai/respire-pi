import { randomUUID } from 'node:crypto'
import { RuntimeClient, RuntimeError } from './respire-runtime-client.mjs'
import { containsSecret, validId } from './memory.js'

export const createRuntime = (signal, previous) => {
  const runtime = new RuntimeClient({ signal, expectedScope: previous?.healthInfo ?? undefined })
  // Keep the request's pinned endpoint and health snapshot with a per-tool signal.
  if (previous?.url) {
    runtime.url = previous.url
    runtime.token = previous.token
    runtime.healthInfo = previous.healthInfo
  }
  return runtime
}

export async function readMemory(runtime, prefix, reviewSession) {
  if (!validId(prefix)) throw new Error('A literal memory ID is required')
  const { id } = await runtime.resolve(prefix)
  if (!validId(id) || !id.toLowerCase().startsWith(prefix.toLowerCase())) throw new Error('Invalid resolved memory ID')
  const suffix = typeof reviewSession === 'string' && reviewSession.trim() ? `?review_session=${encodeURIComponent(reviewSession.trim())}` : ''
  const memory = await runtime.request('GET', `/v1/memories/${encodeURIComponent(id)}${suffix}`)
  if (memory?.id !== id || typeof memory.content !== 'string') throw new Error('Invalid Runtime memory response')
  if (typeof memory?.evidence?.record_revision === 'string' && memory.expected_revision === undefined) return { ...memory, expected_revision: memory.evidence.record_revision }
  return memory
}

export async function mutateMemory(runtime, method, path, payload, target, onWriteStart) {
  if (containsSecret(payload)) throw new Error('Remove credentials before saving memory')
  if (method !== 'DELETE' && (Object.hasOwn(payload, 'parent_id') || payload.importance === 'important' || path === '/v1/memories/merge')) {
    const parent = payload.parent_id ?? target?.parent_id
    if (!parent) throw new Error('Important records and merges require a verified parent')
    const shown = await readMemory(runtime, parent)
    if (shown.id !== parent || shown.id === target?.id) throw new Error('Use a full parent ID distinct from the target')
  }
  const operation_id = method === 'DELETE' ? undefined : (payload.operation_id ?? randomUUID())
  const body = method === 'DELETE' ? undefined : { ...payload, operation_id }
  if (method === 'POST' && path === '/v1/memories') {
    if (body.exact_revision !== undefined && body.review_token === undefined) body.review_token = body.exact_revision
    delete body.exact_revision
  }
  let writeStarted = false
  let result
  try {
    result = await runtime.request(method, path, body, () => {
      onWriteStart?.()
      writeStarted = true
    })
  } catch (error) {
    if (!writeStarted) throw error
    if (error instanceof RuntimeError && (error.code === 'candidate_review_required' || error.status === 422)) {
      throw Object.assign(new RuntimeError('candidate_review_required', 'Runtime 422 candidate_review_required: review candidates with respire_memory_candidates/show and retry with review_token or use update/merge.', 422, error.problem), { cause: error })
    }
    if (error instanceof RuntimeError && (error.code === 'index_pending' || error.status === 503)) {
      throw Object.assign(new RuntimeError('index_pending', 'Runtime 503 index_pending: index is still building; do not treat unindexed results as empty or retry blind.', 503, error.problem), { cause: error })
    }
    if (method === 'DELETE') {
      throw new Error(`Memory delete unconfirmed (${target.id}); check respire_memory_show before retrying. ${error.message}`, { cause: error })
    }
    throw new Error(`Memory write unconfirmed (${operation_id}); check respire_memory_receipt and the store before retrying. ${error.message}`, { cause: error })
  }
  if (method === 'DELETE') return { deleted: target.id }
  try {
    if (!validId(result?.id)) throw new Error('Invalid Runtime write response')
    const readback = await readMemory(runtime, result.id)
    for (const key of ['content', 'title', 'parent_id', 'importance']) {
      if (key === 'content' && Object.hasOwn(payload, 'content') && payload.importance === 'trivial' && !Object.hasOwn(payload, 'title')) {
        if (readback.importance !== 'trivial' || !readback.content.includes(payload.content.trim())) throw new Error('Memory readback did not match the write')
        continue
      }
      if (Object.hasOwn(payload, key) && readback[key] !== payload[key]) throw new Error('Memory readback did not match the write')
    }
    return { ...readback, operation_id }
  } catch (error) {
    throw new Error(`Memory write unconfirmed (${operation_id}); check respire_memory_receipt and the store before retrying. ${error.message}`, { cause: error })
  }
}
