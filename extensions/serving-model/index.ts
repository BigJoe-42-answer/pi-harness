/**
 * serving-model — show what the local server ACTUALLY serves in the TUI footer.
 *
 * Why: pi's footer prints the CONFIGURED model id (`state.model.id`), which
 * comes from models.json. The strata server runs llama.cpp with llamaswap, so
 * the model behind the endpoint can change while the config stays pinned — the
 * session then silently runs on a different model than the TUI names (observed:
 * config pinned qwen4-35b-a3b-ud-q6_k_xl while the server served
 * qwen3.8-flash-next-iq3_s). For benchmark honesty (PLAN.md §8.4: never
 * confound model identity with infra noise) the served model must be visible.
 *
 * What it does:
 *   - GETs `<baseUrl>/models` on the ACTIVE provider (OpenAI-compatible
 *     servers only — hosted providers have different endpoints), using the
 *     provider's resolved auth (key/headers) via ctx.modelRegistry.
 *   - Shows `serving <id>` in the footer; on mismatch with the configured id
 *     shows `⚠ serving <ids> ≠ <configured>` and notifies once per distinct
 *     served set.
 *   - Refreshes on session start, model switch, and after each agent turn
 *     (llamaswap can swap mid-session; /models is metadata, it does not touch
 *     the single inference slot), plus a manual `/serving` command.
 *
 * The pure helpers (modelsUrl / parseServedModels / statusText) are exported
 * for unit tests; the hooks only wire them to pi events.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface ServedModel {
  id: string;
  /** false only when the server explicitly says the model is NOT loaded. */
  loaded?: boolean;
}

export const STATUS_KEY = "serving-model";
export const FETCH_TIMEOUT_MS = 3000;
/** Auto-refreshes closer together than this are skipped (turn-end + model
 *  switch can fire back to back). */
export const MIN_REFRESH_MS = 2000;

/** `<baseUrl>/models` — works for both `/v1`-suffixed and root baseUrls
 *  (llama.cpp serves /models at the router root too). Exported for testing. */
export function modelsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/models`;
}

/** Parse an OpenAI-style /models body. llama.cpp adds `status` (string or
 *  {value}); treat only an explicit non-"loaded" value as not loaded.
 *  Exported for testing. */
export function parseServedModels(body: unknown): ServedModel[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: ServedModel[] = [];
  for (const entry of data) {
    const id = (entry as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !id) continue;
    const status = (entry as { status?: unknown } | null)?.status;
    let loaded: boolean | undefined;
    if (typeof status === "string") loaded = status === "loaded";
    else if (status && typeof status === "object") {
      const value = (status as { value?: unknown }).value;
      if (typeof value === "string") loaded = value === "loaded";
    }
    out.push({ id, loaded });
  }
  return out;
}

/** Footer text for the served set vs the configured model id. Exported for
 *  testing. */
export function statusText(served: ServedModel[], configuredId: string): string {
  const ids = served.filter((s) => s.loaded !== false).map((s) => s.id);
  if (ids.length === 0) return "serving: unknown";
  if (ids.includes(configuredId)) return `serving ${configuredId}`;
  return `⚠ serving ${ids.join(", ")} ≠ ${configuredId}`;
}

/** True for OpenAI-compatible APIs whose `/models` endpoint is meaningful. */
function isOpenAiCompatible(api: string | undefined): boolean {
  return typeof api === "string" && api.startsWith("openai");
}

export default function (pi: ExtensionAPI) {
  let lastRefreshAt = 0;
  let notifiedSet: string | null = null;

  async function refresh(ctx: ExtensionContext, manual: boolean): Promise<void> {
    const model = ctx.model;
    if (!model || !isOpenAiCompatible(model.api)) {
      if (manual) ctx.ui.notify("serving-model: active model's provider is not OpenAI-compatible; nothing to query.", "info");
      return;
    }
    // baseUrl source order: the composed Provider (models.json providers carry
    // it there — getProviderAuth() resolves the KEY but returns no baseUrl for
    // them, verified 2026-12-23), then the auth result (extension-registered
    // providers).
    const provider = ctx.modelRegistry.getProvider(model.provider);
    const auth = await ctx.modelRegistry.getProviderAuth(model.provider);
    const baseUrl = provider?.baseUrl ?? auth?.auth?.baseUrl;
    if (!baseUrl) {
      if (manual) ctx.ui.notify(`serving-model: provider "${model.provider}" has no baseUrl configured.`, "warning");
      return;
    }
    const headers: Record<string, string> = {};
    if (auth?.auth?.apiKey) headers.Authorization = `Bearer ${auth.auth.apiKey}`;
    for (const [k, v] of Object.entries(auth?.auth?.headers ?? {})) headers[k] = String(v);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    let served: ServedModel[];
    try {
      const res = await fetch(modelsUrl(baseUrl), { headers, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      served = parseServedModels(await res.json());
    } catch (err) {
      // Loud on manual ask, quiet otherwise: an unreachable server is already
      // loud the moment a real request fails.
      if (manual) ctx.ui.notify(`serving-model: ${baseUrl} query failed: ${String(err)}`, "warning");
      return;
    } finally {
      clearTimeout(timer);
    }

    ctx.ui.setStatus(STATUS_KEY, statusText(served, model.id));
    const ids = served.filter((s) => s.loaded !== false).map((s) => s.id);
    const set = ids.join(",");
    if (ids.length > 0 && !ids.includes(model.id) && set !== notifiedSet) {
      notifiedSet = set;
      ctx.ui.notify(
        `serving-model: ${baseUrl} serves "${set}" but this session is configured for "${model.id}" — the footer model name does NOT match the model actually answering.`,
        "warning",
      );
    }
    if (manual) {
      ctx.ui.notify(
        ids.length ? `serving-model: ${baseUrl} → ${set}` : `serving-model: ${baseUrl} reported no loaded models.`,
        "info",
      );
    }
  }

  function autoRefresh(ctx: ExtensionContext): void {
    const now = Date.now();
    if (now - lastRefreshAt < MIN_REFRESH_MS) return;
    lastRefreshAt = now;
    void refresh(ctx, false);
  }

  pi.on("session_start", async (_event, ctx) => {
    notifiedSet = null;
    lastRefreshAt = Date.now();
    await refresh(ctx, false);
  });
  pi.on("model_select", async (_event, ctx) => {
    lastRefreshAt = Date.now();
    await refresh(ctx, false);
  });
  // llamaswap can swap the model between turns; /models is metadata and does
  // not occupy the single inference slot.
  pi.on("agent_end", async (_event, ctx) => {
    autoRefresh(ctx);
  });

  pi.registerCommand("serving", {
    description: "Query the active provider's /models and show the model actually being served",
    handler: async (_args, ctx) => {
      lastRefreshAt = Date.now();
      await refresh(ctx, true);
    },
  });
}
