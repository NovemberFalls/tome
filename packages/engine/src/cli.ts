#!/usr/bin/env node
/**
 * Tome CLI.
 *
 *   tome scan    <path> [--out <file>] [--ndjson <file>]
 *   tome narrate <path> [--model <m>] [--provider claude-cli|anthropic|openai]
 *                       [--chapters <N>] [--out <file>] [--ndjson <file>]
 *                       [--base-url <u>]
 *
 * `scan` is the deterministic structural pass (no model). `narrate` runs the
 * same scan and then narrates `pending` chapters via the chosen model client,
 * writing a complete bundle. Inference is the only cost — the scan is instant.
 * Exits non-zero on any error.
 */

import { writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve, join, basename } from "node:path";
import { execFileSync } from "node:child_process";
import process from "node:process";

import { scan, scanWithPlatform, toNdjson, bundleToMarkdown } from "./index.js";
import { NodePlatform } from "./platform/node.js";
import { ClaudeCliClient } from "./narrate/claudeCli.js";
import { AnthropicApiClient } from "./narrate/anthropic.js";
import { OpenAICompatibleClient } from "./narrate/openai.js";
import type {
  ModelClient,
  ChapterNarrationReport,
  NarratorOptions,
} from "./index.js";
import type { SourceStamp, TomeBundle } from "@tome/shared";

type Provider = "claude-cli" | "anthropic" | "openai";

interface ParsedArgs {
  command: string | undefined;
  target: string | undefined;
  out: string | undefined;
  ndjson: string | undefined;
  model: string | undefined;
  provider: string | undefined;
  chapters: number | undefined;
  baseUrl: string | undefined;
  /** Output directory for the Markdown vault (--md / --vault). */
  md: string | undefined;
  help: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const out: Partial<ParsedArgs> = {};
  let help = false;

  const takeValue = (a: string, i: number, key: keyof ParsedArgs): number => {
    const eq = a.indexOf("=");
    if (eq !== -1) {
      (out as Record<string, unknown>)[key] = a.slice(eq + 1);
      return i;
    }
    (out as Record<string, unknown>)[key] = argv[i + 1];
    return i + 1;
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a) continue;
    if (a === "--help" || a === "-h") help = true;
    else if (a === "--out" || a.startsWith("--out=")) i = takeValue(a, i, "out");
    else if (a === "--ndjson" || a.startsWith("--ndjson=")) i = takeValue(a, i, "ndjson");
    else if (a === "--model" || a.startsWith("--model=")) i = takeValue(a, i, "model");
    else if (a === "--provider" || a.startsWith("--provider=")) i = takeValue(a, i, "provider");
    else if (a === "--chapters" || a.startsWith("--chapters=")) i = takeValue(a, i, "chapters");
    else if (a === "--base-url" || a.startsWith("--base-url=")) i = takeValue(a, i, "baseUrl");
    else if (a === "--md" || a.startsWith("--md=")) i = takeValue(a, i, "md");
    else if (a === "--vault" || a.startsWith("--vault=")) i = takeValue(a, i, "md");
    else positional.push(a);
  }

  const chaptersRaw = out.chapters as unknown as string | undefined;
  const chapters =
    chaptersRaw !== undefined && chaptersRaw !== ""
      ? Number.parseInt(String(chaptersRaw), 10)
      : undefined;

  return {
    command: positional[0],
    target: positional[1],
    out: out.out as string | undefined,
    ndjson: out.ndjson as string | undefined,
    model: out.model as string | undefined,
    provider: out.provider as string | undefined,
    chapters: chapters !== undefined && Number.isFinite(chapters) ? chapters : undefined,
    baseUrl: out.baseUrl as string | undefined,
    md: out.md as string | undefined,
    help,
  };
}

const USAGE =
  "usage:\n" +
  "  tome scan    <path> [--out <file>] [--ndjson <file>] [--md <dir>]\n" +
  "  tome narrate <path> [--model <m>] [--provider claude-cli|anthropic|openai]\n" +
  "               [--chapters <N>] [--out <file>] [--ndjson <file>] [--base-url <u>]\n" +
  "               [--md <dir>]\n" +
  "\n" +
  "  --md <dir>   (alias: --vault <dir>) emit an Obsidian-compatible Markdown vault\n" +
  "               into <dir> alongside the .tome.json bundle.\n";

