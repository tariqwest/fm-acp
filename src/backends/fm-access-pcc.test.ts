import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fmAccessPromptTurn, unsupportedServeOptions } from "./fm-access-pcc.ts";

describe("fm-access-pcc v2", () => {
  it("recognizes unsupported non-default options, but not local transcript bookkeeping", async () => {
    assert.deepEqual(unsupportedServeOptions({ prompt: "hello", modelId: "pcc", transcriptPath: "/tmp/session", useCase: "general", guardrails: "default", greedy: false }), []);
    assert.deepEqual(unsupportedServeOptions({ prompt: "hello", modelId: "pcc", useCase: "content-tagging", guardrails: "permissive-content-transformations", greedy: true, images: [{ path: "/tmp/image" }] }), ["use_case", "guardrails", "greedy", "images"]);
    await assert.rejects(fmAccessPromptTurn({ prompt: "hello", modelId: "pcc", greedy: true }), /does not support: greedy/);
  });

  it("sends history and streams chunks using the published transport", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "fm-acp-test-"));
    const socket = path.join(dir, "serve.sock");
    const previous = process.env.FM_ACCESS_PCC_SERVE_SOCK;
    process.env.FM_ACCESS_PCC_SERVE_SOCK = socket;
    let body: any;
    const server = http.createServer((req, res) => {
      if (req.url === "/health") { res.end(JSON.stringify({ models: [{ name: "pcc", available: true }] })); return; }
      let input = "";
      req.on("data", (chunk) => { input += chunk; });
      req.on("end", () => {
        body = JSON.parse(input);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"choices":[{"delta":{"content":" world"}}]}\n\ndata: [DONE]\n\n');
      });
    });
    try {
      await new Promise<void>((resolve) => server.listen(socket, resolve));
      const chunks: string[] = [];
      const result = await fmAccessPromptTurn({ prompt: "next", modelId: "pcc", instructions: "rules", transcriptPath: "/tmp/session", history: [{ role: "user", text: "previous" }, { role: "assistant", text: "answer" }], onText: (text) => { chunks.push(text); } });
      assert.deepEqual(chunks, ["hello", " world"]);
      assert.deepEqual(result, { text: "hello world", backend: "fm-serve" });
      assert.deepEqual(body, { model: "pcc", stream: true, messages: [{ role: "system", content: "rules" }, { role: "user", content: "previous" }, { role: "assistant", content: "answer" }, { role: "user", content: "next" }] });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      if (previous === undefined) delete process.env.FM_ACCESS_PCC_SERVE_SOCK; else process.env.FM_ACCESS_PCC_SERVE_SOCK = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
