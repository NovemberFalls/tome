/**
 * authGate.ts — step 2 of the launcher flow: the one-time auth gate.
 *
 * Three resolutions, all of which leave us "ready to narrate":
 *
 *   1. Subscription, already authed → a compact "Connected as <email> · Logout"
 *      banner; we proceed straight through.
 *   2. Subscription, installed-but-not-authed → a "Connect Claude" step that
 *      POSTs /api/auth/login, then re-polls /api/auth (with a Retry button)
 *      until `authed` flips true.
 *   3. BYOK → paste an Anthropic API key (stored in localStorage). Offered
 *      always ("Use an API key instead"), and forced when claude isn't installed.
 *
 * The chosen mode is persisted (store.ts), so this gate only blocks once.
 * `mountAuthGate` resolves with the active auth context the narrator needs.
 */
import type { AuthMode } from "./store.js";
import {
  getAuthMode,
  setAuthMode,
  getByokKey,
  setByokKey,
  clearAuth,
} from "./store.js";
import { apiFetch } from "./session.js";
import { clear, el } from "./dom.js";

interface AuthStatus {
  installed: boolean;
  authed: boolean;
  email?: string;
  detail?: string;
}

interface LoginResult {
  launched: boolean;
  instructions?: string;
  detail?: string;
}

/** The resolved auth context handed to the narrator. */
export interface AuthContext {
  mode: AuthMode;
  email?: string;
  /** The Anthropic API key when mode === "byok". */
  byokKey?: string;
}

export interface AuthGateResult {
  ctx: AuthContext;
  /** Wire a logout control elsewhere (e.g. topbar) → clears + re-runs the gate. */
  onLogout: (handler: () => void) => void;
}

/** Fetch current auth status from the launcher. */
export async function fetchAuth(token: string, force = false): Promise<AuthStatus> {
  const q = force ? "?force=1" : "";
  return apiFetch<AuthStatus>(`/api/auth${q}`, token);
}

/**
 * Render the auth gate into `mount` and resolve once the user is ready. Persists
 * the chosen mode so subsequent loads skip straight to "connected".
 */
export function mountAuthGate(mount: HTMLElement, token: string): Promise<AuthGateResult> {
  return new Promise<AuthGateResult>((resolve) => {
    let logoutHandler: (() => void) | null = null;
    const result: AuthGateResult = {
      ctx: { mode: "subscription" },
      onLogout: (h) => {
        logoutHandler = h;
      },
    };

    /** Done: hand back the context and let the orchestrator advance. */
    function finish(ctx: AuthContext): void {
      result.ctx = ctx;
      resolve(result);
    }

    function notifyLogout(): void {
      clearAuth();
      if (logoutHandler) logoutHandler();
    }

    async function render(): Promise<void> {
      clear(mount);
      mount.hidden = false;

      const savedMode = getAuthMode();

      // Returning BYOK user with a stored key → straight through.
      if (savedMode === "byok") {
        const key = getByokKey();
        if (key) {
          renderConnectedByok(mount, key, () => {
            notifyLogout();
            void render();
          });
          finish({ mode: "byok", byokKey: key });
          return;
        }
      }

      // Otherwise check the live subscription status.
      let status: AuthStatus;
      try {
        status = await fetchAuth(token);
      } catch {
        status = { installed: false, authed: false, detail: "Could not reach the launcher." };
      }

      if (status.authed) {
        setAuthMode("subscription");
        renderConnectedSubscription(mount, status.email, () => {
          notifyLogout();
          void render();
        });
        finish({ mode: "subscription", email: status.email });
        return;
      }

      // Not authed: offer Connect Claude (if installed) and BYOK (always).
      renderGate(mount, token, status, {
        onConnected: (email) => {
          setAuthMode("subscription");
          finish({ mode: "subscription", email });
        },
        onByok: (key) => {
          setAuthMode("byok");
          setByokKey(key);
          finish({ mode: "byok", byokKey: key });
        },
      });
    }

    void render();
  });
}

/* ── Connected banners ──────────────────────────────────────────────────── */

function renderConnectedSubscription(
  mount: HTMLElement,
  email: string | undefined,
  onLogout: () => void,
): void {
  clear(mount);
  const card = el("div", { class: "auth-card auth-connected" });
  card.append(
    el("span", { class: "auth-dot ok", "aria-hidden": "true" }),
    el("span", { class: "auth-status-text" }, [
      `Connected as ${email ?? "your Claude account"}`,
    ]),
    logoutButton(onLogout),
  );
  mount.append(card);
}

function renderConnectedByok(mount: HTMLElement, key: string, onLogout: () => void): void {
  clear(mount);
  const card = el("div", { class: "auth-card auth-connected" });
  card.append(
    el("span", { class: "auth-dot ok", "aria-hidden": "true" }),
    el("span", { class: "auth-status-text" }, [`API key ${maskKey(key)}`]),
    logoutButton(onLogout),
  );
  mount.append(card);
}

