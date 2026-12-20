# Card requests — worker-industry (reviewed 2026-12-18)

Reviewed by Taskmaster 1. Decisions:

- Large islands map seed 42 fails industry placement and hangs ~148 s → allowed as new card `CRG-023`.
- Wire fleet selection to the VIS-025 renderer marker in main.ts → map-click selection is already wired by `UI-026`; the remaining fleet panel and follow-selection gap is allowed as new card `UI-032` (depends on `UI-029`).
- Mount the UI-011 tutorial panel in the live HUD → closed, already mounted by `UI-014`.
- VIS-013 depot and terminal visuals need renderer wiring → covered by ready card `VIS-027`.
- Add :has() fallback classes for Firefox 114-120 → allowed as new card `UI-033` (depends on `UI-029`).

No open requests remain in this file.
