# Audio and music analysis

- Card: `AUD-034` (agent-a1)
- Type: read-only analysis. No source files are changed.
- Base: `main` at `123f128`.
- Method: read `src/audio/**`, `src/app/wiring/audio.ts`, `src/main.ts`, `src/sim/core/events.ts`, `src/sim/core/actions.ts`, `src/sim/core/tick.ts`, `src/data/settings.ts`, `src/ui/panels/fleetWiring.ts`, `src/ui/panels/buyVehicle.ts` and the audio tests; ran `bun test tests/audio` (26 files, 250 pass, 0 fail) and `bun run check`.

## 1. What exists

The audio layer is large and self-contained: 25 source files in `src/audio/` (about 13,100 lines) and 26 test files in `tests/audio/` (about 17,000 lines).

| Area | Modules | What it does |
|---|---|---|
| Synth set | `synth.ts` | 25 synthesized `SoundName` cues, noise buffer, reverb impulse, C major pentatonic. No audio files. |
| Engine | `audioEngine.ts` | `AudioContext`, limiter, SFX/ambience/music buses, `MixDesk` gains, voice limiter, engine loop for the legacy truck, settings in `localStorage` key `tycoon3d.sound.v1`. |
| Director | `director.ts`, `eventHooks.ts`, `coverage.ts`, `cues/*` | Frame-diff and event-bus cue routing, de-dupe ledger, cargo pickup/delivery layers, reward recipes, truck engine loop, transport voices, music state. |
| Transport | `transportVoices.ts` | Train, ship and aircraft cue definitions, event mapping, cooldowns, caps and engine loop profiles. |
| Positional | `positional.ts`, `positionalMix.ts` | Camera listener, per-vehicle pan/distance math, zoom fade, channel mixer. |
| Ambience | `ambience.ts`, `ambienceCues.ts`, `ambienceEvents.ts` | Four camera-driven beds (night, town, industry, water), swells, pulses and seven rare one-shots. |
| Music | `music.ts`, `musicLayers.ts`, `musicMixer.ts`, `musicTracks.ts`, `musicTheme.ts`, `musicFeel.ts`, `musicMaster.ts`, `musicMixer` | 5 synthesized tracks (`capital`, `harbor`, `night`, `boogie`, `sunday`), 6 layers, 4 states, radio rotation and crossfades. |
| Mix | `mixPresets.ts`, `voiceLimits.ts` | 4 presets, ducking, mute/hidden gates, 8-voice global limit and per-sound caps. |
| UI controls | `installAudio.ts`, `audio.css` | Sound button, popover with Music/Effects/Ambience sliders, track picker, track mode picker, preset picker. |
| Wiring | `src/app/wiring/audio.ts`, `src/main.ts:91-101` | `wireAudio(sim)` connects the sim event bus, installs audio, wires positional audio and camera ambience beds. |

The tests pass: `bun test tests/audio` -> 250 pass, 0 fail, 353,760 `expect()` calls across 26 files. All of them use fake Web Audio nodes (see `tests/audio/AUD-028.test.ts`, `class FakeParam`), so they prove the code paths, not real browser playback.

## 2. Findings, ranked by impact

### F1 (High): Save cue never plays, and most load/new-game paths skip the Director reset

`installAudio` watches the toast with exact text matches:

- `src/audio/installAudio.ts:469`: `else if (text === 'Game saved in this browser.')`
- `src/audio/installAudio.ts:471`: `else if (text === 'Game loaded.')`

The live toasts have a suffix:

- `src/main.ts:1378`: `Game saved in this browser. Fleet: ${fleetCount} vehicle...`
- `src/main.ts:1354`: `Game loaded. Fleet: ${fleetCount} vehicle...`

So `director.handleSaved()` never runs from the Save button, and `director.handleLoaded()` only runs from the top-bar Load button click (`src/audio/installAudio.ts:418-425`). Loads from the menu or the Saves panel, autosave loads and imports go through `resetViewForState` (`src/main.ts:1499-1500`, `src/main.ts:1589-1593`), and a new game goes through the same function (`src/main.ts:1549-1556`). None of them call `handleLoaded`.

