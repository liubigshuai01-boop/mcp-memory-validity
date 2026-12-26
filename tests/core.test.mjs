import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from '../core.mjs';

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-core-'));
  return { dir, store: createMemoryStore({ dir }) };
}

test('dated facts: expired entries are flagged, noted and down-ranked', () => {
  const { dir, store } = tmpStore();
  try {
    const expired = store.saveMemory({
      category: 'important', title: 'API quota (old)', content: 'The quota has 40 credits left',
      tags: ['quota'], validFrom: '2000-01-01', validUntil: '2000-02-01',
    });
    const current = store.saveMemory({
      category: 'important', title: 'API quota (now)', content: 'The quota has 40 credits left',
      tags: ['quota'], validFrom: '2000-01-01', validUntil: '2999-12-31',
    });
    assert.equal(expired.ok, true);
    assert.equal(current.ok, true);

    const r = store.searchMemory({ query: 'quota', limit: 10 });
    const e = r.hits.find((h) => h.file === expired.file);
    const c = r.hits.find((h) => h.file === current.file);
    assert.ok(e && c, 'both memories should be found');
    assert.equal(e.expired, true);
    assert.equal(e.expiredOn, '2000-02-01');
    assert.match(e.note, /validUntil 2000-02-01 has passed/);
    assert.equal(c.expired, undefined);
    assert.equal(c.validUntil, '2999-12-31');
    assert.ok(e.score < c.score, `expired score ${e.score} should be lower than ${c.score}`);

    const brief = store.buildBrief();
    assert.match(brief, /EXPIRED 2000-02-01/);
    assert.match(brief, /valid until 2999-12-31/);
    assert.ok(fs.existsSync(path.join(dir, 'important', path.basename(expired.file))));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('subject versioning: same subject supersedes, history hidden unless asked', () => {
  const { dir, store } = tmpStore();
  try {
    const a = store.saveMemory({ category: 'important', title: 'Plan A', content: 'The plan is A', subject: 'plan.current' });
    const b = store.saveMemory({ category: 'important', title: 'Plan B', content: 'The plan is B', subject: 'plan.current' });
    assert.deepEqual(b.superseded, [a.file]);

    const oldMeta = store.readMemory({ file: a.file }).meta;
    assert.equal(oldMeta.supersededBy, b.file);
    assert.ok(oldMeta.supersededAt);
    assert.match(store.readMemory({ file: b.file }).meta.supersedes, /Plan-A\.md/);

    const current = store.searchMemory({ query: 'plan' });
    assert.equal(current.hits.length, 1);
    assert.equal(current.hits[0].file, b.file);

    const history = store.searchMemory({ query: 'plan', includeHistory: true });
    assert.equal(history.hits.length, 2);
    const h = history.hits.find((x) => x.file === a.file);
    assert.equal(h.superseded, true);
    assert.equal(h.supersededBy, b.file);
    assert.match(h.note, /superseded by/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('corrections keep who said it and their verbatim words', () => {
  const { dir, store } = tmpStore();
  try {
    const m = store.saveMemory({ category: 'important', title: 'Balance', content: 'The balance is 5', subject: 'account.balance' });
    const c = store.correctMemory({
      file: m.file, verdict: 'wrong', note: 'It was last week’s value',
      by: 'Alex', quote: 'The balance is 12 now, not 5',
    });
    assert.equal(c.ok, true);
    assert.match(c.file, /^archive\/wrong\//);

    const archived = store.readMemory({ file: c.file });
    assert.equal(archived.meta.corrected, 'wrong');
    assert.equal(archived.meta.correctedBy, 'Alex');
    assert.equal(archived.meta.correctedQuote, 'The balance is 12 now, not 5');
    assert.equal(archived.meta.wrongNote, 'It was last week’s value');

    const log = fs.readFileSync(path.join(dir, 'corrections.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(log.at(-1).by, 'Alex');
    assert.equal(log.at(-1).quote, 'The balance is 12 now, not 5');
    assert.equal(log.at(-1).verdict, 'wrong');

    assert.equal(store.searchMemory({ query: 'balance' }).count, 0);
    const brief = store.buildBrief();
    assert.match(brief, /Corrected before/);
    assert.match(brief, /Alex/);
    assert.match(brief, /The balance is 12 now, not 5/);

    // Later it turns out the entry was right: restore it with corrected content.
    const f = store.correctMemory({ file: c.file, verdict: 'fixed', note: 'Confirmed', text: 'The balance is 12' });
    assert.equal(f.ok, true);
    assert.match(f.file, /^important\//);
    const restored = store.readMemory({ file: f.file });
    assert.equal(restored.meta.corrected, 'fixed');
    assert.equal(restored.meta.category, 'important');
    assert.equal(restored.meta.wasWrong, 'It was last week’s value');
    assert.equal(store.searchMemory({ query: 'balance' }).count, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('input validation', () => {
  const { dir, store } = tmpStore();
  try {
    assert.throws(() => store.saveMemory({ category: 'minor', title: 'x', content: 'y', validFrom: 'tomorrow' }), /validFrom must be YYYY-MM-DD/);
    assert.throws(() => store.saveMemory({ category: 'minor', title: 'x', content: 'y', validFrom: '2026-02-02', validUntil: '2026-01-01' }), /validUntil cannot be earlier/);
    assert.throws(() => store.saveMemory({ category: 'minor', title: 'x', content: '   ' }), /content is required/);
    assert.deepEqual(store.saveMemory({ category: 'junk', title: 'x', content: 'y' }), { ok: true, skipped: true, note: 'junk is not written' });
    assert.throws(() => store.readMemory({ file: '../secret' }), /relative path/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
