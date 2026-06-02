/**
 * Unit-shape tests for the two HTTP ModelClients (Anthropic + OpenAI-compatible).
 * NO live calls — `fetchImpl` is injected. We assert request shape + response
 * mapping (text extraction + usage), and the error path on a non-OK response.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { AnthropicApiClient } from "./narrate/anthropic.js";
import { OpenAICompatibleClient } from "./narrate/openai.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("AnthropicApiClient posts the right shape and maps text + usage", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    seenUrl = String(url);
    seenInit = init;
    return jsonResponse({
      content: [
        { type: "text", text: '{"blocks":[]}' },
        { type: "text", text: "" },
      ],
      usage: { input_tokens: 1200, output_tokens: 300 },
    });
  }) as typeof fetch;

  const client = new AnthropicApiClient({ apiKey: "sk-test", fetchImpl });
  const res = await client.complete({ system: "S", prompt: "P", model: "claude-opus-4-8" });

  assert.match(seenUrl, /\/v1\/messages$/);
  const headers = seenInit?.headers as Record<string, string>;
  assert.equal(headers["x-api-key"], "sk-test");
  assert.ok(headers["anthropic-version"], "anthropic-version header set");
  const sent = JSON.parse(String(seenInit?.body));
  assert.equal(sent.model, "claude-opus-4-8");
  assert.equal(sent.system, "S");
  assert.equal(sent.messages[0].content, "P");

  assert.equal(res.text, '{"blocks":[]}');
  assert.equal(res.usage?.inputTokens, 1200);
  assert.equal(res.usage?.outputTokens, 300);
});

test("AnthropicApiClient throws a clear error with no API key", async () => {
  const prev = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const client = new AnthropicApiClient({ fetchImpl: (async () => jsonResponse({})) as typeof fetch });
    await assert.rejects(
      () => client.complete({ system: "S", prompt: "P", model: "m" }),
      /no API key/,
    );
  } finally {
    if (prev !== undefined) process.env.ANTHROPIC_API_KEY = prev;
  }
});

test("AnthropicApiClient surfaces an HTTP error", async () => {
  const fetchImpl = (async () => jsonResponse({ error: "boom" }, 429)) as typeof fetch;
  const client = new AnthropicApiClient({ apiKey: "k", fetchImpl });
  await assert.rejects(
    () => client.complete({ system: "S", prompt: "P", model: "m" }),
    /HTTP 429/,
  );
});

test("OpenAICompatibleClient posts system+user and maps content + usage", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    seenUrl = String(url);
    seenInit = init;
    return jsonResponse({
      choices: [{ message: { content: '{"blocks":[]}' } }],
      usage: { prompt_tokens: 800, completion_tokens: 120 },
    });
  }) as typeof fetch;

  const client = new OpenAICompatibleClient({
    baseUrl: "http://localhost:11434/v1/",
    apiKey: "local",
    fetchImpl,
  });
  const res = await client.complete({ system: "S", prompt: "P", model: "llama3" });

  // Trailing slash on baseUrl is normalised; endpoint is appended once.
  assert.equal(seenUrl, "http://localhost:11434/v1/chat/completions");
  const sent = JSON.parse(String(seenInit?.body));
  assert.equal(sent.messages[0].role, "system");
  assert.equal(sent.messages[1].role, "user");
  assert.equal(sent.model, "llama3");

  assert.equal(res.text, '{"blocks":[]}');
  assert.equal(res.usage?.inputTokens, 800);
  assert.equal(res.usage?.outputTokens, 120);
});

test("OpenAICompatibleClient surfaces an HTTP error", async () => {
  const fetchImpl = (async () => jsonResponse({ error: "nope" }, 500)) as typeof fetch;
  const client = new OpenAICompatibleClient({ baseUrl: "http://x/v1", fetchImpl });
  await assert.rejects(
    () => client.complete({ system: "S", prompt: "P", model: "m" }),
    /HTTP 500/,
  );
});
