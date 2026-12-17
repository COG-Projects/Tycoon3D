# Music tracks

Status: design note for the Sound lane (`worker-audio`). Written on December 17, 2026 at the user's request and tracked by card `AUD-017` (card and verify the four-track music system). The code in `src/audio/musicTracks.ts` is the source of truth.

- Track data and pure helpers: `src/audio/musicTracks.ts`
- Track-aware player, mixer and engine: `src/audio/musicLayers.ts`, `src/audio/musicMixer.ts`, `src/audio/music.ts`
- Settings and Sound panel: `src/audio/audioEngine.ts`, `src/audio/installAudio.ts`, `src/audio/audio.css`
- Compatibility exports for the original theme: `src/audio/musicTheme.ts`
- Checks: `tests/audio/musicTracks.test.ts`

## 1. What this adds

The game had one music theme, Capital Morning. It now has four tracks. The player picks a track in the Sound panel. The choice is saved in this browser and applies to the live music without a reload.

All tracks share the same six layers (`pad`, `bass`, `lead`, `pluck`, `rhythm`, `bells`) and the same four music states (`calm`, `work`, `drive`, `alert`), so the adaptive layer mixer and ducking work with every track. Each track changes its own key, tempo, harmony, melody, bass line, drum and instrument voices, layer arrangement and reward stingers.

## 2. Track list

| Id | Label | Tempo | Key | Style |
|---|---|---|---|---|
| `capital` | Capital Morning | 72 BPM | C major | The original theme. Warm pads, boppy bass, soft melody, marimba plucks, brushes and bells. |
| `harbor` | Harbor Shuffle | 88 BPM | D major | Sunny port shuffle. Kalimba plucks, breathy flute-like lead, soft round bass, island shakers and a tresillo thump. |
| `night` | Night Freight | 60 BPM | A minor | Slow night haul. Deep filtered-saw pad, round sub bass, sparse electric-piano lead, chimes and a soft locomotive chug (thumps and brushes). |
| `boogie` | Boogie Boulevard | 108 BPM | A minor (funk) | Cheeky funk showpiece. Slapping, popping sixteen-step bass, four-on-the-floor drums, clavinet comping, horn stabs and a brassy lead. |

Each track has 16 bars in four 4-bar phrases. `DEFAULT_TRACK_ID` is `capital`, and `TRACK_IDS` gives the order in the picker: `capital`, `harbor`, `night`, `boogie`.

## 3. Data model

A `MusicTrack` is plain data. It holds:

- `id`, `label`, `description`, `bpm`, `barBeats`, `phraseBars`, `phrasesPerLoop`
- `chords`: one `ChordDef` per bar. A bar can split at `splitAtBeat` into a second half (`padAfter`, `arpAfter`, `bassAfter`), for example a sus4 to seventh resolution.
- `bassPatterns`, `melody`, `pluckPatterns`, `pluckIndexPatterns`, `bell`, `rhythm`
- `arrangement`: layer target levels for each music state and phrase
- `style`: voice settings for pad, bass, lead, pluck, bell and drums
- `stinger`: note run, bell note, chord and sparkle for reward cues, in the track's key

Pure helpers read one bar of a track: `beatSecondsForTrack`, `barSecondsForTrack`, `loopBarsForTrack`, `loopSecondsForTrack`, `normalizeTrackBar`, `chordForTrackBar`, `phraseForTrackBar`, `segmentsForTrackBar`, `bassNotesForTrackBar`, `leadNotesForTrackBar`, `pluckNotesForTrackBar`, `bellNotesForTrackBar`, `rhythmHitsForTrackBar` and `targetsForTrackBar`.

`TRACKS` maps every id to its track. `isTrackId` checks an id. `resolveTrackId` and `getTrack` fall back to the default track for unknown values, so old or unknown saved ids never break the music.

`musicTheme.ts` keeps the old exports (`BPM`, `CHORDS`, `MELODY`, `bassNotesForBar` and the rest) stable for existing callers. They now read from `DEFAULT_TRACK` (Capital Morning) through the track helpers. Capital Morning data is unchanged, so the `AUD-009` behaviour stays the same.

