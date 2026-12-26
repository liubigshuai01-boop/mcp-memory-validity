# mcp-memory-validity

给 AI Agent 用的**文件记忆 MCP 插件**（stdio）。补两件常见记忆库没做的事：

1. **会变的事实带有效期。** 余额、价格、额度、套餐、截止日期、进度这类事实可以带 `validFrom` / `validUntil`。过期了**不删**——检索时标 `expired`、写出哪天过期、提示先核实，并压低排序。
2. **被纠错留原话。** 记错了用 `memory_correct` 时，记录**谁纠的**（`by`）和**对方原话**（`quote`，一字不改），同时写进那条记忆的 frontmatter（`correctedBy` / `correctedQuote`）和 `corrections.log`。复盘能看清为什么改，不只是改完的结论。

所有记忆都是你指定的目录里的纯 Markdown 文件。没有数据库、不联网、不上报。

## 功能

- `memory_save` / `memory_search` / `memory_read` / `memory_correct` / `memory_brief`
- `important` 与 `minor` 两级；`junk` 不写
- 同 `subject` 的旧记忆不覆盖，而是标 `supersededBy` / `supersededAt`；新记忆列出 `supersedes`
- 过期条目：检索返回 `expired: true`、`expiredOn`、`note`，并降低排序分；简报里标 `EXPIRED`
- `validFrom` 在未来的条目标 `pending`
- 纠错：`wrong` 把条目标错、挪进 `archive/wrong/`、记下谁/原话；`fixed` 可恢复回原类目
- `memory_brief` 生成一段可直接注入提示词的纯文本摘要（重要 + 最近小事 + 最近纠错）
- 关键词检索，按标题/标签/正文加权，带重要度和新近度加分

## 要求

- Node.js **20+**
- 一个支持 MCP 的客户端（DeepSeek Harness / DSH、Claude Desktop 等）

## 安装

```bash
git clone https://github.com/liubigshuai01-boop/mcp-memory-validity.git
cd mcp-memory-validity
npm install
npm test
```

## 运行

```bash
MEMORY_DIR=/path/to/memory node server.mjs
```

它走 stdio 的 MCP 协议，应该由 MCP 客户端拉起，不是交互式命令行。

### 环境变量

| 变量 | 默认 | 含义 |
|---|---|---|
| `MEMORY_DIR` | `~/.memory-validity` | 记忆文件存放目录 |

## 接到 DeepSeek Harness（DSH）

DSH 通过 `@deepseek-ai/dsh-mcp-client` 把 MCP 服务器当插件加载。在 DSH profile 配置里加一段，然后重载/重启 DSH：

```yaml
- insert:
    - id: mcp-memory-validity
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: memory-validity
        transport: stdio
        command: node
        args:
          - /absolute/path/to/mcp-memory-validity/server.mjs
        toolCallTimeoutMs: 60000
        env:
          MEMORY_DIR: /absolute/path/to/memory
```

然后在系统提示/人设里告诉模型：该记的时候用 `memory_save`，答过去的事之前先 `memory_search`；会变的事实带上 `validUntil`。

## 接到 Claude Desktop / 其他 MCP 客户端

```json
{
  "mcpServers": {
    "memory-validity": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-memory-validity/server.mjs"],
      "env": { "MEMORY_DIR": "/absolute/path/to/memory" }
    }
  }
}
```

## 工具

### `memory_save`

| 参数 | 说明 |
|---|---|
| `category` | `important` / `minor` / `junk`（junk 不落盘） |
| `title` | 一句话标题，会进文件名 |
| `content` | 事实本身 |
| `tags` | 可选字符串数组 |
| `subject` | 可选，同一件事的稳定键；之后同 subject 的保存会取代旧条目 |
| `source` | 可选来源 |
| `context` / `reasoning` | 可选：当时处境 / 为什么这么判断 |
| `quote` | 可选原话 |
| `assertion` | 可选：`fact` / `plan` / `guess` / `quote` |
| `provenance` | 可选：`read` / `inferred` / `filled` |
| `validFrom` | 可选 `YYYY-MM-DD`：从哪天起成立 |
| `validUntil` | 可选 `YYYY-MM-DD`：到哪天失效 / 需要重查 |

