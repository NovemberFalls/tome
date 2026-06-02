/**
 * folderBrowser.ts — step 4 of the launcher flow: a server-side directory picker.
 *
 * In launcher mode the browser can't enumerate the filesystem, so the server
 * does (`GET /api/browse?path=<abs>`). This renders a clean click-to-descend
 * picker: a breadcrumb (via `parent`), the current folder's subdirectories, an
 * "Up" affordance, and a prominent "Scan this folder" action at every level.
 *
 * Empty path → drive roots on Windows (`C:\`, `D:\`, …). Selecting a drive or a
 * subfolder re-browses into it; "Scan this folder" hands the current absolute
 * path back to the orchestrator.
 */
import { apiFetch } from "./session.js";
import { getLastFolder } from "./store.js";
import { clear, el } from "./dom.js";

interface BrowseResult {
  path: string;
  parent: string | null;
  dirs: string[];
}

export interface FolderBrowserOptions {
  /** Called with the absolute path when the user chooses "Scan this folder". */
  onScan: (path: string) => void;
  /**
   * Called when the user presses "← Back to library". Settles the folderStep
   * promise with null so the user returns to the shelf/landing without scanning.
   */
  onCancel?: () => void;
}

export function mountFolderBrowser(
  mount: HTMLElement,
  token: string,
  opts: FolderBrowserOptions,
): void {
  clear(mount);
  mount.hidden = false;

  const card = el("div", { class: "browse-step" });
  card.append(el("p", { class: "step-kicker" }, ["Step 3 · Source"]));
  card.append(el("h2", { class: "step-title" }, ["Pick a folder to read"]));
  card.append(
    el("p", { class: "step-blurb" }, [
      "Choose a project folder on this machine. Tome scans it locally — nothing is uploaded.",
    ]),
  );

  const crumb = el("nav", { class: "browse-crumb", "aria-label": "Current path" });
  const listWrap = el("div", { class: "browse-list", role: "listbox", "aria-label": "Folders" });
  const actions = el("div", { class: "browse-actions" });
  const status = el("p", { class: "browse-status", role: "status", "aria-live": "polite" });

  // "Back to library" escape hatch — always visible so the user is never
  // trapped in the folder browser with no way out.
  if (opts.onCancel) {
    const back = el(
      "button",
      {
        type: "button",
        class: "btn-ghost browse-back",
        "aria-label": "Cancel and return to the library",
      },
      ["← Back to library"],
    ) as HTMLButtonElement;
    back.addEventListener("click", () => opts.onCancel?.());
    card.prepend(back);
  }

  card.append(crumb, actions, listWrap, status);
  mount.append(card);

  // Separator detection for the breadcrumb is path-based (handles both \ and /).
  function splitCrumb(path: string): { label: string; isDrive: boolean } {
    if (path === "") return { label: "This PC", isDrive: false };
    const m = /^[A-Za-z]:[\\/]?$/.exec(path);
    if (m) return { label: path, isDrive: true };
    const parts = path.split(/[\\/]/).filter(Boolean);
    return { label: parts[parts.length - 1] ?? path, isDrive: false };
  }

  let current: BrowseResult | null = null;

  function renderCrumb(res: BrowseResult): void {
    clear(crumb);
    const home = el("button", { type: "button", class: "crumb-link" }, ["This PC"]);
    home.addEventListener("click", () => void go(""));
    crumb.append(home);
    if (res.path !== "") {
      crumb.append(el("span", { class: "crumb-sep" }, ["›"]));
      crumb.append(el("span", { class: "crumb-current" }, [res.path]));
    }
  }

  function renderActions(res: BrowseResult): void {
    clear(actions);
    if (res.parent !== null) {
      const up = el("button", { type: "button", class: "btn btn-small browse-up" }, ["↑ Up"]);
      up.addEventListener("click", () => void go(res.parent as string));
      actions.append(up);
    }
    if (res.path !== "") {
      const scan = el(
        "button",
        {
          type: "button",
          class: "btn btn-primary",
          "aria-label": `Scan ${res.path}`,
        },
        ["Scan this folder"],
      ) as HTMLButtonElement;
      scan.addEventListener("click", () => opts.onScan(res.path));
      actions.append(scan);
    }
  }

  function renderList(res: BrowseResult): void {
    clear(listWrap);
    const atDriveList = res.path === "";
    if (res.dirs.length === 0) {
      listWrap.append(
        el("p", { class: "browse-empty" }, [
          atDriveList ? "No drives found." : "(no accessible subfolders here)",
        ]),
      );
      return;
    }
    for (const name of res.dirs) {
      const childPath = atDriveList ? name : joinPath(res.path, name);
      const info = splitCrumb(childPath);
      const row = el(
        "button",
        {
          type: "button",
          class: "browse-row",
          role: "option",
          "aria-label": `Open ${info.label}`,
        },
        [el("span", { class: "browse-row-icon", "aria-hidden": "true" }, ["▸"]), el("span", { class: "browse-row-name" }, [atDriveList ? name : name])],
      );
      row.addEventListener("click", () => void go(childPath));
      listWrap.append(row);
    }
  }

  async function go(path: string): Promise<void> {
    status.textContent = "Loading…";
    try {
      const res = await apiFetch<BrowseResult>(
        `/api/browse?path=${encodeURIComponent(path)}`,
        token,
      );
      current = res;
      renderCrumb(res);
      renderActions(res);
      renderList(res);
      status.textContent = "";
    } catch (err) {
      status.textContent = `Could not list that folder: ${(err as Error).message}`;
    }
  }

  void current; // referenced for future "rescan current" affordances
  // Open where the user last scanned, if we have it; else the drive list.
  const start = getLastFolder() ?? "";
  void go(start);
}

/** Join a folder path + child name with the path's own separator. */
function joinPath(base: string, child: string): string {
  const sep = base.includes("\\") ? "\\" : "/";
  const trimmed = base.endsWith(sep) ? base.slice(0, -1) : base;
  return `${trimmed}${sep}${child}`;
}
