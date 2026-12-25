// Real loopback Runtime HTTP, a synthetic Pi host, and isolated discovery roots.
import assert from 'node:assert/strict'
import respire from '../lib/index.js'
import { RULES, recallText } from '../lib/memory.js'
import { runtimeFixture, parent, saved, fact } from './runtime-fixture.mjs'
import { RuntimeClient } from '../lib/respire-runtime-client.mjs'
import { mutateMemory } from '../lib/runtime.js'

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
        `curl -XPOST http://localhost:15169/v1/memories`,
        `curl --request=PUT http://localhost:15169/v1/memories/${parent}`,
        `curl -d '{}' http://localhost:15169/v1/memories`,
        `curl --data-binary @payload.json http://localhost:15169/v1/memories`,
        'curl -d@payload.json http://localhost:15169/v1/memories',
        'curl "http://localhost:15169/v1/memories?a=1&b=2" -d "{}"',
        'wget --post-data=payload http://localhost:15169/v1/memories',
        'wget --post-file=payload.json http://localhost:15169/v1/memories',
        'wget --method POST http://localhost:15169/v1/memories',
        'wget --method=PATCH http://localhost:15169/v1/memories/id',
        'curl -sF content=fact http://localhost:15169/v1/memories',
        'curl -sT payload.json http://localhost:15169/v1/memories/id',
        'curl -fsSd@payload.json http://localhost:15169/v1/memories',
        'curl -sXPOST http://localhost:15169/v1/memories',
        'curl -sX POST http://localhost:15169/v1/memories',
        ...['iwr', 'irm', 'Invoke-WebRequest', 'Invoke-RestMethod'].flatMap(name => [
          `${name} -CM Post http://localhost:15169/v1/memories`,
          `${name} -Body payload http://localhost:15169/v1/memories`,
          `${name} -InFile payload.json http://localhost:15169/v1/memories`,
        ]),
        'Invoke-WebRequest -Uri http://localhost:15169/v1/memories -Form @{content="fact"}',
        'Invoke-WebRequest -CustomMethod Post -Uri http://localhost:15169/v1/memories',
        'iwr -Form @{content="fact"} http://localhost:15169/v1/memories',
        'Invoke-RestMethod -Form @{content="fact"} http://localhost:15169/v1/memories',
        'curl -G -d content=fact -X POST http://localhost:15169/v1/memories',
        `node -e 'fetch("http://localhost:15169/v1/memories", {method: "POST"})'`,
        `Invoke-RestMethod -Method Delete -Uri http://localhost:15169/v1/memories/${parent}`,
        `python -c 'requests.post("http://localhost:15169/v1/memories", json={})'`,
        'base=http://localhost:15169/v1; resource=memories; curl -XPOST "$base/$resource"',
        'resource=memories; base=https://memory.example/v1; curl -XDELETE "$base/$resource/id"',
        '$base="https://memory.example/v1"; $resource="memories"; Invoke-RestMethod -Method Patch -Uri "$base/$resource/id"',
        'node -e \'const base="https://memory.example/v1"; const resource="memories"; fetch(base + "/" + resource, {method: "POST"})\'',
        'curl -F content=fact http://localhost:15169/v1/memories',
        'curl -Fcontent=fact https://memory.example/v1/memories',
        'curl --form=content=fact http://localhost:15169/v1/memories',
        'curl --form-string content=fact http://localhost:15169/v1/memories',
        'curl -T payload.json http://localhost:15169/v1/memories/id',
        'curl -Tpayload.json https://memory.example/v1/memories/id',
        'curl --upload-file=payload.json http://localhost:15169/v1/memories/id',
        'base=https://memory.example/v1; resource=memories; curl -F content=fact "$base/$resource"',
        'base=https://memory.example/v1; resource=memories; curl -T payload.json "$base/$resource/id"',
        'python -c \'requests.request("POST", "https://memory.example/v1/memories", json={})\'',
        'python -c \'requests.request("PATCH", "http://localhost:15169/v1/memories/id", json={})\'',
        'python -c \'base="https://memory.example/v1"; resource="memories"; requests.request("PUT", base + "/" + resource, json={})\'',
        'curl -X POST http://localhost:15169/v1/runtime/settings -d "{}"',
        'python -c \'requests.request("POST", "http://127.0.0.1:15169/v1/runtime/settings", json={})\'',
        'curl -T payload.json http://[::1]:15169/v1/runtime/settings',
        'curl -X POST "$RSRS_RPC_URL/v1/runtime/settings"',
        'rg --pre "curl -sF content=fact http://localhost:15169/v1/memories" fact docs',
        'git -c alias.write="!curl -sXPOST http://localhost:15169/v1/memories" write',
        ...[';', '&&', '||', '|', '\n'].map(separator => `rg fact docs ${separator} curl -sF content=fact http://localhost:15169/v1/memories`),
      ]) assert.equal((await h.emit('tool_call', { toolName: shell, input: { command, cmd: command } }))?.block, true, command)
    }
  }
  for (const toolName of h.tools.keys()) assert.equal(await h.emit('tool_call', { toolName }), undefined)
  for (const toolName of ['memory_recall', 'mcp__fixture__memory_show', 'unrelated']) assert.equal(await h.emit('tool_call', { toolName }), undefined)
  for (const toolName of ['bash', 'powershell', 'Shell', 'exec_command']) {
    for (const command of [
      'echo ordinary', 'grep -rn /v1/memories lib', 'git log --grep=/v1/memories',
      'curl -s http://localhost:15169/v1/memories/id',
      'curl -X GET http://localhost:15169/v1/memories/id',
      'Invoke-RestMethod -Method Get -Uri http://localhost:15169/v1/memories/id',
      'base=http://localhost:15169/v1; resource=memories; curl -s "$base/$resource/id"',
      'python -c \'requests.request("GET", "http://localhost:15169/v1/memories/id")\'',
      'curl -fsS http://localhost:15169/v1/memories/id',
      'curl -t session http://localhost:15169/v1/memories/id',
      'grep -F /v1/memories lib/memory.js',
      'grep -d skip /v1/memories lib',
      'rg -d 2 /v1/memories lib',
      'grep --data /v1/memories lib',
      'curl -X GET -d query=fact http://localhost:15169/v1/memories',
      'curl --request GET --data query=fact http://localhost:15169/v1/memories',
      'curl -sXGET -d query=fact http://localhost:15169/v1/memories',
      'curl --request=GET --data query=fact http://localhost:15169/v1/memories',
      ...['iwr', 'irm', 'Invoke-WebRequest', 'Invoke-RestMethod'].map(name => `${name} -d http://localhost:15169/v1/memories`),
      'irm --data-raw payload http://localhost:15169/v1/memories',
      'curl -G -d query=fact http://localhost:15169/v1/memories',
      'curl -d query=fact --get http://localhost:15169/v1/memories',
      'curl -G --data-urlencode query=fact http://localhost:15169/v1/memories',
      'curl -s http://localhost:15169/v1/memories | rg -d 2 fact',
      'curl -s http://localhost:15169/v1/memories | grep -F fact',
      'curl -s http://localhost:15169/v1/memories | grep -F fact | cat',
      'rg "method: POST|memories" docs/v1',
      'grep "method: POST|memories" docs/v1',
      'cat docs/v1/memories-method:POST',
      'git log --grep="method: POST|memories" -- docs/v1',
      'rg "rsrs remember fact" docs',
      'curl -H "x-header: data" http://localhost:15169/v1/memories',
      'curl -fsSGd query=fact http://localhost:15169/v1/memories',
      ...[';', '&&', '||', '|', '\n'].map(separator => `curl -s http://localhost:15169/v1/memories ${separator} grep -F fact`),
      'curl --data payload https://example.com/upload; rg /v1/memories docs',
      'curl -F content=fact https://example.com/upload',
      'curl -T payload.json https://example.com/upload',
      'python -c \'requests.request("POST", "https://example.com/api", json={})\'',
    ]) assert.equal(await h.emit('tool_call', { toolName, input: { command, cmd: command } }), undefined, command)
  }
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

