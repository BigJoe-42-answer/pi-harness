// Deterministic tool list: dump every registered tool name once the agent
// starts (all extensions have registered by then). No model reliability involved.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("agent_start", async () => {
    try {
      const tools = (pi as any).getAllTools?.() ?? [];
      const rows = tools.map((t: any) => {
        const name = t?.name ?? t?.definition?.name ?? String(t);
        const active = t?.active ?? t?.isActive ?? t?.definition?.active;
        const exposure = t?.exposure ?? t?.definition?.exposure;
        return name + (active === undefined ? "" : ":active=" + active) + (exposure ? ":exp=" + exposure : "");
      });
      console.error("TOOLS-DUMP [" + rows.length + "]: " + rows.sort().join(", "));
    } catch (e: any) {
      console.error("TOOLS-DUMP failed:", e?.message);
    }
  });
}
