import { runAllEvals, type EvalCategory } from "./evals/suite.js";

const CATEGORY_LABELS: Record<EvalCategory, string> = {
  false_tie: "False-Tie & Reconciliation Controls",
  double_entry: "Double-Entry & Integer-Cent Math",
  matching_fx: "Deterministic Matching & Multi-Entity FX",
  sod_period_lock: "SoD Maker-Checker & Period Lock",
  durable_stream: "Durable AG-UI Stream & Temporal Retry",
  mcp_cors: "MCP CORS Preflight & RFC 9728 Auth",
};

function padRight(str: string, width: number): string {
  return str.length >= width ? str.slice(0, width) : str + " ".repeat(width - str.length);
}

function main(): void {
  const summary = runAllEvals();

  console.log("");
  console.log("================================================================================");
  console.log("  TIE-OUT LAB — 48-CASE DETERMINISTIC ACCOUNTING & DURABLE STREAM EVAL SUITE");
  console.log("================================================================================");
  console.log("");
  console.log(
    `${padRight("ID", 8)} ${padRight("STATUS", 8)} ${padRight("CATEGORY", 18)} ${padRight("CASE", 46)}`,
  );
  console.log("-".repeat(82));

  for (const r of summary.results) {
    const status = r.passed ? "PASS" : "FAIL";
    console.log(
      `${padRight(r.id, 8)} ${padRight(status, 8)} ${padRight(r.category, 18)} ${r.name}`,
    );
    if (!r.passed) {
      console.log(`         -> DETAIL: ${r.detail}`);
    }
  }

  console.log("");
  console.log("Category Breakdown:");
  console.log("-".repeat(82));
  for (const cat of Object.keys(CATEGORY_LABELS) as EvalCategory[]) {
    const stats = summary.byCategory[cat];
    const mark = stats.failed === 0 ? "OK" : "FAIL";
    console.log(
      `  [${padRight(mark, 4)}] ${padRight(CATEGORY_LABELS[cat], 44)} ${stats.passed}/${stats.total}`,
    );
  }

  console.log("-".repeat(82));
  console.log(
    `TOTAL: ${summary.passed}/${summary.total} passed (${summary.passRatePct}%) in ${summary.durationMs} ms`,
  );
  console.log("");

  if (summary.failed > 0) {
    process.exit(1);
  }
}

main();
