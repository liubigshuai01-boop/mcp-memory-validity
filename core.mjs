// mcp-memory-validity — core store
//
// File-based agent memory with two things most memory stores miss:
//   1. validity windows for facts that change (validFrom / validUntil)
//   2. an audit trail for corrections (who corrected it + their verbatim words)
//
// Every memory is a plain Markdown file with a small frontmatter. No database,
// no network, no telemetry.

import fs from 'node:fs';
import path from 'node:path';

const CATEGORIES = new Set(['important', 'minor']);
const ASSERTIONS = new Set(['fact', 'plan', 'guess', 'quote']);
const PROVENANCES = new Set(['read', 'inferred', 'filled']);

const HEAD_ORDER = [
  'date', 'at', 'category', 'title', 'tags', 'subject', 'source', 'quote',
  'assertion', 'provenance', 'validFrom', 'validUntil',
  'supersedes', 'supersededBy', 'supersededAt',
  'corrected', 'correctedAt', 'correctedBy', 'correctedQuote', 'correctedFrom',
  'wrongNote', 'fixedAt', 'fixedNote', 'wasWrong',
];

const pad2 = (n) => String(n).padStart(2, '0');
const dateOnly = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function parseFront(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const meta = {};
  let body = text;
  if (m) {
    body = text.slice(m[0].length);
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^(\w+):\s*(.*)$/.exec(line);
      if (kv) meta[kv[1]] = kv[2];
    }
  }
  return { meta, body };
}

function oneLine(v) {
  return String(v ?? '').replace(/\r?\n/g, ' ').trim();
}

function serializeEntry(meta, body) {
  const lines = ['---'];
  const seen = new Set();
  for (const k of HEAD_ORDER) {
    const v = meta[k];
    if (v === undefined || v === null || oneLine(v) === '') continue;
    lines.push(`${k}: ${oneLine(v)}`);
    seen.add(k);
  }
  for (const [k, v] of Object.entries(meta)) {
    if (seen.has(k) || v === undefined || v === null || oneLine(v) === '') continue;
    if (!/^\w+$/.test(k)) continue;
    lines.push(`${k}: ${oneLine(v)}`);
  }
  lines.push('---', '');
  return lines.join('\n') + String(body || '').replace(/^\n+/, '');
}

function slugify(text) {
  const s = String(text || '')
    .trim()
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, '-')
    .slice(0, 60);
  return s || 'memory';
}

function clip(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : t.slice(0, max) + '…';
}

function previewOf(body) {
  return clip(String(body || '').replace(/^\s+|\s+$/g, ''), 120);
}

function snippetOf(body, terms) {
  const text = String(body || '').replace(/\s+/g, ' ');
  for (const t of terms) {
    const i = text.toLowerCase().indexOf(String(t).toLowerCase());
    if (i >= 0) {
      const a = Math.max(0, i - 40);
      const b = Math.min(text.length, i + 120);
      return (a > 0 ? '…' : '') + text.slice(a, b).trim() + (b < text.length ? '…' : '');
    }
  }
  return clip(text, 160);
}