/** Resolve git commit/branch/dirty for a folder; null fields if not a repo. */
function gitSource(root: string, ref: string): SourceStamp {
  const stamp: SourceStamp = {
    type: "folder",
    ref,
    commit: null,
    branch: null,
    dirty: false,
  };
  const git = (args: string[]): string | null => {
    try {
      return execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return null;
    }
  };

  const commit = git(["rev-parse", "HEAD"]);
  if (commit) stamp.commit = commit;
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch && branch !== "HEAD") stamp.branch = branch;
  const status = git(["status", "--porcelain"]);
  stamp.dirty = status !== null && status.length > 0;

  return stamp;
}

/** Build a ModelClient for the chosen provider. */
function makeClient(provider: Provider, baseUrl: string | undefined): ModelClient {
  switch (provider) {
    case "claude-cli":
      return new ClaudeCliClient();
    case "anthropic":
      return new AnthropicApiClient();
    case "openai":
      if (!baseUrl) {
        throw new Error("--provider openai requires --base-url <endpoint>");
      }
      return new OpenAICompatibleClient({ baseUrl });
    default:
      throw new Error(`unknown provider "${provider}"`);
  }
}

async function runScan(args: ParsedArgs): Promise<number> {
  if (!args.target) {
    process.stderr.write("error: missing <path> to scan\n" + USAGE);
    return 2;
  }
  const root = resolve(args.target);
  const projectName = basename(root) !== "" ? basename(root) : "project";
  const source = gitSource(root, root);

  let bundle: TomeBundle;
  try {
    bundle = await scan(root, { source, projectName });
  } catch (e) {
    process.stderr.write(`error: scan failed: ${errorMessage(e)}\n`);
    return 1;
  }

  return writeBundle(bundle, args, projectName);
}

async function runNarrate(args: ParsedArgs): Promise<number> {
  if (!args.target) {
    process.stderr.write("error: missing <path> to narrate\n" + USAGE);
    return 2;
  }
  const root = resolve(args.target);
  const projectName = basename(root) !== "" ? basename(root) : "project";
  const source = gitSource(root, root);

  const provider = (args.provider ?? "claude-cli") as Provider;
  const model = args.model ?? "opus";

  let client: ModelClient;
  try {
    client = makeClient(provider, args.baseUrl);
  } catch (e) {
    process.stderr.write(`error: ${errorMessage(e)}\n` + USAGE);
    return 2;
  }

  const reports: ChapterNarrationReport[] = [];
  const failures: { id: string; message: string }[] = [];
  const narrator: NarratorOptions = {
    client,
    model,
    provider,
    maxChapters: args.chapters,
    onChapter: (r) => {
      reports.push(r);
      process.stderr.write(
        `  narrated ${r.chapterId}: ${r.blockCount} blocks, ${r.citationCount} citations` +
          (r.droppedCitations ? `, ${r.droppedCitations} dropped` : "") +
          "\n",
      );
    },
    onError: (id, message) => {
      failures.push({ id, message });
      process.stderr.write(`  WARN ${id} left pending: ${message}\n`);
    },
  };

  process.stderr.write(
    `Narrating ${projectName} via ${provider} (model "${model}")` +
      (args.chapters !== undefined ? `, up to ${args.chapters} chapters` : "") +
      "…\n",
  );

  let bundle: TomeBundle;
  try {
    bundle = await scanWithPlatform(new NodePlatform(root), {
      source,
      projectName,
      narrator,
    });
  } catch (e) {
    process.stderr.write(`error: narration failed: ${errorMessage(e)}\n`);
    return 1;
  }

  const code = await writeBundle(bundle, args, projectName);
  if (code !== 0) return code;

  printNarrationSummary(reports, failures);
  return 0;
}