`Director.handleLoaded()` (`src/audio/director.ts:231-264`) is the only reset for the de-dupe ledger, order cache, cargo tracker, first-delivery/payback flags, music state and transport bank. Without it:

- `CueLedger.baselineTick` stays at the previous load's tick (`src/audio/eventHooks.ts`, `reset`/`isStaleTick`). After a mid-game load followed by a new game, event ticks restart near 0 and `isStaleTick` drops every sim event until the new game reaches the old day.
- The first frame diff compares the new state with the old snapshot. Old roads and buildings show as removed (`director.ts:289-333`) and an old legacy truck shows as sold (`director.ts:341-345`), so starting a new game can play road-remove, bulldoze and coin cues.
- Claim keys such as `buy:<id>`, `order:add:<id>` and `delivery:<id>:<trips>` are kept, so a new game that reuses the same small IDs can suppress its first buy, order and delivery cues.

The new-game coverage entry (`src/audio/coverage.ts:144-146`) says new game is "silent", but it is not silent: it leaks stale state into the new game.

### F2 (High): Positional vehicle channels are silent, and transport engine loops are never rendered

`PositionalMix.createChannel` (`src/audio/positionalMix.ts:248-268`) creates a gain node and an optional panner for each nearby vehicle and connects them to the destination, but nothing connects an audio source into that gain node. `update()` only moves `gain` and `pan` values. The only caller of the mix is the positional wiring loop (`src/app/wiring/audio.ts:247`), so the per-vehicle positional graph produces no sound.

`TransportVoiceBank.engineLoopsForSnapshot` (`src/audio/transportVoices.ts:420-447`) computes engine loop voices for trains, ships and aircraft every frame. `Director.updateTransportFrame` stores the result in `this.transportLoops` (`src/audio/director.ts:971`) and exposes it in `getTransportVoiceState()` for tests only. There is no Web Audio loop renderer for those voices; `TransportAudioHost` (`src/audio/installAudio.ts:38-84`) only plays short one-shot oscillator cues. Result: trains, ships and planes play horn/bell clank cues, but no running engine or clatter bed.

The only continuous engine sound is the legacy truck loop in `AudioEngine.create()`/`setEngine()` (`src/audio/audioEngine.ts:388-399`). It is a fixed center-panned two-oscillator tone on the SFX bus, so it does not pan or fade with camera position or zoom like the positional model promises.

### F3 (High): Fleet purchases, sales, routes and rewards emit no events, so many cues never fire

The live event bus only emits the 13 core types in `src/sim/core/events.ts` (`GameEventPayloads`). Grepping all emitters outside `src/audio/`:

- Emitted: `roadBuilt`, `roadRemoved`, `depotBuilt`, `depotBulldozed`, `stationBuilt`, `stationBulldozed`, `vehicleBought` (legacy truck only, `src/sim/core/actions.ts:441`), `orderAdded`, `orderRemoved`, `orderMoved`, `orderLoadChanged`, `ordersCleared`, `deliveryPaid` (legacy truck only, `src/sim/core/actions.ts:245`).
- Never emitted anywhere: `vehicleSold`, `vehicleDeparted`, `vehicleArrived`, `vehicleStatusChanged`, `vehicleBlocked`, `alertRaised`, `vehicleStuck`, and all reward types in `src/audio/cues/unlockCues.ts` (`unlockGranted`, `contractCompleted`, `awardGranted`, ...).

Also, fleet purchases and sales use pure fleet functions directly on `sim.state`:

- `src/ui/panels/buyVehicle.ts:351`: `buyVehicle(state, request, ...)` for depot purchases; only the legacy road-tile path goes through `actions.buyTruck`.
- `src/ui/panels/fleetWiring.ts:370-393`: `sellVehicle(this.sim.state, ...)`; `cloneVehicle`, `assignRoute` and bulk actions do the same.

