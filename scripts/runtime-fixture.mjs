import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const parent = 'abcdef12-1111-2222-3333-444455556666'
export const saved = 'bcdef123-1111-2222-3333-444455556666'
export const fact = 'Release smoke tests passed.'
export const healthy = () => ({ status: 'ready', account_id: 'fixture-account', instance_id: 'fixture-instance',
  generation: 1, capabilities: [], store_ready: true, workspace_mode: 'normal', local_total: 30 })

export async function runtimeFixture() {
  mkdirSync('.verification', { recursive: true })
  const dir = mkdtempSync(resolve('.verification/runtime-'))
  const oldRoot = process.env.RSRS_DATA_DIR
  const oldToken = process.env.RSRS_RPC_TOKEN
  const oldPort = process.env.RSRS_RPC_PORT
  const entries = new Map([[parent, { id: parent, title: 'Existing release policy',
    content: 'Windows and Linux release checks are required.', importance: 'important', parent_id: null }]])
  const control = { health: healthy(), impl: undefined, writes: [], calls: [], errors: [], receipts: new Map() }
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer fixture-credential')
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const payload = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
      const url = new URL(req.url, 'http://fixture')
      const call = { method: req.method, path: url.pathname, query: url.searchParams, payload }
      control.calls.push(call)
      const controller = new AbortController()
      res.on('close', () => controller.abort())
      call.signal = controller.signal
      const send = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(body === undefined ? undefined : JSON.stringify(body))
      }
      if (control.impl && await control.impl(call, send)) return
      const { path, method } = call
      if (path === '/v1/health') return send(200, control.health)
      if (path === '/v1/prompt') return send(200, { instructions: 'Read policy and candidates; use a verified parent. Never force.', prompt: 'Read policy and candidates; use a verified parent. Never force.' })
      if (path === '/v1/agent-config') return send(200, { mode: 'normal' })
      if (path === '/v1/taxonomy') return send(200, { categories: [] })
      if (path === '/v1/tree') return send(200, { nodes: [] })
      if (path === '/v1/memories/recall') {
        assert.equal(method, 'POST'); assert.equal(payload.expected_scope, undefined)
        return send(200, { hits: [{ memory: entries.get(parent), score: 0.8 }] })
      }
      if (path === '/v1/memories/candidates') {
        assert.equal(method, 'POST'); assert.equal(payload.expected_scope, undefined)
        return send(200, { merge: [], parent: [{ entry: entries.get(parent), score: 0.8 }] })
      }
      if (path === '/v1/memories/resolve') {
        const matches = [...entries.keys()].filter(id => id.startsWith(url.searchParams.get('prefix')))
        return send(matches.length === 1 ? 200 : matches.length ? 409 : 404, matches.length === 1 ? { id: matches[0] } : {})
      }
      if (path.startsWith('/v1/memories/receipts/')) {
        const receipt = control.receipts.get(decodeURIComponent(path.split('/').at(-1)))
        return send(receipt ? 200 : 404, receipt ?? {})
      }
      const target = decodeURIComponent(path.split('/').at(-1))
      if (method === 'GET' && entries.has(target)) return send(200, entries.get(target))
      if (method === 'DELETE') {
        assert.equal(payload, undefined)
        if (!entries.has(target)) return send(404, {})
        entries.delete(target); control.writes.push(call); return send(204)
      }
      if (['POST', 'PATCH'].includes(method)) {
        assert.deepEqual(payload.expected_scope, { account_id: 'fixture-account', instance_id: 'fixture-instance', generation: 1 })
        assert.ok(payload.operation_id)
        let memory
        if (path === '/v1/memories' || path === '/v1/memories/merge') {
          assert.equal(payload.memory_contract, undefined)
          memory = { ...payload, id: control.writes.length ? randomUUID() : saved }
        } else if (method === 'PATCH' && entries.has(target)) memory = { ...entries.get(target), ...payload }
        else return send(404, {})
        entries.set(memory.id, memory)
        control.writes.push(call)
        control.receipts.set(payload.operation_id, { operation_id: payload.operation_id, outcome: 'committed', memory_id: memory.id, committed_at: new Date().toISOString() })
        return send(method === 'PATCH' ? 200 : 201, memory)
      }
      send(404, {})
    } catch (error) {
      control.errors.push(error)
      res.writeHead(500); res.end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`
  mkdirSync(join(dir, 'runtime'))
  writeFileSync(join(dir, 'runtime', 'endpoint.json'), JSON.stringify({ url, instance_id: 'fixture-instance' }))
  writeFileSync(join(dir, 'runtime', 'token'), 'fixture-credential')
  process.env.RSRS_DATA_DIR = dir
  delete process.env.RSRS_RPC_TOKEN
  delete process.env.RSRS_RPC_PORT
  return { dir, url, entries, control,
    async close() {
      server.closeAllConnections()
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      for (const [key, value] of [['RSRS_DATA_DIR', oldRoot], ['RSRS_RPC_TOKEN', oldToken], ['RSRS_RPC_PORT', oldPort]]) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      rmSync(dir, { recursive: true, force: true })
      assert.deepEqual(control.errors, [], 'HTTP fixture assertions')
    },
  }
}
