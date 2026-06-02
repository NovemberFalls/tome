/**
 * store.ts — the launcher's persisted preferences.
 *
 * Local-first, no cloud: auth mode + BYOK key + last folder live in
 * localStorage so the onboarding is genuinely one-time. `clearAuth()` is what
 * Logout calls — it wipes the chosen mode and any stored key, returning the user
 * to the auth gate on the next paint.
 */

export type AuthMode = "subscription" | "byok";

const K_AUTH_MODE = "tome.auth.mode";
const K_BYOK_KEY = "tome.auth.byokKey";
const K_LAST_FOLDER = "tome.lastFolder";
const K_MODEL = "tome.narrate.model";
const K_SHELF_COLLAPSED = "tome.shelf.collapsed";

function get(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function set(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable — preferences just won't persist this session */
  }
}
function remove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** The auth mode the user committed to, or null if they haven't chosen yet. */
export function getAuthMode(): AuthMode | null {
  const v = get(K_AUTH_MODE);
  return v === "subscription" || v === "byok" ? v : null;
}
export function setAuthMode(mode: AuthMode): void {
  set(K_AUTH_MODE, mode);
}

/** The stored BYOK API key (only meaningful when authMode === "byok"). */
export function getByokKey(): string | null {
  return get(K_BYOK_KEY);
}
export function setByokKey(key: string): void {
  set(K_BYOK_KEY, key);
}

/** Logout: wipe auth mode + key so the gate reappears. */
export function clearAuth(): void {
  remove(K_AUTH_MODE);
  remove(K_BYOK_KEY);
}

/** Last folder the user scanned (so the browser can reopen there). */
export function getLastFolder(): string | null {
  return get(K_LAST_FOLDER);
}
export function setLastFolder(path: string): void {
  set(K_LAST_FOLDER, path);
}

/** Last chosen narration model (default decided by the caller). */
export function getModel(): string | null {
  return get(K_MODEL);
}
export function setModel(model: string): void {
  set(K_MODEL, model);
}

/** Whether the Library shelf is collapsed in the rail (persisted). */
export function getShelfCollapsed(): boolean {
  return get(K_SHELF_COLLAPSED) === "1";
}
export function setShelfCollapsed(collapsed: boolean): void {
  set(K_SHELF_COLLAPSED, collapsed ? "1" : "0");
}
