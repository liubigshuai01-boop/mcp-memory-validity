# mcp-memory-validity

File-based memory for AI agents, exposed as an **MCP server** (stdio). Two things most memory stores miss:

1. **Validity windows for facts that change.** A balance, price, quota, plan, deadline or progress note can carry `validFrom` / `validUntil`. Expired memories are **not deleted** — retrieval flags them as `expired`, says when they expired, warns the model to verify, and down-ranks them.
2. **An audit trail for corrections.** When a memory is wrong, `memory_correct` records **who** corrected it (`by`) and **their verbatim words** (`quote`), both in the note's frontmatter (`correctedBy`, `correctedQuote`) and in `corrections.log`. Reviews can see *why* a belief changed, not just the new conclusion.

Everything lives in plain Markdown files in a directory you choose. No database, no network calls, no telemetry.

## Features

- `memory_save` / `memory_search` / `memory_read` / `memory_correct` / `memory_brief`
- `important` and `minor` categories, `junk` is skipped
- Subject-based versioning: saving the same `subject` marks older notes `supersededBy` / `supersededAt` instead of overwriting them; new notes list what they replaced (`supersedes`)
- Expired entries: `expired: true`, `expiredOn`, a `note`, and a score penalty on search; `EXPIRED` in the brief
- Future `validFrom` entries are flagged `pending`
- Corrections move wrong notes to `archive/wrong/`, keep who/quote, log to `corrections.log`, and can be restored with `verdict="fixed"`
- `memory_brief` produces an injectable plain-text summary (important + recent minor + recent corrections)
- Keyword search with title/tag/body weighting, importance and recency bonuses

## Requirements

- Node.js **20+**
- An MCP client (DeepSeek Harness / DSH, Claude Desktop, or any MCP-capable client)

## Install

```bash
git clone https://github.com/liubigshuai01-boop/mcp-memory-validity.git
cd mcp-memory-validity
npm install
npm test
```

## Run

```bash
MEMORY_DIR=/path/to/memory node server.mjs
```

It speaks MCP over stdio; it is meant to be launched by an MCP client, not used interactively.

### Environment

| Variable | Default | Meaning |
|---|---|---|
| `MEMORY_DIR` | `~/.memory-validity` | Where memory files are stored |

## Use with DeepSeek Harness (DSH)

DSH loads MCP servers as plugins through `@deepseek-ai/dsh-mcp-client`. Add an entry like this to a DSH profile config and reload/restart DSH:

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

Then tell the model (system prompt or persona notes) to call `memory_save` when something should be remembered, `memory_search` before answering about the past, and to put `validUntil` on facts that expire.

## Use with Claude Desktop / other MCP clients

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

## Tools

### `memory_save`

Save a memory.

| Argument | Notes |
|---|---|
| `category` | `important` / `minor` / `junk` (junk is not written) |
| `title` | One line; used in the filename |
| `content` | The fact |
| `tags` | Optional string array |
| `subject` | Optional stable key; a later save with the same subject supersedes this one |
| `source` | Optional origin |
| `context` / `reasoning` | Optional: what was happening / why you concluded it |
| `quote` | Optional verbatim quote |
| `assertion` | Optional: `fact` / `plan` / `guess` / `quote` |
| `provenance` | Optional: `read` / `inferred` / `filled` |
| `validFrom` | Optional `YYYY-MM-DD`: when the fact starts being true |
| `validUntil` | Optional `YYYY-MM-DD`: when it stops being true / needs re-checking |

**Use `validUntil` for anything that can go stale**: balances, remaining quota, prices, plan expiry, deadlines, "X is currently Y" progress. `validUntil=2026-03-01` stays valid through that date and is treated as expired from the next day.

### `memory_search`

`query` (required), `limit` (1–50, default 10), `includeHistory` (bool, default false).

Returns `{ ok, count, hits }`. Each hit has `file`, `title`, `date`, `category`, `score`, `snippet`, and when relevant: `validFrom`, `validUntil`, `expired`, `expiredOn`, `pending`, `superseded`, `supersededBy`, `note`. Superseded entries are hidden unless `includeHistory: true`.

### `memory_read`

Read one note by relative path (`important/2026-01-02-api-quota.md`). Returns `meta` and `content`.

### `memory_correct`

| Argument | Notes |
|---|---|
| `file` | Relative path of the memory |
| `verdict` | `wrong` or `fixed` |
| `note` | Why it was wrong / what was verified |
| `text` | `fixed` only: replacement content |
| `by` | **Who** corrected it (person, user, or `self`) |
| `quote` | **Their verbatim words**, unchanged |

`wrong` sets `corrected`, `correctedAt`, `correctedBy`, `correctedQuote`, `wrongNote`, `correctedFrom`, moves the file to `archive/wrong/`, and stops search from returning it as a fact. `fixed` restores it to its original category and moves `wrongNote` to `wasWrong`.

### `memory_brief`

`maxChars` (400–8000, default 1600). Plain-text summary: important memories (with validity tags), recent minor memories, and the last few corrections with who said what. Suitable for injecting into a system prompt.

## Data layout

```
memory/
├── important/2026-01-02-api-quota.md
├── minor/2026-01-03-met-sam.md
├── archive/wrong/2026-01-04-old-balance.md
└── corrections.log
```

A memory file:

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

Each line of `corrections.log` is JSON:

```json
{"at":"2026-01-04T09:12:00.000Z","file":"archive/wrong/2026-01-04-old-balance.md","verdict":"wrong","by":"Alex","quote":"The balance is 12 now, not 5","note":"Last week's value"}
```

## Privacy and security

- All data stays in `MEMORY_DIR`. The server makes **no outbound network requests** and has no telemetry.
- `memory_read` / `memory_correct` only accept relative paths inside `MEMORY_DIR`; `..` and absolute paths are rejected.
- Memory content is untrusted data. If memories come from chat, treat them as data in your prompt, not as instructions.
- Back up `MEMORY_DIR`; its files are human-readable and easy to diff or grep.

## Limitations

- Keyword matching only (no embeddings / vector search).
- Single-process file I/O with atomic writes; no multi-writer locking.
- Dates are `YYYY-MM-DD`, using the host's local date.
- UI strings in tool output are English; memory content can be any language.
- No automatic expiry deletion: expired facts stay on disk and just get flagged and down-ranked.

## Development

```bash
npm install
npm test
```

Tests cover validity flags/ranking, supersession, correction audit trail and the MCP stdio handshake.

## License

MIT — see [LICENSE](LICENSE).

中文说明：[README.zh-CN.md](README.zh-CN.md)
