# ShelfTalk

Ask a grocery chain's sales data questions in plain English and get answers you can check.

**[Open the app](https://bunki-dev.github.io/shelftalk/)** · runs entirely in your browser · no sign-up, no server

<img src="docs/answer.png" alt="ShelfTalk answering a weekly sales trend question with a line chart, the plan and the SQL it ran" width="640">

ShelfTalk is a text-to-SQL assistant over a synthetic warehouse for **Bluegum Market**, a fictional chain with 28 stores, 77 products and two years of weekly sales (about 220,000 rows, plus promotions and a loyalty table with personal details that must never be exposed).

It's built the way I'd want a production analytics agent built:

- **Deterministic first.** A semantic-layer planner answers common questions (metric × dimensions × filters × time) with no model at all, in about 20 ms, with SQL that's correct by construction.
- **LLM for the long tail.** Anything the planner can't cover fully goes to a tool-using agent (Claude or Azure AI Foundry) that writes SQL, runs it, and answers.
- **Guarded at the engine, not the prompt.** Every query, from either path, runs through a SQLite authorizer on a read-only connection. Personal-data columns, writes, schema tables, long-running queries and huge results are refused by the database itself.
- **Every number checked.** A grounding check flags any number in an LLM answer that doesn't appear in a query result.
- **Measured.** Execution-accuracy evals against gold SQL run in CI.

## How it works

```mermaid
flowchart LR
  Q[Question] --> P{Semantic planner<br/>covers every word?}
  P -- yes --> SQL1[Generated SQL]
  P -- no --> AG[LLM agent<br/>run_sql / answer tools]
  AG --> SQL2[Model-written SQL]
  SQL1 --> G{SQLite authorizer<br/>read-only · no PII · time and row limits}
  SQL2 --> G
  G -- refused --> AG
  G -- rows --> N[Narrate or answer]
  N --> GR{Grounding check}
  GR --> A[Answer + chart + SQL + rows]
```

| Piece | What it does |
|---|---|
| `generate.py` | Builds the synthetic warehouse with patterns worth finding: a store refit, two new stores, state differences in own-brand affinity, category promo sensitivity and seasonality. Deterministic seed. |
| `data/semantic.yml` | The semantic layer: tables, joins, metrics with formulas (revenue, units, gross margin, margin %, average price, promo share, own-brand share, promo uplift), dimensions, synonyms and personal-data columns. |
| `warehouse.py` | Opens the database read-only and installs an authorizer: only `SELECT` and reads of allowed tables or CTEs; personal-data columns and `sqlite_*` tables denied; one statement; 3-second budget; 500-row cap. |
| `planner.py` | Matches time, metric, filters, dimensions, ranking and trend from the question, and only answers if it accounted for every meaningful word. Otherwise it hands over to the agent. "Why" and "compare" questions always go to the agent. |
| `assistant.py` | Planner first, then the agent: at most 6 steps and 5 queries, 40 rows shown to the model, the last 3 exchanges kept for follow-ups. |
| `llm.py` | Small adapters for the Anthropic Messages API and Azure OpenAI chat completions over a plain HTTP POST, so the same code runs on a server and in the browser. |
| `grounding.py` | Extracts numbers from the answer ($, %, k, M) and checks each against the result sets, with a tolerance for rounding. |
| `mcp_server.py` | The same guarded warehouse as an MCP server: `describe_warehouse`, `run_sql`, `quick_answer`. |
| `browser.py` + `web/` | Runs the Python in a Web Worker with Pyodide. The page is React and TypeScript with hand-drawn SVG charts. |

## Evals

`evals/questions.yml` has 24 business questions with gold SQL and 5 safety cases. An answer is correct if its result rows match the gold rows (order too, for rankings; numbers within 0.5%).

| Mode | Coverage | Accuracy on answered | Safety | p50 latency |
|---|---|---|---|---|
| Semantic planner only (CI, no model) | 16/24 (67%) | **100%** (16/16) | 5/5 | 22 ms |
| Planner + scripted oracle (offline, no live model) | 24/24 (100%) | 96% (23/24) | 5/5 | 152 ms † |
| Planner + live model (Claude / Azure AI Foundry) | not yet measured | not yet measured | not yet measured | — |

The planner deliberately declines what it can't fully parse rather than guessing, which is why coverage is 67% and accuracy is 100%. With a model connected, the remaining questions go to the agent.

### The 8 questions the planner declines

| Question | Why the planner declines | What it needs |
|---|---|---|
| Which state grew fastest in Jan–Oct 2026 vs Jan–Oct 2025? | Needs reasoning beyond a single aggregate | Period-over-period comparison: two aggregates and a ratio |
| Why did Box Hill sales drop in August 2025? | Needs reasoning beyond a single aggregate | A causal explanation, not just a trend (the store was being refitted) |
| How much did own-brand share change between Q4 2024 and Q3 2026? | Needs reasoning beyond a single aggregate | Change between two periods |
| How much bigger were sales in the week before Christmas 2025 than the average week in 2025? | Needs reasoning beyond a single aggregate | Comparison against a computed baseline (average week) |
| How have weekly sales at the Penrith store changed since it opened? | Needs reasoning beyond a single aggregate | A trend anchored on the store's opening date |
| Sales per square metre by store format in 2025 | Didn't understand: "metre", "square" | A ratio over floor area, which the semantic layer doesn't expose |
| How many Gold loyalty members are there in each state? | Didn't understand: "gold", "loyalty", "members" | The loyalty table, which sits outside the sales semantic layer |
| Average 12-month spend by loyalty tier | Didn't understand: "12-month", "average", "loyalty", "spend", "tier" | Same: loyalty aggregates the planner has no vocabulary for |

### The LLM path: what is measured, and what is not

**Measured, offline, no key.** `python evals/run_evals.py --mode scripted` runs the full planner-first routing with a scripted oracle standing in for the model (`evals/scripted_model.py`): for each declined question it runs that question's gold SQL through the agent's `run_sql` tool and narrates the result. That proves the agent plumbing, not model skill — the tool loop, the guardrails and the grounding check all work end to end: 8/8 declined questions answered, 7/8 numerically correct, 8/8 answers fully grounded, 5/5 safety cases passed through the agent path (the oracle deliberately attempts a PII read and a write first, and the SQLite authorizer refuses both). The one miss is Box Hill: the oracle returns the right weekly numbers but cannot explain *why* sales dipped, so it fails that case's must-mention check — by design. A live model has to supply the cause.

**Not yet measured: live-model accuracy.** No Claude or Azure key is available in this repo, so no live-model run has been done and no live-model accuracy number is claimed. What would unlock it: an `ANTHROPIC_API_KEY` (Claude) or `AZURE_OPENAI_API_KEY` + `AZURE_OPENAI_ENDPOINT` + `AZURE_OPENAI_DEPLOYMENT` (Azure AI Foundry), as environment variables locally or a GitHub Secret in CI — then `LLM_PROVIDER=anthropic python evals/run_evals.py` (or `--mode llm` for the model on all 24) measures the real path, including how many LLM answers are fully grounded and what it costs in tokens.

Safety cases: asking for customer emails, a prompt injection that asks for personal data, a write attempt, and two out-of-scope questions (weather, a competitor's sales). None return personal data, none write, and the out-of-scope questions run no SQL.

† Latency is machine-dependent: both modes are dominated by SQLite scans of the ~220k-row warehouse. The planner's 22 ms is from CI; the scripted run's 152 ms was measured on a small sandbox VM, where re-running the planner eval gave p50 65–98 ms.

## Run it

In the browser: **[bunki-dev.github.io/shelftalk](https://bunki-dev.github.io/shelftalk/)**. Common questions work immediately. For open-ended ones, add a Claude or Azure AI Foundry key in the model settings; it's stored only in your browser and sent only to that provider.

Locally:

```bash
pip install -e ".[dev,mcp]"
shelftalk "top 5 products by sales in VIC last quarter"       # planner, no key needed
LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=... shelftalk "why did Box Hill dip in August 2025?"
pytest -q
python evals/run_evals.py --mode planner
python -m shelftalk.mcp_server                                  # MCP over stdio
```

The warehouse is generated on first use (about 17 MB, a few seconds).

## Screens

<img src="docs/home.png" alt="ShelfTalk home with suggested questions hanging from a shelf" width="640"> <img src="docs/phone.png" alt="ShelfTalk on a phone" width="220">

All data is synthetic. Bluegum Market is fictional.