function normalizeRel(file) {
  let rel = String(file || '').trim().replace(/\\/g, '/');
  if (!rel) throw new Error('file is required (relative to the memory dir, e.g. important/2026-01-02-foo.md)');
  rel = rel.replace(/^\.\//, '');
  if (path.isAbsolute(rel) || rel.split('/').includes('..')) throw new Error('file must be a relative path inside the memory dir');
  return rel;
}

export function createMemoryStore({ dir, now = () => new Date() } = {}) {
  if (!dir) throw new Error('memory dir is required');
  const ROOT = path.resolve(dir);
  const DIRS = {
    important: path.join(ROOT, 'important'),
    minor: path.join(ROOT, 'minor'),
    archiveWrong: path.join(ROOT, 'archive', 'wrong'),
  };
  const CORRECTION_LOG = path.join(ROOT, 'corrections.log');

  const today = () => dateOnly(now());
  const relOf = (full) => path.relative(ROOT, full).split(path.sep).join('/');

  function writeAtomic(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  }

  function readEntry(full) {
    const raw = fs.readFileSync(full, 'utf8');
    const { meta, body } = parseFront(raw);
    return { meta, body, raw };
  }

  function uniquePath(dir, base) {
    let file = path.join(dir, `${base}.md`);
    let i = 2;
    while (fs.existsSync(file)) {
      file = path.join(dir, `${base}-${i}.md`);
      i += 1;
      if (i > 999) throw new Error('too many files with the same name');
    }
    return file;
  }

  function normDate(value, name) {
    const s = String(value || '').trim();
    if (!s) return '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`${name} must be YYYY-MM-DD`);
    const [y, m, d] = s.split('-').map(Number);
    const probe = new Date(y, m - 1, d);
    if (probe.getFullYear() !== y || probe.getMonth() !== m - 1 || probe.getDate() !== d) {
      throw new Error(`${name} is not a valid date`);
    }
    return s;
  }

  function appendLog(row) {
    try {
      fs.mkdirSync(ROOT, { recursive: true });
      fs.appendFileSync(CORRECTION_LOG, JSON.stringify(row) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  // ── save ────────────────────────────────────────────────────────────────
  function saveMemory({
    category = 'minor', title, content, tags = [], subject = '', source = '',
    context = '', reasoning = '', quote = '', assertion = '', provenance = '',
    validFrom = '', validUntil = '',
  } = {}) {
    const cat = String(category || 'minor').trim();
    if (cat === 'junk') return { ok: true, skipped: true, note: 'junk is not written' };
    if (!CATEGORIES.has(cat)) throw new Error("category must be 'important', 'minor' or 'junk'");

    const bodyText = String(content ?? '').trim();
    if (!bodyText) throw new Error('content is required');
    const titleSafe = oneLine(title).slice(0, 120);
    if (!titleSafe) throw new Error('title is required');

    const vf = normDate(validFrom, 'validFrom');
    const vu = normDate(validUntil, 'validUntil');
    if (vf && vu && vu < vf) throw new Error('validUntil cannot be earlier than validFrom');

    const tagList = (Array.isArray(tags) ? tags : [tags]).map((t) => oneLine(t)).filter(Boolean);
    const subjectClean = oneLine(subject).slice(0, 80);
    const assertionClean = ASSERTIONS.has(oneLine(assertion).toLowerCase()) ? oneLine(assertion).toLowerCase() : '';
    const provenanceClean = PROVENANCES.has(oneLine(provenance).toLowerCase()) ? oneLine(provenance).toLowerCase() : '';

    // Same-subject facts are versioned, not overwritten: the old note stays and
    // points at the new one, the new one lists what it replaced.
    const superseded = [];
    if (subjectClean) {
      for (const key of ['important', 'minor']) {
        if (!fs.existsSync(DIRS[key])) continue;
        for (const f of fs.readdirSync(DIRS[key])) {
          if (!f.endsWith('.md')) continue;
          const full = path.join(DIRS[key], f);
          let meta = {};
          try { meta = readEntry(full).meta; } catch { continue; }
          if (oneLine(meta.subject).toLowerCase() !== subjectClean.toLowerCase()) continue;
          if (oneLine(meta.supersededBy)) continue;
          superseded.push(relOf(full));
        }
      }
    }

    const file = uniquePath(DIRS[cat], `${today()}-${slugify(titleSafe)}`);
    const rel = relOf(file);
    const parts = [bodyText];
    if (oneLine(context)) parts.push(`**Context**: ${oneLine(context)}`);
    if (oneLine(reasoning)) parts.push(`**Reasoning**: ${oneLine(reasoning)}`);
    if (oneLine(quote)) parts.push(`**Quote**: ${oneLine(quote)}`);

    const meta = {
      date: today(),
      at: now().toISOString(),
      category: cat,
      title: titleSafe,
      tags: tagList.join(','),
      subject: subjectClean,
      source: oneLine(source).slice(0, 200),
      quote: oneLine(quote).slice(0, 500),
      assertion: assertionClean,
      provenance: provenanceClean,
      validFrom: vf,
      validUntil: vu,
      supersedes: superseded.join(', '),
    };
    writeAtomic(file, serializeEntry(meta, parts.join('\n\n')) + '\n');

    if (superseded.length) {
      const stamp = now().toISOString();
      for (const oldRel of superseded) {
        try {
          const full = path.join(ROOT, oldRel);
          const e = readEntry(full);
          e.meta.supersededBy = rel;
          e.meta.supersededAt = stamp;
          writeAtomic(full, serializeEntry(e.meta, e.body));
        } catch {}
      }
    }

    return { ok: true, file: rel, ...(superseded.length ? { superseded } : {}) };
  }

  // ── search ──────────────────────────────────────────────────────────────
  function searchMemory({ query, limit = 10, includeHistory = false } = {}) {
    const q = String(query || '').trim();
    if (!q) throw new Error('query is required');
    const terms = q.toLowerCase().split(/[\s,，、。！？!?;；：:]+/).filter(Boolean);
    if (!terms.length) throw new Error('query is required');
    const todayStr = today();
    const hits = [];

    for (const cat of ['important', 'minor']) {
      if (!fs.existsSync(DIRS[cat])) continue;
      for (const f of fs.readdirSync(DIRS[cat])) {
        if (!f.endsWith('.md')) continue;
        const full = path.join(DIRS[cat], f);
        let e;
        try { e = readEntry(full); } catch { continue; }
        const m = e.meta;
        if (oneLine(m.corrected) === 'wrong') continue;

        const title = oneLine(m.title).toLowerCase();
        const tags = oneLine(m.tags).toLowerCase();
        const body = String(e.body || '').toLowerCase();
        let score = 0;
        for (const t of terms) {
          if (title.includes(t)) score += 6;
          if (tags.includes(t)) score += 3;
          if (body.includes(t)) score += 1;
        }
        if (score <= 0) continue;

        const sup = oneLine(m.supersededBy);
        if (sup && !includeHistory) continue;
        if (sup) score *= 0.8;

        const at = Date.parse(oneLine(m.at) || '');
        const ageDays = Number.isFinite(at) ? Math.max(0, (now().getTime() - at) / 86400000) : 0;
        score += Math.max(0, 3 - ageDays / 30);
        if (cat === 'important') score += 2;

        const vf = oneLine(m.validFrom);
        const vu = oneLine(m.validUntil);
        const notes = [];
        if (vu && vu < todayStr) {
          score *= 0.65;
          notes.push(`validUntil ${vu} has passed; verify before relying on it`);
        }
        if (vf && vf > todayStr) notes.push(`validFrom ${vf} is in the future; not in effect yet`);
        if (sup) notes.push(`superseded by ${sup}; treat as history, not current`);

        const hit = {
          category: cat,
          file: relOf(full),
          title: oneLine(m.title) || f.replace(/\.md$/, ''),
          date: oneLine(m.date),
          tags: oneLine(m.tags),
          score: Math.round(score * 10) / 10,
          snippet: snippetOf(e.body, terms),
        };
        if (vf) hit.validFrom = vf;
        if (vu) hit.validUntil = vu;
        if (vu && vu < todayStr) { hit.expired = true; hit.expiredOn = vu; }
        if (vf && vf > todayStr) hit.pending = true;
        if (sup) { hit.supersededBy = sup; hit.superseded = true; }
        if (notes.length) hit.note = notes.join('; ');
        hits.push(hit);
      }
    }

    hits.sort((a, b) => b.score - a.score);
    const n = Math.max(1, Math.min(50, Number(limit) || 10));
    const top = hits.slice(0, n);
    const out = { ok: true, count: hits.length, hits: top };
    if (hits.length > top.length) out.omittedNote = `${hits.length} matches, ${top.length} returned (raise limit or narrow the query)`;
    return out;
  }

  // ── read ────────────────────────────────────────────────────────────────
  function readMemory({ file } = {}) {
    const rel = normalizeRel(file);
    let full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      const alt = path.join(DIRS.archiveWrong, path.basename(rel));
      if (fs.existsSync(alt)) full = alt;
      else return { ok: false, error: `no such memory: ${rel}` };
    }
    const e = readEntry(full);
    return { ok: true, file: relOf(full), meta: e.meta, content: e.body.trim() };
  }

  // ── correct ─────────────────────────────────────────────────────────────
  function correctMemory({ file, verdict, note = '', text = '', by = '', quote = '' } = {}) {
    if (!['wrong', 'fixed'].includes(String(verdict))) throw new Error("verdict must be 'wrong' or 'fixed'");
    let src = path.join(ROOT, normalizeRel(file));
    if (!fs.existsSync(src)) {
      const alt = path.join(DIRS.archiveWrong, path.basename(src));
      if (fs.existsSync(alt)) src = alt;
      else return { ok: false, error: `no such memory: ${file}` };
    }

    const e = readEntry(src);
    const m = e.meta;
    const cat = CATEGORIES.has(oneLine(m.category)) ? oneLine(m.category) : 'minor';
    const at = now().toISOString();
    const byTxt = oneLine(by).slice(0, 80) || 'unspecified';
    const qTxt = oneLine(quote).slice(0, 500);
    const noteTxt = oneLine(note).slice(0, 500);

    let dst;
    if (verdict === 'wrong') {
      m.corrected = 'wrong';
      m.correctedAt = at;
      m.correctedBy = byTxt;
      if (qTxt) m.correctedQuote = qTxt;
      if (noteTxt) m.wrongNote = noteTxt;
      if (!oneLine(m.correctedFrom)) m.correctedFrom = cat;
      dst = path.join(DIRS.archiveWrong, path.basename(src));
      if (fs.existsSync(dst) && path.resolve(dst) !== path.resolve(src)) {
        dst = uniquePath(DIRS.archiveWrong, path.basename(src).replace(/\.md$/i, ''));
      }
      writeAtomic(dst, serializeEntry(m, e.body));
    } else {
      const backCat = CATEGORIES.has(oneLine(m.correctedFrom)) ? oneLine(m.correctedFrom) : cat;
      m.corrected = 'fixed';
      m.fixedAt = at;
      if (noteTxt) m.fixedNote = noteTxt;
      if (oneLine(m.wrongNote)) {
        m.wasWrong = oneLine(m.wrongNote);
        delete m.wrongNote;
      }
      delete m.correctedFrom;
      m.category = backCat;
      const newBody = String(text || '').trim() || e.body;
      dst = path.join(DIRS[backCat], path.basename(src));
      if (fs.existsSync(dst) && path.resolve(dst) !== path.resolve(src)) {
        dst = uniquePath(DIRS[backCat], path.basename(src).replace(/\.md$/i, ''));
      }
      writeAtomic(dst, serializeEntry(m, newBody));
    }

    if (path.resolve(dst) !== path.resolve(src)) fs.rmSync(src, { force: true });

    const row = {
      at,
      file: relOf(dst),
      verdict,
      by: byTxt,
      quote: qTxt,
      note: noteTxt,
    };
    const logged = appendLog(row);

    return {
      ok: true,
      file: row.file,
      verdict,
      msg: verdict === 'wrong'
        ? 'Marked wrong; moved to archive/wrong. Search will no longer return it as a fact.'
        : 'Restored to its original category.',
      ...(logged ? {} : { warning: 'could not write corrections.log' }),
    };
  }

  // ── brief ───────────────────────────────────────────────────────────────
  function readRecentCorrections(limit = 3) {
    try {
      if (!fs.existsSync(CORRECTION_LOG)) return [];
      const rows = fs.readFileSync(CORRECTION_LOG, 'utf8').trim().split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } })
        .filter((r) => r && r.verdict === 'wrong')
        .slice(-limit);
      return rows;
    } catch { return []; }
  }

  function validityTag(m) {
    const vf = oneLine(m.validFrom);
    const vu = oneLine(m.validUntil);
    const tags = [];
    if (vf) tags.push(`from ${vf}`);
    if (vu) tags.push(vu < today() ? `EXPIRED ${vu}` : `valid until ${vu}`);
    return tags.length ? ' [' + tags.join(', ') + ']' : '';
  }

  function listCategory(cat, limit) {
    if (!fs.existsSync(DIRS[cat])) return [];
    const items = [];
    for (const f of fs.readdirSync(DIRS[cat])) {
      if (!f.endsWith('.md')) continue;
      let e;
      try { e = readEntry(path.join(DIRS[cat], f)); } catch { continue; }
      if (oneLine(e.meta.supersededBy)) continue;
      items.push({ file: relOf(path.join(DIRS[cat], f)), meta: e.meta, body: e.body });
    }
    items.sort((a, b) => String(b.meta.date || '').localeCompare(String(a.meta.date || '')) || String(b.meta.at || '').localeCompare(String(a.meta.at || '')));
    return items.slice(0, limit);
  }

  function buildBrief({ maxChars = 1600 } = {}) {
    const cap = Math.max(400, Math.min(8000, Number(maxChars) || 1600));
    const imp = listCategory('important', 12);
    const min = listCategory('minor', 6);
    const lines = ['Memory brief'];

    lines.push('', imp.length ? 'Important:' : 'Important: (none yet)');
    for (const it of imp) {
      const m = it.meta;
      lines.push(`- ${oneLine(m.date) || '—'} ${oneLine(m.title) || it.file}${validityTag(m)}: ${previewOf(it.body)}`);
    }

    if (min.length) {
      lines.push('', 'Recent minor:');
      for (const it of min) {
        const m = it.meta;
        lines.push(`- ${oneLine(m.date) || '—'} ${oneLine(m.title) || it.file}${validityTag(m)}`);
      }
    }

    const corrections = readRecentCorrections(3);
    if (corrections.length) {
      lines.push('', 'Corrected before (do not repeat these as current):');
      for (const r of corrections) {
        const name = String(r.file || '').split('/').pop().replace(/\.md$/, '');
        const who = r.by && r.by !== 'unspecified' ? ` by ${r.by}` : '';
        const said = r.quote ? `: "${clip(r.quote, 80)}"` : '';
        const why = r.note ? ` (${clip(r.note, 60)})` : '';
        lines.push(`- ${name}${who}${said}${why}`);
      }
    }

    let text = lines.join('\n');
    if (text.length > cap) text = text.slice(0, cap - 1) + '…';
    return text;
  }

  return {
    dir: ROOT,
    saveMemory,
    searchMemory,
    readMemory,
    correctMemory,
    buildBrief,
  };
}

export default createMemoryStore;
