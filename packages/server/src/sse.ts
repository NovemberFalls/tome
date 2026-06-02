/**
 * Minimal Server-Sent Events writer over a Node `ServerResponse`.
 *
 * SSE is the right fit for one-way live progress (scan + narration): it is plain
 * HTTP, auto-reconnects in the browser's `EventSource`, and needs no extra deps.
 * Each event is a single JSON object framed as `data: {json}\n\n`. We keep the
 * connection alive with comment pings and tear down cleanly if the client drops.
 */

import type { ServerResponse, IncomingMessage } from "node:http";

export class SseStream {
  private closed = false;

  constructor(
    private readonly res: ServerResponse,
    req: IncomingMessage,
  ) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // We are same-origin only; no CORS header is emitted on purpose.
      "X-Accel-Buffering": "no", // disable proxy buffering if one is present
    });
    // If the client disconnects, mark closed so writers stop and work can abort.
    req.on("close", () => {
      this.closed = true;
    });
    res.on("close", () => {
      this.closed = true;
    });
  }

  /** Has the client gone away? Callers should stop producing events when true. */
  get isClosed(): boolean {
    return this.closed;
  }

  /** Send one JSON event. No-op once the stream is closed. Returns false if closed. */
  send(event: unknown): boolean {
    if (this.closed) return false;
    try {
      this.res.write(`data: ${JSON.stringify(event)}\n\n`);
      return true;
    } catch {
      this.closed = true;
      return false;
    }
  }

  /** Send an SSE comment line (keep-alive ping; ignored by EventSource). */
  comment(text = ""): void {
    if (this.closed) return;
    try {
      this.res.write(`: ${text}\n\n`);
    } catch {
      this.closed = true;
    }
  }

  /** Close the stream (idempotent). */
  end(): void {
    if (this.closed) {
      try {
        this.res.end();
      } catch {
        /* already torn down */
      }
      return;
    }
    this.closed = true;
    try {
      this.res.end();
    } catch {
      /* ignore */
    }
  }
}
