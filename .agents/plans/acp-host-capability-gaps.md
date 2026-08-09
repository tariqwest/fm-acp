# fm-acp ACP host capability gaps

**Date:** 2026-08-08  
**Status:** P0–P2 implemented (2026-08-08)  
**Scope:** Gaps vs typical ACP servers/hosts, and what is feasible given Apple FM + `fm-access-pcc` + afm/system `fm`.

## Problem

fm-acp is a solid ACP **session + streamed text** edge over Apple Foundation Models, but hosts (Zed, VS Code ACP, Devin Desktop, etc.) often expect coding-agent behavior and richer prompt/update surfaces. Many gaps are inherent (FM is not a tool-using agent); others are fixable inside fm-acp + fm-access-pcc without new runtimes.

## Current state (baseline)

### What works today

- `initialize`, `session/new|prompt|cancel`, load/resume/list/delete/close
- `set_config_option` + `set_model` aliases
- Streamed `agent_message_chunk` text
- Config: model, backend, instructions, use_case, guardrails, greedy, bridge
- PCC/serve via **fm-access-pcc**; afm/fm system fallbacks
- Busy session, cancel, UUID session IDs, transcript/history load replay (partial)

### Hard limits of the stack

- Backends (`fm serve`, `fm respond`, `afm`, Lab bridge) are **generate-text** APIs, not agent loops
- No first-party FM tool-calling / computer-use protocol to map to ACP `tool_call`
- PCC path is chat-completions oriented; CLI-only features (images, transcripts, use-case) are constrained on pcc via serve
- Stdio ACP only; should not reimplement a coding harness here (compose with oz-acp/agy-acp instead)

### Major host-facing gaps (summary)

| Area | Host expectation | fm-acp today |
|---|---|---|
| Tools / permissions / FS / terminal | Coding agent timeline | None |
| MCP from `session/new` | Wire project MCP | Ignored; caps false |
| Prompt `resource` / embedded context | File/selection context | Dropped |
| Images (base64 + files) | Multimodal chat | Paths only, capability false |
| `session/update` richness | tools, plan, usage, thought | Mostly `agent_message_chunk` |
| `cwd` / additionalDirectories | Project scope | Stored / list filter only |
| Stop reasons | max_tokens, refusal, … | end_turn / cancelled |
| Auth methods | Cloud login UX | Empty (OK for local FM) |

## Feasible roadmap (P0–P3)

Priorities are **what we can address within this stack**, not a full ACP coding-agent wishlist.

### P0 — Host chat quality (do soon; no new dependencies)

High impact for editors treating fm-acp as an on-device/PCC **chat** model.

1. **Inline embedded context / resource blocks into the prompt**
   - Extend `flattenPromptText` (or a dedicated flattener) for `resource`, `resource_link`, and text-bearing blocks.
   - Prefer in-prompt text: embedded body when present; for `file://` absolute paths, optionally read small files (strict size cap) when the host did not embed content.
   - Do **not** require agent→client `fs/read` for P0 if local path read is enough; document truncation.
   - **Fits stack:** pure prompt assembly before `fm-access-pcc` / afm / fm.

2. **Honest multimodal: images**
   - Broaden `extractPromptImages` for host shapes: `file://`, absolute path, path-like `resource`.
   - When system backend can take `--image`, consider `promptCapabilities.image: true` (or gate by selected model after probe).
   - Base64/data-URL: write temp file under config dir and pass path **only if** backend accepts files; pcc/serve may remain system-only for images (align with fm-access-pcc `needsDirectCliFeatures` / pcc limits).
   - **Fits stack:** system `fm respond --image`; serve/pcc may not — advertise carefully.

3. **Document product positioning in README / AGENTS**
   - Explicit: **LLM ACP adapter, not a coding agent**; point to oz-acp / agy-acp for tools.
   - List supported content blocks and `session/update` types.
   - **Fits stack:** docs only.

4. **Stop-reason / empty-error polish**
   - Avoid silent empty `end_turn` when no text; keep actionable errors for PCC-unavailable / cancel.
   - Map obvious refusal-like FM errors if distinguishable (best-effort; FM may not expose structured refusals).
   - **Fits stack:** adapter/`decideStopReason` only.

### P1 — Session UX hosts notice

Still within FM + local disk; no tool loop.

