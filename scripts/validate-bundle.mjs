#!/usr/bin/env node
// Zero-dependency sanity checker for a .tome bundle.
// Not a full JSON-Schema validator — it checks the invariants that actually
// break in practice: required keys, enum values, and REFERENTIAL INTEGRITY
// (every citation/chapter/node id that is referenced actually exists).
//
// Usage: node scripts/validate-bundle.mjs <bundle.json>

import { readFileSync } from 'node:fs';

const path = process.argv[2];
if (!path) { console.error('usage: validate-bundle.mjs <bundle.json>'); process.exit(2); }

const errors = [];
const err = (m) => errors.push(m);

const bundle = JSON.parse(readFileSync(path, 'utf8'));

const LEVELS = new Set(['exec', 'contributor', 'deep']);
const BLOCK_TYPES = new Set(['heading', 'prose', 'mermaid', 'callout', 'code', 'table']);

// required top-level
for (const k of ['schemaVersion', 'generator', 'model', 'source', 'project', 'surfaces', 'book', 'citations']) {
  if (!(k in bundle)) err(`missing top-level key: ${k}`);
}
if (bundle.schemaVersion !== '1.0') err(`schemaVersion must be "1.0" (got ${bundle.schemaVersion})`);
if (bundle.project?.analogy !== 'business') err(`project.analogy must be "business"`);

const citationIds = new Set(Object.keys(bundle.citations || {}));
const chapters = bundle.book?.chapters || [];
const chapterIds = new Set(chapters.map((c) => c.id));

// chapters + blocks
for (const ch of chapters) {
  for (const k of ['id', 'order', 'businessTitle', 'status', 'blocks']) {
    if (!(k in ch)) err(`chapter ${ch.id ?? '?'}: missing ${k}`);
  }
  for (const cid of ch.citationIds || []) {
    if (!citationIds.has(cid)) err(`chapter ${ch.id}: citationIds references unknown citation "${cid}"`);
  }
  for (const b of ch.blocks || []) {
    if (!b.id) err(`chapter ${ch.id}: a block is missing id`);
    if (!BLOCK_TYPES.has(b.type)) err(`block ${b.id}: bad type "${b.type}"`);
    if (!LEVELS.has(b.level)) err(`block ${b.id}: bad level "${b.level}"`);
    if (b.citationId && !citationIds.has(b.citationId)) err(`block ${b.id}: unknown citationId "${b.citationId}"`);
    if (b.type === 'callout' && b.kind === 'why' && !b.provenance) {
      err(`block ${b.id}: a "why" callout must carry provenance`);
    }
    // inline citation markers: [text](tome:cite/<id>)
    if (typeof b.markdown === 'string') {
      for (const m of b.markdown.matchAll(/\(tome:cite\/([^)]+)\)/g)) {
        if (!citationIds.has(m[1])) err(`block ${b.id}: inline marker references unknown citation "${m[1]}"`);
      }
    }
  }
}

// maps
for (const map of bundle.maps || []) {
  const nodeIds = new Set((map.nodes || []).map((n) => n.id));
  for (const n of map.nodes || []) {
    if (n.chapterId && !chapterIds.has(n.chapterId)) err(`map ${map.id} node ${n.id}: unknown chapterId "${n.chapterId}"`);
  }
  for (const e of map.edges || []) {
    if (!nodeIds.has(e.from)) err(`map ${map.id} edge ${e.id}: "from" → unknown node "${e.from}"`);
    if (!nodeIds.has(e.to)) err(`map ${map.id} edge ${e.id}: "to" → unknown node "${e.to}"`);
  }
}

// surfaces → chapterIds
for (const s of bundle.surfaces || []) {
  for (const cid of s.chapterIds || []) {
    if (!chapterIds.has(cid)) err(`surface ${s.id}: chapterIds references unknown chapter "${cid}"`);
  }
}

if (errors.length) {
  console.error(`✗ ${errors.length} problem(s) in ${path}:`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log(`✓ ${path} is a well-formed .tome bundle (${chapters.length} chapter(s), ${citationIds.size} citation(s)).`);
