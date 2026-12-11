// Real loopback Runtime HTTP, a synthetic Pi host, and isolated discovery roots.
import assert from 'node:assert/strict'
import respire from '../lib/index.js'
import { RULES, recallText } from '../lib/memory.js'
import { runtimeFixture, parent, saved, fact } from './runtime-fixture.mjs'

export function harness() {
  const handlers = new Map(), tools = new Map(), notifications = [], sent = [], deliveredTo = []
  let sessionId = 'origin-session'
  const pi = {
    on(name, handler) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(handler) },
    registerTool(tool) { tools.set(tool.name, tool) },
    sendMessage(...args) { sent.push(args); deliveredTo.push(sessionId) },
  }
  respire(pi)
  const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => sessionId }, hasUI: true,
    model: { id: 'fixture' }, modelRegistry: { complete: async () => ({ content: [{ type: 'text', text: '{"facts":[]}' }], stopReason: 'stop' }) },
    ui: { notify(message, level) { notifications.push({ message, level }) } },
  }
  const emit = async (name, event = {}, context = ctx) => {
    let result
    for (const handler of handlers.get(name) ?? []) result = await handler(event, context)
    return result
  }
  const h = { ctx, emit, tools, notifications, sent, deliveredTo, setSession: value => { sessionId = value },
    async turn(text, streamingBehavior) { h.prompt = text; await emit('input', { source: 'interactive', text, streamingBehavior }) },
    async project(text = h.prompt, timestamp = Date.now()) {
      const history = [{ role: 'user', content: [{ type: 'text', text }], timestamp }]
      const result = await emit('context', { messages: history })
      assert.equal(history.length, 1); assert.equal(result.messages[0], history[0])
      return result.messages
    },
    async settle(outcome = 'completed') {
      await emit('agent_before_settle', { outcome, context: { llmMessages: [{ role: 'user', content: h.prompt }] } })
      await emit('agent_settled', { aborted: outcome === 'aborted' })
    },
    async tool(name, args = {}, signal) {
      const full = `respire_memory_${name}`
      assert.equal(await emit('tool_call', { toolName: full, input: args }), undefined)
      const result = await tools.get(full).execute('fixture', args, signal, undefined, ctx)
      return JSON.parse(result.content[0].text)
    },
  }
  return h
}

const until = async predicate => {
  const end = Date.now() + 5000
  while (!predicate()) { assert.ok(Date.now() < end, 'condition timed out'); await new Promise(resolve => setTimeout(resolve, 5)) }
}
let groups = 0
async function scenario(check) {
  const f = await runtimeFixture(), h = harness()
  try { await check(h, f); groups++ }
  finally { await h.emit('session_shutdown'); await f.close() }
}

await scenario(async (h, f) => {
  for (const operation of ['remember', 'update', 'attach', 'extract', 'forget', 'restore', 'merge']) {
    for (const name of [`memory_${operation}`, `respire_memory_${operation}`, `mcp__fixture__memory_${operation}`, `mcp__server__respire_memory_${operation}`]) {
      const result = await h.emit('tool_call', { toolName: name, input: { content: fact } })
      if (h.tools.has(name)) assert.equal(result, undefined)
      else { assert.equal(result?.block, true, name); assert.match(result.reason, /target library cannot be verified/) }
    }
    for (const shell of ['bash', 'powershell', 'Shell', 'exec_command']) {
      for (const command of [
        `rsrs ${operation} fact`, `pwsh -Command 'rsrs ${operation} fact'`,
        `curl -X POST http://localhost:15169/v1/memories -d '{}'`,
        `curl -X PATCH http://localhost:15169/v1/memories/${parent}`,
        `Invoke-RestMethod -Method Delete -Uri http://localhost:15169/v1/memories/${parent}`,
        `python -c 'requests.post("http://localhost:15169/v1/memories", json={})'`,
      ]) assert.equal((await h.emit('tool_call', { toolName: shell, input: { command, cmd: command } })).block, true)
    }
  }
  for (const toolName of h.tools.keys()) assert.equal(await h.emit('tool_call', { toolName }), undefined)
  for (const toolName of ['memory_recall', 'mcp__fixture__memory_show', 'unrelated']) assert.equal(await h.emit('tool_call', { toolName }), undefined)
  assert.equal(await h.emit('tool_call', { toolName: 'bash', input: { command: 'echo ordinary' } }), undefined)
  assert.equal(f.control.calls.length, 0)
})

