# Tie-Out Lab

**Live Demo:** [https://roboht.github.io/tie-out-lab/](https://roboht.github.io/tie-out-lab/)

An interactive deterministic cash and clearing reconciliation workbench, durable AG-UI streaming chaos lab, 48-case evaluation harness, and live public MCP CORS preflight audit built for Maxima's enterprise agentic accounting workflows.

![Reconciliation Workbench](docs/uat/01-reconciliation-false-tie.png)

## Why I Built This

Maxima's product app (`app.maximahq.com`) is invite-only enterprise software, so I inspected every public surface directly (`maxima.ai`, `app.maximahq.com`, `mcp.maximahq.com`, `status.maxima.ai`, `status.maximahq.com`), studied Maxima's published engineering and accounting architecture (durable Temporal + AG-UI + Redis + Postgres streaming, deterministic math separation, and false-tie bank reconciliation controls), and built a working workbench in TypeScript, React, Redux Toolkit, and Go that implements and stress-tests the exact failure modes behind an enterprise close.

## What You Can Try in the Live App

1. **Reconciliations and False-Tie Gate**
   - Opens on Maxima's published April 30 Worked Example 2 where a bank reconciliation ties to `$0.00` at `$2,535,700.00` while hiding an unposted `$5,200.00` bank fee (`CTRL-01`) and a `$25,000.00` stopped vendor check (`CHK-4418`, `CTRL-02`) never voided in the ERP.
   - Switch the active reviewer to `Max (Agent)` and click **Approve & Post to GL** to watch Segregation of Duties (`CTRL-05`) block agent self-approval, then switch to `Claire Vance (Controller)` to approve and post both balanced integer-cent journal entries and reach the true certified cash balance of `$2,560,700.00`.
   - After certifying and locking the period, click **Simulate Backdated ERP Edit (+$12,400)** to watch `CTRL-06` detect material GL drift above `$5,000 OR 1.00%` and automatically revoke certification, or test **Closed Period Lock (`CTRL-08`)**.
2. **Multi-Entity Transaction Matching and Normalization**
   - Switch to **Multi-Entity Clearing** (`US Corp USD` + `Canada Inc CAD`) to inspect pre-match normalization logging (`"USD "` trailing-space cleanup across 4 rows), `1:1` exact matches, `1:N` 4-bill JPMorgan AP batch matching, `M:1` Stripe split payout net-of-fee clearing, `M:N` 2x2 intercompany clearing, CAD-to-USD spot-rate FX variance (`$184.20` to Realized FX Gain/Loss), `$0.01` penny rounding tolerance, and unmatched exception escalation (`$14,850.00` unknown ACH debit).
3. **Durable AG-UI Stream and Chaos Lab**
   - Interactive implementation of Maxima's durable 24/7 agent streaming architecture (Temporal activity heartbeat checkpointing, Redis pub/sub live fan-out, batched Postgres durability, post-run compaction, and `Last-Event-ID` monotonic sequence resume).
   - Toggle **Naive Query-First** during a mid-turn SSE drop to reproduce the exact gap that corrupts a strict AG-UI frontend state machine, then toggle **Subscribe-First** to watch live buffering and sequence deduplication recover cleanly with zero gaps.
   - Toggle **Uncheckpointed Retry** during a worker crash to reproduce a double-posted ERP journal entry (`2x`) and `NESTED_RUN_COLLISION`, then switch back to **Heartbeat Checkpointed** to confirm exactly-once execution (`1x`) and clean multi-viewer sync with the Slack mirror.
4. **48-Case Deterministic Eval Harness**
   - Runs 48 self-contained test cases across 6 categories (False-Tie Controls, Double-Entry Integer-Cent Math, Multi-Entity Matching and FX, SoD and Period Locks, Durable AG-UI Streaming, and MCP CORS Preflight) directly in the browser and in CI (`npm run eval`).
5. **Live Surface Audit and Go Middleware Fix (`go/mcpcors` + `go/stream`)**
   - Documents the live `2026-12-21` finding that `OPTIONS https://mcp.maximahq.com/mcp` returns HTTP `401 no bearer token` with missing CORS headers for browser origins (`https://claude.ai`, `http://localhost:6274`, `https://chatgpt.com`), while `/.well-known/oauth-protected-resource/mcp` returns `204` with `Access-Control-Allow-Origin: *`.
   - Includes an interactive request simulator (`Before Fix` vs `After Fix`) and tested standard-library Go implementations in `go/mcpcors/` and `go/stream/` (verified under `go test -race -v ./...` in GitHub Actions).

## Architecture and Tech Stack

- **Frontend:** TypeScript, React 19, Redux Toolkit, Vite (`web/src/`)
- **Deterministic Core:** Zero-float integer-cent accounting, matching, AG-UI protocol reducer, durable broker, and 48-case eval suite (`src/`)
- **Go Reference Packages:** Standard-library `net/http` CORS-before-auth MCP middleware (`go/mcpcors/`) and race-tested subscribe-first SSE reconnect broker (`go/stream/`)

## Verification and Testing

```bash
npm ci
npm run typecheck   # tsc --noEmit (strict, noUnusedLocals, noUnusedParameters)
npm test            # 27 Vitest unit and integration tests
npm run eval        # 48/48 deterministic eval cases (100%)
npm run build       # Vite production bundle
cd go && go test -race -v ./...
```

End-to-end UAT screenshots captured directly against the live GitHub Pages deployment are stored in [`docs/uat/`](docs/uat/).
