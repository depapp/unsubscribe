# Unsubscribe

Name a tool you pay for every month. An agent rebuilds it on the spot from pay-per-call tools on [Monid](https://monid.ai), [OpenUI](https://www.openui.com) turns the results into a working dashboard, and a receipt shows what it cost next to the subscription price.

> I pay for **Brandwatch** at $**800** a month to **see what people are saying about Notion**.

Four Monid tools run in parallel (Reddit, X, Google News, YouTube), the dashboard appears with charts, feeds, a filter and sortable tables, and the receipt reads `This session $0.00306`.

**Try it:** [unsubscribe.web.id](https://unsubscribe.web.id/) · **Watch:** [one-minute demo](https://www.youtube.com/watch?v=-GYJC_pAQto)

Built for the [Burn The Chat](https://www.burnthechat.com) buildathon.

## How it works

```
request
  └─ plan            1 model call: the product, its category, 3-4 jobs that cover it
      └─ per job, in parallel
          ├─ POST /v1/discover   readonly: true      find tools in Monid's catalog
          ├─ POST /v1/inspect                         read each candidate's input schema and price
      └─ choose      1 model call: one tool and its input for every job
      └─ per job, in parallel
          ├─ POST /v1/run        maxCost              run it
          └─ GET  /v1/runs/:id                        poll until it finishes
      └─ build       1 streamed model call: OpenUI Lang from the live data
```

- **No tool is hardcoded.** The jobs come from the request, the tools from Monid's catalog at request time, and the input from each tool's schema. Ask about SEO and it finds SERP and keyword tools; ask about prices and it finds Amazon tools.
- **A failed job gets one more round** with the failure reason, on a corrected input or another tool. A run that is still going is never started twice.
- **The receipt is not model output.** Provider, endpoint and cost come from Monid's run record (`billing.reportedCost`) through a side channel of the stream, and each panel reads its price from there by job id. The model writes the dashboard; it cannot write the bill.
- **The dashboard is OpenUI Lang**, rendered by `@openuidev/react-lang` from a 13-component library (`src/openui/library.tsx`): `Board`, `Panel`, `Stats`, `Bars`, `Trend`, `Table`, `Feed`, `Search`, `Choice`, `Note`, `More`. Filters and choices are reactive `$variables`, so they work without another model call.
- **Follow-ups edit the board.** A `More` button or the "Add" box plans one or two new jobs, runs them through Monid, and merges new panels into the existing program. The receipt keeps adding up.

## What the comparison means

The receipt compares what Monid billed for the data calls with the monthly price you typed, or with the model's estimate, which is labelled as an estimate. Model calls are not included. A handful of lookups is not a full replacement for a mature product; the point is that for many jobs you pay a subscription for, the data is available per call for a fraction of a cent.

## Limits on a public deployment

- Only tools Monid marks read-only are searched.
- A call is capped at `MONID_MAX_COST` (default $0.006). Free-tier tools are skipped because their shared quota makes them unreliable, and tools whose median run time is above 12 s are skipped too.
- `RATE_LIMIT` (default 4) requests per caller per minute.
- Keys stay on the server; the wallet balance is never exposed.

## Run it

```sh
npm install
THESYS_API_KEY=... MONID_API_KEY=... npm run api   # API on :8787
npm run dev                                        # page on :5173
```

`FIXTURE=1 npm run api` replays one recorded Monid run and a sample board, so the page can be worked on without keys.

| Variable | Purpose |
|---|---|
| `THESYS_API_KEY` | OpenUI Gateway key |
| `MONID_API_KEY` | Monid key |
| `OPENUI_MODEL` | Gateway model, default `google/gemini-3.6-flash-free` |
| `FALLBACK_API_KEY` | Optional. Key of any OpenAI-compatible provider, used when the Gateway's free quota is used up |
| `FALLBACK_BASE_URL`, `FALLBACK_MODEL` | Default to Nebius Token Factory and `deepseek-ai/DeepSeek-V4.1-Flash-1017-fast` |
| `MONID_MAX_COST`, `RATE_LIMIT` | See above |

```sh
npm test          # unit tests, Monid mocked
npm run typecheck
npm run spec      # regenerate src/openui/spec.json after changing the library
npm run build
```

Deploys to Vercel as a static site plus `api/generate.ts`.

Not affiliated with any product named in the examples. MIT.
