import {
  defaultFmServeSocket,
  ensureFmServe,
  fmServeHealth,
  transportGetAvailableModels,
  transportRespond,
  type ServeBootstrapResult,
} from "fm-access-pcc";
import { applyFmAccessPccEnvBridge } from "../env-bridge.ts";
import {
  FmAcpError,
  type ModelAvailability,
  type PromptTurnRequest,
  type PromptTurnResult,
} from "../types.ts";

export type { ServeBootstrapResult };

export function resolveFmAccessServeSocket(env: NodeJS.ProcessEnv = process.env): string {
  applyFmAccessPccEnvBridge(env);
  return defaultFmServeSocket(env);
}

export async function ensureFmAccessServe(
  opts: {
    socketPath?: string;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<ServeBootstrapResult> {
  const env = opts.env ?? process.env;
  applyFmAccessPccEnvBridge(env);
  return ensureFmServe({
    socketPath: opts.socketPath ?? defaultFmServeSocket(env),
    env,
  });
}

export async function probeFmAccessServeHealth(
  socketPath?: string,
  signal?: AbortSignal,
): Promise<boolean> {
  applyFmAccessPccEnvBridge();
  const sock = socketPath ?? defaultFmServeSocket();
  const health = await fmServeHealth(sock, signal);
  return Boolean(health);
}

export async function fmAccessAvailable(signal?: AbortSignal): Promise<{
  models: ModelAvailability[];
  source: "fm-serve" | "lab-bridge" | "none";
}> {
  applyFmAccessPccEnvBridge();
  try {
    const models = await transportGetAvailableModels(undefined, signal);
    if (!models.length) {
      return {
        models: [
          { id: "system", available: true, runnableInCurrentProcess: true },
          {
            id: "pcc",
            available: false,
            runnableInCurrentProcess: false,
            reason: "Start Terminal-hosted `fm serve --socket` for PCC (via fm-access-pcc)",
          },
        ],
        source: "none",
      };
    }
    const mapped: ModelAvailability[] = models.map((m) => ({
      id: m.model,
      available: Boolean(m.available),
      runnableInCurrentProcess: Boolean(m.available),
      reason: m.reason ?? null,
    }));
    const src = models.find((m) => m.source)?.source;
    if (src === "fm-serve" || mapped.some((m) => m.available && m.id === "pcc")) {
      return { models: mapped, source: "fm-serve" };
    }
    return { models: mapped, source: "none" };
  } catch (err) {
    console.error("[fm-acp] fm-access-pcc availability failed:", (err as Error).message);
    return {
      models: [
        { id: "system", available: true, runnableInCurrentProcess: true },
        {
          id: "pcc",
          available: false,
          runnableInCurrentProcess: false,
          reason: (err as Error).message,
        },
      ],
      source: "none",
    };
  }
}

function historyForAccess(req: PromptTurnRequest): Array<{
  role: "system" | "user" | "assistant";
  content: string;
}> {
  const out: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];
  for (const h of req.history ?? []) {
    if (h.role === "system" || h.role === "user" || h.role === "assistant") {
      out.push({ role: h.role, content: h.text });
    }
  }
  return out;
}

/** CLI-only options cannot be applied by the serve-only library. */
export function unsupportedServeOptions(req: PromptTurnRequest): string[] {
  const options: string[] = [];
  if (req.useCase && req.useCase !== "general") options.push("use_case");
  if (req.guardrails && req.guardrails !== "default") options.push("guardrails");
  if (req.greedy) options.push("greedy");
  if (req.images?.length) options.push("images");
  return options;
}

/** PCC + serve path owned by fm-access-pcc. */
export async function fmAccessPromptTurn(
  req: PromptTurnRequest,
  _opts: { bridgeEnabled?: boolean | null } = {},
): Promise<PromptTurnResult> {
  applyFmAccessPccEnvBridge();
  const unsupported = unsupportedServeOptions(req);
  if (unsupported.length) {
    throw new FmAcpError(`fm-access-pcc serve does not support: ${unsupported.join(", ")}`);
  }
  try {
    const options = {
      model: req.modelId,
      instructions: req.instructions ?? undefined,
      history: historyForAccess(req),
      signal: req.signal,
    };
    let text = "";
    if (req.onText) {
      for await (const chunk of transportRespond(req.prompt, { ...options, stream: true })) {
        if (!chunk.text) continue;
        text += chunk.text;
        await req.onText(chunk.text);
      }
    } else {
      text = (await transportRespond(req.prompt, options)).text;
    }
    if (!text) throw new FmAcpError("fm-access-pcc returned empty response");
    return { text, backend: "fm-serve" };
  } catch (err) {
    if (err instanceof FmAcpError) throw err;
    throw new FmAcpError((err as Error).message || String(err));
  }
}
