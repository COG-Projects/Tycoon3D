# Tycoon 3D status report

Date: 2026-12-22 UTC
Timestamp: 2026-12-22T23:31:03.432Z
Commit SHA: 714c3fb95d0fea2cadcbd3302d03c75580abbde3
Generator: `bun scripts/status-report.ts` (writes this file from recorded facts; it does not run the full suite).

## Automated checks

- Latest full check command: `bun run check`
- Latest full check summary: not run by this card; CI runs bun run check on every PR and push to main
- E2E command: `bun run test:e2e`
- E2E result: bun run test:e2e -- tests/e2e/perf.spec.ts passed (1 test, Chromium 161, SwiftShader software rendering); full bun run test:e2e suite not run by this card
- Open P1 count: 5 (counted from docs/qa/bug-bash.md triage table)

## Benchmark

Command: `bun scripts/benchmark.ts`

- Scene: 300 trucks on 256x256; hardware: AMD Ryzen 5 3600 6-Core Processor (12 logical cores), 16310 MB RAM, win32/x64, Bun 1.4.2
- Sim tick (n=120, budget p95 <= 4 ms): p50 0.3632 ms, p95 1.8585 ms
- Render frame CPU scene sync (n=60, budget p95 <= 16.67 ms, 60 fps target): p50 0.6180 ms, p95 0.7343 ms
- Frame rate: 1422.8 fps avg, 1361.8 fps at p95 (headless CPU scene sync, stub GPU; not GPU rasterization)
- Draw calls: 12 / 180 budget
- Triangles: 10128 / 260000 budget
- Result: PASS

## Human gates

A person records these gates by hand. This generator never auto-fills a gate: it writes PENDING unless an existing docs/status.md already has PASS for that gate.

- Human playtest: 15-minute script in docs/PLAYTEST.md completed: PENDING
- Human release sign-off: docs/release-checklist.md reviewed against the current tree: PENDING
