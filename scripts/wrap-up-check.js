import assert from 'node:assert/strict'
import { wrapUp, snapshot, LIMITS } from '../lib/wrap-up.js'
import { createRuntime } from '../lib/runtime.js'
import { runtimeFixture, parent, fact, healthy } from './runtime-fixture.mjs'

const text = fact
const evidence = { text, title: text, status: 'confirmed', sources: [{ index: 0, quote: text }] }
const transcript = JSON.stringify([{ role: 'user', text }])
const answer = content => ({ role: 'assistant', content, stopReason: 'stop', timestamp: Date.now() })
const extract = value => answer([{ type: 'text', text: JSON.stringify(value) }])
const call = (command, extra = {}) => ({ type: 'toolCall', id: `tool-${command}`, name: 'respire_memory', arguments: { command, ...extra } })
const flow = () => [extract({ facts: [evidence] }), answer([call('prompt'), call('recall', { text: 'release smoke test' })]),
  answer([call('show', { id: parent })]), answer([call('remember', { text, title: text, parent })])]
let tests = 0
async function fixture({ responses = flow(), http, complete, setup, timeoutMs = 3000, input = transcript } = {}) {
  const f = await runtimeFixture(), controller = new AbortController(), reports = [], completions = []
  setup?.(f)
  f.control.impl = async (call, send) => {
    if (http && await http(call, send)) return true
    if (call.path === '/v1/prompt') { send(200, { instructions: 'Read policy and candidates; use a verified parent. Never force.' }); return true }
  }
  const model = { id: 'synthetic-model' }
  const registry = { async complete(selected, context, options) {
    assert.equal(selected, model); assert.equal(options.maxRetries, 0); assert.equal(options.signal, controller.signal)
    completions.push(structuredClone(context))
    if (complete) return complete(context, options)
    assert.ok(responses.length, 'unexpected model request')
    return responses.shift()
  } }
  try {
    await wrapUp({ model, registry, transcript: input, controller, runtime: createRuntime(controller.signal), report: m => reports.push(m), timeoutMs })
    return { reports, calls: [...f.control.calls], writes: [...f.control.writes], completions, controller }
  } finally { await f.close() }
}

