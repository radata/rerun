# Token bench results

One line per step of the stack that lowered what a coworker session costs (06/12/2026), each measured
against the step below it, the same day, with `compare.ts`. Cost: billed dollars on OpenRouter, the
full-price equivalent on a subscription (`claude`, `codex`). `(n)` is the number of runs. Verdict as
in README.md: keep = at least 10 % beyond the noise with no check lost.

## From the base to the last step

Last step: the top of the stack (p9, the reply language), measured on 07/12/2026. Sonnet ran with an empty
`CLAUDE_CONFIG_DIR` (see README.md).

| Scenario | Provider | Base | Last step | Change |
|---|---|---|---|---|
| long (21 turns) | Haiku 5.5, OpenRouter | 2.861 $ (3) | 0.100 $ (1) | -97 % |
| long (21 turns) | Sonnet 5.5, Claude CLI | 1.831 $ (2) | 1.174 $ (1) | -36 % |
| research | Haiku 5.5, OpenRouter | 0.216 $ (4) | 0.043 $ (2) | -80 % |
| research | GPT-6 Luna, OpenRouter | 0.050 $ (3) | 0.029 $ (3) | -42 % |
| research | Sonnet 5.5, Claude CLI | 0.910 $ (3) | 0.715 $ (2) | -21 % |
| ops | Haiku 5.5, OpenRouter | 0.037 $ (3) | 0.027 $ (2) | -27 % |
| ops | GPT-6 Luna, OpenRouter | 0.028 $ (9) | 0.016 $ (12) | -42 % |
| ops | Sonnet 5.5, Claude CLI | 0.611 $ (6) | 0.278 $ (3) | -55 % |
| ops | gpt-5.6-terra, Codex | 0.287 $ (3) | 0.244 $ (3) | -15 % |
| routine x3 | Haiku 5.5, OpenRouter | 0.035 $ (1) | 0.025 $ (1) | -28 % |
| call | Haiku 5.5, OpenRouter | 0.0092 $ (3) | 0.0086 $ (3) | -7 % |

The long scenario on Haiku grew to 262K tokens without a summary and spent 34 % of its calls past the
100K price step; it now stays under 87K with no call past it, and answers every check. Codex and the
routine come from the step below the top (p8 with the Codex thread step, which changes nothing on these
paths): the top was not run on them.

## Step by step

Steps: p0 bench, p1 real tokens, p2 run summary kept, p3 price step, p4 five-minute tail cache,
p5 workspace state in the turn, p6 Claude CLI blocks, p7 lighter floor, p8 tool results, p9 reply language.

