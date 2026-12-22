# Voice Garden

![HLdkXJnXwAAVpuS.jpg](HLdkXJnXwAAVpuS.jpg)

This is the only part of this repo that is primarily written by a human!! I am warning you this because I think AI disclosure is important.

This is a cozy voice feminization tool that will analyze your voice and show you metrics. I am not a professional, these metrics are my best understanding of what is useful and accurate but could be entirely wrong. Please use this as only one tool in your voice fem toolkit.

Voice Garden relies heavily on the use of Claude Code, please use Claude Code or a similar coding agent. This tool produces analysis of each voice sample using AI based on your metrics. Instead of embedding this into the UI, it is implemented using skills, so the primary way of interacting with this codebase is via a coding agent, which will run the proper skills and update the UI with the results.

For best results, I recommend that you read the same passage with a similar microphone for all of your tests, so they can be reliably compared. I personally use the Rainbow Passage.

## Usage

Open your coding agent of choice and ask it to read CLAUDE.md. It will give you a summary of how to use this application and work with you to analyze your voice.

If you don't know what a coding agent is or how to do this, DM me. I will see about packaging it for you in an easier format, but it will be less useful as I will have to remove the AI features.

## Standalone desktop app (no coding agent needed)

*(Added in this fork; written with AI assistance.)*

The app can also run fully offline as a desktop app:

