import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { HistoryMessage } from "./types.ts";

export type AcpSessionUpdate = Record<string, unknown>;
export type MappedDelta = { key: string; update: AcpSessionUpdate };

/** Max bytes to inline from a local file:// resource into the prompt. */
export const MAX_EMBEDDED_FILE_BYTES = 48_000;
/** Max total embedded context characters across all resources. */
export const MAX_EMBEDDED_TOTAL_CHARS = 120_000;

export type PromptImageRef = { path: string; label?: string };

export type FlattenPromptOptions = {
  /** Optional async reader for file:// bodies (injectable in tests). */
  readFile?: (absPath: string) => Promise<string | null>;
  maxFileBytes?: number;
  maxTotalChars?: number;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function fileUriToPath(uri: string): string | null {
  if (uri.startsWith("file://")) {
    try {
      const u = new URL(uri);
      if (u.protocol !== "file:") return null;
      return decodeURIComponent(u.pathname);
    } catch {
      const rest = uri.slice("file://".length);
      return rest.startsWith("/") ? decodeURIComponent(rest) : null;
    }
  }
  if (uri.startsWith("/")) return uri;
  return null;
}

function resourceTextFromBlock(b: Record<string, unknown>): string {
  // MCP-style embedded resource: { resource: { text, uri, ... } }
  const nested = asRecord(b.resource);
  if (nested) {
    if (typeof nested.text === "string" && nested.text) return nested.text;
    const nestedMime = typeof nested.mimeType === "string" ? nested.mimeType : "";
    if (typeof nested.blob === "string" && nested.blob && !nestedMime.startsWith("image")) {
      // skip binary blobs for text flatten
    }
  }
  if (typeof b.text === "string" && b.text) return b.text;
  if (typeof b.content === "string" && b.content) return b.content;
  return "";
}

function resourceLabel(b: Record<string, unknown>): string {
  if (typeof b.name === "string" && b.name.trim()) return b.name.trim();
  const nested = asRecord(b.resource);
  if (nested && typeof nested.uri === "string") return nested.uri;
  if (typeof b.uri === "string") return b.uri;
  if (typeof b.path === "string") return b.path;
  return "resource";
}

function resourceUri(b: Record<string, unknown>): string | null {
  if (typeof b.uri === "string" && b.uri) return b.uri;
  if (typeof b.path === "string" && b.path) return b.path;
  const nested = asRecord(b.resource);
  if (nested && typeof nested.uri === "string") return nested.uri;
  if (nested && typeof nested.path === "string") return nested.path;
  return null;
}

async function defaultReadFileCapped(absPath: string, maxBytes: number): Promise<string | null> {
  try {
    const st = await fsp.stat(absPath);
    if (!st.isFile()) return null;
    if (st.size > maxBytes) {
      const fh = await fsp.open(absPath, "r");
      try {
        const buf = Buffer.alloc(maxBytes);
        const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
        return `${buf.slice(0, bytesRead).toString("utf8")}\n…[truncated ${st.size - maxBytes} bytes]`;
      } finally {
        await fh.close();
      }
    }
    return await fsp.readFile(absPath, "utf8");
  } catch {
    return null;
  }
}

/**
 * Flatten ACP prompt content blocks into text for FM backends.
 * Includes text, embedded resources, and resource_link descriptions.
 * Optionally inlines small local file:// bodies.
 */
export async function flattenPromptTextAsync(
  prompt: unknown,
  opts: FlattenPromptOptions = {},
): Promise<string> {
  if (!Array.isArray(prompt)) {
    return typeof prompt === "string" ? prompt : "";
  }
  const maxFile = opts.maxFileBytes ?? MAX_EMBEDDED_FILE_BYTES;
  const maxTotal = opts.maxTotalChars ?? MAX_EMBEDDED_TOTAL_CHARS;
  const readFile =
    opts.readFile ??
    ((p: string) => defaultReadFileCapped(p, maxFile));

  const parts: string[] = [];
  let embeddedBudget = maxTotal;

  for (const block of prompt) {
    const b = asRecord(block);
    if (!b) continue;
    const type = typeof b.type === "string" ? b.type : "";

    if (type === "text" || (!type && typeof b.text === "string")) {
      if (typeof b.text === "string" && b.text) parts.push(b.text);
      continue;
    }

    if (type === "resource" || type === "resource_link" || type === "embedded_resource") {
      const label = resourceLabel(b);
      let body = resourceTextFromBlock(b);
      if (!body) {
        const uri = resourceUri(b);
        const abs = uri ? fileUriToPath(uri) : null;
        if (abs) {
          const fileText = await readFile(abs);
          if (fileText) body = fileText;
          else body = `(unavailable local file: ${abs})`;
        } else if (uri) {
          body = `(resource link: ${uri})`;
        }
      }
      if (body.length > embeddedBudget) {
        body = `${body.slice(0, Math.max(0, embeddedBudget))}\n…[embedded context truncated]`;
      }
      embeddedBudget = Math.max(0, embeddedBudget - body.length);
      parts.push(`--- context: ${label} ---\n${body}\n--- end context ---`);
      continue;
    }

    // Ignore image/audio here; handled by extractPromptImages.
    if (type === "image" || type === "audio") continue;

    if (typeof b.text === "string" && b.text) parts.push(b.text);
  }

  return parts.filter(Boolean).join("\n\n").trim();
}

/** Sync flatten for tests / callers that only have text blocks (no file IO). */
export function flattenPromptText(prompt: unknown): string {
  if (!Array.isArray(prompt)) {
    return typeof prompt === "string" ? prompt : "";
  }
  return prompt
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") return b.text;
      if (typeof b.text === "string" && (!b.type || b.type === "text")) return b.text;
      if (b.type === "resource" || b.type === "resource_link" || b.type === "embedded_resource") {
        const label = resourceLabel(b);
        const body = resourceTextFromBlock(b);
        if (body) return `--- context: ${label} ---\n${body}\n--- end context ---`;
        const uri = resourceUri(b);
        if (uri) return `--- context: ${label} ---\n(resource link: ${uri})\n--- end context ---`;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function isImageMime(mime: unknown): boolean {
  return typeof mime === "string" && mime.toLowerCase().startsWith("image/");
}

function looksLikeImagePath(p: string): boolean {
  return /\.(png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i.test(p);
}

/**
 * Extract image file paths from ACP prompt blocks.
 * Supports file://, absolute paths, and data: URLs (materialized to temp files).
 */
export async function extractPromptImagesAsync(
  prompt: unknown,
  opts: {
    tempDir?: string;
    writeFile?: (filePath: string, data: Buffer) => Promise<void>;
  } = {},
): Promise<PromptImageRef[]> {
  if (!Array.isArray(prompt)) return [];
  const out: PromptImageRef[] = [];
  const tempDir = opts.tempDir ?? path.join(os.tmpdir(), "fm-acp-images");
  const writeFile =
    opts.writeFile ??
    (async (fp: string, data: Buffer) => {
      await fsp.mkdir(path.dirname(fp), { recursive: true });
      await fsp.writeFile(fp, data);
    });

  for (const block of prompt) {
    const b = asRecord(block);
    if (!b) continue;
    const type = typeof b.type === "string" ? b.type : "";
    const label = typeof b.name === "string" ? b.name : undefined;

    if (type === "image" || (type === "resource" && isImageMime(b.mimeType))) {
      // data URL / base64
      const data = typeof b.data === "string" ? b.data : typeof b.blob === "string" ? b.blob : null;
      const mime = typeof b.mimeType === "string" ? b.mimeType : "image/png";
      if (data && !data.startsWith("/") && !data.startsWith("file:")) {
        let raw = data;
        let ext = "png";
        if (raw.startsWith("data:")) {
          const m = raw.match(/^data:([^;]+);base64,(.+)$/i);
          if (m) {
            const mt = m[1] ?? mime;
            ext = mt.includes("jpeg") || mt.includes("jpg") ? "jpg" : mt.includes("webp") ? "webp" : mt.includes("gif") ? "gif" : "png";
            raw = m[2] ?? "";
          }
        } else if (mime.includes("jpeg") || mime.includes("jpg")) ext = "jpg";
        else if (mime.includes("webp")) ext = "webp";
        else if (mime.includes("gif")) ext = "gif";
        try {
          const buf = Buffer.from(raw, "base64");
          if (buf.length > 0) {
            const fp = path.join(tempDir, `${randomUUID()}.${ext}`);
            await writeFile(fp, buf);
            out.push({ path: fp, label });
            continue;
          }
        } catch {
          // fall through to uri
        }
      }

      const uri =
        typeof b.uri === "string"
          ? b.uri
          : typeof b.path === "string"
            ? b.path
            : resourceUri(b);
      if (!uri) continue;
      const abs = fileUriToPath(uri);
      if (abs && (looksLikeImagePath(abs) || type === "image")) {
        out.push({ path: abs, label });
      }
      continue;
    }

    if (type === "resource" || type === "resource_link") {
      const uri = resourceUri(b);
      if (!uri) continue;
      const abs = fileUriToPath(uri);
      if (abs && looksLikeImagePath(abs)) {
        out.push({ path: abs, label: label ?? path.basename(abs) });
      }
    }
  }

  return out;
}

/** Sync path-only image extraction (no data URL materialization). */
export function extractPromptImages(prompt: unknown): PromptImageRef[] {
  if (!Array.isArray(prompt)) return [];
  const out: PromptImageRef[] = [];
  for (const block of prompt) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    const type = typeof b.type === "string" ? b.type : "";
    if (type !== "image" && type !== "resource" && type !== "resource_link") continue;
    const uri =
      typeof b.uri === "string"
        ? b.uri
        : typeof b.path === "string"
          ? b.path
          : resourceUri(b);
    if (!uri || uri.startsWith("data:")) continue;
    const p = fileUriToPath(uri);
    if (p && (type === "image" || looksLikeImagePath(p))) {
      out.push({
        path: p,
        label: typeof b.name === "string" ? b.name : undefined,
      });
    }
  }
  return out;
}

/** Build weak workspace context lines (paths only). */
export function buildWorkspaceContextHint(opts: {
  cwd?: string | null;
  additionalDirectories?: string[] | null;
}): string | null {
  const lines: string[] = [];
  const cwd = opts.cwd?.trim();
  if (cwd) lines.push(`Working directory: ${cwd}`);
  const dirs = (opts.additionalDirectories ?? []).map((d) => d.trim()).filter(Boolean);
  if (dirs.length) {
    lines.push(`Additional directories:\n${dirs.map((d) => `- ${d}`).join("\n")}`);
  }
  if (!lines.length) return null;
  return lines.join("\n");
}

/** Merge session instructions with optional workspace hint. */
export function mergeInstructions(
  instructions: string | null | undefined,
  workspaceHint: string | null | undefined,
): string | null {
  const a = instructions?.trim() || "";
  const b = workspaceHint?.trim() || "";
  if (a && b) return `${a}\n\n${b}`;
  if (a) return a;
  if (b) return b;
  return null;
}

export function deriveSessionTitle(text: string, maxLen = 72): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (!one) return "New chat";
  if (one.length <= maxLen) return one;
  return `${one.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Map Foundation Models transcript JSON (fm --save-transcript) into ACP updates.
 */
export function mapFmTranscript(
  transcriptDoc: unknown,
  seenKeys: ReadonlySet<string>,
): MappedDelta[] {
  const deltas: MappedDelta[] = [];
  const root = transcriptDoc && typeof transcriptDoc === "object" ? (transcriptDoc as Record<string, unknown>) : {};
  const nested =
    root.transcript && typeof root.transcript === "object"
      ? (root.transcript as Record<string, unknown>)
      : root;
  const inner =
    nested.transcript && typeof nested.transcript === "object"
      ? (nested.transcript as Record<string, unknown>)
      : nested;
  const entries = Array.isArray(inner.entries) ? inner.entries : [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const role = String(e.role ?? "").toLowerCase();
    const id = typeof e.id === "string" ? e.id : `entry-${i}`;
    const contents = Array.isArray(e.contents) ? e.contents : [];
    const texts: string[] = [];
    for (const c of contents) {
      if (!c || typeof c !== "object") continue;
      const block = c as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
    }
    const text = texts.join("\n").trim();
    if (!text) continue;

    // System/instructions are not model "thoughts" — skip on replay (still in backend state).
    if (role === "instructions" || role === "system") {
      continue;
    }

    if (role === "user") {
      const key = `user:${id}`;
      if (seenKeys.has(key)) continue;
      deltas.push({
        key,
        update: {
          sessionUpdate: "user_message_chunk",
          messageId: id,
          content: { type: "text", text },
        },
      });
      continue;
    }

    if (role === "response" || role === "assistant") {
      const key = `asst:${id}`;
      if (seenKeys.has(key)) continue;
      deltas.push({
        key,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: id,
          content: { type: "text", text },
        },
      });
    }
  }

  return deltas;
}

/** Replay in-memory history as ACP updates. */
export function mapHistory(
  history: HistoryMessage[],
  seenKeys: ReadonlySet<string>,
): MappedDelta[] {
  const deltas: MappedDelta[] = [];
  history.forEach((msg, i) => {
    const key = `hist:${i}:${msg.role}:${msg.text.slice(0, 24)}`;
    if (seenKeys.has(key)) return;
    if (msg.role === "user") {
      deltas.push({
        key,
        update: {
          sessionUpdate: "user_message_chunk",
          messageId: `hist-user-${i}`,
          content: { type: "text", text: msg.text },
        },
      });
    } else if (msg.role === "assistant") {
      deltas.push({
        key,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: `hist-asst-${i}`,
          content: { type: "text", text: msg.text },
        },
      });
    }
  });
  return deltas;
}

export function decideStopReason(opts: {
  cancelled: boolean;
  hadText: boolean;
  error?: string | null;
  emptyMessage?: string | null;
}): { stopReason?: "end_turn" | "cancelled" | "refusal"; error?: string } {
  if (opts.cancelled) return { stopReason: "cancelled" };
  if (opts.error && !opts.hadText) {
    const err = opts.error;
    if (/refus|safety|not allowed|content.?filter|guardrail/i.test(err)) {
      return { stopReason: "refusal", error: err };
    }
    return { error: err };
  }
  if (opts.error && opts.hadText) return { stopReason: "end_turn" };
  if (!opts.hadText) {
    return {
      error: opts.emptyMessage ?? "model returned no text",
    };
  }
  return { stopReason: "end_turn" };
}

/** Summarize client capabilities from initialize params for logging/storage. */
export function summarizeClientCapabilities(params: unknown): {
  fsRead: boolean;
  fsWrite: boolean;
  terminal: boolean;
  raw: Record<string, unknown> | null;
} {
  const root = asRecord(params);
  const caps = asRecord(root?.clientCapabilities) ?? asRecord(root?.capabilities);
  if (!caps) {
    return { fsRead: false, fsWrite: false, terminal: false, raw: null };
  }
  const fs = asRecord(caps.fs);
  return {
    fsRead: Boolean(fs?.readTextFile ?? fs?.read),
    fsWrite: Boolean(fs?.writeTextFile ?? fs?.write),
    terminal: Boolean(caps.terminal),
    raw: caps,
  };
}

export function modelsSignature(models: Array<{ id: string; available: boolean; runnableInCurrentProcess: boolean }>): string {
  return models
    .map((m) => `${m.id}:${m.available ? 1 : 0}:${m.runnableInCurrentProcess ? 1 : 0}`)
    .sort()
    .join("|");
}
