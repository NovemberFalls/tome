/**
 * `OpenAICompatibleClient` — a `ModelClient` over any OpenAI-compatible
 * `/chat/completions` endpoint (OpenAI itself, or a LOCAL model server like
 * Ollama/LM Studio/vLLM behind an OpenAI shim). This is the "local LLMs
 * supported via OpenAI-compatible endpoint config" path from the design.
 *
 * NODE-ONLY by convention (reads env), uses only built-in `fetch`. The user
 * will only live-test the Claude CLI; this just needs to compile + be
 * unit-shaped. Quality with a local model is on the operator (tier = "sketch").
 *
 * POST <baseURL>/chat/completions
 *   headers: authorization: Bearer <key>, content-type
 *   body: { model, messages:[{role:"system"},{role:"user"}] }
 * Text is `choices[0].message.content`; usage in `usage.prompt_tokens` /
 * `usage.completion_tokens`.
 */

import type { ModelClient, ModelUsage } from "../core/narrate.js";

export interface OpenAICompatibleOptions {
  /** Base URL WITHOUT a trailing `/chat/completions` (e.g. "http://localhost:11434/v1"). */
  baseUrl: string;
  /** Bearer key (defaults to `process.env.OPENAI_API_KEY`; many local servers ignore it). */
  apiKey?: string;
  /** Max output tokens, if the server honours it. */
  maxTokens?: number;
  /** Injectable fetch (defaults to the global) — handy for tests. */
  fetchImpl?: typeof fetch;
}

interface OpenAIResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class OpenAICompatibleClient implements ModelClient {
  private readonly url: string;
  private readonly apiKey: string | undefined;
  private readonly maxTokens: number | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAICompatibleOptions) {
    this.url = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    this.apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY;
    this.maxTokens = opts.maxTokens;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async complete(req: {
    system: string;
    prompt: string;
    model: string;
  }): Promise<{ text: string; usage?: ModelUsage }> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (this.apiKey) headers["authorization"] = `Bearer ${this.apiKey}`;

    const body: Record<string, unknown> = {
      model: req.model,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.prompt },
      ],
    };
    if (this.maxTokens !== undefined) body["max_tokens"] = this.maxTokens;

    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await safeText(res);
      throw new Error(
        `OpenAI-compatible call failed — HTTP ${res.status} ${res.statusText}${text ? `: ${text.slice(0, 500)}` : ""}`,
      );
    }

    const data = (await res.json()) as OpenAIResponse;
    const text = data.choices?.[0]?.message?.content ?? "";

    return {
      text,
      usage: data.usage
        ? {
            inputTokens: data.usage.prompt_tokens,
            outputTokens: data.usage.completion_tokens,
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