{
  const r = await fixture()
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 1); assert.equal(r.completions.length, 4)
  const payload = r.writes[0].payload
  assert.equal(payload.content, text); assert.equal(payload.title, text); assert.equal(payload.parent_id, parent)
  assert.equal(payload.memory_contract, undefined)
  assert.ok(r.calls.find(call => call.path === '/v1/agent-config'))
  assert.equal(r.calls.filter(call => call.method === 'PATCH' || call.method === 'DELETE').length, 0)
  assert.equal(r.calls.some(call => call.path === '/v1/memories' && call.method === 'GET'), false)
  tests++
}
{
  const instructions = 'x'.repeat(45000)
  assert.equal(Buffer.byteLength(instructions), 45000)
  const r = await fixture({ http: (call, send) => {
    if (call.path === '/v1/prompt') { send(200, { instructions }); return true }
  } })
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 1)
  assert.equal(r.writes[0].payload.content, text)
  const body = r.completions[2].messages.find(message => message.toolCallId === 'tool-prompt').content[0].text
  assert.ok(body.length <= 64000)
  assert.equal(JSON.parse(body).prompt.instructions, instructions)
  tests++
}
for (const agent_config of [null, []]) {
  const r = await fixture({ http: (call, send) => {
    if (call.path === '/v1/agent-config') { send(200, agent_config); return true }
  } })
  assert.equal(r.writes.length, 0); assert.equal(r.reports.length, 1); tests++
}
for (const agent_config of [{}, { workspace_mode: 'normal' }, { readonly: true }, { memory_off: true },
  { workspace_mode: 'readonly' }, { workspace_mode: 'off' }, { workspace_mode: 'unknown' }]) {
  const r = await fixture({ http: (call, send) => {
    if (call.path === '/v1/agent-config') { send(200, agent_config); return true }
  } })
  const writable = Object.keys(agent_config).length === 0 || agent_config.workspace_mode === 'normal'
  assert.equal(r.writes.length, writable ? 1 : 0)
  assert.equal(r.reports.length, writable ? 0 : 1)
  assert.equal(r.calls.filter(call => call.path === '/v1/memories').length, writable ? 1 : 0)
  tests++
}
for (const prompt of [{}, { instructions: 42 }, { instructions: '   ' },
  { instructions: 'x'.repeat(45000) + '\napi_key=fixture-secret-value' },
  { instructions: '\n'.repeat(65000) + 'policy' }, { instructions: 'policy', extra: 'x'.repeat(65000) }]) {
  const r = await fixture({ http: (call, send) => {
    if (call.path === '/v1/prompt') { send(200, prompt); return true }
  } })
  assert.equal(r.writes.length, 0); assert.equal(r.reports.length, 1); tests++
}
for (const phase of ['recall', 'show']) {
  const r = await fixture({ http: (call, send) => {
    const memory = { id: parent, content: 'x'.repeat(17000) }
    if (phase === 'recall' && call.path === '/v1/memories/recall') { send(200, { hits: [{ memory }] }); return true }
    if (phase === 'show' && call.path === `/v1/memories/${parent}`) { send(200, memory); return true }
  } })
  assert.equal(r.writes.length, 0); assert.equal(r.reports.length, 1); tests++
}
{
  const responses = [extract({ facts: [evidence] }), answer([call('prompt'), call('recall', { text: 'release' }), call('show', { id: parent })]),
    extract({ result: 'already-stored', ids: [parent] })]
  const r = await fixture({ responses })
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 0); tests++
}
{
  const r = await fixture({ responses: [extract({ facts: [] })] })
  assert.deepEqual(r.reports, []); assert.equal(r.calls.length, 0); assert.equal(r.completions.length, 1); tests++
}
{
  const fact = '-5°C is the verified storage temperature.'
  const responses = flow()
  responses[0] = extract({ facts: [{ text: fact, title: fact, status: 'confirmed', sources: [{ index: 0, quote: fact }] }] })
  responses[1] = answer([call('prompt'), call('recall', { text: fact })])
  responses[3] = answer([call('remember', { text: fact, title: fact, parent })])
  const r = await fixture({ responses, input: JSON.stringify([{ role: 'user', text: fact }]) })
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 1)
  assert.equal(r.calls.find(call => call.path === '/v1/memories/recall').payload.query, fact)
  assert.equal(r.writes[0].payload.content, fact); assert.equal(r.writes[0].payload.title, fact); tests++
}
for (const phase of ['readonly', 'off', 'locked', 'health-error', 'parent', 'scope']) {
  let parentReads = 0
  const r = await fixture({ http: (call, send) => {
    if (call.method === 'GET' && call.path === `/v1/memories/${parent}`) {
      if (++parentReads === 2 && phase === 'parent') { send(404, {}); return true }
    }
    if (call.path !== '/v1/health' || !parentReads) return false
    if (phase === 'health-error') { send(503, {}); return true }
    if (phase === 'scope' && parentReads === 2) { send(200, { ...healthy(), generation: 2 }); return true }
    if (['readonly', 'off', 'locked'].includes(phase)) {
      send(200, { ...healthy(), ...(phase === 'locked' ? { store_ready: false } : { workspace_mode: phase }) }); return true
    }
    return false
  } })
  assert.equal(r.calls.filter(call => call.method === 'POST' && call.path === '/v1/memories').length, 0, phase)
  assert.equal(r.writes.length, 0); assert.equal(r.reports.length, 1)
  assert.match(r.reports[0], /wrap-up did not complete/); assert.doesNotMatch(r.reports[0], /store unconfirmed/); tests++
}
for (const status of [401, 403, 409, 500]) {
  const r = await fixture({ http: (call, send) => {
    if (call.path === '/v1/memories' && call.method === 'POST') { send(status, { detail: 'PRIVATE_ERROR' }); return true }
  } })
  assert.equal(r.calls.filter(call => call.path === '/v1/memories').length, 1)
  assert.equal(r.writes.length, 0); assert.equal(r.reports.length, 1); assert.match(r.reports[0], /unconfirmed/)
  assert.doesNotMatch(r.reports[0], /PRIVATE_ERROR/); tests++
}
{
  const r = await fixture({ http: (call, send) => {
    if (call.method === 'GET' && call.path.includes('bcdef123-')) { send(200, { id: call.path.split('/').at(-1), content: 'different fact', title: text }); return true }
  } })
  assert.equal(r.writes.length, 1); assert.equal(r.reports.length, 1); assert.match(r.reports[0], /unconfirmed/); tests++
}
for (const phase of ['model', 'read', 'write']) {
  let late
  const options = { timeoutMs: 80 }
  if (phase === 'model') options.complete = () => new Promise(resolve => { late = resolve })
  else options.http = async call => {
    if (call.path !== (phase === 'read' ? '/v1/prompt' : '/v1/memories')) return false
    await new Promise(resolve => { late = resolve; call.signal.addEventListener('abort', resolve, { once: true }) })
    return true
  }
  const r = await fixture(options)
  assert.equal(r.controller.signal.aborted, true); assert.equal(r.reports.length, 1)
  if (phase === 'write') assert.match(r.reports[0], /unconfirmed/)
  assert.equal(r.writes.length, 0)
  late(answer([call('remember', { text, title: text, parent })])); tests++
}
for (const value of [
  { facts: [evidence, evidence] }, { facts: [{ ...evidence, sources: [{ index: 0, quote: 'fabricated support' }] }] },
  { facts: [{ ...evidence, sources: [{ index: -1, quote: text }] }] },
  { facts: [{ ...evidence, extra: true }] }, { facts: [{ ...evidence, text: 'x'.repeat(4001) }] },
  { facts: [{ ...evidence, text: 'password=do-not-store' }] }, { facts: [], unexpected: true },
]) {
  const r = await fixture({ responses: [extract(value)] })
  assert.equal(r.reports.length, 1); assert.equal(r.calls.length, 0); tests++
}
for (const bad of [call('forget', { id: parent }), call('remember', { text, title: text, parent }),
  { ...call('prompt'), arguments: { command: 'prompt', force: true } },
  call('remember', { text: 'invented fact', title: text, parent }), call('update', { text, title: text, id: parent }),
]) {
  const r = await fixture({ responses: [extract({ facts: [evidence] }), answer([bad])] })
  assert.equal(r.writes.length, 0); assert.equal(r.reports.length, 1); tests++
}
{
  const responses = flow(); responses[3].content.push(call('remember', { text, title: text, parent }))
  const r = await fixture({ responses }); assert.equal(r.writes.length, 1); tests++
}
for (const [observation, candidate, role] of [
  ['release not approved', 'release approved', 'user'], ['release not approved', 'release', 'user'],
  ['I propose approving the release', 'I propose approving the release', 'user'], ['release approved', 'release approved', 'assistant'],
]) {
  const input = JSON.stringify([{ role, text: observation, confirmed: role === 'user' }])
  const proposed = { text: candidate, title: candidate, status: 'confirmed', sources: [{ index: 0, quote: candidate }] }
  const r = await fixture({ input, responses: [extract({ facts: [proposed] })] })
  assert.equal(r.reports.length, 1); assert.equal(r.calls.length, 0); tests++
}
for (const finish of [{ facts: [] }, { result: 'nothing-to-store', ids: [] }]) {
  const response = extract(finish); response.content.unshift({ type: 'thinking', thinking: 'private reasoning' })
  const r = await fixture({ responses: Object.hasOwn(finish, 'facts') ? [response] : [extract({ facts: [evidence] }), response] })
  assert.deepEqual(r.reports, []); tests++
}
{
  const r = await fixture({ responses: [extract({ facts: [evidence] }), answer([{ type: 'text', text: 'PRIVATE_WORKER_PROSE' }])] })
  assert.equal(r.reports.length, 1); assert.doesNotMatch(r.reports[0], /PRIVATE_WORKER_PROSE/); tests++
}
{
  let n = 0
  const r = await fixture({ complete: () => n++ === 0 ? extract({ facts: [evidence] }) : answer([call('prompt')]) })
  assert.equal(r.completions.length, LIMITS.rounds); assert.equal(r.reports.length, 1); tests++
}
{
  const messages = [{ role: 'user', content: 'earlier input' }, { role: 'assistant', content: 'older answer' },
    { role: 'user', content: text }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'normal answer' }] }]
  const before = structuredClone(messages)
  const result = snapshot({ context: { llmMessages: messages } }, { prompt: text })
  assert.doesNotMatch(result, /earlier|older|private reasoning/); assert.match(result, /normal answer/)
  assert.deepEqual(messages, before)
  assert.throws(() => snapshot({ context: { llmMessages: messages } }, { prompt: 'another request' })); tests++
  const withCustom = [
    ...messages,
    { role: 'custom', customType: 'respire-context', content: '【respire · recall】injected' },
    { role: 'assistant', content: [{ type: 'text', text: 'confirmed after custom context' }] },
  ]
  const customSnap = snapshot({ context: { contextMessages: withCustom, llmMessages: [...messages, { role: 'user', content: 'shadowed' }] } }, { prompt: text })
  assert.match(customSnap, /confirmed after custom context/); tests++
}
{
  const contextEntries = [
    { sourceEntry: { id: 'leaf-1' }, messages: [{ role: 'user', content: 'old turn' }, { role: 'assistant', content: 'old reply' }] },
    { sourceEntry: { id: 'leaf-2' }, messages: [{ role: 'user', content: 'expanded/rewritten prompt' }] },
    { sourceEntry: { id: 'leaf-3' }, messages: [{ role: 'assistant', content: [{ type: 'text', text: 'new turn reply' }] }] },
  ]
  const anchored = snapshot({ context: { contextEntries } }, { prompt: 'raw input', startLeafId: 'leaf-1' })
  assert.doesNotMatch(anchored, /old turn|old reply/); assert.match(anchored, /expanded\/rewritten prompt/); assert.match(anchored, /new turn reply/); tests++
  const fresh = snapshot({ context: { contextEntries } }, { prompt: 'raw input', startLeafId: null })
  assert.match(fresh, /old turn/); assert.match(fresh, /new turn reply/); tests++
  const queued = snapshot({
    context: {
      contextEntries: [
        { sourceEntry: { id: 'leaf-1' }, messages: [{ role: 'user', content: 'old turn' }] },
        { sourceEntry: { id: 'leaf-2' }, messages: [{ role: 'assistant', content: 'previous assistant reply' }] },
        { sourceEntry: { id: 'leaf-3' }, messages: [{ role: 'user', content: 'queued follow-up' }, { role: 'assistant', content: 'new assistant reply' }] },
      ],
      contextMessages: [
        { role: 'user', content: 'old turn' },
        { role: 'assistant', content: 'previous assistant reply' },
        { role: 'user', content: 'queued follow-up' },
        { role: 'assistant', content: 'new assistant reply' },
      ],
    },
  }, { prompt: 'queued follow-up' })
  assert.doesNotMatch(queued, /previous assistant reply/); assert.match(queued, /new assistant reply/); tests++
  assert.throws(() => snapshot({ context: { contextEntries } }, { prompt: 'raw input', startLeafId: 'leaf-3' }), /request context unavailable/)
  assert.throws(() => snapshot({ context: { llmMessages: [{ role: 'user', content: 'x'.repeat(LIMITS.contextChars + 1) }] } }, { prompt: 'x'.repeat(LIMITS.contextChars + 1) }), /context too large/)
  assert.throws(() => snapshot({ context: { llmMessages: [{ role: 'user', content: 'token=ghp_1234567890abcdefghij' }] } }, { prompt: 'token=ghp_1234567890abcdefghij' }), /sensitive context/); tests++
}
const diary = 'The release smoke test completed; deployment remains pending.'
const diaryCall = () => call('remember', { text: diary, importance: 'trivial' })
const prerequisites = () => answer([call('prompt'), call('recall', { text })])
{
  const r = await fixture({ responses: [extract({ facts: [], diary: `  ${diary}  ` }), prerequisites(), answer([diaryCall()])] })
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 1)
  assert.equal(r.writes[0].payload.importance, 'trivial'); assert.equal(r.writes[0].payload.content, diary)
  assert.equal(r.writes[0].payload.title, undefined); assert.equal(r.writes[0].payload.parent_id, undefined)
  const writeIndex = r.calls.findIndex(c => c.method === 'POST' && c.path === '/v1/memories')
  assert.ok(r.calls.slice(writeIndex + 1).some(c => c.method === 'GET' && c.path.endsWith('bcdef123-1111-2222-3333-444455556666')))
  tests++
}
const recallIds = Array.from({ length: 5 }, (_, i) => `abcdef1${i}-1111-2222-3333-444455556666`)
for (const readCandidates of [false, true]) {
  const responses = [extract({ facts: [evidence], diary }), prerequisites(), answer([diaryCall()])]
  if (readCandidates) responses.push(answer(recallIds.map(id => call('show', { id }))))
  responses.push(answer([call('remember', { text, title: text, parent })]))
  const r = await fixture({ responses, setup: f => {
    for (const id of recallIds) f.entries.set(id, { id, content: 'Existing related record.', title: 'Existing record' })
  }, http: (c, send) => {
    if (c.path === '/v1/memories/recall') { send(200, { hits: recallIds.map(id => ({ memory: { id }, score: 0.8 })) }); return true }
  } })
  assert.equal(r.writes.length, readCandidates ? 2 : 1)
  assert.equal(r.writes[0].payload.importance, 'trivial')
  assert.equal(r.reports.length, readCandidates ? 0 : 1)
  if (!readCandidates) assert.doesNotMatch(r.reports[0], /store unconfirmed/)
  tests++
}
for (const scores of [[0.9, 0.4], [0.6, 0.4]]) {
  const other = recallIds[1]
  const responses = [extract({ facts: [evidence] }), prerequisites(),
    answer([call('candidates', { text, limit: 100, cursor: 'page-one' })]),
    answer([call('show', { id: parent, review_session: 'review-one' }),
      ...(scores[0] < 0.75 ? [call('show', { id: other, review_session: 'review-one' })] : [])]),
    answer([call('update', { id: parent, text: `Existing release policy.\n${text}`, expected_revision: 'revision-one' })])]
  const r = await fixture({ responses, setup: f => {
    f.entries.set(other, { id: other, content: 'Other record.' })
    f.entries.get(parent).evidence = { record_revision: 'revision-one' }
  }, http: (c, send) => {
    if (c.path === '/v1/memories/candidates') {
      assert.equal(c.payload.limit, 100); assert.equal(c.payload.cursor, 'page-one')
      send(200, { merge: [parent, other].map((id, i) => ({ score: scores[i], entry: { id, content: 'x'.repeat(20000), title: 'Existing record', private_metadata: 'x'.repeat(20000) } })),
        parent: [], review_session: 'review-one', review_token: 'review-token-one' }); return true
    }
  } })
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 1)
  assert.equal(r.writes[0].method, 'PATCH'); assert.equal(r.writes[0].path, `/v1/memories/${parent}`)
  assert.equal(r.writes[0].payload.expected_revision, 'revision-one'); assert.equal(r.writes[0].payload.title, text)
  assert.ok(r.calls.some(c => c.path === `/v1/memories/${parent}` && c.query.get('review_session') === 'review-one'))
  const result = JSON.parse(r.completions[3].messages.find(m => m.toolCallId === 'tool-candidates').content[0].text)
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 16000)
  assert.ok(result.merge.every(hit => hit.entry.content.length <= 240 && !Object.hasOwn(hit.entry, 'private_metadata')))
  assert.equal(r.calls.filter(c => c.method === 'GET' && c.path === `/v1/memories/${parent}`).length, 2)
  tests++
}
{
  const r = await fixture({ responses: [extract({ facts: [evidence], diary }), prerequisites(), answer([diaryCall()]), extract({ result: 'pending', ids: [] })] })
  assert.equal(r.writes.length, 1); assert.deepEqual(r.reports, []); tests++
}
for (const phase of ['dispatch', 'preflight', 'readback']) {
  let diaryPosted = false
  const r = await fixture({ responses: [extract({ facts: [evidence], diary }), prerequisites(), answer([diaryCall()]),
    answer([call('show', { id: parent })]), answer([call('remember', { text, title: text, parent })])], http: (c, send) => {
    if (c.path === '/v1/memories' && c.payload.importance === 'trivial') diaryPosted = true
    if (phase === 'dispatch' && c.path === '/v1/memories' && c.payload.importance === 'important') { send(500, {}); return true }
    if (phase === 'preflight' && c.method === 'GET' && c.path === `/v1/memories/${parent}`) { send(404, {}); return true }
    if (phase === 'readback' && diaryPosted && c.method === 'GET' && c.path.endsWith('bcdef123-1111-2222-3333-444455556666')) {
      send(200, { id: 'bcdef123-1111-2222-3333-444455556666', importance: 'important', content: diary }); return true
    }
  } })
  assert.equal(r.writes.length, 1); assert.equal(r.reports.length, 1)
  if (phase !== 'preflight') assert.match(r.reports[0], /store unconfirmed/)
  else assert.doesNotMatch(r.reports[0], /store unconfirmed/)
  tests++
}
for (const [value, input] of [
  ['api_key=fixture-secret-value', transcript], ['x'.repeat(1501), transcript],
  ['Process completed.', JSON.stringify([{ role: 'assistant', text: 'Completed.' }])],
  ['Process completed.', JSON.stringify([{ role: 'toolResult', text: 'Completed.', confirmed: false }])],
  ['Process\u0001completed.', transcript], [42, transcript],
]) {
  const r = await fixture({ responses: [extract({ facts: [], diary: value })], input })
  assert.equal(r.calls.length, 0); assert.equal(r.reports.length, 1); tests++
}
{
  const r = await fixture({ responses: [extract({ facts: [evidence], diary }), prerequisites(),
    answer([call('remember', { text: 'Invented diary.', importance: 'trivial' })])] })
  assert.equal(r.writes.length, 0); assert.equal(r.reports.length, 1); tests++
}
{
  const r = await fixture({ responses: [extract({ facts: [evidence], diary }), prerequisites(), answer([diaryCall()]),
    answer([call('candidates', { text }), call('taxonomy'), call('show', { id: parent, review_session: 'review-new' })]),
    answer([call('remember', { text, title: text, parent, review_token: 'review-new' })])], http: (c, send) => {
    if (c.path === '/v1/memories/candidates') { send(200, { merge: [], parent: [], review_token: 'review-new', review_session: 'review-new' }); return true }
  } })
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 2)
  assert.equal(r.writes[0].payload.importance, 'trivial')
  assert.equal(r.writes[1].payload.importance, 'important'); assert.equal(r.writes[1].payload.review_token, 'review-new')
  assert.ok(r.calls.some(c => c.path === '/v1/taxonomy')); tests++
}
for (const result of ['stored', 'pending']) {
  const r = await fixture({ responses: [extract({ facts: [evidence], diary }), prerequisites(), answer([diaryCall()]), extract({ result, ids: [] })] })
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 1); tests++
}
{
  const r = await fixture({ input: JSON.stringify([{ role: 'toolResult', text: 'Tests completed.', confirmed: true }]),
    responses: [extract({ facts: [], diary }), prerequisites(), answer([diaryCall()])] })
  assert.deepEqual(r.reports, []); assert.equal(r.writes.length, 1); tests++
}
console.log(`Wrap-up check: ${tests} scenarios passed (synthetic models, real Runtime HTTP)`)