1. **Session title**
   - Derive from first user prompt (truncate); persist in session store.
   - Emit `session_info_update` when the host/SDK path accepts it.
   - **Fits stack:** local state + notification.

2. **Availability refresh**
   - Lazy re-probe serve health on prompt failure or before prompt when last probe was stale.
   - Return updated model runnable flags on session config results; optional `config_option_update`.
   - **Fits stack:** existing `fmAccessAvailable` / ensure serve.

3. **Usage updates (best-effort)**
   - Prefer real counts from fm-access-pcc / serve if exposed; else skip (do not invent tokens by default).
   - Optional heuristic behind explicit config only if a host needs a meter.
   - **Upstream:** may need fm-access-pcc to surface usage from completions.

4. **cwd as weak context (optional, conservative)**
   - One-line path hint in system/instructions when useful — **not** a repo dump.
   - **Fits stack:** prompt prefix only.

5. **Load / live parity**
   - Optionally emit `user_message_chunk` for the current user turn (some UIs expect it).
   - Stop mislabeling instructions as `agent_thought_chunk` on transcript replay long-term (use a neutral representation or omit).
   - **Fits stack:** map.ts / adapter emit only.

### P2 — Deeper protocol fit still without becoming an agent

1. **additionalDirectories**
   - Persist on session; include as path-only weak context or log once and ignore.
2. **Richer structured prompt assembly**
   - Stable sections: instructions / context / user; multi-block separators.
3. **Client capability awareness**
   - Parse `initialize` client caps (fs/terminal); log for debugging; store for future use.
4. **Live config when serve dies/starts**
   - Disable pcc in picker via `config_option_update` after re-probe.
5. **fm-access-pcc upstream asks** (track; don’t block fm-acp)
   - Token usage on chat completions
   - Image/schema on pcc via serve if Apple allows
   - Any richer stream events (if Apple adds them)

### P3 — Explicit non-goals (compose elsewhere)

Do **not** implement inside fm-acp unless the product goal changes:

- Full `tool_call` / permission / client `fs` / `terminal` agent loop on top of FM
- Executing host `mcpServers`
- Plans, modes, slash-command registries as a coding harness
- HTTP ACP transport unless a concrete host requires it
- Competing with oz-acp / agy-acp as a general agent

**Compose instead:**

- Host → fm-acp for on-device / PCC chat  
- Host → oz-acp / agy-acp for tools  
- Optional later: host-level router config, not an in-process tool runtime in fm-acp  

## Suggested sequencing

```mermaid
flowchart LR
  P0[P0 prompt flatten + images + docs] --> P1[P1 title availability usage]
  P1 --> P2[P2 caps refresh additionalDirs]
  P2 --> P3[P3 non-goals compose only]
```

## Acceptance ideas

- **P0:** Host-attached file context appears in the FM prompt; README states non-agent scope; unit tests for flattener/images; image capability matches backend reality.
- **P1:** First prompt sets session title; pcc runnable can flip after serve comes up without full process redesign (lazy re-probe).
- **P2:** initialize logs client caps; additionalDirectories persisted; config updates when serve health changes.
- **P3:** Documented non-goals only; no `tool_call` code paths.

## Implementation touchpoints (when executing)

| Work | Likely files |
|---|---|
| Prompt flatten / images | `src/map.ts`, `src/adapter.ts`, tests |
| Capabilities advertise | `src/adapter.ts` `initialize` |
| Title / session info | `src/adapter.ts`, `src/session-store.ts`, `src/types.ts` |
| Re-probe | `src/adapter.ts`, `src/backends/fm-access-pcc.ts`, `src/backends/resolve.ts` |
| Docs | `README.md`, `AGENTS.md` |
| Upstream usage/images | `fm-access-pcc` transport / respond |

## References

- ACP SDK (`@agentclientprotocol/sdk`) `SessionUpdate`, `PromptCapabilities`, `ContentBlock`, client fs/terminal/permission methods
- fm-acp: `src/adapter.ts`, `src/map.ts`, `src/index.ts`, `src/config-options.ts`
- Parent library: https://github.com/tariqwest/fm-access-PCC
- Sibling tool agents: oz-acp, agy-acp

## P3 deep dive
See `.agents/plans/p3-agentic-capabilities-exploration.md` (rudrankriyam + peer ACP composition).
