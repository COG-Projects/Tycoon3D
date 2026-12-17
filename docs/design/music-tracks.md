# Music tracks

Status: design note for the Sound lane (`worker-audio`). Written on December 17, 2026 at the user's request and tracked by card `AUD-017` (card and verify the four-track music system). The code in `src/audio/musicTracks.ts` is the source of truth.

- Track data and pure helpers: `src/audio/musicTracks.ts`
- Track-aware player, mixer and engine: `src/audio/musicLayers.ts`, `src/audio/musicMixer.ts`, `src/audio/music.ts`
- Settings and Sound panel: `src/audio/audioEngine.ts`, `src/audio/installAudio.ts`, `src/audio/audio.css`
- Compatibility exports for the original theme: `src/audio/musicTheme.ts`
- Checks: `tests/audio/musicTracks.test.ts`

## 1. What this adds

The game had one music theme, Capital Morning. It now has five tracks. The player picks a track in the Sound panel. The choice is saved in this browser and applies to the live music without a reload.

All tracks share the same six layers (`pad`, `bass`, `lead`, `pluck`, `rhythm`, `bells`) and the same four music states (`calm`, `work`, `drive`, `alert`), so the adaptive layer mixer and ducking work with every track. Each track changes its own key, tempo, harmony, melody, bass line, drum and instrument voices, layer arrangement and reward stingers.

## 2. Track list

| Id | Label | Tempo | Key | Style |
|---|---|---|---|---|
| `capital` | Capital Morning | 72 BPM | C major | The original theme. Warm pads, boppy bass, soft melody, marimba plucks, brushes and bells. |
| `harbor` | Harbor Shuffle | 88 BPM | D major | Sunny port shuffle. Kalimba plucks, breathy flute-like lead, soft round bass, island shakers and a tresillo thump. |
| `night` | Night Freight | 60 BPM | A minor | Slow night haul. Deep filtered-saw pad, round sub bass, sparse electric-piano lead, chimes and a soft locomotive chug (thumps and brushes). |
| `boogie` | Boogie Boulevard | 96 BPM | A minor (funk) | Slowed-down cheeky funk showpiece with a looser swing. Slapping, popping sixteen-step bass, four-on-the-floor drums, clavinet comping, horn stabs and a brassy lead. |
| `sunday` | Sunday Drive | 92 BPM | G major | Bright, boppy open-road tune. Round triangle-sine bass, singable lead, soft marimba plucks, bells, soft brushes and kick. |

`DEFAULT_TRACK_ID` is `capital`, and `TRACK_IDS` gives the order in the picker: `capital`, `harbor`, `night`, `boogie`, `sunday`.

### Song form (AUD-020)

- **Capital Morning** keeps its 16-bar shape because the pinned `AUD-009` tests lock it: sections `A` (bars 0-7) and `B` (bars 8-15). The hook returns on bars 8-9 with the same rhythm as bars 0-1 and chord-realised pitches that lift the last note.
- **Harbor Shuffle, Night Freight, Boogie Boulevard and Sunday Drive** are 32-bar songs with four 8-bar sections: `A` (0-7), `B` (8-15), `A'` (16-23) and `B'` (24-31). `A'` restates the hook exactly on bars 16-17 and develops it on bars 18-19. `B'` opens with a short call and rest on bars 24-25. The second half of the arrangement carries a small layer lift in all states except `alert`. The chords and arrangement repeat the 16-bar base twice, so the 8 phrases per loop match the four sections.

## 3. Data model

A `MusicTrack` is plain data. It holds:

- `id`, `label`, `description`, `bpm`, `barBeats`, `phraseBars`, `phrasesPerLoop`
- `chords`: one `ChordDef` per bar. A bar can split at `splitAtBeat` into a second half (`padAfter`, `arpAfter`, `bassAfter`), for example a sus4 to seventh resolution.
- `bassPatterns`, `melody`, `pluckPatterns`, `pluckIndexPatterns`, `bell`, `rhythm`
- `arrangement`: layer target levels for each music state and phrase
- `song`: `SongForm` with `hookBars` and `sections`. A section has `id` (`A`, `B`, `A'`, `B'`), `label`, `startBar`, `bars`, its `hookBars` and its `responseBars`.
- `style`: voice settings for pad, bass, lead, pluck, bell and drums
- `stinger`: note run, bell note, chord and sparkle for reward cues, in the track's key

Pure helpers read one bar of a track: `beatSecondsForTrack`, `barSecondsForTrack`, `loopBarsForTrack`, `loopSecondsForTrack`, `normalizeTrackBar`, `chordForTrackBar`, `phraseForTrackBar`, `segmentsForTrackBar`, `bassNotesForTrackBar`, `leadNotesForTrackBar`, `pluckNotesForTrackBar`, `bellNotesForTrackBar`, `rhythmHitsForTrackBar` and `targetsForTrackBar`.

Song form helpers: `songSectionsForTrack`, `sectionForTrackBar`, `sectionIndexForTrackBar`, `isSectionEndBar`, `isHookBar`, `isResponseBar` and `trailingLeadRestBeats`. Melody rows are built by `buildSongMelody`:

- **Response bars** stop the lead at beat 2 (cutting the last note if needed) and leave at least 2 beats of rest. Plucks or bells answer inside that rest window. Response bars exist in every section (bars 3, 7, 11, 15, and on 32-bar songs also 23, 27 and 31).
- **Developed hook bars** keep the hook rhythm, move the pitches to chord tones inside the track's own pitch-class set and lift the last note to the next chord tone. This keeps every note in key.
- **Fills** come from the performance feel profile (`phraseFill`). Every section end bar (7, 15, and on 32-bar songs 23 and 31) lands on a fill bar for every track.

`TRACKS` maps every id to its track. `isTrackId` checks an id. `resolveTrackId` and `getTrack` fall back to the default track for unknown values, so old or unknown saved ids never break the music.

`musicTheme.ts` keeps the old exports (`BPM`, `CHORDS`, `MELODY`, `bassNotesForBar` and the rest) stable for existing callers. They now read from `DEFAULT_TRACK` (Capital Morning) through the track helpers. Capital Morning data is unchanged, so the `AUD-009` behaviour stays the same.

## 4. Live wiring

- **Player (`musicLayers.ts`)**: `LayeredMusic` reads tempo, loop length, chords, melodies, rhythm, arrangement and voice styles from the current track. `setTrack(id)` ignores unknown ids. While running, the old stage fades out and the new track starts at bar 0 on a fresh stage after `TRACK_SWITCH_DELAY_SECONDS`. State, pause, mute and layer gates stay as they are.
- **Mixer (`musicMixer.ts`)**: `MusicMixer` passes `track` to the player, uses the track tempo and loop length, exposes `getTrackId()` and `setTrack(id)`, and resets its loop bookkeeping on a live switch. Unknown track options fall back to the default track.
- **Engine (`music.ts`)**: `MusicEngine` keeps the selected track, plays its layer arrangement and stingers, and exposes `setTrack(id)` and `getTrackId()`. The track can be set before `attach()`; the saved choice is then used from the start.
- **Settings (`audioEngine.ts`)**: `AudioEngine.getMusicTrack()` and `setMusicTrack(id)` store the choice in the existing `tycoon3d.sound.v1` localStorage entry as an optional `track` key. Older saved ids (`capital`, `harbor`, `night`, `boogie`) still load. The default track is not written, so a plain volume change keeps the three-key shape (`muted`, `music`, `sfx`). Old saves load `capital`. Unknown saved ids load `capital`. Invalid ids passed to `setMusicTrack` are ignored. The page save version and game save shape are not changed.
- **Sound panel (`installAudio.ts`)**: the popover has a `Music track` select (`#sound-track`) with one option per track label and a description line (`.sound-track-blurb`). On change it saves the track, switches the live music and plays the `uiClick` cue. On load it applies the saved track before `attach()`. The picker sits above the Mix preset row. `audio.css` styles the blurb.