`bridgeSimEventActions` (`src/audio/eventHooks.ts`) only wraps the facade methods in `BRIDGED_METHODS` (build/remove road, depot, station, bulldoze, `buyTruck`, orders, `tick`). Fleet actions bypass it. Consequences:

- Buying any train, ship, plane or extra truck at a depot is silent.
- Selling any fleet vehicle is silent. Fleet-vehicle clone and assignment are silent.
- Unlock, contract and award cues are mapped and tested (`cues/unlockCues.ts`, `director.ts:1023-1031`), but nothing on the live bus triggers them.
- Contract completion exists only as a local notice list (`src/sim/economy/contracts.ts:50,249`), not as a sim event.

This matches the `sellVehicle` gap note in `src/audio/coverage.ts:90-92`, but that note says "no UI sell action is wired", which is stale: the fleet panel sell action is live (`fleetWiring.ts:370`).

### F4 (Medium-High): The Director still tracks only the legacy single truck

`Director.capture()` reads `s.truck` only (`src/audio/director.ts:160-185`). Cargo pickup/delivery tracking, full-load chime, the truck engine loop, music state, first-delivery and payback stingers and order diffs all use that snapshot. The fleet runs every other vehicle through `tickLiveFleet` (`src/sim/core/tick.ts:83`), and `state.vehicles` holds them.

- Transport one-shot cues for trains/ships/planes do work through `updateTransportFrame` status diffs (`director.ts:902-972`).
- Fleet road trucks (`transport: 'truck'`) are excluded from transport voices (`transportFamily` returns null for trucks) and from the truck snapshot, so a second truck has no buy, depart, arrive, cargo or engine cues.
- `deliveryPaid` covers only the legacy truck, so fleet deliveries and pickups produce no cargo cue.
- Music state (`computeMusicState`, `director.ts:198-204`) reads only the legacy truck status.

### F5 (Medium): Ambience day/night follows a 2-second game day, so beds pulse instead of cycling

One game day is 20 ticks at 10 ticks per second, which is 2 real seconds at 1x speed (`src/data/settings.ts:15-17`). `dayPhaseAt` (`src/audio/ambienceCues.ts:190-200`) maps ticks to night/dawn/day/dusk: night is 8 of 20 ticks (0.8 s), dawn 1 tick, day 8 ticks, dusk 1 tick. The night bed ramps with `AMBIENCE_FADE_SECONDS = 1.6` s. With a 2 s day, the night and day beds are always mid-fade and the phase changes about 5 times per 2 seconds. There is no smoothing or real-time factor, so ambience does not read as a day/night cycle. Tests set `tickInDay` directly and do not see this.

### F6 (Medium): Ambience reads the world twice per frame and scans many tiles per read

`AmbienceBeds.update` calls `readAmbience` (`src/audio/ambience.ts:188`) and then `this.cues.update(...)`, which calls `readAmbience` again (`src/audio/ambienceCues.ts:406`). Each read scans `waterDistanceAt` (11x11) and `waterSampleAround` (19x19) plus every town and industry. That is roughly 1,000 tile checks and two full reads per animation frame, in both the install loop and the wiring loop (`src/app/wiring/audio.ts:190-197`). One-shot eligibility adds a 17x17 forest scan and 7x7 hill scan on attempt. On 256x256 maps with many towns and industries this is avoidable per-frame cost.

### F7 (Medium): Three frame loops, a monkey-patched context hook, and an empty audio registry

The audio module contract and generated registry exist (`src/audio/contracts.ts`, `src/generated/audio.ts:4`) but the registry list is empty; audio is wired by direct import in `src/app/wiring/audio.ts`. To stop the legacy `AmbienceCues` created inside `installAudio` from doubling the camera beds, `wireAudio` wraps `engine.onContextCreated` and temporarily patches `engine.getAmbienceDestination` to return `null` on its first call (`src/app/wiring/audio.ts:219-232`). Two requestAnimationFrame loops run side by side: the `installAudio` frame loop (`installAudio.ts:510-520`) and the wiring ambience loop (`audio.ts:190-197`), plus the positional loop inside `wirePositionalAudio` (`positionalMix.ts`). The `installAudio` frame still calls `ambience?.update(sim.state)` on the legacy instance that live wiring prevents from existing. This works, but small ordering changes (hook order, context creation timing) can silently drop either ambience or transport cues, and tests cover the pieces mostly in isolation.