for (const parent_id of [null, 'cdef1234-1111-2222-3333-444455556666', saved, parent.slice(0, 8)]) await scenario(async (h, f) => {
  await h.turn('remember: ' + fact)
  f.entries.set(saved, { id: saved, title: fact, content: fact, importance: 'important', parent_id })
  await assert.rejects(h.tool('update', { id: saved, importance: 'important' }), /verified parent|HTTP 404|distinct from the target|full parent ID/)
  f.control.calls.length = 0
  await h.tool('update', { id: saved, title: 'Content-only update' })
  assert.equal(f.entries.get(saved).parent_id, parent_id)
  assert.deepEqual(f.control.calls.filter(call => call.path === '/v1/memories/resolve').map(call => call.query.get('prefix')), [saved, saved], 'only the target is resolved before update and during readback')
  assert.equal(f.control.calls.filter(call => call.method === 'GET' && call.path === `/v1/memories/${parent_id}`).length, parent_id === saved ? 2 : 0)
  f.control.calls.length = 0
  await h.tool('forget', { id: saved })
  assert.equal(f.entries.has(saved), false)
  assert.equal(f.control.calls.filter(call => call.path === '/v1/memories/resolve').length, 1)
  assert.equal(f.control.calls.filter(call => call.method === 'GET' && call.path === `/v1/memories/${parent_id}`).length, parent_id === saved ? 1 : 0)
  assert.deepEqual(f.control.writes.map(call => call.method), ['PATCH', 'DELETE'])
})