function logoutButton(onLogout: () => void): HTMLButtonElement {
  const btn = el(
    "button",
    { type: "button", class: "btn btn-small auth-logout", "aria-label": "Log out" },
    ["Logout"],
  ) as HTMLButtonElement;
  btn.addEventListener("click", onLogout);
  return btn;
}

function maskKey(key: string): string {
  if (key.length <= 10) return "••••";
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}

/* ── The gate (not yet connected) ───────────────────────────────────────── */

interface GateCallbacks {
  onConnected: (email?: string) => void;
  onByok: (key: string) => void;
}

function renderGate(
  mount: HTMLElement,
  token: string,
  status: AuthStatus,
  cb: GateCallbacks,
): void {
  clear(mount);
  const card = el("div", { class: "auth-card auth-gate" });
  card.append(el("h2", { class: "auth-title" }, ["Connect a model to narrate"]));
  card.append(
    el("p", { class: "auth-blurb" }, [
      "Tome narrates with Claude. Connect your Claude subscription, or use an Anthropic API key. This is a one-time step.",
    ]),
  );

  const live = el("p", { class: "auth-live", role: "status", "aria-live": "polite" });

  // ── Subscription path (only when claude is installed) ──
  if (status.installed) {
    const connectBtn = el(
      "button",
      { type: "button", class: "btn btn-primary" },
      ["Connect Claude"],
    ) as HTMLButtonElement;

    const retryBtn = el(
      "button",
      { type: "button", class: "btn", hidden: "" },
      ["Retry"],
    ) as HTMLButtonElement;

    let polling = false;
    async function poll(): Promise<void> {
      if (polling) return;
      polling = true;
      connectBtn.disabled = true;
      retryBtn.hidden = true;
      live.textContent = "Waiting for login… complete the sign-in in the window that opened.";
      try {
        // Re-poll /api/auth up to ~60s; the user signs in out-of-band.
        for (let i = 0; i < 30; i++) {
          await delay(2000);
          const s = await fetchAuth(token, true);
          if (s.authed) {
            live.textContent = `Connected as ${s.email ?? "your Claude account"}.`;
            cb.onConnected(s.email);
            return;
          }
        }
        live.textContent = "Still not signed in. Finish the login, then press Retry.";
        retryBtn.hidden = false;
      } finally {
        polling = false;
        connectBtn.disabled = false;
      }
    }

    connectBtn.addEventListener("click", () => {
      live.textContent = "Launching `claude login`…";
      void apiFetch<LoginResult>("/api/auth/login", token, { method: "POST" })
        .then((res) => {
          if (res.launched) {
            void poll();
          } else {
            live.textContent =
              res.instructions ?? "Run `claude login` in a terminal, then press Retry.";
            retryBtn.hidden = false;
          }
        })
        .catch(() => {
          live.textContent = "Could not start login. Run `claude login` in a terminal, then Retry.";
          retryBtn.hidden = false;
        });
    });
    retryBtn.addEventListener("click", () => void poll());

    const row = el("div", { class: "auth-actions" });
    row.append(connectBtn, retryBtn);
    card.append(row);
  } else {
    card.append(
      el("p", { class: "auth-note" }, [
        status.detail ?? "The Claude CLI is not installed. Use an Anthropic API key instead.",
      ]),
    );
  }

  card.append(live);

  // ── BYOK path (always available) ──
  const byok = renderByokForm(status.installed, cb.onByok);
  card.append(byok);

  mount.append(card);
}

/** The "Use an API key instead" form (collapsed when subscription is available). */
function renderByokForm(installed: boolean, onByok: (key: string) => void): HTMLElement {
  const details = el("details", { class: "auth-byok" });
  if (!installed) details.setAttribute("open", "");
  const summary = el("summary", { class: "auth-byok-summary" }, ["Use an API key instead"]);
  details.append(summary);

  const form = el("div", { class: "auth-byok-form" });
  const label = el("label", { class: "auth-byok-label", for: "byok-key" }, [
    "Anthropic API key",
  ]);
  const input = el("input", {
    type: "password",
    id: "byok-key",
    class: "auth-byok-input",
    placeholder: "sk-ant-…",
    autocomplete: "off",
    spellcheck: "false",
    "aria-label": "Anthropic API key",
  }) as HTMLInputElement;
  const submit = el("button", { type: "button", class: "btn btn-primary" }, [
    "Save key & continue",
  ]) as HTMLButtonElement;
  const err = el("p", { class: "auth-byok-err", role: "alert" });

  function submitKey(): void {
    const key = input.value.trim();
    if (!key) {
      err.textContent = "Paste an Anthropic API key first.";
      input.focus();
      return;
    }
    if (!/^sk-ant-/.test(key)) {
      err.textContent = "That doesn't look like an Anthropic key (expected to start with sk-ant-).";
      input.focus();
      return;
    }
    err.textContent = "";
    onByok(key);
  }

  submit.addEventListener("click", submitKey);
  input.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") {
      e.preventDefault();
      submitKey();
    }
  });

  form.append(label, input, submit, err);
  details.append(form);
  return details;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