## 5. Tests

`tests/audio/musicTracks.test.ts` holds 73 tests. Run `bun test tests/audio/musicTracks.test.ts`. Last result: 73 pass, 0 fail.

They cover:

- the four track entries, unique labels and blurbs, and stable ids
- the default track matching the original theme, and the `musicTheme.ts` facade matching it
- tracks differing in tempo, key, mood, voices and stinger
- Boogie Boulevard's sixteen-step funk bass (pops, ghosts, slides, pickups) and mix balance
- Sunday Drive: 92 BPM G-major song, round boppy bass, singable lead range, soft brushes on every bar and fills
- each track scheduling its own voices (drums, shakers, stabs, boogie bass)
- live track switch at bar 0 on a fresh stage, keeping state and gates; unknown ids ignored
- mixer tempo, loop length and bookkeeping on switch; unknown options fall back
- engine track selection, switch while running, pre-attach choice, key-correct stingers, gates kept
- saving, restoring, dropping the default key, migrating old three-key saves, invalid and unknown ids
- Sound panel wiring: select, labels, blurb, live switch, saved restore, panel order
- purity: note helpers return fresh data, so callers never change shared track data; the track data modules have no sim imports and no Web Audio, DOM, timer or random calls; the player, mixer and engine do not import sim, render, UI, app or data modules
- every track choice saves and reloads; the default track stays out of the saved JSON
- song form (AUD-020): sections cover the loop with at least `A` and `B`, fills land on every section end, hook bars share one rhythm while developed hook bars change pitch, response bars keep at least 1.75 beats of lead rest with plucks or bells in the rest window, sections vary (including `A` vs `A'` and `B` vs `B'`), all six layers and four states work across the songs, the player crosses the loop seam to bar 0 cleanly, and old saved track ids still load

## 6. How to add a track

1. Add the new id to `MusicTrackId` and `TRACK_IDS`. Append it; do not rename existing ids, because players save them.
2. Define the track data with the same six layers and four states, and give every layer a level in each arrangement phrase. Add a feel profile in `src/audio/musicFeel.ts` (`FEEL_TRACK_IDS` and `TRACK_FEELS`) so the player can perform it.
3. Register the track in `TRACKS`. Keep `DEFAULT_TRACK` on `capital`.
4. Add tests in `tests/audio/musicTracks.test.ts` for tempo, key, voices, helpers, switch and persistence.

## 8. Tempo and feel notes (AUD-021)

- Boogie Boulevard moved from 108 BPM to 96 BPM. Its feel profile now uses a looser swing (0.19), a slightly relaxed pocket (9 ms laid back) and a touch more timing jitter. The note data, bass patterns and arrangement are unchanged.
- Sunday Drive (`sunday`) is the fifth track. It has its own feel profile (swing 0.13, 7 ms laid back, brush and kick fills every 4 bars). Because `FEEL_TRACK_IDS` must match `TRACK_IDS`, `src/audio/musicFeel.ts` and one line of `tests/audio/AUD-018.test.ts` (the distinct-swing count check) were updated outside the AUD-021 write paths. The Sound panel picker reads `TRACK_IDS`, so Sunday Drive appears there with no panel code change.

## 7. Notes and follow-ups

- The original track work was committed on `main` inside the bootstrap commit `b0d2060`, before it had a card. Card `AUD-017` now records and verifies it; later music cards build on it.
- The main docs (`ROADMAP.md`, `ARCHITECTURE.md`, `docs/agents/missions.md`) do not mention the track picker yet. The Taskmaster owns those docs and can integrate this note when asked.
- The Sound panel text is English only, like the rest of the panel. Adding translations is a separate task.