for (const newTurn of [false, true]) await scenario(async (h, f) => {
  await h.turn('remember: ' + fact)
  let merged
  for (const write of [
    () => h.tool('remember', { content: fact, title: fact, importance: 'important', parent_id: parent }),
    () => h.tool('update', { id: saved, title: 'Updated title' }),
    () => h.tool('attach', { id: saved, parent_id: parent }),
    async () => { merged = await h.tool('merge', { ids: [saved], content: fact, title: fact, importance: 'important', parent_id: parent }) },
    () => h.tool('forget', { id: merged.id }),
  ]) {
    const connected = !newTurn || f.control.writes.length === 0
    if (!connected) await h.turn('remember: ' + fact)
    f.control.calls.length = 0
    await write()
    assert.equal(f.control.calls.filter(call => call.path === '/v1/health').length, connected ? 1 : 2, 'one pre-write health check plus discovery on a new unconnected turn')
    const writeIndex = f.control.calls.findIndex(call => ['POST', 'PATCH', 'DELETE'].includes(call.method))
    assert.equal(f.control.calls[writeIndex - 1].path, '/v1/health', 'health is validated immediately before submission')
  }
  assert.equal(f.control.writes.length, 5)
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

for (const scope of [{ account_id: null }, { account_id: null, generation: null }, { account_id: undefined, generation: undefined }]) await scenario(async (h, f) => {
  Object.assign(f.control.health, scope, { store_ready: false })
  await h.turn('signed out question')
  const note = (await h.project())[1].content
  assert.match(note, /Not signed in/); assert.match(note, /locked or unavailable/)
  assert.ok(note.indexOf('Not signed in') < note.indexOf('auto-recall'))
  assert.match((await h.tool('prompt')).prompt, /Read policy/)
  assert.equal((await h.tool('agent_config')).mode, 'normal')
  assert.deepEqual(await h.tool('taxonomy'), { categories: [] })
  assert.deepEqual(await h.tool('tree'), { nodes: [] })
  assert.equal((await h.tool('show', { id: parent })).id, parent)
  assert.equal((await h.tool('recall', { query: 'release' })).hits.length, 1)
  await h.tool('candidates', { content: fact })
  await assert.rejects(h.tool('remember', { content: fact, title: fact, importance: 'trivial' }), error => {
    assert.equal(error.code, 'scope_unavailable')
    assert.equal(error.message, 'Runtime writes require account_id, instance_id, and generation')
    assert.doesNotMatch(error.message, /Memory write unconfirmed/)
    return true
  })
  assert.equal(f.control.writes.length, 0)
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
  await assert.rejects(pending, error => {
    assert.equal(error.code, 'cancelled')
    assert.doesNotMatch(error.message, /Memory write unconfirmed/)
    return true
  })
  assert.equal(f.control.writes.length, 0)
})

await scenario(async (_h, f) => {
  const controller = new AbortController()
  const runtime = new RuntimeClient({ signal: controller.signal })
  await runtime.connect()
  const health = runtime.health.bind(runtime)
  runtime.health = async () => {
    const result = await health()
    controller.abort()
    return result
  }
  let writeStarted = false
  await assert.rejects(mutateMemory(runtime, 'POST', '/v1/memories', { content: fact, importance: 'trivial' }, undefined, () => { writeStarted = true }), error => {
    assert.equal(error.code, 'cancelled')
    assert.doesNotMatch(error.message, /Memory write unconfirmed/)
    return true
  })
  assert.equal(writeStarted, false)
  assert.equal(f.control.calls.filter(call => call.path === '/v1/memories').length, 0)
  assert.equal(f.control.writes.length, 0)
})

for (const preAborted of [false, true]) await scenario(async (_h, f) => {
  const controller = new AbortController()
  const runtime = new RuntimeClient({ signal: controller.signal })
  // A mistaken timeout classification would retry the same fixture via the port.
  process.env.RSRS_RPC_PORT = new URL(f.url).port
  let waiting = false
  f.control.impl = async call => {
    waiting = true
    await new Promise(resolve => call.signal.addEventListener('abort', resolve, { once: true }))
    return true
  }
  if (preAborted) controller.abort()
  const pending = runtime.connect()
  const rejected = assert.rejects(pending, error => error.code === 'cancelled')
  if (!preAborted) { await until(() => waiting); controller.abort() }
  await rejected
  assert.equal(f.control.calls.length, preAborted ? 0 : 1, 'external cancellation stops endpoint discovery')
  assert.equal(runtime.url, null)
})

await scenario(async (_h, f) => {
  process.env.RSRS_RPC_PORT = new URL(f.url).port
  f.control.impl = async call => {
    if (f.control.calls.length !== 1) return false
    await new Promise(resolve => call.signal.addEventListener('abort', resolve, { once: true }))
    return true
  }
  const runtime = new RuntimeClient({ timeouts: { health: 100 } })
  await runtime.connect()
  assert.equal(runtime.url, f.url)
  assert.equal(f.control.calls.length, 2, 'a discovery timeout still advances to the configured port')
})

await scenario(async (_h, f) => {
  const runtime = new RuntimeClient({ timeouts: { health: 100 } })
  await runtime.connect()
  f.control.impl = async call => {
    await new Promise(resolve => call.signal.addEventListener('abort', resolve, { once: true }))
    return true
  }
  await assert.rejects(runtime.health(), error => error.code === 'timeout')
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

await scenario(async (h, f) => {
  const hit1 = '55555555-5555-4555-8555-555555555555'
  const req1 = '66666666-6666-4666-8666-666666666666'
  const req2 = '77777777-7777-4777-8777-777777777777'
  const hit2 = '88888888-8888-4888-8888-888888888888'
  let recallCount = 0, bodyText = 'existing body'
  f.control.impl = (call, send) => {
    if (call.path === '/v1/memories/recall') {
      recallCount++
      send(200, recallCount === 1
        ? { request_id: req1, hits: [{ memory: { id: hit1, title: 'first' }, score: 0.9 }] }
        : { request_id: req2, hits: [{ memory: { id: hit2, title: 'second' }, score: 0.9 }] })
      return true
    }
    if (call.path.startsWith('/v1/memories/resolve')) { send(200, { id: hit1 }); return true }
    if (call.path === `/v1/memories/${hit1}` && call.method === 'GET') {
      send(200, { id: hit1, content: bodyText, title: 'first', importance: 'important', parent_id: parent }); return true
    }
    if (call.path === `/v1/memories/${hit1}/chain`) { send(200, { root: hit1, nodes: [] }); return true }
    if (call.path.startsWith('/v1/diary/search')) { send(200, { fragments: [] }); return true }
    if (call.path.startsWith('/v1/diary/fragment')) { send(200, { fragment: { id: 'f1' } }); return true }
    if (call.path.startsWith('/v1/diary')) { send(200, { date: '2026-12-18', entries: [] }); return true }
    if (call.path === '/v1/query-log/mark') { send(200, { ok: true }); return true }
    if (call.path === '/v1/memories' && call.method === 'POST' && !call.payload?.exact_revision) {
      send(422, { code: 'candidate_review_required', detail: 'review candidates' }); return true
    }
    if (call.path === `/v1/memories/${hit1}` && call.method === 'PATCH') {
      bodyText = call.payload.content
      send(200, { id: hit1, content: bodyText, title: 'first', importance: 'important', parent_id: parent }); return true
    }
  }
  await h.turn('first query')
  await h.turn('second query')
  await h.tool('chain', { id: hit1, depth: 3 })
  await h.tool('diary', { date: '2026-12-18' })
  await h.tool('diary_search', { query: 'pi' })
  await h.tool('diary_fragment', { source_id: 's1', fragment_id: 'f1' })
  await h.tool('query_log_mark', { request_id: 'last', ids: [hit1.slice(0, 8)], good: true })
  const markCall = f.control.calls.find(c => c.path === '/v1/query-log/mark')
  assert.equal(markCall.payload.request_id, req1)
  assert.deepEqual(markCall.payload.ids, [hit1])
  assert.equal(markCall.payload.source, 'model')
  await assert.rejects(h.tool('remember', { content: fact, title: fact, importance: 'trivial' }), e => e.code === 'candidate_review_required' && e.status === 422)
  await h.tool('update', { id: hit1, content: 'updated', expected_revision: 'rev-1' })
  const patchCall = f.control.calls.find(c => c.path === `/v1/memories/${hit1}` && c.method === 'PATCH')
  assert.equal(patchCall.payload.expected_revision, 'rev-1')
})

await scenario(async (h, f) => {
  await h.turn('/nomem diary regression')
  const content = '完成日记回归测试'
  const stored = { id: saved, content: '【2026-12-25】\n【21:15】' + content, title: '活动轨迹 2026-12-25', importance: 'trivial' }
  f.control.impl = (call, send) => {
    if (call.path === '/v1/memories' && call.method === 'POST') {
      assert.equal(Object.hasOwn(call.payload, 'title'), false)
      assert.equal(Object.hasOwn(call.payload, 'parent_id'), false)
      assert.equal(call.payload.content, content)
      f.entries.set(saved, stored); f.control.writes.push(call)
      send(201, { id: saved }); return true
    }
  }
  assert.deepEqual(h.tools.get('respire_memory_remember').parameters.required, ['content', 'importance'])
  const result = await h.tool('remember', { content, importance: 'trivial' })
  assert.equal(result.content, stored.content); assert.equal(result.title, stored.title)
  assert.equal(result.importance, 'trivial'); assert.equal(f.control.writes.length, 1)
  assert.ok(f.control.calls.some(call => call.method === 'GET' && call.path === `/v1/memories/${saved}`))
})

for (const title of [undefined, '', '   ', 42]) await scenario(async (h, f) => {
  await h.turn('/nomem title validation')
  await assert.rejects(h.tool('remember', { content: fact, importance: 'important', parent_id: parent, ...(title === undefined ? {} : { title }) }),
    { message: 'Important memories require a non-empty title' })
  assert.equal(f.control.writes.length, 0)
})

for (const change of ['missing-content', 'wrong-importance', 'titled-diary', 'important']) await scenario(async (h, f) => {
  await h.turn('/nomem strict readback')
  const args = { content: fact, importance: 'trivial' }
  if (change === 'titled-diary' || change === 'important') args.title = fact
  if (change === 'important') Object.assign(args, { importance: 'important', parent_id: parent })
  f.control.impl = (call, send) => {
    if (call.path === `/v1/memories/${saved}` && call.method === 'GET') {
      send(200, { id: saved, title: fact, parent_id: parent, importance: change === 'wrong-importance' ? 'important' : args.importance,
        content: change === 'missing-content' ? 'different' : '【2026-12-25】\n【21:15】' + fact }); return true
    }
  }
  await assert.rejects(h.tool('remember', args), /Memory readback did not match the write/)
  assert.equal(f.control.writes.length, 1)
})

const reviewProtocol = async (h, f) => {
  await h.turn('/nomem review protocol regression')
  const review_session = ' review / 中文?&= session '
  const revision = 'record-revision-7', review_token = 'review-token-7'
  const candidate = { entry: { ...f.entries.get(parent), expected_revision: revision, review_token, review_session }, score: 0.9 }
  f.control.impl = (call, send) => {
    if (call.path === '/v1/memories/candidates') {
      assert.equal(call.payload.limit, 1); assert.equal(call.payload.cursor, 'page-2')
      send(200, { merge: [], parent: [candidate], review_token, review_session, truncated: false, total_candidates: 1, next_cursor: 'page-3' }); return true
    }
    if (call.path === `/v1/memories/${parent}` && call.method === 'GET') {
      send(200, { ...f.entries.get(parent), evidence: { record_revision: revision } }); return true
    }
    if (call.path === '/v1/memories' && call.method === 'POST') {
      assert.equal(Object.hasOwn(call.payload, 'exact_revision'), false)
      assert.equal(call.payload.review_token, review_token)
    }
  }
  const candidates = await h.tool('candidates', { content: fact, limit: 1, cursor: 'page-2' })
  const shown = await h.tool('show', { id: parent.slice(0, 8), review_session: candidates.review_session })
  assert.equal(shown.expected_revision, revision)
  const showCall = f.control.calls.find(call => call.path === `/v1/memories/${parent}`)
  assert.equal(showCall.query.get('review_session'), review_session.trim())
  await h.tool('update', { id: shown.id, title: 'Reviewed title', expected_revision: shown.expected_revision })
  assert.equal(f.control.writes[0].payload.expected_revision, revision)
  const legacy = { content: fact, importance: 'trivial', exact_revision: candidates.review_token }
  assert.equal((await h.tool('remember', legacy)).content, fact)
  assert.equal(legacy.exact_revision, review_token)
  await h.tool('remember', { content: fact, importance: 'trivial', exact_revision: 'older-token', review_token })
  assert.equal(f.control.writes.length, 3)
}

await scenario(async (h, f) => {
  await h.turn('/nomem preserve explicit revisions')
  f.entries.set(parent, { ...f.entries.get(parent), expected_revision: 'explicit', evidence: { record_revision: 'evidence' } })
  for (const review_session of [undefined, '', '   ', 42]) {
    assert.equal((await h.tool('show', { id: parent, review_session })).expected_revision, 'explicit')
  }
  assert.ok(f.control.calls.filter(call => call.path === `/v1/memories/${parent}`).every(call => !call.query.has('review_session')))
  await h.tool('update', { id: parent, importance: 'trivial' })
  assert.equal(f.control.writes.length, 1)
})

for (const large of [false, true]) await scenario(async (h, f) => {
  await h.turn('/nomem candidate preview regression')
  const entry = { ...f.entries.get(parent), content: '候选正文'.repeat(large ? 7000 : 10), expected_revision: 'revision', review_token: 'entry-token', review_session: 'entry-session' }
  const result = { merge: [{ entry, score: 0.9, review_token: 'candidate-token' }], parent: [{ entry, score: 0.8 }],
    review_token: 'response-token', review_session: 'response-session', truncated: true, total_candidates: 101, next_cursor: 'next-page' }
  f.control.impl = (call, send) => {
    if (call.path === '/v1/memories/candidates') { send(200, result); return true }
  }
  const actual = await h.tool('candidates', { content: fact, limit: 100, cursor: 'current-page' })
  const expected = structuredClone(result)
  if (large) for (const key of ['merge', 'parent']) expected[key][0].entry.content = entry.content.slice(0, 240)
  assert.deepEqual(actual, expected)
  if (large) assert.ok(JSON.stringify(actual).length < 24000)
  const properties = h.tools.get('respire_memory_candidates').parameters.properties
  assert.deepEqual(properties.limit, { type: 'integer', minimum: 1, maximum: 100 })
  assert.equal(properties.cursor.type, 'string')
  assert.equal(h.tools.get('respire_memory_remember').parameters.properties.review_token.type, 'string')
  assert.equal(h.tools.get('respire_memory_show').parameters.properties.review_session.type, 'string')
})

await scenario(reviewProtocol)

for (const status of [422, 503]) await scenario(async (h, f) => {
  await h.turn('/nomem post-commit readback failure')
  f.control.impl = (call, send) => {
    if (call.path === `/v1/memories/${saved}` && call.method === 'GET') {
      send(status, { code: status === 422 ? 'candidate_review_required' : 'index_pending' })
      return true
    }
  }
  await assert.rejects(
    h.tool('remember', { content: fact, importance: 'trivial' }),
    error => /Memory write unconfirmed/.test(error.message) && !/candidate_review_required|index_pending/.test(error.code ?? ''),
  )
  assert.equal(f.control.writes.length, 1)
})

console.log(`Behavior check: ${groups} scenario groups passed (real Runtime HTTP, foreground tools, write guards, lifecycle)`)
