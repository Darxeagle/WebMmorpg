---
name: refactoring
description: >
  Find and (optionally) implement structural/architectural refactor opportunities in this codebase —
  duplicated logic scattered across multiple call sites, two parallel systems quietly doing the same job
  (e.g. a bespoke field next to an existing engine mechanism that already covers it), a special case
  hardcoded because the general mechanism has no dispatch hook for it, code that's only exercised by
  tests and never runs in production, non-exhaustive switches over an open type hierarchy, or a new
  table/controller built where an existing one should have been reused or extended. Always use this
  skill when the user asks to find refactor opportunities, review the architecture for cleanup, spot
  technical debt, or asks in Russian — "найди места где требуется рефактор", "что стоит отрефакторить",
  "покажи технический долг", "проверь архитектуру", "что тут можно почистить/унифицировать" — even
  without the literal word "refactor". Do NOT use this for micro-style/formatting/simplification passes
  (that's the "simplify" skill) or for hunting bugs/correctness issues (that's "/code-review") — this
  skill is specifically about structural rough edges at the level of "two things doing the same job" or
  "a workaround bypassing the general mechanism", not style or correctness.
---

# Refactoring

Find and fix structural rough edges: debt from a system's design evolving without a cleanup pass. Not every
awkward line is worth flagging.

## What counts as a rough edge

- **Duplicated logic across call sites.** Test: if you changed one copy, would the others become subtly wrong?
- **Two parallel systems doing the same job** (a bespoke `SpeedMultiplier` next to a buff-based `Slow`). The
  tell: a reader of the final value has to combine both.
- **A special case hardcoded because the general mechanism has no hook for it.** Add the hook; do not keep the
  special case.
- **Code exercised only by tests.** Grep a method's real callers: if all are in `tests/`, it is dead weight or
  false confidence.
- **Non-exhaustive `switch` over an open type hierarchy** with no `default`: an unhandled case silently no-ops.
- **A new table, controller or system where an existing one should have been reused.** A second way to do what
  the codebase already does is the finding, not the fix.

## Phase 1: find, do not fix yet

Scope the search: if the user named no area, ask or infer the subsystem ("the whole codebase" gives an
unreviewable wall). Delegate a broad sweep of an unfamiliar area to an `Explore` agent; use `Grep` and `Read`
for a narrow one. Read the actual call sites before flagging: a duplication can differ in a load-bearing way,
and a doc comment's justification must be checked against the code, not taken on faith.

## Phase 2: report compactly, then stop

Rank findings by significance: a one-line summary, the concrete failure or cost, a `file:line` citation. No
implementation plan yet: the user picks which findings to act on.

## Phase 3: scope the implementation

- A finding with more than one reasonable way to unify (route both through one dispatch point vs collapse them)
  is a fork for the user: ask, recommended option first.
- Work touching more than 3-4 files, or with real trade-offs, gets a written plan (files, what moves where)
  before any edit.
- Before reordering or extending an `enum` read from a checked-in JSON config, grep the config: a raw integer
  ordinal silently reinterprets every row after an inserted member. `[JsonConverter(typeof(JsonStringEnumConverter))]`
  on the type serializes by name and is reorder-safe.

## Phase 4: implement incrementally, verify honestly

**Server code is edited only by the `server-developer` role** (root `CLAUDE.md`): for a server refactor, hand the agreed
scope to a sub-session that takes that role instead of editing it from here. The rest of this phase is the discipline
that sub-session follows.

Build and test after each independently buildable chunk, not once at the end. The suites are not a clean baseline
(known flaky tests are listed in the root `CLAUDE.md`):

- Never blame a change for a failure seen in one run: rerun the class in isolation. To compare against a
  baseline use a disposable checkout of HEAD, not `git stash`.
- Before staging, check each changed file is yours (`git diff`): a concurrent session may be mid-edit elsewhere.
- A failure unrelated to your diff is a separate follow-up with a precise repro, not an inline fix.

## Pitfalls

- **Virtual dispatch in a base constructor.** C# calls the subclass override before its fields are assigned: the
  base constructor must write its private backing field, never the virtual property.
- **Making a snapshot value live.** Before turning a disposable "engine result" into real state, audit callers
  that treated the call as side-effect-free: one will now apply the effect twice.
- **Migrating a value between systems.** Units differ (multiplier `0.5` vs percent delta `-50`): convert
  explicitly. Moving a tunable from injectable test config to real loaded data breaks every test that shortened
  it: recompute their tick-math.
- **Retiring a hardcoded id, type or flag.** Grep every reference, not only the method the plan is built around.
- **Collapsing a callback that doubled as something else.** List everything the repeated invocation implicitly
  provided (a liveness recheck, a state refresh) and ask about each rather than silently dropping it.
- **Unifying two similar systems.** Share the part that is actually identical, not the whole; list what each
  caller's old check allowed, since the shared rule may be narrower.
- **A "done" flag cleared before the effects are done.** If an action outlives the method that started it,
  anything reading the flag needs a second source of truth for the tail.
- **Bypassing a guarded entry point.** Calling the primitive directly re-opens the hole the guard closed. When a
  new way to be busy appears, grep every direct call to the primitive, not just the wrapper's.
- **Event order follows the dependency graph.** If two handlers on one event need an order, make it an explicit
  direct call, not subscription order.
- **A fix to shared infrastructure** can break a neighbouring guarantee: run the full suite, not just the
  regression test for the bug.

Keep Pitfalls to about 10 bullets: fold a new lesson into an existing one. Server-specific history lives in git.
