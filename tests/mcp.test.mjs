import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, '..', 'server.mjs');

function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  return { ...env, ...extra };
}

test('MCP stdio server: list tools and save/search/correct/brief end to end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-mcp-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: cleanEnv({ MEMORY_DIR: dir }),
    stderr: 'ignore',
  });
  const client = new Client({ name: 'memory-validity-test', version: '0.0.0' });

  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(tools, ['memory_brief', 'memory_correct', 'memory_read', 'memory_save', 'memory_search']);

    const saved = JSON.parse((await client.callTool({
      name: 'memory_save',
      arguments: {
        category: 'important', title: 'API quota', content: 'The API quota has 40 credits left.',
        tags: ['quota'], subject: 'api.quota', validUntil: '2000-01-01', quote: 'quota should last the month',
      },
    })).content[0].text);
    assert.equal(saved.ok, true);
    assert.match(saved.file, /^important\//);

    const search = JSON.parse((await client.callTool({ name: 'memory_search', arguments: { query: 'quota' } })).content[0].text);
    assert.equal(search.ok, true);
    assert.equal(search.hits.length, 1);
    assert.equal(search.hits[0].expired, true);
    assert.match(search.hits[0].note, /has passed/);

    const corrected = JSON.parse((await client.callTool({
      name: 'memory_correct',
      arguments: { file: saved.file, verdict: 'wrong', note: 'stale', by: 'Alex', quote: 'quota is 12 now' },
    })).content[0].text);
    assert.equal(corrected.ok, true);
    assert.match(corrected.file, /^archive\/wrong\//);

    const after = JSON.parse((await client.callTool({ name: 'memory_search', arguments: { query: 'quota' } })).content[0].text);
    assert.equal(after.count, 0);

    const brief = (await client.callTool({ name: 'memory_brief', arguments: { maxChars: 1200 } })).content[0].text;
    assert.match(brief, /Corrected before/);
    assert.match(brief, /Alex/);
    assert.match(brief, /quota is 12 now/);

    const read = JSON.parse((await client.callTool({ name: 'memory_read', arguments: { file: corrected.file } })).content[0].text);
    assert.equal(read.ok, true);
    assert.equal(read.meta.correctedBy, 'Alex');
  } finally {
    await client.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
