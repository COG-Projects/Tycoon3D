# Card requests — worker-industry

Requests from Agent 4 Industry (`worker-industry`) for the user to review after the existing cards are done.

## 2026-12-18 02:22 UTC — Large islands map seed 42 fails industry placement and hangs ~148 s
- Type: bug
- Found while: audit of accepted CRG-013 on current `main` (`f37cab9`)
- Evidence: `bun -e "import { generateMap } from './src/sim/world/generators'; generateMap('islands', 256, 42)"` throws `Error: No valid site for industry: farm` after 148018 ms. Error comes from `src/sim/industryGen.ts:328` in `generateIndustries`. The accepted test `tests/cargo/CRG-013.test.ts` only covers fixture seed 7; `tests/world/generators.test.ts` only checks islands at 128.
- Why it matters: a player who picks a large (256) islands map with seed 42 cannot start a new game. The fallback `tryFullScan` in `src/sim/industryGen.ts` also takes about 148 s before it fails, so the UI freezes for that time. Other large-map seeds may fail the same way.
- Suggested scope and write paths: `src/sim/industryGen.ts` (make placement fall back to a valid smaller/rotated footprint or relax the connectivity check instead of throwing; add a fast fail-safe so the full scan does not run 5 spacing steps x 4 rotations x 65536 tiles with a full BFS per candidate), `tests/cargo/CRG-013.test.ts` or a new `tests/cargo/CRG-*.test.ts` covering seed 42 and a few more seeds on 256 for all three generators. A real fix likely needs `src/sim/industryPlacement.ts` too, and should check whether `keepsLandConnected` rejects every farm site on that terrain.
- Blocking a current card: no