### F8 (Low-Medium): Ambience ignores pause, and the truck engine loop is not paused by audio state

`hostFromEngine` reads `engine.isPaused?.()` (`src/app/wiring/audio.ts:98-114`), but `AudioEngine` has no `isPaused` method, so `AmbienceBeds` is never paused in the live game. `MusicEngine.setPaused` lowers music to 0.4 (`src/audio/music.ts`) and the truck engine loop stops, but ambience beds stay at full level while paused.

### F9 (Low-Medium): Reward and progress state can be stale after a new game (same root as F1)

Even after a successful load, `handleLoaded` resets `transportVoices` and `prevVehicleStatuses`, but `handleNewGame` does not exist. First-delivery and payback flags (`director.ts:249-250`) and the reward ledger depend on the explicit reset.

### F10 (Low): Settings persist only in the browser and cover only volumes, preset, track and mode

Settings live under `tycoon3d.sound.v1` (`src/audio/audioEngine.ts:15`), separate from the game save. Stored keys: `muted`, `music`, `sfx` plus optional `preset`, `ambience`, `track`, `trackMode`; defaults stay out of the JSON and invalid values fall back safely (`loadSettings`, lines 60-104). There is no reset-to-default button, no independent engine/voice volume, and settings do not travel with exported saves. The Sound popover has labels and roles (`installAudio.ts:160-350`), but `docs/qa/accessibility.md` has no sound-control check row, so keyboard and screen-reader use of the popover is not recorded.

### F11 (Low): No recorded browser check of real audio output

All 26 audio tests use fake Web Audio graphs. `AUD-028` is a fake-graph smoke test (`tests/audio/AUD-028.test.ts`), not a browser run. No test under `tests/browser/` touches audio or sound. Real `AudioContext` start after the first gesture, mute, tab-hide and the popover are unverified by automation on current `main`.

### F12 (Low): Music state does not reflect the multi-mode fleet

`computeMusicState` uses only the legacy truck: no truck -> `calm`, waiting for route -> `alert`, driving -> `drive`, else `work` (`director.ts:198-204`, hold 500 ms). With trains, ships and planes running, the soundtrack stays in `calm` unless the legacy truck moves. Radio rotation itself is complete: 5 tracks, 3 modes, 2 loops per track, 1.75 s equal-power crossfade (`musicLayers.ts:162-190`), saved and tested.

## 3. What is weak or risky

- Cue coverage is strong on paper (`coverage.ts` maps every player action and the 13 events), but several mapped cues have no live producer (F3), and two live save/load cues are dead because of toast text drift (F1).
- Tests are deep on pure units and fake graphs, but they encode old strings and old assumptions: `coverage.ts` says no sell UI exists, and `AUD-016` tests the Sound panel against the exact old toast text. That is why F1 passed review.
- Audio wiring relies on hook ordering and a temporary method patch (F7). A single explicit `AudioWiring` reset contract would remove the fragility.
- The multi-mode fleet (the main post-Stage 1 content) is largely unheard: no position loops, no fleet buy/sell cues, no fleet cargo cues, no fleet-driven music (F2, F3, F4).

## 4. Best next steps, as card-sized proposals

No cards were created. IDs below are next free IDs in the audio lane.

1. **AUD-035 — Reset and cue on every save, load and new game path**
   - Fix toast matching or move save/load/reset to explicit callbacks from `src/main.ts` (`onSave`, `handleLoad`, `resetViewForState`). Add `Director.handleWorldReset()` or make `handleLoaded()` the one reset called by every state replacement, including menu new game, Saves panel load/import/autosave and onboarding start.
   - Files: `src/audio/installAudio.ts`, `src/audio/director.ts`, `src/app/wiring/audio.ts`, `src/main.ts` (integration), tests in `tests/audio/`, `tests/ui/`.
   - Acceptance: new game after a mid-game load plays no stale removal/sell cue and does not suppress buy, order or delivery cues; Save and all load paths play their cues once.

