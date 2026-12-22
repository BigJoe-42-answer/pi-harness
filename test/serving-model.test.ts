// Unit tests for serving-model's pure helpers: /models URL building, OpenAI +
// llama.cpp response parsing (string and {value} status forms), and the footer
// status text incl. the llamaswap mismatch warning. Run: npm test (vitest)
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  modelsUrl,
  parseServedModels,
  statusText,
} from "../extensions/serving-model/index.ts";

// ── modelsUrl ─────────────────────────────────────────────────────────────
test("modelsUrl: /v1-suffixed baseUrl (strata form)", () => {
  assert.equal(modelsUrl("http://192.168.40.112:8080/v1"), "http://192.168.40.112:8080/v1/models");
});
test("modelsUrl: root baseUrl with trailing slashes (llama.cpp router form)", () => {
  assert.equal(modelsUrl("http://127.0.0.1:9931///"), "http://127.0.0.1:9931/models");
});

// ── parseServedModels ─────────────────────────────────────────────────────
test("parse: single-model llamaswap response (status {value: loaded})", () => {
  const body = {
    object: "list",
    data: [
      {
        id: "qwen3.8-flash-next-iq3_s",
        owned_by: "strata",
        status: { value: "loaded" },
        max_model_len: 262144,
      },
    ],
  };
  assert.deepEqual(parseServedModels(body), [{ id: "qwen3.8-flash-next-iq3_s", loaded: true }]);
});
test("parse: plain OpenAI response without status → loaded unknown (undefined, not false)", () => {
  assert.deepEqual(parseServedModels({ data: [{ id: "gpt-x" }] }), [{ id: "gpt-x", loaded: undefined }]);
});
test("parse: router response with an unloaded model", () => {
  const served = parseServedModels({
    data: [
      { id: "a", status: "loaded" },
      { id: "b", status: "no_slot" },
    ],
  });
  assert.deepEqual(served, [
    { id: "a", loaded: true },
    { id: "b", loaded: false },
  ]);
});
test("parse: malformed bodies yield empty list, never throw", () => {
  assert.deepEqual(parseServedModels(null), []);
  assert.deepEqual(parseServedModels({}), []);
  assert.deepEqual(parseServedModels({ data: "nope" }), []);
  assert.deepEqual(parseServedModels({ data: [null, { id: "" }, { noId: 1 }] }), []);
});

// ── statusText ────────────────────────────────────────────────────────────
test("status: served == configured → plain 'serving <id>'", () => {
  assert.equal(
    statusText([{ id: "qwen4-35b-a3b-ud-q6_k_xl", loaded: true }], "qwen4-35b-a3b-ud-q6_k_xl"),
    "serving qwen4-35b-a3b-ud-q6_k_xl",
  );
});
test("status: llamaswap mismatch → warning with both ids (the reported bug)", () => {
  assert.equal(
    statusText([{ id: "qwen3.8-flash-next-iq3_s", loaded: true }], "qwen4-35b-a3b-ud-q6_k_xl"),
    "⚠ serving qwen3.8-flash-next-iq3_s ≠ qwen4-35b-a3b-ud-q6_k_xl",
  );
});
test("status: router with configured among several loaded → no warning", () => {
  const served = [
    { id: "a", loaded: true },
    { id: "b", loaded: true },
    { id: "c", loaded: false },
  ];
  assert.equal(statusText(served, "b"), "serving b");
});
test("status: nothing loaded → 'serving: unknown'", () => {
  assert.equal(statusText([{ id: "a", loaded: false }], "a"), "serving: unknown");
  assert.equal(statusText([], "a"), "serving: unknown");
});
test("status: multi-model mismatch lists all loaded ids", () => {
  assert.equal(
    statusText([{ id: "a", loaded: true }, { id: "b", loaded: true }], "z"),
    "⚠ serving a, b ≠ z",
  );
});
