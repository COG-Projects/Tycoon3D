# Tycoon 3D — 15-minute playtest script

Use this script on a release candidate. You need no code knowledge: play the game in your normal browser and write short notes. The whole run takes about 15 minutes. The playtest is a human gate: scripts and tests never tick it and never fill in its result.

## Before you start

- Open the latest build in a fresh browser tab or window.
- Write down the build date and commit SHA from `docs/status.md` (or ask the build owner).
- Use a fresh save, not an old one.
- Have a timer ready. Do not read the code or the backlog while you play.
- Do not get help during the first 10 minutes; note where you hesitate.

## The 15-minute script

### 1. New game (0:00–1:00)

From the main menu choose New game. Finish or skip the guide. Look at the top bar: note the money, the date and the speed controls. Does anything look missing or unclear?

### 2. First road (1:00–2:30)

Pick the Road tool. Place a few road tiles between an industry (a farm, mine, factory or similar) and another building. Press Escape to cancel the road line or tool. Note whether the cost and the placement feedback are clear.

### 3. Stop (2:30–4:00)

Pick the Build truck stop tool. Place one stop on a free tile next to the producer. Press R so its entry arrow joins the road you built. Place a second stop on a free tile next to a buyer that accepts the producer's cargo, and press R until its entry arrow joins the road too.

### 4. Depot and truck (4:00–6:00)

Place a depot next to your road. Open the depot or dealership and buy your first truck. Note the price and what you expect the truck to do.

### 5. First delivery (6:00–9:00)

Open the truck's orders. Use the "Add stop on map" button (or the Add order tool, key 7), then click the producer stop and the buyer stop. Raise the game speed (2x or 4x). Watch the truck load, drive, unload and get paid. Check that the money and the ledger numbers change.

### 6. Save and reload (9:00–10:00)

Open Saves. Save to slot 1. Reload the page in your browser. From the main menu choose Load game and load slot 1. Confirm your roads, stops, depot, truck, orders and money are back.

### 7. Controls and camera (10:00–11:30)

Pan the map by dragging with the middle mouse button, or with the WASD or arrow keys. Zoom with the mouse wheel. Rotate the camera by dragging with the right mouse button. Pause and change speed. Press Escape to cancel a tool. Try Tab to see whether keyboard focus is visible.

### 8. Audio and settings (11:30–13:00)

Open Settings. Mute sound, move the music and effects sliders, and listen for a menu, save or load cue. Change one setting (for example Zoom speed in the Camera section, or Invert mouse wheel zoom) and reload to confirm it persists. Note anything you cannot find.

### 9. Close-out: What felt confusing? (13:00–15:00)

Stop playing at 15:00. Answer this one question in your own words:

**What felt confusing?**

Add any other note you want (what was fun, what you would fix first), then fill in the feedback block below.

## What to write down

- The browser and window size you used.
- The build date and commit SHA from `docs/status.md`.
- Your answer to "What felt confusing?" with direct quotes where possible.
- Any bug with steps, what you expected and what happened.
- Anything that was fun or that you would fix first (optional).

## Feedback format

```text
Observation:
Expected:
Severity: P0 / P1 / P2 / P3
Step in the 15-minute script:
Suggested fix:
```

## Session record

```text
Date (UTC):
Build (commit SHA and docs/status.md date):
Browser and window size:
Player:
Duration (target 15 minutes):
What felt confusing?:
Fun / would fix first:
P0/P1 bugs found:
Human gate result (PENDING / PASS):
```

## Human gate

After the playtest, a person records the result by hand in the `Human gates` section of `docs/status.md` and `docs/release-checklist.md`. Scripts and tests never auto-fill or auto-check these gates.
