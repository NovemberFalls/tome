/**
 * `AnthropicApiClient` — a `ModelClient` over the Anthropic Messages API.
 * NODE-ONLY by convention (reads `process.env.ANTHROPIC_API_KEY`), though it
 * uses only the built-in `fetch`. This is the BYO-API-key path; the user will
 * only live-test the Claude CLI, so this just needs to compile + be unit-shaped.
 *
 * POST https://api.anthropic.com/v1/messages
 *   headers: x-api-key, anthropic-version, content-type
 *   body: { model, max_tokens, system, messages:[{role:"user",content}] }
 * The model text is the concatenation of `content[].text` blocks; token usage
 * is in `usage.input_tokens` / `usage.output_tokens`.
 */

import type { ModelClient, ModelUsage } from "../core/narrate.js";

const DEFAULT_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 8192;

export interface AnthropicApiOptions {
  /** API key (defaults to `process.env.ANTHROPIC_API_KEY`). */
  apiKey?: string;
  /** Endpoint override (for proxies/gateways). */
  baseUrl?: string;
  /** Max output tokens (default 8192). */
  maxTokens?: number;
  /** Injectable fetch (defaults to the global) — handy for tests. */
  fetchImpl?: typeof fetch;
}

interface AnthropicResponse {
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export class AnthropicApiClient implements ModelClient {
  private readonly apiKey: string | undefined;
  private readonly url: string;
  private readonly maxTokens: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: AnthropicApiOptions = {}) {
    this.apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
    this.url = opts.baseUrl ?? DEFAULT_URL;
    this.maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async complete(req: {
    system: string;
    prompt: string;
    model: string;
  }): Promise<{ text: string; usage?: ModelUsage }> {
    if (!this.apiKey) {
      throw new Error(
        "Anthropic API call failed — no API key. Set ANTHROPIC_API_KEY or pass { apiKey }.",
      );
    }

    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: req.model,
        max_tokens: this.maxTokens,
        system: req.system,
        messages: [{ role: "user", content: req.prompt }],
      }),
    });

    if (!res.ok) {
      const body = await safeText(res);
      throw new Error(
        `Anthropic API call failed — HTTP ${res.status} ${res.statusText}${body ? `: ${body.slice(0, 500)}` : ""}`,
      );
    }

    const data = (await res.json()) as AnthropicResponse;
    const text = (data.content ?? [])
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join("");

    return {
      text,
      usage: data.usage
        ? {
            inputTokens: data.usage.input_tokens,
            outputTokens: data.usage.output_tokens,
          }
        : undefined,
    };
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}
