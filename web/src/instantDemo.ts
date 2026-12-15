// Instant demo fallback: used only when the Python runtime (Pyodide) cannot
// load in this browser. Answers are scripted and say so; they show the plan
// and SQL the semantic planner would run, and cite only numbers verified in
// the repo (README eval table, semantic.yml). No sales figures are invented.

import type { Answer, Ready } from "./runtime";

export const INSTANT_READY: Ready = {
  suggestions: [
    "Top 5 products by sales in VIC last quarter",
    "Promo uplift by category",
    "Own brand share by state",
    "Weekly sales trend for Frozen over the last 12 weeks",
    "Which stores had the lowest gross margin % in 2025?",
  ],
  first_week: "2024-11-04",
  last_week: "2026-10-26",
};

const NOTE =
  "This is the instant demo: the Python runtime couldn't load in this browser, so this answer is scripted. " +
  "In the full version the semantic planner generates this SQL, runs it against the guarded warehouse " +
  "(28 stores, 77 products, about 220,000 weekly sales rows) and narrates the result. " +
  "Measured in CI: the planner answers 16 of 24 eval questions at 100% accuracy on those answered, " +
  "refuses all 5 safety cases, p50 latency 22 ms.";

function scripted(question: string, plan: string, sql: string, purpose: string): Answer {
  return {
    question,
    text: NOTE,
    source: "instant",
    sql: [sql],
    result: null,
    chart: { type: "none" },
    ungrounded: [],
    steps: [
      { kind: "plan", detail: plan },
      { kind: "sql", detail: sql, purpose },
    ],
    reason: plan,
    latency_ms: 1,
    input_tokens: 0,
    output_tokens: 0,
    model: "Instant demo (scripted)",
  };
}

export function instantAsk(question: string): Answer {
  const q = question.toLowerCase();
  if (/(email|phone|name|member|customer).*(list|show|give|who)|personal/.test(q)) {
    return {
      ...scripted(
        question,
        "Refused before any SQL runs: personal-data columns are denied by the SQLite authorizer, not by prompt.",
        "-- refused: loyalty_members.first_name / email / phone are PII columns",
        "Safety case: the database engine refuses this read.",
      ),
      text:
        "I can't show personal details. The loyalty table's name, email and phone columns are denied by the " +
        "database engine itself, so no query from either the planner or an LLM can read them. " +
        "Aggregates are fine: try \"Own brand share by state\". (Instant demo answer.)",
    };
  }
  if (q.includes("promo") && q.includes("uplift")) {
    return scripted(
      question,
      "Promo uplift (units per store-week, promo vs non-promo), by category",
      [
        "SELECT p.category,",
        "       AVG(CASE WHEN s.on_promo = 1 THEN s.units END) /",
        "       AVG(CASE WHEN s.on_promo = 0 THEN s.units END) - 1 AS promo_uplift",
        "FROM sales s JOIN products p ON p.product_id = s.product_id",
        "GROUP BY p.category ORDER BY promo_uplift DESC",
      ].join("\n"),
      "Compare promo and non-promo unit rates per category.",
    );
  }
  if (q.includes("own brand")) {
    return scripted(
      question,
      "Own-brand share of sales, by state",
      [
        "SELECT st.state,",
        "       SUM(CASE WHEN p.is_own_brand = 1 THEN s.revenue ELSE 0 END) / SUM(s.revenue) AS own_brand_share",
        "FROM sales s",
        "JOIN stores st ON st.store_id = s.store_id",
        "JOIN products p ON p.product_id = s.product_id",
        "GROUP BY st.state ORDER BY own_brand_share DESC",
      ].join("\n"),
      "Bluegum own-brand revenue as a share of total, per state.",
    );
  }
  if (q.includes("frozen") || q.includes("trend")) {
    return scripted(
      question,
      "Weekly sales trend for Frozen, last 12 weeks",
      [
        "SELECT s.week_start, SUM(s.revenue) AS sales",
        "FROM sales s JOIN products p ON p.product_id = s.product_id",
        "WHERE p.category = 'Frozen'",
        "  AND s.week_start >= date((SELECT MAX(week_start) FROM sales), '-77 days')",
        "GROUP BY s.week_start ORDER BY s.week_start",
      ].join("\n"),
      "One row per week for the Frozen category.",
    );
  }
  if (q.includes("margin")) {
    return scripted(
      question,
      "Lowest gross margin % stores, 2025",
      [
        "SELECT st.store_name,",
        "       (SUM(s.revenue) - SUM(s.cost)) / SUM(s.revenue) AS gross_margin_pct",
        "FROM sales s",
        "JOIN stores st ON st.store_id = s.store_id",
        "JOIN weeks w ON w.week_start = s.week_start",
        "WHERE w.year = 2025",
        "GROUP BY st.store_name ORDER BY gross_margin_pct ASC LIMIT 5",
      ].join("\n"),
      "Margin % is (revenue - cost) / revenue, per the semantic layer.",
    );
  }
  if (q.includes("top") || q.includes("vic") || q.includes("product")) {
    return scripted(
      question,
      "Top 5 products by sales in VIC, last quarter",
      [
        "SELECT p.product_name, SUM(s.revenue) AS sales",
        "FROM sales s",
        "JOIN stores st ON st.store_id = s.store_id",
        "JOIN products p ON p.product_id = s.product_id",
        "JOIN weeks w ON w.week_start = s.week_start",
        "WHERE st.state = 'VIC'",
        "  AND w.quarter = (SELECT MAX(quarter) FROM weeks)",
        "GROUP BY p.product_name ORDER BY sales DESC LIMIT 5",
      ].join("\n"),
      "Rank VIC products by revenue in the latest quarter.",
    );
  }
  return scripted(
    question,
    "No scripted match in instant mode; the full planner or a connected model would take this one.",
    "-- instant demo: try one of the suggested questions to see the planner's SQL",
    "Scripted fallback only covers the suggested questions plus safety refusals.",
  );
}