| step | scenario | provider | before $ (n) | after $ (n) | change | checks before → after | verdict |
|---|---|---|---|---|---|---|---|
| p0 → p1 | long | openrouter:claude-haiku-5.5 | 2.8608 (3) | 1.1717 (5) | -59.0 % | 15/15 → 25/25 | keep |
| p1 → p2 | long | openrouter:claude-haiku-5.5 | 1.1717 (5) | 0.9830 (5) | -16.1 % | 25/25 → 25/25 | keep |
| p2 → p3 | long | openrouter:claude-haiku-5.5 | 0.9830 (5) | 0.2398 (3) | -75.6 % | 25/25 → 15/15 | keep |
| p3 → p4 | routine | claude:claude-sonnet-5-5 | 0.6416 (2) | 0.6372 (2) | -0.7 % | 0/0 → 0/0 | not proven |
| p3 → p4 | routine | openrouter:claude-haiku-5.5 | 0.0354 (3) | 0.0270 (3) | -23.8 % | 0/0 → 0/0 | keep |
| p4 → p5 | ops | claude:claude-sonnet-5-5 | 0.6244 (2) | 0.5133 (2) | -17.8 % | 6/6 → 6/6 | keep |
| p4 → p5 | ops | codex:gpt-5.6-terra | 0.2991 (3) | 0.2647 (3) | -11.5 % | 7/9 → 9/9 | keep |
| p4 → p5 | ops | openrouter:claude-haiku-5.5 | 0.0367 (3) | 0.0310 (3) | -15.4 % | 9/9 → 9/9 | keep |
| p4 → p5 | ops | openrouter:gpt-6-luna | 0.0290 (2) | 0.0179 (2) | -38.3 % | 4/6 → 6/6 | keep |
| p4 → p5 | research | claude:claude-sonnet-5-5 | 0.9555 (2) | 0.9388 (2) | -1.7 % | 10/10 → 10/10 | not proven |
| p4 → p5 | research | openrouter:gpt-6-luna | 0.0464 (3) | 0.0261 (3) | -43.7 % | 15/15 → 15/15 | keep |
| p4 → p5 | research | openrouter:claude-haiku-5.5 | 0.0579 (3) | 0.0532 (3) | -8.2 % | 15/15 → 15/15 | not proven |
| p4 → p5 | skill | openrouter:claude-haiku-5.5 | 0.0231 (3) | 0.0185 (3) | -19.9 % | 6/6 → 6/6 | keep |
| p5 → p6 | ops | claude:claude-sonnet-5-5 | 0.5133 (2) | 0.3074 (4) | -40.1 % | 6/6 → 12/12 | keep |
| p5 → p6 | ops | codex:gpt-5.6-terra | 0.2647 (3) | 0.2353 (3) | -11.1 % | 9/9 → 9/9 | keep |
| p5 → p6 | ops | openrouter:claude-haiku-5.5 | 0.0310 (3) | 0.0307 (3) | -1.1 % | 9/9 → 9/9 | not proven |
| p5 → p6 | ops | openrouter:gpt-6-luna | 0.0179 (2) | 0.0205 (2) | 14.8 % | 6/6 → 6/6 | loses |
| p5 → p6 | research | claude:claude-sonnet-5-5 | 0.9388 (2) | 0.8461 (2) | -9.9 % | 10/10 → 10/10 | not proven |
| p6 → p7 | call | claude:claude-sonnet-5-5 | 0.0873 (2) | 0.0781 (2) | -10.6 % | 4/4 → 4/4 | keep |
| p6 → p7 | call | openrouter:claude-haiku-5.5 | 0.0095 (3) | 0.0097 (3) | 2.6 % | 6/6 → 6/6 | not proven |
| p6 → p7 | floor | openrouter:claude-haiku-5.5 | 0.0073 (1) | 0.0063 (1) | -13.7 % | 0/0 → 0/0 | keep |
| p6 → p7 | ondemand | openrouter:claude-haiku-5.5 | 0.0096 (3) | 0.0096 (3) | 0.6 % | 6/6 → 6/6 | not proven |
| p6 → p7 | ondemand | openrouter:gpt-6-luna | 0.0035 (2) | 0.0036 (2) | 3.6 % | 4/4 → 4/4 | loses |
| p6 → p7 | ops | claude:claude-sonnet-5-5 | 0.3074 (4) | 0.3038 (4) | -1.2 % | 12/12 → 12/12 | not proven |
| p6 → p7 | ops | codex:gpt-5.6-terra | 0.2353 (3) | 0.2411 (3) | 2.5 % | 9/9 → 7/9 | not proven |
| p6 → p7 | ops | openrouter:claude-haiku-5.5 | 0.0307 (3) | 0.0279 (3) | -8.9 % | 9/9 → 9/9 | not proven |
| p6 → p7 | ops | openrouter:gpt-6-luna | 0.0205 (2) | 0.0159 (2) | -22.8 % | 6/6 → 6/6 | keep |
| p6 → p7 | routine | openrouter:claude-haiku-5.5 | 0.0285 (3) | 0.0262 (3) | -8.2 % | 0/0 → 0/0 | not proven |
| p7 → p8 | long | openrouter:claude-haiku-5.5 | 0.1368 (2) | 0.1015 (2) | -25.8 % | 10/10 → 10/10 | keep |
| p7 → p8 | research | openrouter:gpt-6-luna | 0.0249 (2) | 0.0238 (2) | -4.4 % | 10/10 → 10/10 | not proven |
| p7 → p8 | research | openrouter:claude-haiku-5.5 | 0.0538 (3) | 0.0366 (3) | -31.8 % | 15/15 → 15/15 | keep |
| p8 → p9 | ops | openrouter:claude-haiku-5.5 | 0.0290 (2) | 0.0268 (2) | -7.6 % | 6/6 → 6/6 | quality step |
| p8 → p9 | research | openrouter:claude-haiku-5.5 | 0.0382 (2) | 0.0432 (2) | 13.1 % | 10/10 → 10/10 | quality step |
| p8 → p9 | research | openrouter:gpt-6-luna | 0.0308 (4) | 0.0291 (3) | -5.5 % | 20/20 → 15/15 | quality step |
| p8 → p9 | ops | claude:claude-sonnet-5-5 | 0.2961 (1) | 0.2786 (3) | -5.9 % | 3/3 → 9/9 | quality step |

Notes on the lines marked "loses" or "not proven":

- p4 → p5, routine (cold, then 2 minutes later) on Haiku: +9 % (0.0218 $ against 0.0200 $, n=3) when the
  state rode in the turn of every routine run, each its own session. A run nobody waits on now keeps
  it in the system prompt, read back from the cache by the next run: 0.0212 $ (0.0200 to 0.0223, n=3),
  within the noise. On Sonnet through the CLI it was -2.4 % (n=2).
