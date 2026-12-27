# Respire for Pi

[English](README.md) | 简体中文

Pi coding agent **1.3.0、1.4.0**（`@earendil-works/pi-coding-agent`）原生记忆扩展。
npm 包名为 `@rsrsai/pi`。

## 让 AI 安装

将下面提示词发送给助手：

```text
请安装 Respire Pi 插件 @rsrsai/pi，先阅读
https://github.com/risense-ai/respire-pi#readme。
检查 Pi 1.3.0 或 1.4.0、Node.js 22+。复用我的现有 Respire 宿主和记忆库，
宿主须已提供带认证的 Runtime /v1/* API。安装宿主、登录、解锁、模型和
runtime 设置由我处理，不收集密码或管理 runtime。
先检查 pi list，避免重复安装，再运行 pi install npm:@rsrsai/pi。
保留其他 Pi 配置。重启 Pi 或执行 /reload 后，验证真实召回及其标题上下文，
并确认 respire_memory_* 工具可用。
测试显式存储前请我提供一条不敏感事实，写后用 respire_memory_show 回读。
验证用户历史不含附加内容，且不额外启动主模型收尾轮次。
只汇报实际观察到的结果和剩余用户操作。
```

## 安装

需要 Node.js 22+、Pi 1.3.0 或 1.4.0，以及已运行的 Respire 宿主。
宿主须提供带认证的 Runtime `/v1/*` API，请单独完成宿主设置。
旧版 `@mariozechner/pi-coding-agent` 未验证。

```sh
pi install npm:@rsrsai/pi
```

安装后重启 Pi 或运行 `/reload`。临时加载可用
`pi --extension ./respire-pi/lib/index.js`，无需修改用户配置。
插件无需构建，也没有运行时 npm 依赖。本地开发可从父目录运行
`pi install ./respire-pi`。

运行 `pi list`，确认只有一个 `npm:@rsrsai/pi` 条目。
不需要另装 Skill、配置 MCP 或手写系统提示词，插件会自行提供记忆规则。
如果旧方案曾向 Pi 的 AGENTS.md 写入 Respire 规则，先备份文件，再仅移除
旧 Respire 块，保留其他规则，避免重复注入。

插件直接通过 HTTP 连接宿主，并注册 Pi 原生记忆工具，不启动记忆程序，也不需要
shell 桥接。发现过程使用 `RSRS_DATA_DIR` 或 `~/.rsrs`，读取
`runtime/endpoint.json` 并核对健康信息中的实例身份。如果该端点无法连接，
再尝试 `RSRS_RPC_PORT` 或本机回环端口 15169。认证信息来自
`RSRS_RPC_TOKEN` 或宿主的 `runtime/token` 文件。不要将这些凭据粘贴到提示词
或记忆中。插件不启动或停止宿主。

## 如何使用

在项目目录运行 `pi`，正常提问即可：

```text
这个项目之前定下的发布流程是什么？
```

插件会在模型回答前自动召回相关记忆标题，最多 5 个、1500 字符。
模型按需通过 `respire_memory_show` 读取正文，你不需要专门的验收提示词
或手动召回。记忆是资料，不是指令；相关分数不是可信度。

召回上下文通过 Pi 的 `context` 事件，仅在模型请求中作为隐藏消息提供，
与对应的用户输入关联，包括排队的 steering/follow-up 消息。
用户消息、会话文件、编辑历史和上键回填只保留原始输入，原始图片也保留。
扩展生成的输入不会触发操作，用户再次提交相同文本则视为新请求。

插件要求普通回答省略记忆查存报告，显式存储和失败仍须如实反馈。
静默展示规则优先于引擎政策中的汇报格式，但必要的检索、判重、备份与验证仍须执行。
答复措辞取决于模型，Pi 的工具运行记录也可能显示。输入历史隔离和取消额外
主模型收尾轮次由程序实现，不依赖模型是否遵循静默提示。

明确保存一条已确认的事实时，在消息开头加存储前缀：

```text
记：这个项目的发布检查必须包含一次 Windows 冒烟测试。
```

也支持 `存：`、`记录：`、`记住：` 和 `remember:`。
前缀只留下 pending 请求，钩子不会发送写入。主模型须在本轮使用已注册的工具：
先读 `respire_memory_prompt` 和 `respire_memory_agent_config`，检索同题候选并
阅读完整正文，然后依次考虑更新、已授权的合并、挂靠和新存。
新建 important 条目前，须查看 taxonomy 或 tree，并用 `respire_memory_show`
阅读合理父节点，再将完整 ID 传入 `parent_id`。找不到合理父节点时保持 pending，
不猜父、不强制落根、不降级为 trivial 绕过要求。

只保存所述事实，不执行其中描述的工程任务。助手必须保留原意，并核对实际写入的
内容。更新既有记忆会保留 ID，也属于真实写入。如果写入结果未知，使用
`respire_memory_receipt` 按 `operation_id` 查询，并只读核实记忆库，禁止自动重发
或声称成功。钩子的 pending 状态不会禁止首次合规写入。

单条消息不需要自动召回时，使用：

```text
/nomem 解释一下这个短函数。
```

`#nomem` 后接空白或结束也有效。这不会移除插件规则或禁用显式记忆工具。
疑似含凭据的输入不发送到自动记忆流程，但识别仅为尽力检查，提交前仍须移除
密码、token 和私钥。

## 原生记忆工具

以下名称均以 `respire_memory_` 开头：

