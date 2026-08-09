import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildWorkspaceContextHint,
  decideStopReason,
  deriveSessionTitle,
  extractPromptImages,
  extractPromptImagesAsync,
  flattenPromptText,
  flattenPromptTextAsync,
  mapFmTranscript,
  mapHistory,
  mergeInstructions,
  summarizeClientCapabilities,
} from "./map.ts";

describe("flattenPromptText", () => {
  it("joins text blocks", () => {
    assert.equal(
      flattenPromptText([
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ]),
      "a\n\nb",
    );
  });

  it("inlines embedded resource text", () => {
    const out = flattenPromptText([
      { type: "text", text: "review" },
      {
        type: "resource",
        name: "foo.ts",
        resource: { text: "const x = 1", uri: "file:///tmp/foo.ts" },
      },
    ]);
    assert.match(out, /review/);
    assert.match(out, /context: foo\.ts/);
    assert.match(out, /const x = 1/);
  });
});

describe("flattenPromptTextAsync", () => {
  it("reads file:// when body missing", async () => {
    const out = await flattenPromptTextAsync(
      [
        { type: "text", text: "see file" },
        { type: "resource_link", uri: "file:///tmp/demo.ts", name: "demo.ts" },
      ],
      {
        readFile: async (p) => {
          assert.equal(p, "/tmp/demo.ts");
          return "export const n = 2";
        },
      },
    );
    assert.match(out, /export const n = 2/);
    assert.match(out, /demo\.ts/);
  });
});

describe("extractPromptImages", () => {
  it("extracts file paths", () => {
    const imgs = extractPromptImages([
      { type: "image", uri: "file:///tmp/a.png", name: "a" },
      { type: "resource", path: "/tmp/b.jpg" },
    ]);
    assert.equal(imgs.length, 2);
    assert.equal(imgs[0]!.path, "/tmp/a.png");
    assert.equal(imgs[1]!.path, "/tmp/b.jpg");
  });
});

describe("extractPromptImagesAsync", () => {
  it("materializes base64 images", async () => {
    const png1x1 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const written: string[] = [];
    const imgs = await extractPromptImagesAsync(
      [{ type: "image", mimeType: "image/png", data: png1x1, name: "px" }],
      {
        tempDir: "/tmp/fm-acp-test-img",
        writeFile: async (fp, data) => {
          written.push(fp);
          assert.ok(data.length > 0);
        },
      },
    );
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0]!.label, "px");
    assert.equal(written.length, 1);
  });
});

describe("mapFmTranscript", () => {
  it("maps user/assistant and skips system", () => {
    const doc = {
      modelName: "system",
      transcript: {
        transcript: {
          entries: [
            { id: "0", role: "instructions", contents: [{ type: "text", text: "sys" }] },
            { id: "1", role: "user", contents: [{ type: "text", text: "hi" }] },
            { id: "2", role: "response", contents: [{ type: "text", text: "hello" }] },
          ],
        },
      },
    };
    const deltas = mapFmTranscript(doc, new Set());
    assert.equal(deltas.length, 2);
    assert.equal(deltas[0]!.update.sessionUpdate, "user_message_chunk");
    assert.equal(deltas[1]!.update.sessionUpdate, "agent_message_chunk");
  });
});

describe("mapHistory", () => {
  it("maps history messages", () => {
    const deltas = mapHistory(
      [
        { role: "user", text: "u" },
        { role: "assistant", text: "a" },
      ],
      new Set(),
    );
    assert.equal(deltas.length, 2);
  });
});

describe("decideStopReason", () => {
  it("errors on empty text", () => {
    const d = decideStopReason({ cancelled: false, hadText: false });
    assert.ok(d.error);
  });

  it("maps refusal-like errors", () => {
    const d = decideStopReason({
      cancelled: false,
      hadText: false,
      error: "Content filter refusal",
    });
    assert.equal(d.stopReason, "refusal");
  });
});

describe("workspace helpers", () => {
  it("builds cwd hint and merges instructions", () => {
    const hint = buildWorkspaceContextHint({
      cwd: "/proj",
      additionalDirectories: ["/lib"],
    });
    assert.match(hint ?? "", /Working directory: \/proj/);
    assert.match(hint ?? "", /\/lib/);
    assert.equal(mergeInstructions("Be brief", hint)?.includes("Be brief"), true);
  });

  it("derives title", () => {
    assert.equal(deriveSessionTitle("hello world"), "hello world");
    assert.ok(deriveSessionTitle("x".repeat(100)).endsWith("…"));
  });
});

describe("summarizeClientCapabilities", () => {
  it("reads fs and terminal flags", () => {
    const s = summarizeClientCapabilities({
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: false },
        terminal: true,
      },
    });
    assert.equal(s.fsRead, true);
    assert.equal(s.fsWrite, false);
    assert.equal(s.terminal, true);
  });
});