## 4. Live wiring

- **Player (`musicLayers.ts`)**: `LayeredMusic` reads tempo, loop length, chords, melodies, rhythm, arrangement and voice styles from the current track. `setTrack(id)` ignores unknown ids. While running, the old stage fades out and the new track starts at bar 0 on a fresh stage after `TRACK_SWITCH_DELAY_SECONDS`. State, pause, mute and layer gates stay as they are.
- **Mixer (`musicMixer.ts`)**: `MusicMixer` passes `track` to the player, uses the track tempo and loop length, exposes `getTrackId()` and `setTrack(id)`, and resets its loop bookkeeping on a live switch. Unknown track options fall back to the default track.
- **Engine (`music.ts`)**: `MusicEngine` keeps the selected track, plays its layer arrangement and stingers, and exposes `setTrack(id)` and `getTrackId()`. The track can be set before `attach()`; the saved choice is then used from the start.
- **Settings (`audioEngine.ts`)**: `AudioEngine.getMusicTrack()` and `setMusicTrack(id)` store the choice in the existing `tycoon3d.sound.v1` localStorage entry as an optional `track` key. The default track is not written, so a plain volume change keeps the three-key shape (`muted`, `music`, `sfx`). Old saves load `capital`. Unknown saved ids load `capital`. Invalid ids passed to `setMusicTrack` are ignored. The page save version and game save shape are not changed.
- **Sound panel (`installAudio.ts`)**: the popover has a `Music track` select (`#sound-track`) with one option per track label and a description line (`.sound-track-blurb`). On change it saves the track, switches the live music and plays the `uiClick` cue. On load it applies the saved track before `attach()`. The picker sits above the Mix preset row. `audio.css` styles the blurb.

## 5. Tests

`tests/audio/musicTracks.test.ts` holds 40 tests. Run `bun test tests/audio/musicTracks.test.ts`. Last result: 40 pass, 0 fail.

They cover:

- the four track entries, unique labels and blurbs, and stable ids
- the default track matching the original theme, and the `musicTheme.ts` facade matching it
- tracks differing in tempo, key, mood, voices and stinger
- Boogie Boulevard's sixteen-step funk bass (pops, ghosts, slides, pickups) and mix balance
- each track scheduling its own voices (drums, shakers, stabs, boogie bass)
- live track switch at bar 0 on a fresh stage, keeping state and gates; unknown ids ignored
- mixer tempo, loop length and bookkeeping on switch; unknown options fall back
- engine track selection, switch while running, pre-attach choice, key-correct stingers, gates kept
- saving, restoring, dropping the default key, migrating old three-key saves, invalid and unknown ids
- Sound panel wiring: select, labels, blurb, live switch, saved restore, panel order
- purity: note helpers return fresh data, so callers never change shared track data; the track data modules have no sim imports and no Web Audio, DOM, timer or random calls; the player, mixer and engine do not import sim, render, UI, app or data modules
- every track choice saves and reloads; the default track stays out of the saved JSON

## 6. How to add a track

1. Add the new id to `MusicTrackId` and `TRACK_IDS`. Append it; do not rename existing ids, because players save them.
2. Define the track data with the same six layers and four states, and give every layer a level in each arrangement phrase.
3. Register the track in `TRACKS`. Keep `DEFAULT_TRACK` on `capital`.
4. Add tests in `tests/audio/musicTracks.test.ts` for tempo, key, voices, helpers, switch and persistence.

## 7. Notes and follow-ups

- The original track work was committed on `main` inside the bootstrap commit `b0d2060`, before it had a card. Card `AUD-017` now records and verifies it; later music cards build on it.
- The main docs (`ROADMAP.md`, `ARCHITECTURE.md`, `docs/agents/missions.md`) do not mention the track picker yet. The Taskmaster owns those docs and can integrate this note when asked.
- The Sound panel text is English only, like the rest of the panel. Adding translations is a separate task.
