# Voice Garden 🌷 — project guide for Claude

A cozy, quantitative **voice-feminization training tracker** for Rachel. She records
herself (usually the Rainbow Passage), tells you what she was practicing, and you
analyze it and surface — kindly and specifically — what to work on next.

If she shares a recording or asks how a take went, use the **`analyze-voice` skill**
(`.claude/skills/analyze-voice/SKILL.md`). It's the operating manual for the whole
workflow; this file is the why and the shape.

---

## Initial setup (first run — read this first if the project is fresh)

This may be a **starter copy**: the app, the `analyze-voice` skill, the reusable
annotation lib, the shared reference voices (`reference.json`), and an `_example`
annotation template are all here — but there may be **no recordings yet** (empty
`recordings.json`). The user adds their own; everything else is structure for you
to drive.

**Prerequisites** (install whatever's missing):
- **ffmpeg** — `brew install ffmpeg` (macOS) / `apt-get install ffmpeg` (Linux). Required by `analyze.py` to read mp3/m4a.
- **uv** — the Python/dependency manager (https://docs.astral.sh/uv). **Use uv, never pip.**
- **Node + npm** — for the dashboard.

**Bootstrap:**
```fish
uv sync                                   # Python deps (praatfan-gpl, parselmouth, numpy) → .venv
cd dashboard-react && npm install         # dashboard deps
npm run dev                               # → http://localhost:5173
```

**Add the first recording** (this drives the whole dashboard):
```fish
uv run analyze.py "/path/to/recording.mp3" --label "what they were trying"
```
Refresh the dashboard. Then author that take's insight by following the
`analyze-voice` skill — copy `dashboard-react/src/annotations/entries/_example.tsx`
to `00N.tsx` (matching the new recording's id) and fill in the slots.

**Ownership note:** this guide and the skill were written for the original user
("Rachel"). Treat "the user" as whoever you're working with now — keep the same
warm, *compass-not-judge* tone and all the conventions below.

If this is your first time running and it is an empty codebase, please use this info provided to give the user an overview of how to operate this codebase. Be supportive and give them a good experience, I trust you Claude <3
~ Rachel

---

## The vibe (this matters as much as the code)

The aesthetic is **"Animal Crossing but girliepop"**: pastel pink/purple, soft rounded
cards, gentle gradients, comforting — *cute but not over-the-top*. The emotional design
goal is just as important as the metrics:

- **Numbers are a compass, not a judge.** Every metric is framed as a hint toward a goal,
  never a verdict. The footer literally says so. Honor that everywhere.
- **Honest but kind.** Don't inflate progress (if "melody" is really register crashes,
  say so) — but always pair a weakness with a concrete, doable next step, and end warm.
- **Woven-in, personal encouragement.** The little notes ("you're in the *fem* zone —
  165 Hz+ reads feminine to most ears 💕") are a core feature, not decoration. Personalize
  them per recording where it helps (see the annotation slots below).
- Emoji in moderation (🌸🎀🎯💕🌱). Rounded font (`ui-rounded`). Keep it soft.

### Color convention — STRICT
Defined in `dashboard-react/src/zones.ts`:
- `MASC` blue `#bcd3f0` (and `#5e7fb8` strokes) = **masculine / fell-out-of-register ONLY.**
  Never use blue for a generic "bad / needs work." A register crash *is* masculine
  register, so blue is correct there.
- `FEM` pink `#ffb6d5` = good / feminine end. `BUTTER` `#ffe9a8` = neutral / mid.
- `GROW` `#cdc6da` = neutral "room to grow" for **non-gendered** skill gaps (breathy,
  rough, monotone). Use this, not blue, for those.

---

## Iconography & visual motifs

The app has a **custom hand-drawn icon set** (no more raw emoji for structural UI) plus a
**tulip favicon**. When touching the UI or adding icons, stay inside this system.

### The tulip mark 🌷 (favicon + hero)
The mascot is a soft tulip: pink bloom (gradient `#ffc8df→#ff92be`, center petal `#ffb6d5`,
seams `#ff89bb`, a white highlight ellipse) on a green stem/leaves (gradient
`#a6e0bd→#79c797`). The **favicon** wraps it in an iOS-style squircle over the brand gradient
`#ffd6ea→#d3c4ff`. Files live in `dashboard-react/public/`: `favicon.svg` (scalable primary),
`favicon-16/32.png`, `favicon.ico` (multi-res), `apple-touch-icon.png` (180² **full-bleed** —
iOS masks its own corners). Wired in `index.html` with `<link>`s + `theme-color #ffd6ea`. The
same flower (no square, viewBox cropped tight to the bloom) is the hero `<TulipIcon>`.

### The icon set — `src/components/icons.tsx`
Self-contained **inline-SVG React components**, one per section heading, replacing the old
leading emoji. Exports + where they're used (in `App.tsx`):
`TulipIcon` (hero), `BowIcon` (Latest take), `SparkleIcon` (Resonance),
`ContourIcon` (Register & phrasing), `InsightIcon` (Insights), `TrendsIcon` (Trends),
`CardsIcon` (All recordings), `BulbIcon` (What do these mean?).

How to use: `<BowIcon />` — drop it as the first child of a `.section-title` (already
`display:flex; gap:8px; align-items:center`). Props: `{ size?, className?, title? }`. Size
defaults to `1.15em` so it scales with the heading text; pass `title` for an accessible
label (else it's `aria-hidden`). Vertical alignment is baked in (`vertical-align:-0.18em`).

**ContourIcon is semantic, not decorative:** a pink "in-register hill" above a dashed floor
that dips into masc-blue `#9fbce8` (= fell out of register). The blue there is *correct* per
the color convention — a register crash is masculine register. Keep that meaning if you redraw it.

### Motifs / rules for new icons
- **Palette** (pull from here, don't invent): pink `#ffb6d5`, deep-pink `#ff9ec5`/`#ff89bb`,
  lavender `#c9b6ff`/`#b6a2f0`, mint `#7fd0ab`, butter `#ffe08f`/`#ffd27a`. Masc-blue
  `#9fbce8` **only** for "fell out of register," never generic bad/needs-work.
- **Style:** soft, rounded, 2-tone fills; favor **filled shapes over thin lines** so they
  keep visual mass at ~20px; self-contained glyphs (no background square — the favicon is the
  only squircle). Center the visual weight in the box.
- **Per-component:** namespace any gradient/filter `id` (e.g. `tulipPetal`, not `grad`) so
  multiple instances don't collide; size in `em`; mark decorative ones `aria-hidden`.
- **All-or-nothing cohesion:** the section icons are a *set*. Don't mix one custom icon with
  emoji siblings — match the family or leave the whole row as emoji.
- **The woven-in expressive emoji** (💕 🌱 💗 📣 in sentences, the 🌸 banner, 🌟 picker star,
  footer 🩷) are the cozy *voice*, not structural iconography — keep them inline. They can be
  *upgraded* to custom art via the emoji-replacement system below, but only when worth it;
  unmapped emoji render as their normal glyph and that's fine.
- **Always render & eyeball a new icon at ~22px on the card bg `#fffafd` before shipping** —
  use the global **`visual-iteration`** skill (render → look → critique → refine). That loop
  is how the favicon and this whole set were built.

### Inline emoji → custom icons (the RichText system)
A second, separate mechanism from the section-icon set: authors keep typing **literal emoji
in prose**, and a scanner swaps any *registered* emoji for a custom inline SVG. Unregistered
emoji pass through untouched, so the set grows one emoji at a time.

- **`src/components/emojiMap.tsx`** — the registry: `EMOJI_MAP` keyed by the exact emoji char,
  plus one component per emoji. Mapped today: `🎯 → TargetEmoji` (a pastel dartboard). Emoji
  components are `em`-sized with baseline alignment baked in.
- **`src/components/RichText.tsx`** — `<RichText>` recurses through children and rewrites only
  *string* leaves, so it's safe to wrap arbitrary JSX (bold tags, nested elements survive).
- **Where it's active:** baked into the reusable prose components **`InsightCard`** and
  **`Drill`** (so any emoji authored inside an insight/drill auto-converts — authors touch
  nothing), and applied inline as `<RichText>…</RichText>` in `RegisterSection`'s register note
  and `CheatSheet`. The section/hero headings do **not** use this — they use the dedicated
  `icons.tsx` components directly.
- **To use it (author):** just type the emoji inside RichText-covered prose. To cover a new
  prose spot, wrap it with `<RichText>`.
- **To add a new emoji:** design the art with the `visual-iteration` skill (render at ~1em and
  **down to ~13–18px on the real bg** — inline body text is small), add a component to
  `emojiMap.tsx`, and register it in `EMOJI_MAP`. Stay on-palette, `aria-label` the emoji.
- **Legibility lesson (from 🎯):** at text size, **few bold bands + a thick contrast ring beat
  many thin pastel rings** — pale concentric detail washes out. Bold first, then soften toward
  the palette as far as legibility allows.

---

## Recording player (themed waveform)

The recordings play through a **themed wavesurfer.js waveform**, not the native `<audio>`
bar (which clashed with the theme). It's both on-brand and meaningful — you see the take's
voice shape.

- **`src/components/WaveformPlayer.tsx`** — uses `@wavesurfer/react`'s `WavesurferPlayer`
  component. **Generic props** `{ src, duration?, downloadName? }` (not a `Recording`), so it
  plays *any* clip — Rachel's takes **and** the reference voices. Rendered by `RecordingCard`
  (`<WaveformPlayer src={r.audio} duration={r.duration_s} downloadName={…} />`) and by the
  **reference-comparison modal** (see its section below). An `audioBus` module singleton keeps
  only one player playing at a time across the whole app.
- **Layout:** a soft `lav-bg` rounded pill (CSS under `.player` in `index.css`) holding a
  gradient pink→lavender play/pause button, the waveform, an `m:ss / m:ss` time readout, and
  a pastel volume slider (`accent-color`). Volume hides under 520px.
- **Theming (pink = played, lavender = ahead):** `waveColor #bfa9e6`, `progressColor #ff9ec5`,
  `cursorColor #ff89bb`, rounded bars (`barWidth/barGap/barRadius`), and **`normalize`** so the
  waveform fills the height and looks lively (without it, quiet takes render flat). The **Hover
  plugin** (`wavesurfer.js/dist/plugins/hover.esm.js`) gives a seek preview: a pink line + a
  rose (`#b06a96`) time tooltip. `.player:hover` adds a gentle lift. To re-theme, change those
  props + the `.player` CSS — nothing else.
- **Audio URL:** `${import.meta.env.BASE_URL}${src}` (`src` is like `audio/001.mp3` or
  `reference-audio/vctk_f294.mp3`); duration falls back to `getDuration()`; play state +
  currentTime from wavesurfer events. Deps: `wavesurfer.js` + `@wavesurfer/react` (~+15kb gzip).

---

## Click-to-expand reference modal (where you sit vs. real voices)

Every **bar-backed** stat card (Pitch, Loudness, Pitch variability, Clarity/HNR,
Steadiness/jitter, Weight) **and** the two resonance gauges (F2, F3) are **clickable**. A
click animates a modal up out of the card showing that metric's full scale with **ticks for
many audio samples as reference points** — instantly answering "where do I sit?".

**What's on the scale** (`src/components/MetricModal.tsx`):
- The metric's **colored zone band** (reuses the same `zones.ts` colors as the on-card bar).
- **Rachel's takes** (#1–#N) as prominent rose dots, each at its true value, with a `#label`
  and a thin dashed **guide line** straight down to the bar. When dots cluster, labels are
  bumped up into **stacked lanes** (greedy `assignLanes`) so they never overlap; the guide
  keeps each anchored. The currently-selected take is highlighted pink + enlarged.
- **Web reference voices** as smaller **pink (female `FEM`) / blue (male `MASC`)** ticks below
  the bar — STRICT color rule. Shown only on **gendered** metrics (`showRefs: true` →
  Pitch, Weight, F2, F3); non-gendered ones (Loudness, variability, HNR, jitter) show her
  takes only, with a legend note.
- A **legend** + the lo/hi axis. The scale auto-stretches lo/hi so every value fits.

**Click a dot or a reference tick → a `WaveformPlayer` opens below the scale** and plays that
clip (take audio or the reference's preview). Click the same one again (or its ✕) to close it.
Dismiss the modal via click-outside, Esc, or its ✕.

**Plumbing:**
- `src/metrics.ts` — the **metric registry** (`METRICS`, keyed by `MetricKey`). Each
  `MetricDef` carries `{ title, unit, zones, lo, hi, take(r), ref(v), showRefs, blurb }`:
  the value-accessor for a take **and** for a reference voice, plus the scale. Adding a new
  comparable metric = one entry here.
- Bar cards get `metricKey` + `onExpand` props (`StatCard`, `FormantGauge`); **non-bar cards
  like "Pitch range" stay un-clickable** (no `metricKey`). `App.tsx` lifts one shared modal
  keyed by which metric was clicked, and passes the full recordings list + loaded reference
  data down.
- CSS: all `.mm-*` classes in `index.css`. Card→modal open = `mm-pop` (scale/fade up from the
  clicked card's rect, via `--ox/--oy` custom props).

## Reference voices (`public/reference.json` + `public/reference-audio/`)

A corpus of **real adult male & female voices**, each measured with the **same `analyze()`
pipeline** as the user's takes so the numbers are directly comparable — the data backbone for
the reference ticks above.

- **Corpus: VCTK 0.92, American-accent speakers** (currently 17 female + 4 male), pulled from
  the `sanchit-gandhi/vctk` HuggingFace **parquet mirror** and filtered on the dataset's own
  `accent` column. Studio-clean read speech in consistent recording conditions → a fair, honest
  male/female reference. (The earlier Wikimedia-Commons clips were **dropped entirely** — they
  were spoken-article narrations with unverifiable provenance + intro boilerplate.)
- **`public/reference.json`** — array of `ReferenceVoice` (`src/types.ts`):
  `{ label, gender: "f"|"m", source, audio, pitch{mean_hz,sd_hz}, formants{f2_hz,f3_hz},
  intensity{mean_db}, voice_quality{hnr_db,jitter_pct}, weight{h1a3c_db} }`. Each speaker is the
  **average of ~3 utterances**; `source` cites the real VCTK speaker id + DataShare. Fetched at
  runtime (cache-busted) like `recordings.json`; the app **degrades gracefully** to `[]` if missing.
- **`public/reference-audio/vctk_<g><id>.mp3`** — short single-sentence previews for the in-modal
  player. VCTK utterances are already short, so no intro-trimming is needed. Mono, 96 kbps.
- **What the data says:** pitch separates the sexes cleanly (F≈210 Hz vs M≈108 Hz); **weight
  (corrected H1\*–A3\*) separates them ~4 dB** (F mean 8.55 vs M mean 12.51 dB; smaller =
  lighter/feminine) — a real but imperfect cue (some overlap remains), and a big improvement on
  the old alpha ratio's ~1 dB. See `WEIGHT_ZONES` in `zones.ts`.

**How to (re)generate** (done ad hoc with `uv run`; no committed generator):
1. Stream the VCTK parquet mirror, filter `accent == American`, save ~3 clips/speaker to
   `/tmp/vctk-ref/audio/`. The American speakers (p294+) sit in the **late shards**, so download
   those directly with `huggingface_hub` + `pyarrow` and read the `audio` struct's `bytes`
   (streaming from the start is too slow — shards are speaker-ordered).
2. For each speaker, run `from analyze import analyze, to_wav_mono` on each clip, average, and
   write `public/reference.json`; make previews with `ffmpeg -i <clip> -ac 1 -t 8 -b:a 96k`.
3. Re-derive `WEIGHT_ZONES` from the new male/female `h1a3c_db` means.
- To **add a metric to the comparison**: extend the per-speaker output + the `ReferenceVoice`
  type, regenerate, then add a `METRICS` entry with `ref:`.

---

## What gets measured & why (voice fem)

- **Pitch (F0)** — biggest cue. ~165 Hz+ average reads feminine to most ears.
- **Resonance (formants F1/F2/F3)** — the "vocal-tract size / brightness" cue; what makes
  a voice read light independent of pitch. Often the biggest lever after pitch. F1 is
  vowel-driven, not a reliable gender cue alone. **Now vowel-targeted** (in
  `analyze.py`'s `vowel_formants()`): instead of averaging each formant over every voiced
  frame (which folds in consonants/glides/mistracks and barely separated the sexes — old F2
  women 1639 vs men 1566), we take the **median over vowel nuclei** — frames that are voiced
  AND loud (within 10 dB of peak) AND have a plausible vowel F1 (~250–1000 Hz) AND are
  formant-stable. On VCTK this separates F2 cleanly (women ~1434 vs men ~1281, no overlap in
  sample) and F3 better but still overlapping (~2708 vs ~2523). See `F2_ZONES`/`F3_ZONES`.
- **Weight (vocal heaviness via source spectral tilt)** — one of the *big three* fem cues,
  alongside pitch and resonance. It's the voice **source** (the vocal folds themselves) vs.
  resonance, which is the **filter** (the vocal tract). Measured as **corrected H1\*–A3\***
  (`h1a3c_db`, the Iseli–Alwan 2007 source-tilt measure as used in VoiceSauce, in
  `analyze.py`'s `spectral_weight()`): on **voiced frames only**, the amplitude of the harmonic
  near F0 (H1) minus the harmonic near F3 (A3), each **formant-corrected** (each of F1–F3
  modeled as a pole + bandwidth, its boost subtracted) so it isolates the *source* from the
  *filter*. The formant correction is the whole point — uncorrected H1–A3 just re-measures
  resonance, which was the old alpha ratio's bug. **Direction (verified on VCTK): smaller =
  lighter & airier (feminine), larger = heavier/pressed (masculine)** — the OPPOSITE of the
  old alpha ratio. It's a difference of two harmonic amplitudes, so it's largely
  **gain-independent** → comparable across recordings, unlike absolute loudness. Zones are
  reference-grounded against real male/female voices (see `WEIGHT_ZONES` in `zones.ts`), where
  it separates the sexes by ~4 dB (F mean 8.55 vs M mean 12.51) — much better than the old
  alpha's ~1 dB. `h1a3_db` (uncorrected H1–A3) and `tilt_db_khz` (LTAS slope) are stored too
  as cheap secondaries.
- **Register & phrasing** — the deep layer. Pitch isn't just an average; it's a *contour*.
  We detect where the voice **crashes out of register** (below a floor, a user setting,
  default 165 Hz, back toward chest voice) and where those crashes cluster within a phrase.
  Trailing-off phrase **endings** are the classic, high-salience failure. We also report
  **true in-register melody** (semitone SD with crashes removed) vs. the raw (inflated)
  number — "lively prosody" is often a mirage of register breaks, not real expression.
  - **Phrase arc** (register v2): median pitch over the first / middle / last third of
    phrases, plus the **landing** (`ending_hz`, the median of the last 150 ms) and the fall
    from mid-phrase (`ending_drop_st`). We checked a floor-free alternative (each speaker's
    own lowest 20%, by phrase position) and rejected it: on VCTK, women and men put their
    low tail at phrase ends equally, because falling endings are ordinary English. *Where*
    phrases land (in Hz) is what separates them: women's landings are 145–275 Hz, men's
    about 88 Hz. `reference.json` carries each reference's arc for the pink/blue dotted
    lines in `PhraseArc.tsx`.
  - **Creaky trail-offs:** a phrase ending that collapses below 0.62× the phrase median
    within its last 250 ms is counted as `creaky_endings` (vocal fry; 7 of the 17
    reference women do it). Those frames are left out of the sub-register percentages.
  - **The floor is recomputed, not re-analyzed.** `analyze.register_from_frames()` works
    from the saved pitch frames + phrase spans in each detail JSON, so a floor change
    (`PUT /api/settings {register_floor}`, the slider in the Register section) re-scores
    every clip in well under a second. On startup and after imports/restores, the server
    refreshes any entry whose `register.v` or `floor_hz` doesn't match. Installs still on
    the old 130 Hz default are moved to 165 once (`register_floor_custom` marks a floor the
    user chose).
- **Loudness, HNR (clarity/breathiness), jitter/shimmer (steadiness)** — supporting cues.

Caveat to remember: jitter/shimmer/HNR norms come from sustained vowels, so on a full
passage they read "worse" than textbook — use them as *her own trend*, not pass/fail.

---

## Architecture

```
analyze.py  ──(uv run)──►  recordings.json (root, source of truth)
   │                       dashboard-react/public/recordings.json   (mirror)
   │                       dashboard-react/public/analysis/<id>.json (heavy detail)
   │                       dashboard-react/public/audio/<id>.<ext>   (playback)
   ▼
dashboard-react/  (Vite + React + TS)  ── fetches public/* at runtime ──► browser
   ▲
VCTK American refs (/tmp/vctk-ref) ──(uv run + ffmpeg)──► public/reference.json
   (measured with the SAME analyze())                    public/reference-audio/vctk_*.mp3
                                                          (for the comparison modal)
```

**Two layers of analysis** (Rachel's design):
1. **Standard** → permanent, data-driven dashboard cards + the permanent
   "🎚️ Register & phrasing" visualizer. Fully automated by `analyze.py`.
2. **Intelligent / per-recording** → you read the detailed data, find the single most
   important, *clockable* thing to work on, and author a custom **annotation** for that
   take (custom viz + explanation + drills). This is the "🔍 Insights for this take"
   section and any personalized woven notes.

### Standalone mode (server + built-in coach + desktop app)

The app no longer *needs* an agent. Pieces:
- **`server.py`** (FastAPI) wraps `analyze.analyze_into()`: `POST /api/recordings` and
  `POST /api/targets` (multipart upload), PATCH/DELETE, `/api/settings` (active targets).
  It serves the data at the same URLs the dashboard always fetched (`recordings.json`,
  `analysis/`, `audio/`, plus `targets.json`, `targets/`) and the built dashboard.
  `--data <dir>` (or `VOICE_GARDEN_DATA`) puts all data in one folder. Without it, the dev
  layout (repo root + `dashboard-react/public`) is used, exactly as before.
- **ffmpeg** is resolved by `analyze.ffmpeg_exe()`: `$VOICE_GARDEN_FFMPEG` → system →
  the binary bundled with the `imageio-ffmpeg` package. Non-browser formats (aiff, caf, wma…)
  get an mp3 playback copy.
- **The coach** (`src/coach/`): `engine.ts` turns one take + history + active targets into a
  `CoachReport` (lead finding, secondary findings, wins, trends, target gaps, practice plan,
  flavor text seeded by take id so it's stable). Rules mirror the `analyze-voice` skill's
  checklist. `drills.ts` is the paraphrased drill library with source links.
  `coachMetrics.ts` holds the per-metric noise, scale, direction and words. Target voices
  override the generic direction only for gendered cues (`directional`: pitch, F2, F3,
  weight). Skill cues (melody, clarity) never coach "worse". `CoachPanel.tsx` renders it.
  A hand-authored `entries/<NNN>.tsx` still renders below it (`region.insights`).
- **UI additions:** `NewTakeModal` (MediaRecorder with browser voice processing OFF, so noise
  suppression/AGC don't skew the spectrum; or a file upload), `TargetSection` (target cards +
  per-metric gap rows), `TrendsSection` (progress table + charts with target lines),
  `Resources`. Target voices also appear as lavender ◆ in `MetricModal`. Lavender `#b6a2f0`
  = target. Never blue.
- **Data safety (`datastore.py`):** all user data is in ONE folder (whitelist: the
  `recordings/targets/settings/passages/lab/mimic_clips/mimic_attempts/convo_answers.json`
  files + `audio/ analysis/ originals/ targets/ lab/ mimic/ convo/`).
  `data_version.json` holds the data format (`DATA_FORMAT`) plus the last app version. Put
  future schema migrations in `DataStore.startup()`, and never break reading older data. A
  backup zip (`backups/auto-…`) is written when the app version changes and before every
  import or restore. Deletes move files to `.trash/` (restorable). Export/import is a zip
  with `manifest.json`; merge de-duplicates by audio SHA-1 and renumbers ids. **Takes are
  ordered chronologically** (`byChrono`: date → created_at → id), not by id, because imports
  can add older takes with higher ids.
- **Builds:** the PyInstaller engine must be built on each target OS (no cross-compiling).
  `.github/workflows/build-desktop.yml` covers win/mac/linux and runs
  `scripts/smoke_test_server.py` against each packaged engine. Locally: `build-mac-app.command`,
  `build-windows.bat`/`.ps1`. On Windows the server is spawned with `windowsHide`, and trash
  moves fall back to copying when a file is in use.
- **Pitch cleaning (analysis v2, `clean_pitch()` in analyze.py):** ONE cleaned F0 track
  feeds every pitch-based metric (stats, register/phrases, melody, vowel-formant frame
  selection, weight frames, jitter/shimmer range). It applies an adaptive ceiling (2× the
  median; the floor stays ≤75 Hz so drops into chest voice are kept) and a −30 dB loudness
  gate. It then removes only **upward** outliers: short pieces after >4 st leaps and spikes
  >5 st over the local median, both only when they're also well above the speaker's 75th
  percentile. It also drops clicks under 30 ms and short, perfectly flat tones (squeaks;
  real voices vary ≥0.14 st). It never removes downward dips. Pitch min/max are now the
  5th/95th percentiles (`abs_*` = cleaned extremes, `ignored_pct` = frames dropped).
  Validated: noisy vs clean versions of a clip agree within ~1–2 Hz; on 21 clean
  references the median change is ~0. Bump `ANALYSIS_VERSION` on any analysis change, and
  `server.py` re-measures stored takes and targets in the background (after a backup).
  `reference.json` was built with v1 and differs only where those clips had spikes.
- **Reading passages:** `passages.json` (seeded with the public-domain "North Wind and the
  Sun"), default in `settings.default_passage`. Takes store `passage_id`/`passage_name`.
  UI in `PassagePicker.tsx`.
- **Tabs** (`App.tsx`, hash routes `#/analyze`, `#/mimic`, `#/talk`; Garden is the
  default). The Garden is everything above. The other tabs never change takes, trends or
  the coach (Conversation only *reads* the last takes as its baseline).
- **🔬 Analyze tab (`components/AnalyzeTab.tsx`):** one-off clips go to the `lab` collection
  (`lab.json` + `lab/audio|analysis|originals/`), via `/api/lab` (POST, PATCH, DELETE →
  trash, `POST /api/lab/{id}/to-target` copies one into targets). The tab shows the same
  stat cards, but with neutral sub-text: `ResonanceCard`/`RegisterSection` take `neutral`,
  which hides the advice notes, and `AnnotationsProvider noAnnotations` skips
  `entries/NNN.tsx`, since lab ids aren't take ids. The zone colours stay (the user's
  choice). `MetricModal clipMode` labels dots with the clip name. It also has a side-by-side
  table with any lab clip or take, with differences shown as plain numbers.
- **🎭 Mimic tab (`src/mimic/`):** collections `clip` (`mimic_clips.json`,
  `mimic/clips/…`) and `attempt` (`mimic_attempts.json`, `mimic/attempts/…`, each with
  `clip_id`).
  - **Uploads:** `POST /api/mimic/clips` takes start/end and trims to a mono 44.1 kHz WAV
    (`analyze.prepare_wav`, max 30 s). `POST /api/mimic/clips/{id}/attempts` pads or cuts
    the attempt to **exactly** the clip's duration.
  - **Deleting** a clip trashes its attempts in the same trash box. Restoring brings them
    back re-linked, and merge-import remaps `clip_id`.
  - **UI:** `ClipEditor` (wavesurfer regions trim; transcript typed while listening,
    Ctrl/Alt+Space toggles playback). `GameStage` (3-2-1 count-in with WebAudio beeps,
    MediaRecorder, the sample plays muted so its cursor is the playhead, unless
    "play along" is on; end countdown; auto-stop at duration + 0.25 s). `Results`
    (`DualPlayer`: sample / you / both with a balance slider; `ContourOverlay`; part rows).
  - **Scoring (`score.ts`):** client-side, from the two detail JSONs. There are 8 equal
    parts with `closeness = 100·2^-(Δ/tol)²`: pitch (st), liveliness, shape, F2, F3, weight,
    clarity and endings.
    - Shape is a DTW (±0.6 s band, 50 ms bins, semitones vs each speaker's median) RMS,
      plus a coverage penalty for unmatched voicing beyond 15%.
    - F2/F3 are compared at the sample's formant ceiling (`formants.by_ceiling`), because
      a short clip can flip ceilings between versions. They're scored on the % difference
      from the sample, not Hz: the first 3% is free (formant estimates on a few seconds
      wobble that much), and 9% beyond that halves the score (±12% → 50, ±20% → ~8).
    - Loudness is shown but not scored.
    - Validation: identical audio through the browser mic path scores 98–99; ±3 st scores
      ~82–86; formants −12% scores ~87 overall; other speakers score 37–42.
  - **Speech-to-text** is not implemented. faster-whisper/Vosk models are a separate
    download, which was blocked when this was built. A transcript is optional; it's only
    shown as the script.
- **Optional Claude analysis (`claude_coach.py`, `src/coach/ClaudePanel.tsx`):** the
  original agent workflow, in-app. Off by default (`settings.claude_enabled`, toggled by
  the switch in the Coaching heading). `POST /api/recordings/{id}/claude` sends the take's
  metrics, phrase list, earlier takes (plus the previous Claude focus) and active targets
  to Claude, never the audio. The system prompt is this skill's checklist and tone, asking
  for one JSON object (headline, summary, lead {area,…}, findings, drill, progress, notes,
  encouragement). `parse_result()` validates it, and it's stored as `recording.claude`, so
  it's exported with the take.
  - **Routes:** an API key (`<data>/claude-key.json`, outside the export whitelist; the
    `ANTHROPIC_API_KEY` env var also works) goes to the Messages API via urllib + certifi.
    Otherwise Claude Code is found on PATH or the usual install dirs and runs as
    `claude -p --output-format json --system-prompt-file … --tools "" --disallowedTools
    "mcp__*" --no-session-persistence` in a temp dir, with the request on stdin.
  - **The answering model** is the one with the most output tokens in `modelUsage`.
  - **`claude_auto`** analyzes each new take in a background thread; the panel polls
    `/api/claude/status` (`busy`, `errors`).
  - **Comparison:** the panel compares Claude's `lead.area` with the rules engine's lead
    and says whether they agree. Claude is never shown the engine's answer.
- **💬 Conversation tab (`src/convo/`, hash `#/talk`):** spontaneous-speech practice.
  - **Content:** `decks.ts` holds the prompt decks (original questions), the scripted
    role-play `SCENARIOS` (partner lines that work whatever you say: opener → turns →
    closing) and `INTERJECTIONS`. Custom questions live in `settings.convo_custom_prompts`.
  - **The session (`Session.tsx`):** an async script runs speak → think → record → (background)
    transcribe + upload, then repeats.
    - One `LiveMic` stream (`live.ts`) per session. It has an adaptive noise floor for
      "end my turn after 3 s of quiet" and a decimated autocorrelation pitch tracker
      for Practice mode's light.
    - Prompts are spoken with `speechSynthesis`, with a timeout fallback because
      headless/voice-less engines never fire `onend`.
    - Each answer is posted to `POST /api/convo/answers` (collection `answer`,
      `convo_answers.json`, `convo/answers/…`) with `session_id`, the prompt, mode and
      think time; the transcript arrives later.
  - **Results (`Results.tsx`):** duration-weighted means compared with the last 3 Garden
    takes (`GAP_METRICS` with direction and noise thresholds), plus drift (first vs last
    12 s of voicing, for answers ≥ 25 s). Sessions are grouped by `session_id`; deleting a
    session trashes each answer.
  - **Speech-to-text (`stt.py`):** sherpa-onnx with the Parakeet TDT 0.6B v2 int8 export.
    - The app downloads the model on first use (`POST /api/stt/install`). The download
      is resumable, retried, and unpacked with `tarfile` `filter="data"`. The model lives
      in `<backups>/../models` (`VOICE_GARDEN_MODELS` overrides), never in the data
      folder, so exports stay small.
    - `POST /api/stt/transcribe` splits answers longer than 45 s at their quietest point.
    - Speed: ~0.17× real time on a 2-core VM, so a few seconds per answer on a laptop.
      Moonshine was tested and dropped words on longer answers.
    - Whisper wasn't needed; NeMo/PyTorch would add gigabytes and is hard to package.
  - **Claude partner:** `claude_coach.converse()` with `PARTNER_PROMPT` (1–3 spoken
    sentences, react then ask one open question, never comment on the voice, stay in
    role-play roles). It's called via `POST /api/convo/reply {scenario, turns, final}`
    over the same API-key / Claude Code routes as the coach analysis, and needs
    `stt_enabled`.
  - **SSL:** `_ssl_context()` in `stt.py`/`claude_coach.py` trusts certifi plus the system
    and `SSL_CERT_FILE`/`REQUESTS_CA_BUNDLE` (company proxies).
  - **Packaging:** the PyInstaller spec uses `collect_all("sherpa_onnx")`.
- **Sync between computers (`sync.py`, `src/components/SyncPanel.tsx`, v0.9.0):** off
  until set up. One person's computers share a *pool folder* (meant for Syncthing;
  `voice-garden-pool.json` holds a random `pool_id`). Each computer appends its changes
  to its own `log/<device>.jsonl` (put = whole item, del, set = one synced setting) and
  copies files into content-addressed `blobs/ab/<sha1><ext>`; nobody writes another
  computer's files, so Syncthing never conflicts and only new lines/files travel.
  - Items get a global `uid` (added lazily by `_ensure_uids`); local integer ids and file
    names stay per computer. `attempt.clip_id` / `take.passage_id` travel as
    `clip_uid` / `passage_uid`; `active_targets` / `default_passage` as uids.
  - Newest change per item wins (hybrid clock `(ts, device)`). Steady state exports before
    importing (a newer local edit wins); joining imports first (take the pool's versions).
  - Remote removals go to the local trash. A mass disappearance (≥5 of one kind and >50%)
    is *held* until the person picks "remove everywhere" or "bring them back".
  - Joining adopts the pool's uid for an identical but never-synced local recording/text
    (no doubles); synced items are never merged. Items that vanish and come back without a
    uid (restoring a pre-sync backup) are re-recognized by fingerprint (`fp` in state).
  - After an app update the engine re-reads every pool log from the start (`state.read_with`
    holds the version that last read them): an older version validates ops against its own
    KINDS / SYNCED_SETTINGS and moves its offsets past ones it doesn't know, so without this
    a computer that updates late would never receive e.g. drill attempts or the practice log.
  - Per-computer state lives in `<data>/sync/` (not exported). Claude/STT settings stay
    local. The server nudges a round 3 s after any data-changing API call; otherwise every
    20 s. `scripts/test_sync.py` simulates several computers sharing one folder.
- **Live tab (`src/live/`, v0.10.0):** real-time numbers while you talk. `LiveEngine`
  (engine.ts) taps the mic with an AudioWorklet, low-passes and resamples to 16 kHz, and
  every ~90 ms posts the newest 0.6 s (int16 PCM) to `POST /api/live/analyze`, which runs
  `az.live_frame()`: the SAME measures as a stored take on a sliding window (cleaned pitch
  via `clean_pitch`, Burg formants with the vowel gates, corrected H1*–A3* through the
  shared `_h1a3_frame`). `ref_db` (the loudest recent level) keeps the loudness gate
  working in quiet windows. Checked against full-clip analysis on the reference voices:
  pitch within a few %, F2 usually within ~100 Hz, weight within ~1.5 dB; ~10 ms a call.
  - **Meters:** pitch trace, F1/F2 vowel chart (labelled axes, reference women/men,
    targets, your takes), weight scale (trimmed mean over 4 s + light EMA, it was jumpy),
    volume.
  - **Intonation:** drills (`drills.ts`) are melodies in semitones around the person's
    center pitch; scored on shape (level offset removed, closeness 100·2^-(rmse/2.5)²);
    the hummed example is a filtered triangle wave. Attempts are saved (with audio) to
    the `drill` collection (`drills.json`, `drills/`), which syncs and exports like the rest.
  - **Float (v0.10.1):** pitch floating / naturalisation from Sumi's PIPM. A soft tone
    (`tone.ts`, filtered triangle, continuous or a reminder every few s) holds, ramps
    (exponential glide start → target over N minutes, pausable) or steps (½/1/2
    semitones, by button or automatically every N s). Read a passage (the passages list)
    or talk; the trace shows pitch over the tone band, "Landings" compares where each
    phrase comes to rest (last 150 ms, creaky tail ignored) with the tone (±1 st = on the
    base), and F2 / weight are compared with the first minute of the session. The trace's
    scale follows the tone and the steady part of your pitch (voiced runs ≥120 ms within
    7 st of the median, p10–p90), eased in log space so brief jumps don't yank it.
  - **Habits:** melody spread (creak dips excluded), phrase endings (relative, see
    below), onset rise time (experimental), /s/ brightness from an FFT of fricative-like
    blocks at the native rate (experimental, needs ≥32 kHz).
  - **Targets (v0.11.0, `Targets.tsx`):** weight + resonance drills with live targets.
    Lighten (hold a note, 10 s total under the weight target), Slide (weight of the first
    vs last third of a heavy→light slide), Steps (Sumi's resonance stepping: calibrate F2
    on a held vowel, then rungs +4…+20%, each held 1.2 s; warns if pitch moves > 2 st),
    Bright (% of talking with 3 s F2 above target). Targets live in the synced setting
    `practice_targets`, defaulting to the reference women. Results go to the practice log.
    `practice_targets` also holds the routines' Float tone (`tone_hz`, `tone_vol`), set with
    −/+ semitone buttons in the step; default is the Live → Float start pitch, else the usual pitch.
  - `useLiveMic()` (useLiveMic.ts) owns one engine per view (Live tab, routine runner).
    `LiveEngine({everyMs, quietDb})` is the monitor's cheap mode: analyze every 600 ms and
    skip windows quieter than `quietDb` dBFS.
- **Practice log (v0.11.0):** collection `log` (`practice_log.json`, no audio) with
  `kind` routine | practice | checkin | monitor, `date` (LOCAL YYYY-MM-DD), `dur_s`,
  `data`. `GET/POST /api/log`, `DELETE /api/log/{id}`, `PUT /api/log/monitor/{date}`
  upserts one row per computer per day. Syncs (KINDS has "log"); import-merge dedupes
  audio-less entries by sync uid or kind/date/name/created_at. Settings: `goals`,
  `practice_targets` sync; `reminder_time`, `monitor_nudges`, `monitor_nudge_minutes`
  stay per computer.
- **Today tab (`src/today/`, v0.11.0):** routines (`routines.ts`: the Daily rotates its
  intonation drill and Steps/Bright by day; short ones Reset, Warm-up, Bright check, Talk
  break, Melody, Cool-down) run by `RoutineRunner.tsx` (step kinds checkin / timer /
  pitch [tone + pitch light] / target / intonation; the Daily counts toward streaks only
  when at least half its steps were done). `stats.ts` derives everything from the log plus
  takes, drill attempts, mimic attempts and answers: month calendar, streaks, goals
  (days/week, minutes/day, a voice number from the last 3 takes with its starting value,
  or free text), weekly "Changes" sparklines, milestones, a rest hint after strained/sick
  check-ins. `DailyBanner` nudges on the other tabs after noon until the daily is done.
- **Everyday monitor (v0.11.0):** the desktop app opens a hidden window at `#/monitor-bg`
  (`monitor/MonitorBackground.tsx`, `backgroundThrottling: false`) that listens all day
  and keeps NUMBERS only: voiced seconds, a quarter-semitone pitch histogram, % above the
  floor, mean F2 / weight. Totals are kept in localStorage every 5 s and upserted to the
  log every 10 min and on stop (`window.__vgFlush`, called by main before closing it).
  Nudges (system notification via `voiceGardenDesktop.notify`) when ≥60% of the last N
  minutes of talking sat under the floor, at most every 10 min. Main process: tray /
  menu-bar icon (`trayTemplate.png` on macOS, `tray.png` elsewhere) with the toggle,
  today's summary, Open, Start at login (`--hidden` launches straight to the tray), Quit;
  closing the window keeps the app running while the monitor is on. The daily reminder is
  checked by main every minute (fires once, within 2 h after `reminder_time`, if no daily
  is logged today). Preload exposes `monitor.{get,setEnabled,setOpenAtLogin,report,onChange}`.
- **Phrase endings are relative (register v3):** each ending is compared with the middle
  of its own phrase (`ending_drop_st`, `ending_kind` rise/level/soft/drop/creak,
  `endings_ok_pct` = share without a big drop > 4.5 st). Creak is reported but NOT held
  against anyone: in the reference voices it ended ~1 in 4 of the women's phrases and none
  of the men's, and the men's endings are low mainly because their whole voice is low. The
  floor-based numbers stay as secondary; the coach separates "endings drop hard" from "the
  overall level is low".
- **UI conventions (v0.10.0):** icons are Lucide (`lucide-react`), no emoji in the UI.
  Titles are short, ideally one word. Explanations live behind a “?” (`components/Help.tsx`;
  `SectionTitle` for section headers, `help` prop on `StatCard`, shared texts in
  `components/helpText.ts`), not in blurbs under every box. Copy is warm and direct, like a
  supportive trans girl friend: short sentences, no hype, no em-dash asides.
- **Desktop:** `desktop/main.js` (Electron) spawns the server (a PyInstaller binary from
  `voice-garden-server.spec` when packaged; `uv run server.py` in dev) on port 47615 when
  free, and only grants the microphone permission. `build-mac-app.command` builds,
  ad-hoc signs, and makes a dmg.

### The annotation slot system (how per-recording content persists, DRY)
The page layout lives **once**. Personalization happens through named slots woven through
the UI, backed by **one file per recording** at
`dashboard-react/src/annotations/entries/<NNN>.tsx` (zero-padded id) that default-exports
a `RecordingAnnotations` ({ slots }). Auto-discovered via Vite `import.meta.glob` — no
registry. Switching recordings loads that file, so old takes keep their notes. Only the
bespoke bits are authored; nothing about the page is copy-pasted per recording.

Two slot kinds (`src/annotations/AnnotationsProvider.tsx`):
- **`<Note id>`** — override a woven-in note that has a sensible default (children). If the
  active recording supplies the slot, it replaces the default; else the default shows.
- **`<Region id>`** — freeform insertion point; renders nothing unless a recording fills it
  (the insights region passes an `empty` placeholder).

Available slots today: notes `note.pitch`, `note.loudness`, `note.resonance`,
`note.register`; regions `region.top`, `region.afterLatest`, `region.afterResonance`,
`region.afterRegister`, `region.insights`, `region.bottom`. Add more `<Note>`/`<Region>`
in the layout if a take needs to speak somewhere new.

Reusable viz/components live in `src/annotations/lib/` (`InsightCard`, `Drill`,
`PhraseEndingStrip`, …). **Grow this library**: if an insight needs a chart that could be
reused, add it to `lib/` and export it, then import from the entry — don't bury reusable
viz inside one entry. `entries/001.tsx` is the reference example.

### Recording selector
`App.tsx` tracks an `active` recording (defaults to latest). A pill switcher (shown with
2+ recordings) and clicking a card in "All recordings" set it. The active recording drives
the top sections + which annotation file loads.

---

## File map

- `analyze.py` — the analyzer. Standard metrics + register/phrasing detail. It never calls a
  Praat library directly: everything goes through `praat_engine.Snd`.
- `praat_engine.py` (v0.12.0) — the acoustic engine with two backends: **praatfan-gpl** (Rust
  re-implementation of Praat; default; the same code is meant to run on Android later) and
  **parselmouth** (`VG_ENGINE=parselmouth`; also the fallback if praatfan-gpl won't import).
  Spectrum bins, LTAS and Praat's "To TextGrid (silences)" are written in numpy there for
  praatfan (the silence detector reproduces Praat's boundaries exactly). `/api/health`
  reports the engine in use.
- `scripts/engine_parity.py` — runs full analysis, register/phrases, frame tracks and Live
  frames with both engines on the 21 reference voices (+ any files given) and checks the
  gate (pitch 1 Hz, formants 3%, weight 0.5 dB, phrases/endings same). At v0.12.0 every
  stored number matched exactly except the legacy LTAS tilt (±0.01 dB/kHz). Re-run it
  whenever either engine is upgraded.
- `engine/` (Rust crate `vg-engine`) — a line-by-line port of analyze.py's analysis
  (clean pitch, vowel formants, corrected H1*–A3* weight, HNR/jitter/shimmer/loudness,
  phrases, register/endings, Live frames) on praatfan-core-rs (pinned git rev = the
  praatfan-gpl 0.2.0 wheel). One implementation for the phone: WebAssembly in the
  browser/WebView now, native Android (monitor service) later. **Keep it in step with
  analyze.py**: any change to the analysis must be made in both, then
  `scripts/engine_parity.py --rust` (native; `cargo build --release --features file-io`
  in engine/) and `--wasm` (the committed browser build, run in Node) must show
  "fields that differ anywhere: 0". At the first port every stored field matched on all
  24 clips, Live frames included.
  - Browser build: `engine/build-wasm.sh` → `dashboard-react/src/engine/pkg/` (committed,
    ~720 KB, so the app builds without Rust). Needs the wasm32 target and
    wasm-bindgen-cli 0.2.130 (pinned in Cargo.toml; the versions must match).
  - `dashboard-react/src/engine/index.ts` runs it in a Web Worker: `analyzeTake`,
    `liveFrame`, `registerFromFrames`, `resample` (Praat's). Used by the phone's local back
    end (below). Measured: a 10 s take ~3 s and a Live frame ~19 ms in Chromium on a
    2-core VM.
- **Android app (v0.13.0, Android plan phase 3)** — the same React app with its own
  back end in the page, wrapped by Capacitor 9. No Python on the phone.
  - `dashboard-react/src/local/`: `install.ts` patches `window.fetch` so every same-origin
    `api/…`, `recordings.json`, `audio/…`, `analysis/…` request is answered by
    `server.ts` (a port of server.py's routes; same JSON in and out, so no component
    knows the difference). Unhandled paths fall through to the real fetch. Local mode is
    on in the Capacitor app, with `VITE_LOCAL=1` (`.env.mobile`, `vite --mode mobile`),
    or `?local=1` in a browser (remembered in localStorage `vg-local`) for testing.
  - `vfs.ts` is an IndexedDB copy of the desktop data folder's layout (same file names),
    so `store.ts` (port of datastore.py: trash, backups, zip export/import with the same
    merge/replace rules and id remaps) writes **the same zip format** as the desktop.
    `decode.ts` replaces ffmpeg with WebAudio (44.1 kHz mono, 16-bit quantised like the
    desktop's WAV path; numbers match the desktop to the printed digit). Audio is shown
    through blob: URLs from `src/media.ts` (`mediaUrl(path)`), which falls back to the
    plain path on the desktop.
  - `coach.ts`: the Claude coach calls api.anthropic.com directly with the user's key
    (`anthropic-dangerous-direct-browser-access`). Prompts are copied from
    claude_coach.py and must be kept in step with it. The key lives at
    `.secrets/claude-key` in IndexedDB, which is outside the export/backup folders.
  - `native.ts` (only loaded inside the app): exports/backups go to Android's share sheet
    (`window.voiceGardenShare`, used by `api.saveDownload`); the daily reminder is local
    notifications for the next 7 days at `reminder_time`, rescheduled at start-up, on a
    time change and after a routine is logged (today's is skipped once the daily is done).
  - **Sync (v0.14.0, phase 4):** `src/local/sync.ts` is a line-by-line port of sync.py
    (same pool format, same rules; keep the two in step). It reaches the pool through a
    `PoolFs`; on Android that's `androidPoolHost` in native.ts → `PoolFolderPlugin.java`
    (Storage Access Framework: the person picks the folder Syncthing-Fork shares once,
    the permission is kept; only phone storage / SD card, whose document ids are
    `<volume>:<path>`). Runs only inside the app (`isNative()`); the routes wait for the
    engine to start. Rounds every 20 s while the app is open and 3 s after a change.
    A Capacitor plugin proxy answers to `then`, so never resolve a promise to the bare
    proxy (native.ts keeps it in a `{ p }` box).
  - Sync test: `scripts/test_sync.py --phone windows` (any of mac, windows, laptop,
    friend; comma-separate for several) swaps that computer for the phone engine, run in
    Node by `dashboard-react/scripts/sync-peer.ts` (fake-indexeddb) through
    `scripts/phone_peer.py`. Needs Node ≥ 22 (`VG_NODE` picks the binary). All roles pass.
  - Not on the phone yet: offline STT (`/api/stt/status` says off), the everyday monitor.
  - `dashboard-react/android/` is the generated Capacitor project (committed). Changes
    made by hand: RECORD_AUDIO / MODIFY_AUDIO_SETTINGS / POST_NOTIFICATIONS in the
    manifest, version name/code read from `desktop/package.json` in app/build.gradle,
    launcher icons + splash from `public/favicon.svg`, `ic_stat_voice_garden` drawable,
    `PoolFolderPlugin` registered in MainActivity, and the foojay toolchain resolver in
    settings.gradle (the plugins want a Java 21 toolchain; Android Studio ships 25).
  - On a Mac with Android Studio: double-click `build-android.command` → `dist-android/`.
  - Build: `npm run android` (= `build:mobile` into `dist-mobile/` + `cap sync android`;
    the Capacitor CLI needs Node 24+), then Gradle. `.github/workflows/build-android.yml`
    does it all and uploads a debug-signed APK (manual run or a `v*` tag).
  - Phones under 560 px get the tab bar as a fixed bottom bar.
- `recordings.json` — source of truth.
- `dashboard-react/`
  - `public/` — served data: `recordings.json`, `analysis/<id>.json`, `audio/`; **plus
    `reference.json` + `reference-audio/*.mp3`** (the comparison-modal corpus); plus the
    favicons (`favicon.svg`, `favicon-16/32.png`, `favicon.ico`, `apple-touch-icon.png`).
  - `index.html` — title + favicon `<link>`s + `theme-color`.
  - `src/types.ts` — data model (`Recording`, `Register`, `RecordingDetail`, `Phrase`,
    `ReferenceVoice`).
  - `src/zones.ts` — colors, reference zones, `fmt`, `zoneOf`.
  - `src/metrics.ts` — **the metric registry** (`METRICS`/`MetricDef`) powering the
    click-to-expand reference modal: per-metric scale + take/reference value-accessors.
  - `src/components/` — cards, charts, `RegisterSection` + `ContourChart` (permanent viz),
    `icons.tsx` (the custom hand-drawn section/hero icon set — see Iconography above), the
    inline-emoji system: `emojiMap.tsx` (emoji→icon registry) + `RichText.tsx` (the scanner);
    `WaveformPlayer.tsx` (themed wavesurfer player — see Recording player above); and
    **`MetricModal.tsx`** (the reference-comparison modal — see its section above).
  - `src/components/AnalyzeTab.tsx`, `src/mimic/` (`MimicTab`, `GameStage`, `ClipEditor`,
    `Results`, `score.ts`, `useWave.ts`), `src/mic.ts` (shared mic helpers) — the Analyze
    and Mimic tabs (see Standalone mode).
  - `src/annotations/` — `AnnotationsProvider` (context + `Note`/`Region`), `lib/`
    (reusable), `entries/` (per-recording, authored by you).
- `/tmp/vctk-ref/audio/` — **NOT in the repo.** The downloaded VCTK American clips used to
  generate `public/reference.json` + `reference-audio/` previews. See the "Reference voices"
  section above for how to regenerate.
- `.claude/skills/analyze-voice/` — the workflow skill.

---

## Technical notes for future models

- **Python: use `uv`, never `pip`.** `uv run analyze.py …`, `uv add …`. Lint with
  `uvx ruff check .` and keep it clean (fix auto-fixable; don't over-refactor).
- **Run the dashboard:** `cd dashboard-react && npm run dev` → http://localhost:5173/.
  It fetches `public/*` at runtime (cache-busted), so new analyses show on refresh — no
  rebuild. `npm run build` = `tsc -b && vite build`.
- **Screenshotting the live UI** (for `visual-iteration`): **Playwright** is a devDependency.
  Use the system Chrome (no browser download): `chromium.launch({ channel: "chrome" })`. Run the
  script **from `dashboard-react/`** so ESM resolves `playwright`. Needed for canvas/JS-rendered
  bits like the waveform (static SVG renderers can't capture those); also useful if the browser
  MCP drops mid-session. To capture hover states, `page.mouse.move(...)` then screenshot.
- **Ignore false IDE TypeScript errors** like *"Cannot find name 'React' / UMD global"* or
  *"Property 'glob'/'env' does not exist on ImportMeta"*. The project uses the automatic
  JSX runtime (`tsconfig` `jsx: react-jsx`) and `vite/client` types, so components
  correctly don't import React. **Trust `npm run build`, not inline diagnostics.** The
  IDE's TS server often lags behind file moves; a restart clears it.
- **Data flow:** `analyze.py` writes everything additively and idempotently per id. The
  React app never imports data statically — it fetches at runtime. Don't hardcode data.
- **Register methodology** (in `analyze.py`): F0 contour via `Sound.to_pitch`; semitones =
  `12*log2(hz/100)` (perceptual; SD is reference-independent); phrase segmentation via
  Praat `To TextGrid (silences)` on an Intensity object; per-frame position binned into
  phrase thirds; "landed in register" = mean offset pitch ≥ floor.
- **`base: './'`** is set in `vite.config.ts`. Note: opening the built `dist/index.html`
  from `file://` won't work (browsers block `fetch` of the JSON) — use `npm run dev`/preview.
- When in doubt about a metric or model, prefer the dedicated skill and verify with a build.
