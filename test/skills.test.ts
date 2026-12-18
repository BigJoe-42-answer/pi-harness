// Regression tests for the Phase-2 skills/ deliverable (PLAN.md §8): the two
// skills ported from little-coder must exist and stay valid pi-native Agent
// Skills (dir + SKILL.md with name/description frontmatter). Run: npm test (vitest)
import { test } from "vitest";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skillsDir = join(here, "..", "skills");

// Minimal frontmatter parser covering the two shapes the skills use:
// inline `key: value` and folded `key: >-` blocks.
function parseFrontmatter(text: string) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const fm = m[1];
  const body = text.slice(m[0].length);
  const nameM = fm.match(/^name:\s*(.+)$/m);
  const name = nameM ? nameM[1].trim() : null;
  let description = "";
  // Folded scalar FIRST (`description: >` / `>-` / `|`, value on indented lines).
  // Must be checked before the inline form: an inline `^description:[ \t]*(.+)`
  // regex backtracks its space-match to zero, so its "value doesn't start with >"
  // guard would see a space and wrongly capture the bare `>-` indicator.
  const folded = fm.match(/^description:[ \t]*[>|-][-+]?[0-9]*[ \t]*$\n((?:[ \t]+[^\n]*\n?)+)/m);
  if (folded) {
    description = folded[1].split("\n").map((l) => l.trim()).filter(Boolean).join(" ");
  } else {
    const inline = fm.match(/^description:[ \t]*(.+)$/m);
    if (inline) description = inline[1].trim();
  }
  return { name, description, body };
}

const SKILLS = ["research-workflow", "benchmark-reproduction"];

for (const name of SKILLS) {
  test(`skills/${name}: SKILL.md exists with valid frontmatter`, () => {
    const p = join(skillsDir, name, "SKILL.md");
    assert.ok(existsSync(p), `missing ${p}`);
    const fm = parseFrontmatter(readFileSync(p, "utf8"));
    assert.ok(fm, "no YAML frontmatter block");
    assert.equal(fm.name, name, "declared name must match the directory (portable)");
    assert.match(fm.name, /^[a-z0-9]+(-[a-z0-9]+)*$/, "invalid skill-name characters");
    assert.ok(fm.name.length <= 64, "name over 64 chars");
    assert.ok(fm.description.length > 20, "description missing or too short to route on");
    assert.ok(fm.description.length <= 1024, "description over the 1024-char cap");
    assert.ok(fm.body.trim().length > 0, "skill body is empty");
  });
}

test("skills: both Phase-2 skills are present (no accidental deletion)", () => {
  for (const name of SKILLS) {
    assert.ok(existsSync(join(skillsDir, name, "SKILL.md")), `skills/${name}/SKILL.md gone`);
  }
});