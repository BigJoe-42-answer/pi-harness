// §5.3 regression: CJK wide-char terminal overflow. pi-tui aborts when a
// rendered line exceeds the terminal width; counting CJK as 1 column/char
// overflowed and crashed pi. These tests pin the width-aware truncation that
// prevents it. Run: npm test (vitest)
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  charWidth,
  visibleWidth,
  truncateLineToWidth,
  stripAnsi,
  terminalColumns,
} from "../extensions/_shared/width.ts";

test("charWidth: ASCII is 1 column", () => {
  assert.equal(charWidth("a"), 1);
  assert.equal(charWidth("Z"), 1);
  assert.equal(charWidth(" "), 1);
});
test("charWidth: CJK / Hangul / kana / fullwidth are 2 columns", () => {
  assert.equal(charWidth("中"), 2); // CJK Unified
  assert.equal(charWidth("한"), 2); // Hangul syllable
  assert.equal(charWidth("あ"), 2); // hiragana
  assert.equal(charWidth("Ａ"), 2); // fullwidth A
});
test("charWidth: emoji are 2 columns", () => {
  // 😀 (U+1F600, Emoticons) and 🧑 (U+1F9D1, Supplemental Symbols) are both in
  // the table's width-2 ranges. NOTE: the table is a deliberate "closely enough"
  // approximation — it covers U+1F300–1F64F and U+1F900–1F9FF but NOT, e.g.,
  // Transport U+1F680–1F6FF (🚀 counts as 1). terminalColumns() applies a 2-column
  // SAFETY_MARGIN so an occasional undercount cannot overflow the line.
  assert.equal(charWidth("😀"), 2);
  assert.equal(charWidth("🧑"), 2);
});
test("charWidth: combining marks and control chars are 0", () => {
  assert.equal(charWidth("\u0301"), 0); // combining acute accent
  assert.equal(charWidth("\u200b"), 0); // zero-width space
  assert.equal(charWidth("\u0000"), 0); // NUL
});
test("visibleWidth: CJK string is twice the char count (the overflow bug)", () => {
  // 10 CJK chars = 20 columns. Counted as 1/char it would read 10 and overflow
  // a 15-column terminal; correctly it is 20.
  assert.equal(visibleWidth("中文中文中文中文中文"), 20);
  assert.equal(visibleWidth("hello"), 5);
  assert.equal(visibleWidth("hello中"), 7);
});
test("visibleWidth: ANSI escapes do not count", () => {
  assert.equal(visibleWidth("\x1b[31mred\x1b[0m"), 3);
  assert.equal(stripAnsi("\x1b[31mred\x1b[0m"), "red");
});
test("truncateLineToWidth: a long CJK line is cut to fit (regression)", () => {
  const line = "中".repeat(50); // 100 columns
  const cut = truncateLineToWidth(line, 20);
  // visible width of the result (minus the ellipsis+reset chrome) must fit 20
  const visible = visibleWidth(cut.replace(/\x1b\[0m$/, ""));
  assert.ok(visible <= 20, `expected <=20 columns, got ${visible}`);
  assert.ok(cut.includes("…"), "ellipsis appended");
});
test("truncateLineToWidth: short lines pass through untouched", () => {
  assert.equal(truncateLineToWidth("short", 20), "short");
  assert.equal(truncateLineToWidth("中文", 20), "中文"); // 4 cols <= 20
});
test("truncateLineToWidth: ANSI preserved, reset appended", () => {
  const cut = truncateLineToWidth("\x1b[31m" + "中".repeat(50), 20);
  assert.ok(cut.startsWith("\x1b[31m"), "leading color preserved");
  assert.ok(cut.endsWith("\x1b[0m"), "reset appended so color cannot bleed");
});
test("truncateLineToWidth: maxWidth <= 0 returns empty (defensive)", () => {
  assert.equal(truncateLineToWidth("anything", 0), "");
  assert.equal(truncateLineToWidth("anything", -5), "");
});
test("truncateLineToWidth: mixed CJK+ASCII respects column budget", () => {
  const line = "a中b中c中d中e中f中g中h中"; // 8 ASCII (a–h) + 8 CJK = 8 + 16 = 24 cols
  assert.equal(visibleWidth(line), 24);
  const cut = truncateLineToWidth(line, 12);
  const visible = visibleWidth(cut.replace(/\x1b\[0m$/, ""));
  assert.ok(visible <= 12, `expected <=12 columns, got ${visible}`);
});
test("terminalColumns: never below 20, applies safety margin", () => {
  // In a non-TTY test run, stdout.columns is undefined → fallback path.
  const w = terminalColumns(80);
  assert.ok(w >= 20);
  assert.ok(w <= 80);
});
