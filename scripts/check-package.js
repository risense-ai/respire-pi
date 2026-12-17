import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { recallText, RULES, STORE_GUIDE } from '../lib/memory.js'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
assert.equal(pkg.name, '@rsrsai/pi')
assert.equal(lock.name, pkg.name)
assert.equal(lock.version, pkg.version)
assert.equal(lock.packages[''].name, pkg.name)
assert.equal(lock.packages[''].version, pkg.version)
assert.deepEqual(pkg.pi.extensions, ['./lib/index.js'])
const recalled = recallText({ hits: [{ memory: { id: '12345678', title: 'A saved project fact' }, score: 0.8 }] })
assert.match(recalled, /respire_memory_show/)
assert.match(STORE_GUIDE, /respire_memory_receipt/)
for (const text of [RULES, STORE_GUIDE, recalled, readFileSync('README.md', 'utf8'), readFileSync('README.zh-CN.md', 'utf8')]) {
  assert.doesNotMatch(text, /\brsrs(?:[ \t]+|\.exe\b|\.cmd\b)|--client-only|--respire-rsrs/i, 'Prompts and docs must use Runtime tools')
}
const [packed] = JSON.parse(execSync('npm pack --dry-run --ignore-scripts --json', { encoding: 'utf8' }))
const files = packed.files.map(file => file.path)
assert.deepEqual(files.sort(), ['LICENSE', 'README.md', 'README.zh-CN.md', 'lib/index.js', 'lib/memory.js', 'lib/respire-runtime-client.mjs', 'lib/runtime.js', 'lib/tools.js', 'lib/wrap-up.js', 'package.json'].sort())

const { loadExtensions } = await import(new URL('./core/extensions/loader.js', import.meta.resolve('@earendil-works/pi-coding-agent')))
const loaded = await loadExtensions([resolve(pkg.pi.extensions[0])], process.cwd())
assert.deepEqual(loaded.errors, [])
assert.equal(loaded.extensions.length, 1)
const { handlers, tools } = loaded.extensions[0]
assert.deepEqual([...tools.keys()].sort(), ['prompt', 'agent_config', 'taxonomy', 'tree', 'recall', 'candidates', 'show', 'chain', 'diary', 'diary_search', 'diary_fragment', 'query_log_mark', 'receipt', 'remember', 'merge', 'update', 'attach', 'forget'].map(name => `respire_memory_${name}`).sort())
for (const name of ['tool_call', 'input', 'context', 'before_agent_start', 'agent_settled', 'agent_before_settle', 'session_before_switch', 'session_switch', 'session_shutdown']) {
  assert.equal(handlers.get(name)?.length, 1, `Missing Pi handler: ${name}`)
}
const event = { messageType: 'user', systemPromptOptions: { sections: { existing: 'preserved' } } }
await handlers.get('before_agent_start')[0](event, {})
assert.equal(event.systemPromptOptions.sections.existing, 'preserved')
assert.equal(event.systemPromptOptions.sections.respire, RULES)
assert.equal(await handlers.get('input')[0]({ source: 'interactive', text: '/nomem check' }, {}), undefined)
assert.equal(handlers.has('agent_before_settle'), true)
const input = { source: 'interactive', text: 'password=redacted', images: [{ type: 'image', data: 'unchanged', mimeType: 'image/png' }] }
assert.equal(await handlers.get('input')[0](input, {}), undefined)
const userMessage = { role: 'user', content: [{ type: 'text', text: input.text }, ...input.images], timestamp: Date.now() }
const history = [userMessage]
const projected = await handlers.get('context')[0]({ messages: history }, {})
assert.equal(history.length, 1)
assert.equal(projected.messages[0], userMessage)
assert.equal(projected.messages[0].content[0].text, input.text)
assert.deepEqual(projected.messages[0].content.slice(1), input.images)
assert.equal(projected.messages[1].customType, 'respire-context')
assert.equal(projected.messages[1].display, false)
assert.match(projected.messages[1].content, /respire · skipped/)
await handlers.get('session_switch')[0]()
assert.deepEqual((await handlers.get('context')[0]({ messages: history }, {})).messages, history)
await handlers.get('session_shutdown')[0]()

const { ModelRegistry } = await import('@earendil-works/pi-coding-agent')
const sentinel = { content: [], stopReason: 'stop' }
const model = { id: 'synthetic' }, context = { messages: [] }, options = { signal: new AbortController().signal }
const registry = new ModelRegistry({ complete: async (...args) => { assert.deepEqual(args, [model, context, options]); return sentinel } })
assert.equal(await registry.complete(model, context, options), sentinel)
console.log(`Verified ${packed.filename}: ${files.length} files, Pi loader, ModelRegistry.complete and lifecycle`)
