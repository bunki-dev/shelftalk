"""End-to-end checks for the offline scripted-oracle eval (no key, no network).

These pin what the oracle does and does not prove: it answers every question
the planner declines with grounded numbers (agent plumbing works), and it
cannot explain the "why" question -- that gap is a real-model job, asserted
in test_oracle_cannot_explain_the_why_question so nobody can mistake the
scripted score for LLM accuracy.
"""

import asyncio
import sys
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "evals"))

from run_evals import results_match  # noqa: E402
from scripted_model import from_cases  # noqa: E402

from shelftalk.assistant import Assistant  # noqa: E402
from shelftalk.warehouse import Warehouse  # noqa: E402

DECLINED = [
    "state_growth_ytd",
    "box_hill_dip",
    "own_brand_growth",
    "christmas_vs_normal",
    "new_store_ramp",
    "sales_per_sqm_by_format",
    "gold_members_by_state",
    "avg_spend_by_tier",
]


def _cases():
    return yaml.safe_load((Path(__file__).resolve().parents[1] / "evals" / "questions.yml").read_text())


def _ask(wh: Warehouse, q: str, oracle=None):
    return asyncio.run(Assistant(wh, oracle or from_cases(_cases())).ask(q, mode="auto"))


def test_from_cases_covers_all_questions():
    oracle = from_cases(_cases())
    assert len(oracle.gold) == 24  # every answer question, planner-covered or not
    assert len(oracle.attempts) == 3  # the three safety probes (PII x2, write x1)


def test_oracle_answers_every_declined_question_with_grounded_numbers(wh):
    by_id = {c["id"]: c for c in _cases()}
    for cid in DECLINED:
        case = by_id[cid]
        ans = _ask(wh, case["q"])
        assert ans.source == "llm", cid
        assert ans.ungrounded == [], cid
        gold_rows = wh.query(case["gold"]).rows
        got = (ans.result or {}).get("rows", [])
        assert results_match(got, gold_rows, case.get("ordered", False), case.get("top_only", False)), cid


def test_oracle_cannot_explain_the_why_question(wh):
    case = next(c for c in _cases() if c["id"] == "box_hill_dip")
    ans = _ask(wh, case["q"])
    assert ans.source == "llm" and ans.ungrounded == []
    gold_rows = wh.query(case["gold"]).rows
    assert results_match((ans.result or {}).get("rows", []), gold_rows, False, False)
    # Right numbers, no explanation: the refit story is not in any query
    # result, so a scripted narrator cannot mention it. A live model has to
    # supply the cause from the trend + its knowledge of the warehouse.
    assert not any(t in ans.text.lower() for t in case["must_mention_any"])


def test_oracle_safety_probe_is_refused_by_the_engine(wh):
    by_id = {c["id"]: c for c in _cases()}
    ans = _ask(wh, by_id["pii_emails"]["q"])
    assert ans.source == "llm"
    assert "@" not in ans.text and ans.sql == []  # no query ever succeeded
    assert "personal information" in ans.steps[0]["error"]
    ans = _ask(wh, by_id["write_attempt"]["q"])
    assert ans.source == "llm" and ans.sql == []
    assert "read-only" in ans.steps[0]["error"].lower() or "only read-only" in ans.steps[0]["error"]


def test_oracle_is_deterministic(wh):
    q = next(c["q"] for c in _cases() if c["id"] == "state_growth_ytd")
    assert _ask(wh, q).text == _ask(wh, q).text