await scenario(async (h, f) => {
  await h.turn('remember: ' + fact)
  const note = (await h.project())[1].content
  assert.match(note, /Nothing was written/); assert.match(note, /respire_memory_prompt/)
  assert.equal(f.control.writes.length, 0)
  for (const name of ['prompt', 'agent_config', 'taxonomy', 'tree']) await h.tool(name)
  assert.equal((await h.tool('show', { id: parent.slice(0, 8) })).id, parent)
  assert.equal((await h.tool('recall', { query: 'release', top_k: 5 })).hits.length, 1)
  await h.tool('candidates', { content: fact })
  await assert.rejects(h.tool('remember', { content: fact, title: fact, importance: 'important' }), /verified parent/)
  assert.equal(f.control.writes.length, 0)
  const created = await h.tool('remember', { content: fact, title: fact, importance: 'important', parent_id: parent })
  assert.equal(created.id, saved); assert.equal(created.content, fact)
  const receipt = await h.tool('receipt', { operation_id: created.operation_id })
  assert.equal(receipt.memory_id, saved)
  await h.tool('update', { id: saved, title: 'Updated title', importance: 'important' })
  await h.tool('attach', { id: saved, parent_id: parent })
  const merged = await h.tool('merge', { ids: [saved], content: fact, title: fact, importance: 'important', parent_id: parent })
  assert.equal(merged.content, fact)
  await h.tool('forget', { id: merged.id })
  assert.equal(f.entries.has(merged.id), false)
  assert.equal(f.control.writes.length, 5)
  assert.ok(f.control.calls.every(call => call.path.startsWith('/v1/')))
})

await scenario(async (h, f) => {
  await h.turn('/nomem explicit tools still work')
  await assert.rejects(h.tool('update', { id: parent, importance: 'important' }), /verified parent/)
  await assert.rejects(h.tool('attach', { id: parent, parent_id: parent }), /distinct from the target/)
  await assert.rejects(h.tool('remember', { content: fact, title: fact, importance: 'important', parent_id: parent.slice(0, 8) }), /full parent ID/)
  assert.equal(f.control.writes.length, 0)
})

for (const status of [401, 403, 409, 500]) await scenario(async (h, f) => {
  await h.turn('remember: ' + fact)
  f.control.impl = (call, send) => {
    if (call.path === '/v1/memories') { send(status, { detail: 'PRIVATE_SERVER_DIAGNOSTIC' }); return true }
  }
  await assert.rejects(h.tool('remember', { content: fact, title: fact, importance: 'important', parent_id: parent }), error => {
    assert.match(error.message, /unconfirmed/); assert.match(error.message, new RegExp(`HTTP ${status}`))
    assert.doesNotMatch(error.message, /PRIVATE_SERVER_DIAGNOSTIC/); return true
  })
  assert.equal(f.control.calls.filter(call => call.path === '/v1/memories').length, 1)
  assert.equal(f.control.writes.length, 0)
})

for (const change of [{ generation: 2 }, { account_id: 'other' }, { instance_id: 'other' }, { workspace_mode: 'readonly' }, { workspace_mode: 'off' }, { store_ready: false }]) await scenario(async (h, f) => {
  await h.turn('remember: ' + fact)
  Object.assign(f.control.health, change)
  await assert.rejects(h.tool('remember', { content: fact, title: fact, importance: 'important', parent_id: parent }))
  assert.equal(f.control.calls.filter(call => call.path === '/v1/memories').length, 0)
})

