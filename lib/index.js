import { containsSecret, MCP_WRITE_DENIAL, memoryToolWrite, memoryWrite, recallMeta, RULES, SKIP_PREFIX, STORE_PREFIX, STORE_GUIDE } from './memory.js'
import { createRuntime } from './runtime.js'
import { registerMemoryTools } from './tools.js'
import { snapshot, wrapUp } from './wrap-up.js'

/** @param {import('@earendil-works/pi-coding-agent').ExtensionAPI} pi */
export default function respire(pi) {
  let starting
  let request
  let settling
  let generation = 0
  let activeSession = 0
  const warnings = new Map()
  const sessionKey = ctx => ctx?.sessionManager?.getSessionId?.() ?? generation
  const showWarning = (ctx, content) => {
    try {
      if (ctx.hasUI) ctx.ui.notify(`Respire: ${content}`, 'warning')
      else pi.sendMessage({ customType: 'respire-status', content, display: true }, { triggerTurn: false })
      return true
    } catch { return false } // Disposed host: retain the warning for that session.
  }
  const flushWarnings = ctx => {
    const pending = warnings.get(activeSession)
    if (pending && ctx && showWarning(ctx, pending)) warnings.delete(activeSession)
  }
  let pending = []
  const contexts = new Map()
  const textOf = message => typeof message.content === 'string' ? message.content
    : message.content.filter(part => part.type === 'text').map(part => part.text).join('')
  let lifetime = new AbortController()
  const reset = (_event, ctx) => {
    generation++
    activeSession = sessionKey(ctx)
    flushWarnings(ctx)
    request?.controller.abort('session ended')
    request = undefined
    settling = undefined
    lifetime.abort()
    lifetime = new AbortController()
    starting = undefined
    pending = []
    contexts.clear()
    recallHistory.lastRequestId = null
    recallHistory.byShort.clear()
    recallHistory.byFull.clear()
    checked = false
    ready = false
  }
  pi.on('session_start', reset)
  pi.on('session_switch', reset)
  pi.on('session_before_switch', async () => {
    // Cancel while the original session is still active so an unknown write's
    // fixed warning can be attached there, never to the destination session.
    request?.controller.abort('session changing')
    await request?.task
  })
  pi.on('session_shutdown', async () => {
    request?.controller.abort('session ended'); lifetime.abort()
    await request?.task
  })

  // Engine state probe (once per session, on the first actionable user input) + per-request wrap-up bookkeeping.
  let checked = false
  let ready = false

  pi.on('before_agent_start', (event, ctx) => {
    event.systemPromptOptions.sections.respire = RULES
    if (starting) {
      if (typeof event.prompt === 'string') starting.prompt = event.prompt
      if (ctx?.sessionManager?.getLeafId) starting.startLeafId = ctx.sessionManager.getLeafId()
    }
    starting = undefined
  })

  const runSignal = ctx => ctx?.signal
    ? AbortSignal.any([ctx.signal, lifetime.signal]) : lifetime.signal

  const recallHistory = { lastRequestId: null, byShort: new Map(), byFull: new Map() }
  const recallState = {
    record(doc) {
      const meta = recallMeta(doc)
      recallHistory.lastRequestId = meta.requestId
      for (const [shortId, fullId] of Object.entries(meta.ids)) {
        recallHistory.byShort.set(shortId, { fullId, requestId: meta.requestId })
        recallHistory.byFull.set(fullId, meta.requestId)
        if (recallHistory.byShort.size > 200) recallHistory.byShort.delete(recallHistory.byShort.keys().next().value)
        if (recallHistory.byFull.size > 200) recallHistory.byFull.delete(recallHistory.byFull.keys().next().value)
      }
      return meta
    },
    resolve(args) {
      const next = { ...args }
      const matched = new Set()
      let matchedNull = false
      if (Array.isArray(next.ids)) {
        next.ids = next.ids.map(id => {
          if (typeof id !== 'string') return id
          const entry = recallHistory.byShort.get(id)
          if (entry) {
            if (entry.requestId) matched.add(entry.requestId)
            else matchedNull = true
            return entry.fullId
          }
          if (recallHistory.byFull.has(id)) {
            const req = recallHistory.byFull.get(id)
            if (req) matched.add(req)
            else matchedNull = true
          }
          return id
        })
      }
      if (next.request_id === undefined || next.request_id === 'last' || next.request_id === 'current') {
        if (matched.size > 1) throw new Error('Supply explicit request_id when marking memories from multiple recalls')
        if (matchedNull && matched.size === 0) throw new Error('Cannot submit query_log_mark when originating recall request_id is null')
        const resolved = matched.size === 1 ? [...matched][0] : recallHistory.lastRequestId
        if (!resolved) throw new Error('Missing valid recall request_id for query_log_mark')
        next.request_id = resolved
      }
      return next
    },
  }

  const directTools = registerMemoryTools(pi, async (signal, ctx) => {
    if (!request) throw new Error('A current user request is required for memory tools')
    signal?.throwIfAborted()
    const state = request
    const runtime = createRuntime(AbortSignal.any([runSignal(ctx), state.controller.signal, ...(signal ? [signal] : [])]), state.runtime)
    await runtime.connect()
    if (!state.runtime.healthInfo) state.runtime = runtime
    return runtime
  }, recallState)
  pi.on('tool_call', event => {
    if (directTools.has(event.toolName)) return
    if (memoryToolWrite(event.toolName)) return { block: true, reason: MCP_WRITE_DENIAL }
    if (!/^(?:bash|powershell|shell|exec_command)$/i.test(event.toolName)) return
    if (memoryWrite(event.input?.command ?? event.input?.cmd)) return { block: true, reason: MCP_WRITE_DENIAL }
  })

  // Returns the status note ('' when healthy), or null when cancelled.
  async function probe(runtime, signal) {
    try {
      const health = await runtime.health()
      signal.throwIfAborted()
      checked = true
      const storeReady = health.store_ready ?? (health.status === 'ready')
      const workspaceMode = health.workspace_mode ?? 'normal'
      ready = health.status === 'ready' && storeReady === true && workspaceMode === 'normal'
      const notes = []
      if (!health.account_id) notes.push('【respire · status】Not signed in. Configure the account in the Respire host; never collect passwords.')
      if (storeReady !== true) notes.push('【respire · status】The store is locked or unavailable. Unlock it in the Respire host.')
      if (workspaceMode !== 'normal') notes.push('【respire · status】The workspace is readonly/off; never force writes.')
      if (typeof health.local_total === 'number' && health.local_total < 10) notes.push('【respire · status】The store has few records; empty recall may be normal.')
      return notes.join('\n')
    } catch {
      if (signal.aborted) return null
      checked = true
      ready = false
      return '【respire · status】Engine or runtime unavailable. Check the Respire host and Runtime /v1/health. The current task continues.'
    }
  }

  pi.on('input', async (event, ctx) => {
    if (!event.streamingBehavior) starting = undefined
    if (event.source === 'extension') return
    const prompt = event.text.trim()
    if (!prompt) return
    activeSession = sessionKey(ctx)
    flushWarnings(ctx)
    request?.controller.abort('new input')
    const state = { prompt: event.text, receivedAt: Date.now(), controller: new AbortController(), attempted: false,
      sessionKey: activeSession, automatic: !SKIP_PREFIX.test(prompt) && !STORE_PREFIX.test(prompt) && !containsSecret(prompt), stored: false }
    request = state
    pending.push(state)
    if (!event.streamingBehavior) starting = state
    const signal = AbortSignal.any([runSignal(ctx), state.controller.signal])
    state.runtime = createRuntime(signal)
    if (SKIP_PREFIX.test(prompt)) return
    let status
    let text
    if (containsSecret(prompt)) {
      // Credential-bearing inputs never touch the engine, the status probe included.
      text = '【respire · skipped】The input looks like it contains a credential and was not sent to the memory engine. Provide only the fact with the secret removed, or a safe location pointer.'
    } else {
      // Probe on the first actionable input so the status note rides this same request-only context.
      if (!checked) status = await probe(state.runtime, signal)
      if (!signal.aborted) {
        const prefix = STORE_PREFIX.exec(prompt)
        const content = prefix ? prompt.slice(prefix[0].length).trim() : prompt
        if (!content) {
          text = '【respire · not stored】The content is empty; provide the fact to save.'
        } else if (prefix) {
          text = `【respire · store pending】${STORE_GUIDE}`
        } else {
          try {
            const doc = await state.runtime.recall({
              query: content.replace(/^\$\s*skill\s*:\s*\S+\s*/i, '').trim() || content, top_k: 5,
            })
            text = recallState.record(doc).text
          } catch (error) {
            if (signal.aborted) return
            text = '【respire · recall unavailable】Check the Respire host and Runtime /v1/health; continue with the current materials.'
            // Never forward engine diagnostics, which may contain user input or secrets.
            if (ctx.hasUI) ctx.ui.notify(`Respire: ${error.message}`, 'warning')
          }
        }
      }
    }
    if (signal.aborted) return
    // Status note first, then the recall/store text; either may be empty.
    const note = [status, text].filter(Boolean).join('\n')
    if (note) state.content = note
  })

  pi.on('context', event => {
    const messages = []
    for (const message of event.messages) {
      messages.push(message)
      if (message.role !== 'user') continue
      const prompt = textOf(message)
      const key = JSON.stringify([message.timestamp, prompt])
      let state = contexts.get(key)
      if (!state) {
        const index = pending.findLastIndex(item => message.timestamp >= item.receivedAt
          && (prompt === item.prompt || prompt.startsWith(`${item.prompt}\n\n`)))
        if (index !== -1) {
          state = pending.splice(index, 1)[0]
          contexts.set(key, state)
        }
      }
      // Request-only context never enters user messages, the session file, or editor history.
      if (state?.content) messages.push({
        role: 'custom', customType: 'respire-context', content: state.content,
        display: false, timestamp: message.timestamp,
      })
    }
    return { messages }
  })

  // Snapshot only: never request a main-agent continuation or inject a prompt.
  pi.on('agent_before_settle', (event, ctx) => {
    const state = request
    if (!state || state.attempted) return
    settling = state
    if (event.outcome !== 'completed') { state.attempted = true; state.controller.abort('main run did not complete'); return }
    if (!state.automatic || state.stored || !ready) { state.attempted = true; return }
    try {
      state.transcript = snapshot(event, state)
      state.unavailable = false
      state.unavailableReason = undefined
      state.model = ctx.model
      state.registry = ctx.modelRegistry
    } catch (error) {
      state.unavailable = true
      state.unavailableReason = error?.message || 'context unavailable'
    }
  })

  pi.on('agent_settled', (event, ctx) => {
    const state = settling
    if (!state || state !== request || state.attempted) return
    state.attempted = true // Before any await. Continuation/error/timeout never re-arms.
    if (event.aborted || !state.automatic || state.stored || !ready) return
    const report = content => {
      const warning = request === state ? content : `Previous request: ${content}`
      if (activeSession !== state.sessionKey || !showWarning(ctx, warning)) {
        // Never append an old warning to a different session's history. Re-deliver
        // the fixed status only when the originating session is active again.
        warnings.set(state.sessionKey, warning)
      }
    }
    if (state.unavailable || !state.transcript) {
      const msg = state.unavailableReason === 'context too large'
        ? 'Background memory skipped: turn exceeds 24,000 chars; no automatic retry.'
        : state.unavailableReason === 'sensitive context'
          ? 'Background memory skipped: sensitive content detected; no automatic retry.'
          : 'Background memory context unavailable; no automatic retry.'
      report(msg); return
    }
    // Pi awaits handlers, so deliberately return undefined, not this promise.
    state.task = wrapUp({ model: state.model, registry: state.registry, transcript: state.transcript,
      controller: state.controller, report,
      runtime: state.runtime,
    }).catch(() => report('Background memory wrap-up failed; no automatic retry.'))
  })
}
