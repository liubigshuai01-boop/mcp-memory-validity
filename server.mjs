#!/usr/bin/env node
// mcp-memory-validity — MCP server (stdio)
//
// Tools:
//   memory_save     write a memory (with optional validity window)
//   memory_search   keyword search; expired entries flagged + down-ranked
//   memory_read     read one memory by relative path
//   memory_correct  mark wrong / restore; records who + verbatim words
//   memory_brief    short injectable summary
//
// Config: MEMORY_DIR (default ~/.memory-validity)

import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from './core.mjs';

const MEMORY_DIR = process.env.MEMORY_DIR || path.join(os.homedir(), '.memory-validity');
const store = createMemoryStore({ dir: MEMORY_DIR });

const json = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const fail = (error) => ({
  content: [{ type: 'text', text: JSON.stringify({ ok: false, error: String(error?.message ?? error) }) }],
  isError: true,
});

async function serve() {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const { z } = await import('zod');

  const server = new McpServer({ name: 'memory-validity', version: '0.1.0' });

  server.registerTool(
    'memory_save',
    {
      title: 'Save a memory (with optional validity window)',
      description:
        'Write a durable memory to the local memory directory as a Markdown note. ' +
        'Use category=important for identity/preferences/commitments/long projects, minor for day-to-day events, junk to skip writing. ' +
        'If the fact can change over time (balance, price, quota, plan, deadline, progress), set validUntil (YYYY-MM-DD) and optionally validFrom. ' +
        'Expired facts are flagged on retrieval, not deleted. ' +
        'If the same subject already exists, older entries are marked superseded rather than overwritten.',
      inputSchema: {
        category: z.enum(['important', 'minor', 'junk']).describe('important / minor / junk (junk is not written)'),
        title: z.string().describe('One-line title; used as the filename'),
        content: z.string().describe('The fact itself'),
        tags: z.array(z.string()).optional().describe('Search tags'),
        subject: z.string().optional().describe('Stable key for the same fact (e.g. api.quota); new entries supersede old ones'),
        source: z.string().optional().describe('Where this came from (chat id, file, URL, …)'),
        context: z.string().optional().describe('Surrounding situation at the time'),
        reasoning: z.string().optional().describe('Why you concluded this'),
        quote: z.string().optional().describe('A verbatim quote worth keeping'),
        assertion: z.enum(['fact', 'plan', 'guess', 'quote']).optional().describe('fact = happened/verified; plan = intended; guess = inferred; quote = reported speech'),
        provenance: z.string().optional().describe('read | inferred | filled'),
        validFrom: z.string().optional().describe('When the fact starts being true (YYYY-MM-DD)'),
        validUntil: z.string().optional().describe('When the fact stops being true / needs re-checking (YYYY-MM-DD)'),
      },
    },
    async (args) => {
      try { return json(store.saveMemory(args)); } catch (e) { return fail(e); }
    }
  );

  server.registerTool(
    'memory_search',
    {
      title: 'Search memories',
      description:
        'Keyword search over saved memories. ' +
        'Entries whose validUntil has passed come back with expired=true, a note, and a lower score — verify before treating them as current. ' +
        'Superseded entries are hidden unless includeHistory=true.',
      inputSchema: {
        query: z.string().describe('Keywords'),
        limit: z.number().int().min(1).max(50).optional().describe('Max results (default 10)'),
        includeHistory: z.boolean().optional().describe('Include superseded entries (marked supersededBy)'),
      },
    },
    async (args) => {
      try { return json(store.searchMemory(args)); } catch (e) { return fail(e); }
    }
  );

  server.registerTool(
    'memory_read',
    {
      title: 'Read one memory',
      description: 'Read a memory file by its relative path, returning frontmatter and content.',
      inputSchema: {
        file: z.string().describe('Relative path, e.g. important/2026-01-02-api-quota.md'),
      },
    },
    async (args) => {
      try {
        const r = store.readMemory(args);
        return r.ok ? json(r) : fail(r.error);
      } catch (e) { return fail(e); }
    }
  );

  server.registerTool(
    'memory_correct',
    {
      title: 'Correct a memory (keep an audit trail)',
      description:
        'verdict="wrong": mark the memory wrong. It is moved to archive/wrong, search stops treating it as a fact, and the note records who corrected it (by) and their verbatim words (quote). ' +
        'verdict="fixed": the entry was actually right — restore it to its original category (optionally replace its content with text). ' +
        'file is the relative path (e.g. important/....md).',
      inputSchema: {
        file: z.string().describe('Relative path of the memory'),
        verdict: z.enum(['wrong', 'fixed']).describe('wrong = this memory is incorrect; fixed = it turned out to be correct'),
        note: z.string().optional().describe('Why it was wrong / what was verified'),
        text: z.string().optional().describe('verdict=fixed only: new content to write'),
        by: z.string().optional().describe('Who corrected it (person, user, or "self")'),
        quote: z.string().optional().describe('Their verbatim words, unchanged — this is the point of the audit trail'),
      },
    },
    async (args) => {
      try { return json(store.correctMemory(args)); } catch (e) { return fail(e); }
    }
  );

  server.registerTool(
    'memory_brief',
    {
      title: 'Memory brief',
      description:
        'Short plain-text summary: important memories, recent minor ones, validity tags, and recent corrections (with who/what they said). ' +
        'Suitable for injecting into a system prompt.',
      inputSchema: {
        maxChars: z.number().int().min(400).max(8000).optional().describe('Maximum length in characters (default 1600)'),
      },
    },
    async ({ maxChars } = {}) => {
      try { return { content: [{ type: 'text', text: store.buildBrief({ maxChars }) }] }; } catch (e) { return fail(e); }
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[memory-validity] ready (dir: ${MEMORY_DIR})`);
}

serve().catch((e) => {
  console.error('[memory-validity] fatal:', e?.message ?? e);
  process.exit(1);
});