async function writeBundle(
  bundle: TomeBundle,
  args: ParsedArgs,
  projectName: string,
): Promise<number> {
  const outPath = args.out
    ? resolve(args.out)
    : join(process.cwd(), `${projectName}.tome.json`);

  try {
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(bundle, null, 2) + "\n", "utf8");
  } catch (e) {
    process.stderr.write(`error: could not write ${outPath}: ${errorMessage(e)}\n`);
    return 1;
  }

  if (args.ndjson) {
    const ndjsonPath = resolve(args.ndjson);
    try {
      await mkdir(dirname(ndjsonPath), { recursive: true });
      await writeFile(ndjsonPath, toNdjson(bundle), "utf8");
    } catch (e) {
      process.stderr.write(
        `error: could not write ${ndjsonPath}: ${errorMessage(e)}\n`,
      );
      return 1;
    }
  }

  if (args.md) {
    const vaultDir = resolve(args.md);
    const vaultFiles = bundleToMarkdown(bundle);
    try {
      for (const vf of vaultFiles) {
        const filePath = join(vaultDir, ...vf.path.split("/"));
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, vf.content, "utf8");
      }
      process.stdout.write(`  wrote vault: ${vaultDir} (${vaultFiles.length} files)\n`);
    } catch (e) {
      process.stderr.write(
        `error: could not write vault to ${vaultDir}: ${errorMessage(e)}\n`,
      );
      return 1;
    }
  }

  printSummary(bundle, outPath, args.ndjson);
  return 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || !args.command) {
    process.stdout.write(USAGE);
    return args.command ? 0 : 2;
  }

  switch (args.command) {
    case "scan":
      return runScan(args);
    case "narrate":
      return runNarrate(args);
    default:
      process.stderr.write(`error: unknown command "${args.command}"\n` + USAGE);
      return 2;
  }
}

function printSummary(
  bundle: TomeBundle,
  outPath: string,
  ndjsonPath: string | undefined,
): void {
  const langs = bundle.project.languages ?? [];
  const fileCount = bundle.graph?.nodes.length ?? 0;
  const citationCount = Object.keys(bundle.citations).length;
  const complete = bundle.book.chapters.filter((c) => c.status === "complete").length;
  const w = process.stdout;

  w.write(`Tome — ${bundle.project.name}\n`);
  w.write(`  surfaces:   ${bundle.surfaces.length}\n`);
  w.write(`  chapters:   ${bundle.book.chapters.length} (${complete} narrated)\n`);
  w.write(`  source files (graph nodes): ${fileCount}\n`);
  w.write(`  citations:  ${citationCount}\n`);
  w.write(`  manifests:  ${bundle.manifests?.length ?? 0}\n`);
  w.write(`  primary language: ${bundle.project.primaryLanguage}\n`);
  w.write(`  languages:  ${langs.join(", ") || "(none)"}\n`);
  w.write(
    `  model:      ${bundle.model.provider}/${bundle.model.name} (${bundle.model.qualityTier})\n`,
  );
  w.write(`  wrote:      ${outPath}\n`);
  if (ndjsonPath) w.write(`  wrote:      ${resolve(ndjsonPath)}\n`);
}

function printNarrationSummary(
  reports: ChapterNarrationReport[],
  failures: { id: string; message: string }[],
): void {
  const w = process.stdout;
  const totalCitations = reports.reduce((n, r) => n + r.citationCount, 0);
  const totalDropped = reports.reduce((n, r) => n + r.droppedCitations, 0);
  const totalWhys = reports.reduce((n, r) => n + r.downgradedWhys, 0);
  const inputTokens = reports.reduce((n, r) => n + (r.usage?.inputTokens ?? 0), 0);
  const outputTokens = reports.reduce((n, r) => n + (r.usage?.outputTokens ?? 0), 0);
  const costUsd = reports.reduce((n, r) => n + (r.usage?.costUsd ?? 0), 0);

  w.write(`  narration:\n`);
  w.write(`    chapters narrated: ${reports.length}\n`);
  if (failures.length) w.write(`    chapters left pending: ${failures.length}\n`);
  w.write(`    citations kept: ${totalCitations}, hallucinated/dropped: ${totalDropped}\n`);
  if (totalWhys) w.write(`    "why"s downgraded to unknown: ${totalWhys}\n`);
  w.write(
    `    tokens: ${inputTokens} in / ${outputTokens} out` +
      (costUsd ? `, cost: $${costUsd.toFixed(4)}` : "") +
      "\n",
  );
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    process.stderr.write(`fatal: ${errorMessage(e)}\n`);
    process.exit(1);
  });