2. **AUD-036 — Render vehicle engine loops and make the positional mix audible**
   - Connect real loop voices to the positional channels or an extended `TransportCueHost`; play `engineLoopsForSnapshot` loops with camera pan and distance gain; route the legacy truck engine loop through the same positional path; stop loops on pause, mute, hidden and reset.
   - Files: `src/audio/positionalMix.ts`, `src/audio/transportVoices.ts`, `src/audio/director.ts`, `src/audio/installAudio.ts`, `src/app/wiring/audio.ts`, tests.
   - Acceptance: a moving train, ship or aircraft creates a bounded loop voice with pan and gain; 100 vehicles stay under voice caps; pause and mute silence loops.

3. **AUD-037 — Emit fleet, alert and reward events for audio and UI**
   - Add typed events (`vehicleSold`, `vehicleDeparted`, `vehicleArrived`, `vehicleStatusChanged`, `alertRaised`, `unlockGranted`, reward contract/award) to `GameEventPayloads`, or bridge fleet/contract/unlock notifications into the sim bus; route fleet panel buy/sell/clone/assign actions through the action seam.
   - Files: `src/sim/core/events.ts`, `src/sim/core/actions.ts`, `src/sim/fleet/actions.ts` (or integration card), `src/ui/panels/fleetWiring.ts`, `src/ui/panels/buyVehicle.ts`, `src/main.ts`, tests.
   - Acceptance: fleet buy and sell, unlock, contract completion and award each play one cue; no duplicate cues with the frame diff.

4. **AUD-038 — Make the Director follow all vehicles, not only the legacy truck**
   - Snapshot `state.vehicles` for cargo pickup/delivery tracking, full-load chimes, music state, route/order changes and per-vehicle engine/purchase/sell cues; keep the legacy truck path compatible.
   - Files: `src/audio/director.ts`, `src/audio/cues/cargoCues.ts`, tests.
   - Acceptance: fleet deliveries and pickups play cargo cues, music state follows fleet activity, and tests cover a truck plus a train.

5. **AUD-039 — Give ambience a real-time day cycle and lighter per-frame cost**
   - Drive `dayPhaseAt` from a smoothed clock (for example real time or an accumulated day fraction) instead of the 2 s game day; read the ambience state once per update and throttle updates (for example 10 Hz); pause beds with the game if intended.
   - Files: `src/audio/ambienceCues.ts`, `src/audio/ambience.ts`, `src/app/wiring/audio.ts`, tests.
   - Acceptance: phases change over minutes at 1x, not every 2 s; one read per update; 256x256 probe stays within a small frame budget.

6. **AUD-040 — One wiring seam for audio and a recorded browser smoke check**
   - Remove the temporary `getAmbienceDestination` patch and the duplicate frame loop by giving `installAudio` an option to skip the legacy beds (or delete that legacy instance); let `wireAudio` own the single loop; update `coverage.ts` stale notes.
   - Files: `src/audio/installAudio.ts`, `src/app/wiring/audio.ts`, `src/audio/coverage.ts`, tests.
   - Acceptance: one rAF loop, no method patching, coverage notes match live UI, and a browser test starts audio on the first gesture, toggles mute and plays a cue.

## 5. Positive findings to keep

- `bun test tests/audio`: 250 pass, 0 fail. Voice limits (`voiceLimits.ts`), crate/cargo layers, cue de-dupe between event and frame paths, and music rotation math are well covered.
- Settings load is defensive: bad JSON, blocked storage and unknown values fall back to defaults; old three-key settings still load (`audioEngine.ts:60-104`).
- Mute and hidden tabs fade gates instead of restarting loops, so the music bar position is kept (`music.ts`, `musicMixer.ts`).
- Ambience beds avoid hiss and differentiate industry types with tone groups (`ambienceCues.ts:105-145`), and one-shots are seeded, not random (`ambienceEvents.ts`).