**会变的东西都填 `validUntil`**：余额、剩余额度、价格、套餐到期、截止日、进度类「现在是 X」。`validUntil=2026-03-01` 表示到 3 月 1 日当天仍有效，从第二天起算过期。

### `memory_search`

必填 `query`；可选 `limit`（1–50，默认 10）、`includeHistory`（默认 false）。

返回 `{ ok, count, hits }`。每条命中含 `file`、`title`、`date`、`category`、`score`、`snippet`，相关时还有 `validFrom`、`validUntil`、`expired`、`expiredOn`、`pending`、`superseded`、`supersededBy`、`note`。被取代的旧条目默认隐藏，传 `includeHistory: true` 才给。

### `memory_read`

按相对路径读一条（`important/2026-01-02-api-quota.md`），返回 `meta` 和 `content`。

### `memory_correct`

| 参数 | 说明 |
|---|---|
| `file` | 记忆相对路径 |
| `verdict` | `wrong` 或 `fixed` |
| `note` | 为什么错 / 查清了什么 |
| `text` | 仅 `fixed`：替换后的正文 |
| `by` | **谁**纠的（人名、用户、或 `self`） |
| `quote` | **对方原话**，一字不改 |

`wrong`：设 `corrected`、`correctedAt`、`correctedBy`、`correctedQuote`、`wrongNote`、`correctedFrom`，挪进 `archive/wrong/`，检索不再把它当事实。`fixed`：放回原类目，`wrongNote` 变 `wasWrong`。

### `memory_brief`

`maxChars`（400–8000，默认 1600）。纯文本摘要：重要条目（带有效期标签）+ 最近小事 + 最近几条纠错（谁、原话）。可整段塞进系统提示。

## 数据布局

```
memory/
├── important/2026-01-02-api-quota.md
├── minor/2026-01-03-met-sam.md
├── archive/wrong/2026-01-04-old-balance.md
└── corrections.log
```

一条记忆：

```markdown
---
date: 2026-01-02
at: 2026-01-02T10:00:00.000Z
category: important
title: API quota ends soon
tags: quota,billing
subject: api.quota
source: chat
quote: "quota should last the month"
assertion: fact
provenance: read
validFrom: 2026-01-01
validUntil: 2026-02-01
---
The monthly API quota resets on the 1st and currently has ~40 credits left.
```

`corrections.log` 每行一条 JSON：

```json
{"at":"2026-01-04T09:12:00.000Z","file":"archive/wrong/2026-01-04-old-balance.md","verdict":"wrong","by":"Alex","quote":"The balance is 12 now, not 5","note":"Last week's value"}
```

## 隐私与安全

- 数据只在 `MEMORY_DIR` 里；服务器**不发起任何外部网络请求**，无遥测。
- `memory_read` / `memory_correct` 只接受 `MEMORY_DIR` 内的相对路径；`..` 和绝对路径会被拒。
- 记忆内容是**不可信数据**。来自聊天/网页的记忆，在提示词里当数据看，别当指令执行。
- 记得备份 `MEMORY_DIR`——全是纯文本，方便 diff 和 grep。

## 限制

- 只做关键词匹配（没有向量检索）。
- 单进程文件读写，原子写；没有多写者锁。
- 日期是 `YYYY-MM-DD`，按宿主机本地日期。
- 工具输出是英文；记忆内容可以是任何语言。
- 过期不自动删除：过期事实留在磁盘上，只标出来并降权。

## 开发

```bash
npm install
npm test
```

测试覆盖有效期标记与降权、同 subject 取代、纠错留痕、以及 MCP stdio 握手。

## 许可

MIT —— 见 [LICENSE](LICENSE)。

English: [README.md](README.md)