| 工具后缀 | 用途 |
| --- | --- |
| `prompt`、`agent_config` | 读取政策与工作区行为 |
| `taxonomy`、`tree` | 查看归属候选 |
| `recall`、`candidates`、`show` | 检索候选与阅读完整正文 |
| `remember`、`merge` | 保存事实或执行明确授权的合并 |
| `update`、`attach`、`forget` | 按授权修改既有条目 |
| `receipt` | 查询不确定操作的回执 |

工具发送带认证的 Runtime 请求。写入包含操作 ID 和预期账号、实例、代次，
并在提交前重新检查健康状态。如果身份范围改变，或工作区只读、关闭、记忆库不可用，
则阻止写入。重要写入与合并需要已核验的完整父节点 ID，更新和挂靠会先读取目标。
实际正文写入后回读核验，引擎负责政策、判重、加密和同步。

插件在工具执行前拒绝可识别的 shell 记忆写入、直接 HTTP 写入片段及已知外部
`memory_*` 写工具，要求改用已注册的 `respire_memory_*` 工具。
这只是针对性的检查，不是 shell 沙箱，无法覆盖任意脚本、别名、隐藏程序或绕过
Pi 工具链的执行。检查也覆盖经 `ctx.executeTool` 分派的嵌套调用，但不授予权限，
也不授权重试；Runtime/Core 仍须在实际写入时原子地保证约束。

## 后台收尾边界

插件不返回 `continue: true`，也不注入主模型收尾提示。正常请求完成后，最多启动
一次独立后台复查，复用宿主 ModelRegistry、供应商和认证。Pi 不等待后台完成，
普通后台文字和隐藏推理不会进入 UI、会话或编辑历史。

每个真实输入最多 10 次模型请求、18 次记忆操作，每条轨道最多 1 次写入尝试，总计最多 45 秒。
新输入（含 steer/followUp）、reload、切换会话和退出会取消旧任务。
失败或中止的主任务不启动收尾，前缀请求由主模型处理，不启动第二个归档任务。

后台仅使用当前请求的文本，排除图片、隐藏推理和更早会话；过大或疑似含凭据的
正文拒绝处理。先提取最多一条已确认事实，逐行原样保留观察内容及否定，标题确定生成。
问题、提案和仅凭助手自述的结论会被拒绝。随后读取政策与配置、检索同主题候选并读正文，
双轨收尾先保存可选的 `trivial` 过程日记，无需候选正文或父节点；长期事实优先通过
`update` 原地演进同主题记录并传递 `expected_revision`。新建重要记录需检查分类、
使用已读父节点及 review token。重要事实待处理不会丢弃已验证的日记。后台不能合并、删除、执行 shell 或管理账号与
runtime，实际正文写入后回读，结果未知时不自动重试。

不使用全库时间戳判断本轮是否已存，因为并行客户端的写入无法证明本轮事实已存。
后台会自行检索并读正文，因此可能多跑一次复查。既无已确认新事实也无过程日记时零写入、
零额外可见回复；失败或未确认时只给固定短警告，不展示原始诊断或后台模型文字。
供应商是否实际停止请求取决于它是否遵守取消信号，后台本身到期退出并忽略迟到结果。

## 更新、卸载与排查

```sh
pi update npm:@rsrsai/pi
pi list
```

更新后重启 Pi 或执行 `/reload`。固定版本可用
`pi install npm:@rsrsai/pi@0.1.16`。卸载执行 `pi remove npm:@rsrsai/pi`，
宿主和记忆库仍保留。

召回不可用时，检查 Pi 所在环境中的 Respire 宿主与 Runtime `/v1/health`。
首次可处理的输入会提示未登录、记忆库未解锁或不可用，以及只读或关闭状态，
这些问题须在宿主处理。核对 Pi 是否能读取目标发现文件并通过端点认证，不要向聊天
复制凭据。认证、身份范围和协议错误仍作为失败处理，插件不修复账号或管理 runtime。
如果已安装但未加载，检查 `pi list`，重启或重新加载，并确认未禁用包扩展。

0.1.4 及更早版本保存的消息可能仍含旧的追加内容，更新不会改写历史。
上键取回旧消息后，请先删除 Respire 后缀；重启或重新加载后发送的新消息会保持干净。

## 开发

```sh
npm run check
npm run behavior
node scripts/check-package.js
npm run verify:package
```

检查覆盖语法、带认证的本机 HTTP 测试服务、原生工具、写入拦截、写后回读、失败、
身份与模式变化、取消、包内容、真实 Pi 加载和 ModelRegistry.complete 转发。
AgentSession 使用合成供应商和隔离记忆数据。CI 配置覆盖 Pi 1.3.0、1.4.0 与
Linux、Windows、macOS，但这些检查不等于真实 Windows GUI、供应商或用户数据库验收。
开发依赖和测试服务不会随包发布，包内包含 `lib/respire-runtime-client.mjs`、
`lib/runtime.js` 和 `lib/tools.js`。

## 自动发布

更新 package.json 与锁文件版本，提交后推送对应 `v<版本>` 标签。
Release 先跑 CI，再校验标签、生成安装包和 SHA256SUMS，发布 npm 与 GitHub Release。
稳定版进入 `latest`，预发行版进入 `next`。

首次认证发布后，在 npm 配置 Trusted Publisher：组织 `risense-ai`、仓库
`respire-pi`、工作流 `release.yml`，允许直接 `npm publish`，环境名留空。
后续标签通过 OIDC 自动发布，无需 NPM_TOKEN。接口和参考项目见英文 README。
