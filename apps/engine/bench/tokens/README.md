# Token bench

What a coworker session costs in tokens, on the engine of this checkout and real models. Every change
meant to lower the consumption is measured here before it ships, against the code it changes, and its
numbers go to `RESULTS.md`.

The engine runs in process (`engine.ts`): a temporary data dir, the HTTP routes called directly, and a
spy on `fetch` that keeps every request a model receives with the usage the provider counted. The CLI
providers (`claude`, `codex`) run outside the spy: their calls are read back from the steps the engine
records.

## Scenarios

| Scenario | File | What it measures |
|---|---|---|
| `research` | `scenarios.ts` | 9 turns, 4 web pages, a fact to keep, a file, questions on earlier reads |
| `ops` | `scenarios.ts` | 10 turns on a lead table: database, memory, a routine, an export |
| `long` | `scenarios.ts` | 21 turns and 12 pages: crosses the 100K price step of Haiku and the compaction threshold |
| `pasted` | `scenarios.ts` | 5 order logs pasted whole, then 2 questions: crosses the 204K a Codex session is summarised at |
| `skill` | `scenarios.ts` | a coworker with 2 skills and 10 memories, a task that needs one of the skills |
| `ondemand` | `scenarios.ts` | a skill to create and a question on the model: tools reached through `tool_search` |
| `call` | `scenarios.ts` | a coworker that calls another one twice, each call a new session |
| `mcp` | `scenarios.ts` | a Microsoft 365 connector too heavy to send (`fixtures/graph-mcp.mjs`): the agenda of the day through `mcp_search` and `mcp_call` |
| `routine` | `routine.ts` | the same routine run cold, 2 minutes later, then 10 minutes later |
| `floor` | `floor.ts` | one "Hello": the request split by section of the prompt and by tool schema |

Each scenario checks its answers in code (an exact figure, a file written, a fact recalled), never with
a model as judge.

## Running it

From `apps/engine`:

```sh
SCENARIO=research PROVIDER=openrouter LABEL=before npx tsx bench/tokens/session.ts
SCENARIO=ops PROVIDER=claude MODEL=claude-sonnet-5-5 LABEL=before npx tsx bench/tokens/session.ts
LABEL=before npx tsx bench/tokens/routine.ts
LABEL=before npx tsx bench/tokens/floor.ts
npx tsx bench/tokens/compare.ts --before=before --after=after
```

- `openrouter` reads `OPENROUTER_API_KEY` from the environment or `apps/ui/.env` (default model
  `anthropic/claude-haiku-5.5`, the model of Rerun Balanced, on the same caching path).
- `claude` needs `CLAUDE_CODE_OAUTH_TOKEN` (`claude setup-token`), and `CLAUDE_CONFIG_DIR` pointed at an
  empty directory: the CLI the engine starts loads every setting it finds, your own `CLAUDE.md`
  included, and follows it (a "reply in French" there made a whole session French). `codex` copies the Mac's
  `~/.codex/auth.json` without its refresh token, so the engine never rotates it.
- Runs are written to `.context/tokens-bench/` at the root of the checkout (`TOKBENCH_OUT` moves it).
  `KEEP_BODIES=1` also keeps the requests, what `calibration.ts` builds the fixture of
  `src/runtime/compaction/estimate.calibration.test.ts` from.
- A variant is a branch: run the same scenarios on the branch below and on the change, the same day.

## The measurement rule

1. Before: the branch below in the stack, same scenarios, same models, the same day.
2. After: the branch of the change, at least 3 runs per scenario and provider, 5 when the expected gain
   is under 20 %. One run of the same variant varies by up to a factor of two.
3. Counted: billed dollars (OpenRouter), the full-price equivalent (subscriptions), tokens read,
   written, uncached, output, calls, the largest prompt, the share of calls above 100K, and the checks.
4. A change is kept when it saves at least 10 % on a provider beyond the noise (its worst run beats
   the best run before, or 5 runs on each side), with no check lost, and no other provider losing more
   than 3 %. `compare.ts` prints that verdict.
5. Otherwise it leaves the stack, and its numbers stay in `RESULTS.md` under "tried, not kept".

The guard tests that run without a model stay in the suite: `src/runtime/prompt-prefix.test.ts` (a
memory written between two turns leaves the cached prefix as it was), `src/runtime/floor-budget.test.ts`
(the size of each prompt section and tool schema), and `estimate.calibration.test.ts` (the token estimate
within 15 % of what the model counts).
