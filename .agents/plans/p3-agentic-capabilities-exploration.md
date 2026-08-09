# P3 exploration: agentic ACP capabilities vs peers

**Date:** 2026-08-08  
**Status:** research / options (not implementing coding-agent loop in fm-acp)  
**Context:** Follow-on to `.agents/plans/acp-host-capability-gaps.md` after P0–P2.  
**External lens:** [rudrankriyam](https://github.com/rudrankriyam) Apple FM / agent ecosystem, plus tariqwest peer adapters.

## What P3 meant in our gap plan

Explicit **non-goals inside fm-acp** unless product direction changes:

1. Full `tool_call` / permission / client `fs` / `terminal` agent loop on top of FM  
2. Executing host `mcpServers`  
3. Plans, modes, slash-command registries as a coding harness  
4. HTTP ACP transport (unless a host requires it)  
5. Competing with oz-acp / agy-acp as a general agent  

P3 is not “never useful”—it is “**don’t fake an agent inside the chat adapter**.” This note expands *how peers actually get those capabilities* and *which composition paths stay honest for fm-acp*.

## Capability matrix (who owns what)

| Capability | fm-acp (now) | oz-acp | agy-acp | fm-server | rudrankriyam stack |
|---|---|---|---|---|---|
| ACP session + text stream | Yes | Yes | Yes | N/A (HTTP) | Lab/CLI/app — not ACP |
| `tool_call` timeline | No | Yes (maps Oz run events) | Yes (maps agy DB/events) | OpenAI tools + MCP inject | Native FM `Tool` in **FoundationModelsAgent** / Lab |
| Permissions / approval | No | Via Oz + host UX | `skip_permissions` config | Server-side tool exec | Policy/allowlist/budgets in **FoundationModelsAgent** |
| Client FS / terminal | No | Oz agent uses tools | agy agent uses tools | N/A | App/OS integrations in Lab / MLX-Outil |
| MCP | Caps false; ignore `mcpServers` | Caps limited; Oz skills path | N/A-ish | **Yes** — inject MCP when client omits tools | Not ACP-MCP; FM tools / Lab |
| Computer use | No | Config `computer_use` → Oz | No first-class | No | Separate products |
| PCC / on-device FM | **Yes** (via fm-access-pcc) | No | No | system FFI + pcc lib | **afm**, Lab, Agent, Bench |
| Coding agent loop | No (by design) | **Yes** (Warp Oz) | **Yes** (Antigravity) | Thin tool loop around chat | **Yes** (Swift harness, not ACP) |

**Takeaway:** Peers that look “ACP-complete” either (a) **wrap a real agent CLI** that already tools, or (b) **are native Apple FM agent harnesses** outside ACP. Nobody turns raw `fm respond` into Claude-Code-class ACP without adding a harness layer.

## How tariqwest peers address P3 surfaces

### oz-acp — “ACP edge over a full agent”

- Backend: Warp `oz agent run` (cloud agent with tools, profiles, computer use).  
- ACP mapping: conversation deltas → `agent_message_chunk`, **`tool_call` / `tool_call_update`**, etc.  
- Config: model / effort / profile / **`computer_use`**.  
- MCP: advertised limited; real tool power lives in Oz, not in reimplementing MCP in the adapter.  
- **Lesson for fm-acp:** tool timeline is a **mapping** problem when the backend is already agentic. FM chat is not.

### agy-acp — same pattern, different CLI

- Backend: Google Antigravity `agy`.  
- Emits **`tool_call`** from conversation/DB replay.  
- Permissions: host-facing **`skip_permissions`** (dangerous auto-approve) mirrored to CLI flags.  
- **Lesson:** permission UX is backend-driven; ACP just exposes a config toggle.

### fm-server — HTTP OpenAI shape, not ACP agent

- OpenAI-compatible server; can inject **MCP tools** when the client sends none; auto-executes detected tool calls and re-prompts.  
- Uses **fm-access-pcc** for pcc and javascript-apple-fm-sdk for system.  
- **Lesson:** tool loops can sit **beside** FM as a separate product surface (HTTP), without stuffing them into ACP stdio. fm-acp should stay the ACP chat edge; fm-server (or another process) can be the toolful HTTP edge.

### acp-to-api / prompt-to-api / promptpipe — composition, not harnesses

- **acp-to-api:** OpenAI REST **in front of** local ACP agents (inverse of fm-acp).  
- **promptpipe:** normalize prompt/stdin across many CLIs including `fm` and `oz`.  
- **Lesson:** multi-agent *routing* belongs at host or gateway layer, not inside fm-acp’s process.

## How rudrankriyam’s ecosystem addresses “agent” on Apple FM

Profile focus: Apple Intelligence / Foundation Models, Swift, CLIs, labs—not ACP hosts.

### 1. Foundation-Models-Framework-CLI (`afm`) — generation + bridge CLI

- https://github.com/rudrankriyam/Foundation-Models-Framework-CLI  
- What fm-acp already uses as **on-device fallback**.  
- Surfaces: `session`, `respond`/`stream`/`chat`, `serve`, **`bridge`** to signed Foundation Lab, **`tool inspect|validate|call`** against `.afm/tools`.  
- **Agentic angle:** tools exist at CLI granularity (`afm tool call`), not as an ACP tool timeline. Bridge is a **PCC/Lab** path (historically relevant to our lab-bridge research), not a coding agent.  
- **Implication:** deeper `afm tool *` integration could expose **one-shot tool invoke** for power users, but that is still not session-long agentic ACP unless we build a loop.

### 2. FoundationModelsAgent — production **native** harness (closest “P3 done right” on FM)

- https://github.com/rudrankriyam/FoundationModelsAgent  
- Explicitly: **does not invent another tool protocol**—uses Apple’s native `LanguageModelSession` / `Tool` / `Transcript`.  
- Adds what hosts want *around* tools:  
  - approval / allowlist **policy**  
  - per-run and per-tool **budgets**  
  - timeouts, retries  
  - transcript **checkpoints**  
  - SQLite **memory** + search tool  
  - ordered **run events** (`profileToolAllowed|Denied|BudgetExhausted`, …)  
  - **child agent as tool**, dynamic profile tool governance  
- Platforms: iOS / macOS / visionOS (Swift), **not** ACP stdio.  
- **Implication for fm-acp:** the “correct” way to get real FM tool-use is **native harness or app embedding**, not Node wrapping `fm respond`. An ACP bridge *to FoundationModelsAgent* (if/when it exposes a stable CLI/RPC) would be a **new adapter product**, not a feature flag on fm-acp.

### 3. Foundation-Models-Framework-Lab — interactive workbench

- https://github.com/rudrankriyam/Foundation-Models-Framework-Lab  
- App with playground, recipes, labs, streaming chat, tool-calling demos, HealthKit/speech/RAG experiments.  
- **Implication:** product/UX reference for what “FM agent” means to Apple-native developers; not a drop-in for Zed ACP.

### 4. FoundationModelsBench — eval, including agentic tools suite

- https://github.com/rudrankriyam/FoundationModelsBench  
- Suites for quality, **agentic tools**, safety, performance across on-device / PCC / adapters.  
- **Implication:** if fm-acp ever claims tool capability, Bench (or similar) is how you prove it—today we should not claim it.

### 5. MLX-Outil — tool calling with **MLX** models (not Apple FM session tools)

- Cross-platform tool managers (Weather, Health, Calendar, …) with Qwen via MLX Swift.  
- **Implication:** alternate on-device stack; different model runtime. Interesting if you want toolful local agents **without** Apple FM tool APIs—but orthogonal to fm-acp’s FM path.

### 6. Chain-of-Agents / CoreVoiceAgent — specialized agent pipelines

- CoA: long-context worker/manager pattern (cloud or MLX).  
- CoreVoiceAgent: mic → ASR → responder (optional FM Agent) → TTS.  
- **Implication:** vertical agents compose FM as a **brain**, same as “compose oz for tools, fm-acp for chat.”

## Expanded P3 options for *this* repo (honest paths)

Ranked from “stay pure” to “new product.”

### P3-A — Documented composition (recommended default)

- Hosts register **both** fm-acp (chat/PCC) and oz-acp/agy-acp (tools).  
- README already positions this; optional notebook: “Zed: two agent_servers.”  
- **Cost:** zero code. **Fidelity:** high.

### P3-B — Gateway composition

- Use **acp-to-api** or host routing so OpenAI clients hit coding ACP agents, while FM stays on fm-acp/fm-server.  
- **Cost:** ops/docs. No fake tools inside fm-acp.

### P3-C — Thin “tool observe” only if a backend emits tools

- Only if a future `fm` / Lab / bridge stream includes structured tool events we can map 1:1 to ACP `tool_call`.  
- Today **fm serve chat completions** and **fm respond** do not give Oz-like tool timelines.  
- **Do not** invent tool calls from free-text “I will run …” narration.

### P3-D — Optional experimental: host MCP → prompt injection (not execution)

- Serialize allowed MCP tool *descriptions* into system instructions (“you have no executor; describe calls”).  
- Dangerous for UX (model invents tool JSON hosts might misread).  
- **Not recommended** unless paired with a real executor process.

### P3-E — Optional experimental: `afm tool call` as a **manual** config/action

- Not an agent loop: a session config or slash-like host command that runs one allowlisted tool.  
- Still needs policy (allowlist, timeouts)—FoundationModelsAgent’s design is the reference.  
- Better as a **separate small CLI** or Lab feature than core fm-acp.

### P3-F — New project: `fm-agent-acp` (or Swift side-car)

- If product wants ACP hosts to drive **native FM tools**:  
  - Side-car process wrapping FoundationModelsAgent or Lab bridge with JSON-RPC ACP.  
  - fm-acp remains the dumb/reliable chat+PCC edge.  
- Aligns with how oz-acp wraps Oz rather than reimplementing Warp.

### P3-G — Explicit forever non-goals in fm-acp

Keep rejecting:

- In-process shell/fs agent “because the model asked”  
- Spoofing Terminal ancestry for PCC child tools  
- node-pty as a PCC unlock  
- Full MCP client runtime inside the stdio adapter  

## Architectural sketch (composition)

```text
                    ┌──────────────────────────┐
                    │  ACP host (Zed, etc.)    │
                    └────────────┬─────────────┘
           ┌─────────────────────┼─────────────────────┐
           ▼                     ▼                     ▼
    ┌─────────────┐      ┌─────────────┐      ┌──────────────────┐
    │ fm-acp      │      │ oz-acp /    │      │ (future)         │
    │ chat + PCC  │      │ agy-acp     │      │ fm-agent-acp     │
    └──────┬──────┘      └──────┬──────┘      └────────┬─────────┘
           │                    │                      │
           ▼                    ▼                      ▼
    fm-access-pcc / afm   oz / agy CLIs      FoundationModelsAgent
    fm serve (Terminal)   real tools         native FM Tool + policy
```

## Recommendations

1. **Do not expand fm-acp into P3 agent loop** after P0–P2; the peer evidence says adapters should wrap harnesses, not become them.  
2. **Treat rudrankriyam/FoundationModelsAgent as the north-star for FM tool governance** if you ever build a Swift/native ACP side-car.  
3. **Treat oz-acp/agy-acp as the north-star for ACP tool timelines** (map backend events → `tool_call*`).  
4. **Keep fm-server** as the place for OpenAI-tool/MCP experiments on FM HTTP.  
5. **Optional next research spikes** (still not fm-acp core):  
   - Spike: does any `fm serve` / Lab bridge payload expose tool calls?  
   - Spike: FoundationModelsAgent CLI/RPC surface for external hosts?  
   - Docs: dual-agent Zed config (fm + oz).  
6. Update gap plan P3 section to link this file when convenient.

## References

- https://github.com/rudrankriyam/rudrankriyam  
- https://github.com/rudrankriyam/FoundationModelsAgent  
- https://github.com/rudrankriyam/Foundation-Models-Framework-CLI  
- https://github.com/rudrankriyam/Foundation-Models-Framework-Lab  
- https://github.com/rudrankriyam/FoundationModelsBench  
- https://github.com/rudrankriyam/MLX-Outil  
- Local: oz-acp, agy-acp, fm-server, fm-access-pcc, acp-to-api  
- Prior plan: `.agents/plans/acp-host-capability-gaps.md`
