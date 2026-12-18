/**
 * bakeoff probe — deterministic lens/lsp bake-off harness (Phase 2, PLAN.md §4).
 *
 * Runs the diagnostics tool of the pass named by PI_BAKEOFF_PASS ("lens"|"lsp")
 * against the planted-error fixtures in /tmp/bakeoff via ctx.executeTool — the
 * same validation/hook/permission path a model-issued call takes — and writes
 * the RAW outcomes to /tmp/bakeoff/results-<pass>.json. The model only has to
 * call this one tool; diagnostic quality is judged from the file, not from the
 * model's prose (small-model self-reports are unreliable, PLAN.md §0).
 *
 * Also dumps the parameter schemas of every *diagnostics* tool on agent_start
 * to /tmp/bakeoff/schemas-<pass>.json (ground truth for the argument shapes).
 *
 * Not part of the shipped harness: temporary bake-off scaffolding.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { writeFileSync } from "node:fs";

const PASS = process.env.PI_BAKEOFF_PASS ?? "unknown";
const WS = process.env.PI_BAKEOFF_WS ?? "/home/fred/bakeoff-ws";
const FIXTURES = [`${WS}/err.ts`, `${WS}/err.py`, `${WS}/err-lint.py`, `${WS}/err.c`];

function safeJson(v: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(v, (_k, val) => (typeof val === "bigint" ? String(val) : val)));
  } catch {
    return { unserializable: String(v) };
  }
}

async function callTool(ctx: any, name: string, args: unknown): Promise<any> {
  try {
    const outcome = await ctx.executeTool(name, args);
    return { ok: !(outcome as any)?.isError, outcome: safeJson(outcome) };
  } catch (e: any) {
    return { ok: false, thrown: String(e?.message ?? e) };
  }
}

export default function (pi: ExtensionAPI) {
  pi.on("agent_start", async () => {
    try {
      const tools = (pi as any).getAllTools?.() ?? [];
      const rows = tools
        .map((t: any) => t?.definition ?? t)
        .filter((t: any) => /diagnostic/i.test(String(t?.name ?? "")))
        .map((t: any) => ({ name: t.name, parameters: safeJson(t.parameters) }));
      writeFileSync(`/tmp/bakeoff/schemas-${PASS}.json`, JSON.stringify(rows, null, 2));
    } catch (e: any) {
      writeFileSync(`/tmp/bakeoff/schemas-${PASS}.json`, JSON.stringify({ error: String(e?.message ?? e) }));
    }
  });

  pi.registerTool({
    name: "bakeoff_probe",
    label: "Bakeoff Probe",
    description:
      "Run the diagnostics tool of the current bake-off pass on the fixture files and write raw results. Call once with {}.",
    promptSnippet: "bakeoff probe: run diagnostics fixtures",
    parameters: Type.Object({}),
    async execute(_toolCallId: string, _params: unknown, _signal: unknown, _onUpdate: unknown, ctx: any) {
      const results: Record<string, unknown> = { pass: PASS, cwd: ctx?.cwd, fixtures: {} as Record<string, unknown> };
      const perFixture: Record<string, unknown> = {};

      for (const f of FIXTURES) {
        if (PASS === "lsp") {
          perFixture[f] = await callTool(ctx, "lsp_diagnostics", { paths: [f], root: WS });
        } else {
          // lens_diagnostics: try argument shapes in order; record every attempt.
          const attempts: unknown[] = [];
          const shapes = [
            { source: "lsp", scope: "paths", path: f, refreshRunners: "cheap" },
            { paths: [f], mode: "full", refreshRunners: "cheap", analysisRoot: WS },
            { paths: [f], mode: "full" },
          ];
          let settled: unknown = null;
          for (const args of shapes) {
            const r = await callTool(ctx, "lens_diagnostics", args);
            attempts.push({ args, ok: (r as any).ok });
            if ((r as any).ok) {
              settled = r;
              break;
            }
          }
          perFixture[f] = settled ?? { allAttemptsFailed: true, attempts };
        }
      }

      results.fixtures = perFixture;
      writeFileSync(`/tmp/bakeoff/results-${PASS}.json`, JSON.stringify(results, null, 2));
      return {
        content: [{ type: "text" as const, text: `bakeoff probe (${PASS}) wrote /tmp/bakeoff/results-${PASS}.json` }],
      };
    },
  });
}