- **Record or upload takes in the app** (🌱 New take). mp3, m4a/Voice Memos, wav, flac, ogg, opus, webm, aac, aiff and more are decoded by a bundled ffmpeg.
- **Built-in coach.** A rules engine (`dashboard-react/src/coach/`) reads each take and your history, then picks the most important thing to work on. It explains why, suggests drills from community resources (linked in the app), tracks what improved, and builds a short practice plan. Hand-written `entries/<NNN>.tsx` annotations still show up below the coach.
- **Target voices** (🎯). Upload clips of voices you'd like to move toward. They're measured the same way as your takes, and each take shows which direction to move (brighter, lighter, higher or lower) and whether you got closer.
- **Trends**: progress table (first / best / latest / target), practice stats and charts with target lines.
- **Reading passages**: save your own passages, switch between them per take and star a default; each take remembers which passage it used.
- **Register floor & phrase arc**: the Register section has a floor slider (default 165 Hz; it used to be fixed at 130, which a trained voice stays above almost all the time). Moving it re-scores every take instantly. A phrase-arc chart shows your typical pitch at the start, middle and end of phrases and where they land, next to the reference women and men and your previous take. Brief creaky trail-offs (vocal fry) are counted separately instead of as falling out of register. "Phrase-ending pitch" is also a Trends chart.
- **Compare with Claude (optional, off by default)**: a switch in "Coaching for this take" brings back the original project's AI analysis. Claude reads the take's numbers (never the audio) and writes its own headline, lead finding, wins, drill, progress notes and per-card notes in a "Claude's take" panel under the built-in coach, with a line saying whether the two agree. It reaches Claude through an Anthropic API key you paste in (stored only on that computer, never exported), or, if there's no key, through Claude Code installed and signed in on that computer. New takes can be analyzed automatically.
- **🔬 Analyze tab**: measure any clip (a friend's voice, an experiment, something that isn't practice) with the same analysis, but no trends, coaching or directional advice. It has its own history (delete what you don't want), a side-by-side comparison with any other clip or take, and "use as target voice".
- **🎭 Mimic tab**: a game. Upload clips of voices you like, trim each to the line to practise (≤ 30 s) and type its transcript while listening (Ctrl+Space plays/pauses). Then listen, get a 3·2·1 count-in, and record for exactly the clip's length while a playhead runs along the sample's waveform with a countdown to the end. Each attempt is scored 0–100 with stars on eight equally weighted parts: pitch level, liveliness, intonation shape (time-aligned melody), F2, F3, weight, clarity and phrase endings. Play the sample, your attempt or both together, compare the two pitch contours, and keep a per-clip attempt history with your best. Speech-to-text isn't built in, so transcripts are typed.
- **💬 Conversation tab**: practise holding your voice while you think, by answering spoken questions out loud with no script.
  - **What to talk about:** seven question decks (warm-up small talk, opinions, stories, getting to know yourself, getting to know each other, interview practice, describe and explain), your own questions, or seven phone and in-person role-plays such as booking a haircut, ordering takeout or a recruiter's call.
  - **How a session runs:** the questions are read aloud in a system voice. You can set a think timer and an answer time limit. Your turn ends when you stop talking, and there's optional "mm-hm / oh really?" interruptions practice.
  - **Practice mode** shows a live pitch light against your register floor. **Test mode** gives no feedback until the end.
  - **Results** compare the conversation with your last three reading takes on pitch, phrase landings, phrase starts after pauses, time above the floor, resonance, weight and melody, plus pitch drift within an answer. A history list with gap trends shows whether the "conversation gap" is closing.
  - **Optional speech recognition** runs on your computer (NVIDIA Parakeet TDT 0.6B v2 via sherpa-onnx, a one-time 480 MB download from inside the app) and writes down each answer. With it and a Claude connection, **Claude can be your conversation partner**: it hears a transcript of each answer (never the audio) and replies, including staying in role in the role-plays.
- **Your data**: every clip is kept and playable. Transcoded uploads also keep the untouched original, and removed takes go to a restorable "Recently removed" list. One-click **export** to a .zip and **import** (add-to or replace) to move between installs. **Backups** are made automatically before each app update and each import, and you can make them yourself and restore them.

**Updating is safe:** data lives in `~/Library/Application Support/Voice Garden/data` (backups beside it), never inside the app, so installing a new build leaves it untouched. On the first start of a new version the app backs everything up first.

**macOS:** double-click `build-mac-app.command` to build `Voice Garden.app` (and a `.dmg`). Or double-click `start-voice-garden.command` to run it in your browser without building. Both keep data in `~/Library/Application Support/Voice Garden/data`.

**Windows:** download the installer from a GitHub Actions run (Actions → "Build desktop apps" → Run workflow → the `voice-garden-windows` artifact), or on a Windows PC double-click `build-windows.bat`. Data lives in `%APPDATA%\Voice Garden\data` and survives updates and uninstalls. The installer isn't code-signed, so SmartScreen may warn: *More info → Run anyway*.

**All platforms via GitHub:** `.github/workflows/build-desktop.yml` builds Windows (.exe installer), macOS Apple Silicon (.dmg) and Linux (.AppImage), smoke-testing the analysis engine on each. Pushing a `v*` tag also drafts a Release.

**Developers:** `uv run server.py` (API + built dashboard on :8765), `cd dashboard-react && npm run dev` (hot reload, proxies `/api`), `cd desktop && npm start` (Electron in dev mode). See the GPL note below: the packaged app bundles praatfan-gpl, Praat/parselmouth and ffmpeg.

## License

All code and content I wrote — `analyze.py`, the React dashboard, the Claude Code skill, and the docs — is licensed under the **MIT License** (see `LICENSE`).

Additionally, in jurisdictions where statements of this kind are legal, I dedicate my own code and content to the **public domain** — you may use it under either the MIT License or as public domain. (I offer this because many countries lack a legal framework for public-domain dedication.) This does **not** apply to the third-party assets credited below.

**Note on the analyzer's GPL dependency:** `analyze.py` runs Praat's algorithms at runtime through **praatfan-gpl** (a Rust re-implementation of Praat, the default) or **Praat** itself via the **parselmouth** library; all of them are **GPLv3**. The source here contains none of their code and is distributed source-only — you install them separately (via `uv`) — so this code stays MIT / public domain. **However**, if you distribute a *bundled artifact* that ships them together with this code (a compiled binary, a packaged app, a Docker image with them baked in, etc.), that combined work is covered by the **GPLv3** and must be licensed accordingly.

## Credits & third-party assets

- **Reference voices** — the preview clips in `dashboard-react/public/reference-audio/` and the measured values in `reference.json` are derived from the **VCTK Corpus** (CSTR, University of Edinburgh — Veaux, Yamagishi & MacDonald), licensed **CC BY 4.0**. The clips were trimmed and transcoded. These files remain under **CC BY 4.0**. <https://datashare.ed.ac.uk/handle/10283/3443> · <https://creativecommons.org/licenses/by/4.0/>
- **praatfan-gpl** (Cohen Priva), **Praat** (Boersma & Weenink) and **parselmouth** (Jadoul, Thompson & de Boer), all **GPLv3**, power `analyze.py`.
- **Speech recognition** (optional, downloaded by the app on first use): **NVIDIA Parakeet TDT 0.6B v2**, licensed **CC BY 4.0** (<https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2>), in the int8 ONNX export published by the **sherpa-onnx** project (k2-fsa, **Apache-2.0**), which also provides the engine.
- Other dependencies (React, Vite, wavesurfer.js, NumPy, …) retain their own respective licenses.
