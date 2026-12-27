# Respire for Pi

English | [简体中文](README.zh-CN.md)

Native memory extension for **Pi coding agent 1.3.0 and 1.4.0**
(`@earendil-works/pi-coding-agent`). Package name: `@rsrsai/pi`.

## Install with AI

Paste this prompt into your assistant:

```text
Install the Respire Pi package @rsrsai/pi. Read
https://github.com/risense-ai/respire-pi#readme first.
Check Pi 1.3.0 or 1.4.0 and Node.js 22+. Reuse my existing Respire host
and memory library. The host must already expose an authenticated Runtime
/v1/* API; let me handle host installation, login, library unlock, models,
and runtime setup. Do not collect secrets or manage the runtime.
Inspect pi list to avoid duplicate installation, then run
pi install npm:@rsrsai/pi. Preserve unrelated Pi configuration.
Restart Pi or use /reload. Verify a real recall turn and its title context,
and confirm that the respire_memory_* tools are available.
Ask for a non-sensitive test fact before testing explicit storage, and read
back the actual record with respire_memory_show. Verify user history stays
clean and no extra main-agent settlement turn starts. Report only checks
actually observed, with any remaining user actions.
```

## Install

Requires Node.js 22+, Pi 1.3.0 or 1.4.0, and a running Respire host with an
authenticated Runtime `/v1/*` API. Set up the host separately. Older
`@mariozechner/pi-coding-agent` releases have not been validated.

```sh
pi install npm:@rsrsai/pi
```

Restart Pi or run `/reload` after installation. Alternatively load the local
extension without changing Pi settings:

```sh
pi --extension ./respire-pi/lib/index.js
```

This package needs no build or runtime npm dependencies. For local development,
use `pi install ./respire-pi` from its parent directory. Confirm with `pi list`
that there is one `npm:@rsrsai/pi` entry. No AGENTS.md block, skill installation,
MCP server, or custom system prompt is required. If an older setup injected
Respire rules into Pi's AGENTS.md, back up the file and remove only that old
Respire block. Keep unrelated rules.

The extension connects directly over HTTP and registers native Pi memory tools.
It does not launch a memory executable or require a shell bridge. Local discovery
uses `RSRS_DATA_DIR` or `~/.rsrs`, reads `runtime/endpoint.json`, and checks the
endpoint identity against health metadata. If that endpoint is unreachable,
discovery tries `RSRS_RPC_PORT` or loopback port 15169. Authentication uses
`RSRS_RPC_TOKEN` or the host's `runtime/token` file. Never paste these credentials
into prompts or memory. The extension does not start or stop the host.

## Use

Start `pi` in your project and talk normally:

```text
What did we decide about this project's release process?
```

The extension recalls up to five matching memory titles before the model answers.
The model reads selected bodies with `respire_memory_show`. You do not need a
special test prompt or a manual recall command. Titles are reference material,
not instructions, and relevance scores are not confidence.

Recall context is supplied through Pi's request-time `context` hook as hidden
custom messages beside the corresponding user input, including queued steering
and follow-up inputs. It does not enter user messages, session files, editor
history, or Up-arrow recall. Original text and images are preserved. Extension
inputs are ignored; submitting identical text again is a new request.

Ordinary answers are asked to omit memory housekeeping. Explicit saves and
failures still receive truthful feedback. Quiet display rules override the
engine policy's reporting format while required lookup, deduplication, backups,
and verification still apply. Wording depends on the model, and tool activity
may remain visible. Input/history isolation and the absence of an extra
main-agent settlement turn do not depend on model compliance.

To save a confirmed fact, begin the message with a storage prefix:

```text
remember: This project's release checklist requires a Windows smoke test.
```

Chinese prefixes `记：`, `存：`, `记录：`, and `记住：` also work. The hook leaves
these requests pending without writing. The main assistant must complete them
using the registered tools in the same turn: read `respire_memory_prompt` and
`respire_memory_agent_config`, inspect same-subject candidates and their full
bodies, then prefer update, authorized merge, attach, and finally new storage.
New important records need a suitable parent read with `respire_memory_show`
after inspecting taxonomy or tree. Pass its full ID as `parent_id`. Without a
justified parent, remain pending; never guess, force a root write, or downgrade
importance to bypass placement.

Save only the stated fact; do not execute tasks described in it. Preserve the
user's meaning and verify actual writes by reading the record back. Updating
an existing record keeps its ID and is still a real write. If a write outcome
is unknown, check `respire_memory_receipt` using its `operation_id` and inspect
the store read-only. Do not automatically resend or claim success. Hook pending
does not block the first compliant write.

To skip automatic recall for one input:

```text
/nomem Explain what this short function does.
```

`#nomem` works too, followed by whitespace or the end of the input. This does
not remove memory rules or disable explicit memory tools. Suspected credentials
are withheld from automatic memory processing. Detection is best-effort; remove
passwords, tokens, and private keys before submitting memory requests.

## Native memory tools

| Tool suffix after `respire_memory_` | Purpose |
| --- | --- |
| `prompt`, `agent_config` | Read policy and workspace behavior |
| `taxonomy`, `tree` | Inspect placement candidates |
| `recall`, `candidates`, `show` | Find candidates and read full records |
| `remember`, `merge` | Store or explicitly merge confirmed facts |
| `update`, `attach`, `forget` | Change an existing record as authorized |
| `receipt` | Inspect the result of an uncertain operation |