- p5 → p6, ops on Luna (+14.8 %, n=2): p6 changes only the Claude CLI path; Luna never runs it. Noise.
- p6 → p7, ondemand on Luna (+3.6 %, n=2): 0.0001 $ on a run of 0.0035 $. Codex ops: the two checks
  lost are the run where Codex skipped marking leads 2 and 4, a failure the base shows too.
- p7 also cuts the floor of every new session: 94,600 → 79,300 characters of prompt and schemas
  (`floor-budget.test.ts`), 6,300 of them the paid data rules, which only go where paid data is offered.
- p9 fixes the language of the answers, not their cost. With the state of the workspace after the
  user's words (p5 to p8), the last thing a model read before answering was that state: its time zone
  (Europe/Paris) and the Breton places of the soul. GPT-6 Luna answered the English research scenario in
  French on 11 of 36 turns (3 runs of 4); with the state before the words, 0 of 27 (0 of 3). On the ops
  scenario Luna switches to French now and then before the stack too (1 run of 9 at the base, 3 of 12 at
  p9): a habit of that model on that scenario, not of the stack. Sonnet and Haiku: no French turn. The
  Haiku research line (+13 %) is the spread of two runs on each side.

## MCP tools on demand (RER-867, 09/12/2026)

`mcp_search` used to return the input schema of every tool a search by words found. It now returns the
name and the first line of their descriptions, and a schema only for the tools asked for by their exact
name. Scenario `mcp`: the agenda of the day on a Microsoft 365 connector as heavy as the real ones
(`fixtures/graph-mcp.mjs`, 46 tools), measured on the step below and on the change, the same day.

| scenario | provider | before $ (n) | after $ (n) | change | checks before → after | verdict |
|---|---|---|---|---|---|---|
| mcp | openrouter:claude-haiku-5.5 | 0.0104 (3) | 0.0078 (3) | -25.1 % | 3/3 → 3/3 | keep |
| mcp | openrouter:gpt-6.2-sol | 0.0669 (3) | 0.0568 (3) | -15.1 % | 3/3 → 3/3 | keep |

- The result of a search by words went from about 25,000 characters to 1,672. Every run then asked for
  the one tool it ran by its exact name (2,733 characters with its schema) and called it right the first time.
- The largest prompt fell from 44.7K to 32.8K tokens on Haiku and from 23.6K to 19.0K on GPT-6.2 Sol,
  even though GPT-6.2 Sol now makes one more call (the search by name). The scenario is a single question; a
  run that goes on for many steps after its search carries the old 25,000 characters on every one of
  them, and saves more.

## A summary starts a new Codex thread (RER-954, 10/12/2026)

A Codex session resumed its thread after a summary: the thread replayed its whole history and never read
the summary. A customer's coworker paid five summaries in production while its context kept climbing to
446K, read 3 to 10 times per message. The summary now drops the thread, and the turn starts a new one from
the summary and the last messages. Scenario `pasted`: five parts of an order log pasted whole (40K tokens
each), then two questions, on the Codex subscription (`gpt-5.6-terra`), before and after, the same day.

| turn | before: context | after: context |
|---|---|---|
| 4, the last part pasted | 221.0K | 221.0K |
| 5, summary then question | 223.6K | 22.8K |
| 6, question | 223.6K | 22.9K |

| scenario | provider | before $ (n) | after $ (n) | change | tokens read | checks before → after | verdict |
|---|---|---|---|---|---|---|---|
| pasted | codex:gpt-5.6-terra | 0.6647 (1) | 0.6106 (1) | -8.1 % | 1.56M → 0.96M (-39 %) | 2/2 → 2/2 | kept, see below |

- Kept on one run each side, against the measurement rule: the effect is not a spread but a switch. Each
  turn after the summary reads 23K instead of 224K (-90 %), on every turn that follows, so the saving
  grows with the length of the conversation; this scenario stops two turns after the summary.
- The dollar figure moves less than the tokens: it counts a cached read at a tenth, and the new thread
  reads its prompt once without the cache (uncached 412K before, 431K after).
- `longer` never reached the 204K Codex is summarised at (its pages go back as pointers), which is why
  this step was left out of the stack of 07/12.

## Tried, not kept

- Five-minute cache on the Claude CLI (`CLAUDE_CODE_PROMPT_CACHE_TTL=5m` for the runs nobody waits
  on): routine -0.7 % (n=2). The CLI sets one lifetime for all its breakpoints, and in production 70 to
  90 % of a coworker's background runs start within the hour of the previous one, reading its prompt
  from the hour-long cache. Left on the hour.
- Fewer curator calls: the curator is 3 to 7 % of the cost of a session (research, ops, skill on
  Haiku), under the 10 % a step must save. What it cost besides, a memory written rewriting the whole
  conversation in the cache, went away with p5.
