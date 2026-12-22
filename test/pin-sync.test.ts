// Guard for CHECK_PLAN.md WP-C2 finding C2-1: the exact pin list lives in TWO
// places — install.sh `PACKAGES[]` and settings/settings.json.example
// `packages[]` — and docs/PINNING.md says they "must stay in sync" by hand.
// This test makes that sync a build gate instead of a convention.
import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");

function installerPackages(): string[] {
  const sh = readFileSync(join(repo, "install.sh"), "utf8");
  const m = sh.match(/PACKAGES=\(\n([\s\S]*?)\n\)/);
  assert.ok(m, "install.sh: PACKAGES=( … ) block not found");
  return m[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.replace(/^"|"$/g, ""));
}

function examplePackages(): string[] {
  const settings = JSON.parse(
    readFileSync(join(repo, "settings", "settings.json.example"), "utf8"),
  );
  assert.ok(Array.isArray(settings.packages), "settings.json.example: packages[] missing");
  return settings.packages;
}

test("install.sh PACKAGES[] and settings.json.example packages[] are identical", () => {
  assert.deepEqual(examplePackages(), installerPackages());
});

test("every pin is exact (npm:<pkg>@<version>, no ranges or latest)", () => {
  for (const spec of installerPackages()) {
    assert.match(spec, /^npm:(@[^/]+\/)?[^@]+@[^@^~><*]+$/, `not an exact pin: ${spec}`);
  }
});