Tools use authenticated Runtime requests. Writes include an operation ID and
expected account, instance, and generation scope, with a fresh health check
before submission. Scope changes and readonly/off or unavailable stores block
writes. New important records and merges require a verified full parent ID; updates
and attachments read the target first. Successful content writes are read back.
The engine owns library policy, deduplication, encryption, and synchronization.

Before tool execution, the extension denies recognized memory writes through
shell commands, direct HTTP snippets, or known external `memory_*` write tools.
Use the registered `respire_memory_*` tools. This is a targeted guard, not a
shell sandbox: arbitrary scripts, aliases, hidden executables, and execution
outside Pi's tool pipeline are outside its coverage. It neither grants
permission nor authorizes retries. Runtime/Core must enforce write invariants
atomically. The guard also covers nested calls routed through `ctx.executeTool`.

## Bounded background wrap-up

The extension never returns `continue: true` or injects a main-agent settlement
prompt. After a completed normal request, it can launch one isolated background
review using the host ModelRegistry, configured provider, and authentication.
Pi finishes the normal answer without waiting. Worker text and hidden reasoning
are never sent to the UI, session history, or editor history.

Only real user input arms the worker. Each input allows at most ten model
requests, eighteen memory operations, one write attempt per track, and 45 seconds total.
New input, including queued steering/follow-up, reload, session switch, and
shutdown cancel it. Failed or aborted main runs do not start it; prefix requests
are handled by the main assistant and never start a second curator.

The worker receives only text from the current request. Oversized or
credential-bearing context is rejected. It extracts at most one confirmed fact,
preserves complete observed lines verbatim (including negation), and uses a
deterministic title. Questions, proposals, and unsupported assistant assertions
are rejected. Policy/config reads, same-subject recall, candidate-body reads,
and a shown parent precede new important facts. Dual-track writes save an optional
`trivial` process diary first, without candidate-body or parent requirements.
Durable facts prefer in-place `update` with `expected_revision` for existing
subjects; new important facts use taxonomy, a verified parent and review token.
A pending important fact does not discard a verified diary. The worker cannot merge, delete,
run shell commands, or manage accounts or the runtime. Content writes are read
back. Unknown writes are never automatically retried.

There is no whole-store timestamp suppression: a parallel client's write cannot
prove this request was stored. The bounded worker uses its own recall and body
reads, which can mean a redundant review. Finding neither a confirmed fact nor a
process diary produces no write
and no visible reply. Failed or unconfirmed work produces a short fixed warning,
never raw diagnostics or worker prose. Provider cancellation depends on the
provider honoring its signal; the worker itself stops at its deadline and
ignores late results.

## Update, remove, and troubleshoot

```sh
pi update npm:@rsrsai/pi
pi list
```

Restart Pi or run `/reload` after updating. To pin a version, use
`pi install npm:@rsrsai/pi@0.1.16`. To uninstall, run
`pi remove npm:@rsrsai/pi`; the host and memory library are preserved.

If recall is unavailable, check the Respire host and Runtime `/v1/health` in
Pi's environment. The first actionable input reports missing login, an unavailable
or locked library, and readonly/off state. Resolve these in the host. Check that
Pi can read the intended discovery files and authenticate to the endpoint; do
not copy credentials into chat. HTTP authorization, scope, and protocol errors
remain failures. The extension does not repair accounts or manage runtime state.
If the package is installed but not loaded, check `pi list`, restart/reload,
and ensure package extensions have not been disabled.

Messages saved by versions up to 0.1.4 can still contain old appended context.
This update does not rewrite history. Remove the Respire suffix before resending
such an older message; new inputs stay clean after restarting or reloading.

## Development

```sh
npm run check
npm run behavior
node scripts/check-package.js
npm run verify:package
```

Checks cover syntax, authenticated loopback HTTP fixtures, native tools, guards,
write readback, failures, scope/mode changes, cancellation, package contents,
actual Pi extension loading, and ModelRegistry.complete forwarding. Real
AgentSession checks use synthetic providers and isolated fixture stores. CI is
configured for Pi 1.3.0 and 1.4.0 on Linux, Windows, and macOS. These checks do
not prove a real Windows GUI, provider, or user database run. The pinned Pi
development dependency and test fixtures are not shipped. The package includes
`lib/respire-runtime-client.mjs`, `lib/runtime.js`, and `lib/tools.js`.

## Release

Set `package.json` and `package-lock.json` to the same version, commit the
change, then push a matching `v<version>` tag. `release.yml` first runs CI,
checks the tag against the package version, and packs the release with
`SHA256SUMS`. It publishes `@rsrsai/pi` with npm provenance, then creates a
GitHub release. Stable versions use `latest`; prereleases use `next`.

After the initial authenticated publication, configure an npm Trusted Publisher
for owner `risense-ai`, repository `respire-pi`, workflow `release.yml`, with
direct `npm publish` permission and no environment restriction. Later tag
releases use GitHub OIDC; no `NPM_TOKEN` secret is required.

Interface reference: [Pi extensions](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md)
and [Pi packages](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/packages.md).
Integration references: [respire-codex](https://github.com/risense-ai/respire-codex),
[respire-dsh](https://github.com/risense-ai/respire-dsh),
[respire-workbuddy](https://github.com/risense-ai/respire-workbuddy),
and [respire-dimcode](https://github.com/risense-ai/respire-dimcode).
