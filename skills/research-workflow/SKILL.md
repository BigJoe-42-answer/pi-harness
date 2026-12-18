---
name: research-workflow
description: >-
  Evidence-first research workflow: decompose the question into unknowns, gather
  facts from the web with the research tools, and verify every claim against a
  cited source before answering. Use on any task that requires looking up facts,
  comparing options, or making claims that must be sourced — e.g. "find out what
  X is", "compare A and B", "what is the current version of Y", or any question
  whose answer is not already in the workspace.
---

# Research workflow (evidence-first)

Research tasks are won by discipline, not by typing speed. Do not state a fact
you have not just verified with a tool call, and do not let a plausible-sounding
guess masquerade as a finding.

## Steps

1. **Decompose.** Restate the question as one or two concrete unknowns. Write
   them down before you start fetching. If the question is really several
   questions, split it.

2. **Gather, one unknown at a time.** For each unknown, use the research tools
   that fit the source:
   - `websearch` to discover candidate sources, then `webfetch` to read the one
     that looks authoritative (prefer primary docs, specs, changelogs, repos).
   - `agent_browser` (open → snapshot/extract) when the page is interactive,
     JS-rendered, or behind a layout that `webfetch` flattens badly.
   - `read` / `grep` / `glob` when the answer is actually in the local workspace.

3. **Cite as you go.** For every fact you intend to use, keep the **source URL
   and the exact supporting snippet** (a sentence or two, verbatim). A fact with
   no URL+snippet is not yet a fact — it is a hypothesis.

4. **Verify before answering.** Re-read your planned answer claim by claim. For
   each claim, point to the URL+snippet that supports it. If any claim has no
   support, either delete the claim or go fetch one more source. Prefer
   confirming a surprising or load-bearing fact against a second independent
   source.

5. **Answer with citations.** Present findings with their sources attached
   (inline URL or a short `Sources:` list). State confidence honestly.

## Stop conditions

- Every claim in your answer has a cited source → answer.
- You have made 3+ search/fetch refinements and still have no usable evidence →
  say **"insufficient evidence"** and report what you tried. Do NOT guess and do
  NOT pad the answer with unverified filler.
- Sources disagree → report the disagreement and which source you trust more,
  and why. Do not silently pick one.

## Anti-patterns

- Answering from memory when the question asks for current/verifiable facts.
- Stating a number, version, date, or quote without a source you fetched this
  turn.
- Treating a search-result snippet as if you read the page (fetch it).
- Continuing to search past the point of diminishing returns instead of
  declaring insufficient evidence.

---
*Provenance: adapted from little-coder `skills/protocols/research_protocol.md`
and `cite_before_answer.md`. little-coder's `EvidenceAdd`/`EvidenceList` id-based
ledger is GAIA-benchmark-specific and is intentionally NOT used here; the
evidence-first discipline is preserved via inline URL+snippet citation instead.*