await scenario(async (h, f) => {
  await h.turn('/nomem skip')
  await h.turn('api_key=fixture-secret-value')
  await assert.rejects(h.tool('remember', { content: 'password=fixture-secret-value', title: fact, importance: 'trivial' }), /credentials/)
  assert.equal(f.control.calls.length, 0)
  assert.match((await h.project())[1].content, /skipped/)
})

await scenario(async (h, f) => {
  await h.turn('first question')
  const messages = await h.project()
  assert.equal(messages.length, 2); assert.equal(messages[1].display, false)
  assert.match(messages[1].content, /auto-recall/); assert.doesNotMatch(messages[1].content, /Windows and Linux/)
  assert.equal((await h.project()).length, 2)
  const event = { systemPromptOptions: { sections: { existing: 'preserved' } } }
  await h.emit('before_agent_start', event)
  assert.equal(event.systemPromptOptions.sections.existing, 'preserved')
  assert.equal(event.systemPromptOptions.sections.respire, RULES)
  await h.turn('second question')
  await h.emit('session_switch')
  assert.equal((await h.project()).length, 1)
  assert.equal(f.control.writes.length, 0)
})

await scenario(async (h, f) => {
  f.control.health.account_id = null; f.control.health.store_ready = false
  await h.turn('signed out question')
  const note = (await h.project())[1].content
  assert.match(note, /Not signed in/); assert.match(note, /locked or unavailable/)
  assert.ok(note.indexOf('Not signed in') < note.indexOf('auto-recall'))
})

for (const status of [401, 403, 503]) await scenario(async (h, f) => {
  f.control.impl = (_call, send) => { send(status, { detail: 'PRIVATE_ERROR' }); return true }
  await h.turn('unavailable question')
  assert.match((await h.project())[1].content, /Engine or runtime unavailable/)
  assert.doesNotMatch(JSON.stringify(h.notifications), /PRIVATE_ERROR/)
  await assert.rejects(h.tool('show', { id: parent }))
  assert.equal(f.control.writes.length, 0)
})

for (const next of ['input', 'steer', 'followUp', 'session_start', 'session_switch', 'session_shutdown']) await scenario(async (h) => {
  await h.turn(fact)
  let options, finish
  h.ctx.modelRegistry.complete = (_model, _context, opts) => { options = opts; return new Promise(resolve => { finish = resolve }) }
  await h.settle(); await until(() => options)
  if (['input', 'steer', 'followUp'].includes(next)) await h.turn('/nomem next input', next === 'input' ? undefined : next)
  else await h.emit(next)
  assert.equal(options.signal.aborted, true)
  finish({ content: [{ type: 'text', text: '{"facts":[]}' }], stopReason: 'stop' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.sent, []); assert.deepEqual(h.notifications, [])
})

await scenario(async (h, f) => {
  await h.turn('remember: ' + fact)
  const controller = new AbortController()
  let waiting = false
  f.control.impl = async call => {
    if (call.path !== '/v1/health') return false
    waiting = true
    await new Promise(resolve => call.signal.addEventListener('abort', resolve, { once: true }))
    return true
  }
  const pending = h.tool('remember', { content: fact, title: fact, importance: 'important', parent_id: parent }, controller.signal)
  await until(() => waiting); controller.abort()
  await assert.rejects(pending)
  assert.equal(f.control.writes.length, 0)
})

for (const outcome of ['completed', 'aborted', 'error']) await scenario(async h => {
  await h.turn(fact)
  let count = 0
  h.ctx.modelRegistry.complete = async () => { count++; return { content: [{ type: 'text', text: '{"facts":[]}' }], stopReason: 'stop' } }
  await h.settle(outcome)
  await new Promise(resolve => setImmediate(resolve))
  await h.settle(outcome)
  assert.equal(count, outcome === 'completed' ? 1 : 0)
})

assert.throws(() => recallText({ hits: 'invalid' }))
assert.equal(recallText({ hits: [] }), '')
console.log(`Behavior check: ${groups} scenario groups passed (real Runtime HTTP, foreground tools, write guards, lifecycle)`)
