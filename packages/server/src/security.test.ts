/**
 * Security-primitive tests (E-SEC4): host allowlist, token comparison, token
 * extraction. Pure functions, no I/O.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  hostAllowed,
  tokenMatches,
  extractToken,
  mintSessionToken,
} from "./security.js";

test("hostAllowed: only localhost/127.0.0.1 (optionally :port) pass", () => {
  assert.equal(hostAllowed("localhost", 8088), true);
  assert.equal(hostAllowed("localhost:8088", 8088), true);
  assert.equal(hostAllowed("127.0.0.1", 8088), true);
  assert.equal(hostAllowed("127.0.0.1:8088", 8088), true);
  // Wrong port on an explicit host → reject (odd-proxy defense).
  assert.equal(hostAllowed("127.0.0.1:9999", 8088), false);
  // Rebinding / external hosts → reject.
  assert.equal(hostAllowed("evil.example.com", 8088), false);
  assert.equal(hostAllowed("evil.example.com:8088", 8088), false);
  assert.equal(hostAllowed("0.0.0.0:8088", 8088), false);
  // Missing Host → reject.
  assert.equal(hostAllowed(undefined, 8088), false);
  assert.equal(hostAllowed("", 8088), false);
});

test("tokenMatches: exact match passes, everything else fails", () => {
  const t = mintSessionToken();
  assert.equal(tokenMatches(t, t), true);
  assert.equal(tokenMatches(t, undefined), false);
  assert.equal(tokenMatches(t, null), false);
  assert.equal(tokenMatches(t, ""), false);
  assert.equal(tokenMatches(t, t + "x"), false); // length mismatch
  assert.equal(tokenMatches(t, t.slice(0, -1) + "0"), false); // same length, wrong
});

test("mintSessionToken: 64 hex chars, unique per call", () => {
  const a = mintSessionToken();
  const b = mintSessionToken();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
});

test("extractToken: header first, then ?token= query", () => {
  assert.equal(extractToken("hdr", "qry"), "hdr");
  assert.equal(extractToken(undefined, "qry"), "qry");
  assert.equal(extractToken(["arr"], null), "arr");
  assert.equal(extractToken(undefined, null), undefined);
});
