// The drill & tip library the coach engine pulls from. Each drill is written in
// our own words (paraphrased) from community voice-training resources, with a
// link back so the user can read the full explanation. Add a drill here, then
// reference its id from a rule in engine.ts.

export type SourceKey = "sumian" | "uw" | "yoxon" | "tvp";

export interface Source {
  key: SourceKey;
  name: string;
  url: string;
  blurb: string;
}

export const SOURCES: Record<SourceKey, Source> = {
  sumian: {
    key: "sumian",
    name: "Voice Resource Project wiki (Sumian Voice)",
    url: "https://wiki.sumianvoice.com/",
    blurb: "Deep, free wiki on resonance, weight, clarity, base pitch and practice habits.",
  },
  uw: {
    key: "uw",
    name: "Trans Voice 101 (Undead Voice Lab, via UW)",
    url: "https://depts.washington.edu/tgnbhealthprogram/wp-content/uploads/2023/09/Trans-Voice-101-Guide_Undead-Voice-Lab_2023_Nicole-Gress.pdf",
    blurb: "Beginner-friendly PDF: the five pillars, warm-ups and vocal health.",
  },
  yoxon: {
    key: "yoxon",
    name: "Renee Yoxon — Big Dog / Little Dog",
    url: "https://www.reneeyoxon.com/blog/big-dog-little-dog-resonance-exercise",
    blurb: "A classic, playful resonance exercise explained step by step.",
  },
  tvp: {
    key: "tvp",
    name: "Trans Voice Party",
    url: "https://transvoice.party/",
    blurb: "Curated hub of guides, communities, teachers and analysis apps.",
  },
};

export interface DrillDef {
  id: string;
  title: string;
  /** one line on why this helps */
  why: string;
  /** short, doable steps */
  steps: string[];
  /** roughly how long to spend */
  minutes: number;
  source: SourceKey;
  /** deep link when there's a more specific page than the source root */
  url?: string;
}

const S = "https://wiki.sumianvoice.com/wiki/pages";

export const DRILLS: Record<string, DrillDef> = {
  // ---------------------------------------------------------- resonance ---
  "small-dog": {
    id: "small-dog",
    title: "Little dog pant → speak",
    why: "A small-dog pant shrinks the space in your throat and mouth, which brightens resonance.",
    steps: [
      "Pant lightly like a tiny excited dog, then a big slow dog — feel the space change.",
      "Go back to the little dog, then try a soft 'yip yip'.",
      "Keep that compact shape and say a short phrase: 'hi there, how are you?'",
      "Pitch can stay where it is — only the shape changes.",
    ],
    minutes: 3,
    source: "yoxon",
  },
  "resonance-stepping": {
    id: "resonance-stepping",
    title: "Resonance stepping",
    why: "Walking from dark to bright in small steps builds control without dragging pitch along.",
    steps: [
      "Pick one phrase and one comfortable pitch.",
      "Say it in a yawny, dark shape, then neutral, then a little brighter, then brighter again.",
      "Keep the pitch the same on every step — only the 'size' should change.",
      "Stop on the brightest step that still feels easy, and say a few sentences there.",
    ],
    minutes: 4,
    source: "sumian",
    url: `${S}/resonance/`,
  },
  "whisper-slides": {
    id: "whisper-slides",
    title: "Whisper slides",
    why: "Whispering removes pitch from the picture, so you can hear resonance on its own.",
    steps: [
      "Whisper a word ('who', 'hey') over and over, making it sound smaller and brighter each time.",
      "It should feel as easy as breathing — no squeezing.",
      "Then voice it gently as 'la' or 'wa' while keeping the bright shape.",
    ],
    minutes: 3,
    source: "sumian",
    url: `${S}/resonance/`,
  },
  "vowel-contrast": {
    id: "vowel-contrast",
    title: "'Eee' vs 'uhh' contrast",
    why: "Feeling the tongue high and the mouth compact on 'eee' maps out what bright feels like.",
    steps: [
      "Alternate a smiley 'eee' with a slack, open 'uhh'. Notice which feels smaller.",
      "Say a dark-leaning phrase ('oak is strong') and a bright-leaning one ('cats and dogs').",
      "Try to carry the 'eee' compactness into the dark phrase.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/resonance/`,
  },

  // ------------------------------------------------------------- weight ---
  awww: {
    id: "awww",
    title: "Puppy 'awww' into speech",
    why: "The soft, cooing 'awww' you'd say to a puppy naturally thins the voice without pushing.",
    steps: [
      "Imagine a very cute puppy and say a gentle 'awww'.",
      "Straight from that 'awww', say a short sentence in the same light quality.",
      "If it turns breathy, add a touch more clarity rather than more air.",
    ],
    minutes: 3,
    source: "sumian",
    url: `${S}/vocal-weight/`,
  },
  "yawn-down": {
    id: "yawn-down",
    title: "Light yawn-sighs",
    why: "A relaxed yawn-sigh from a higher note shows you what a lighter, thinner fold setting feels like.",
    steps: [
      "Do an easy yawn-sigh downward, starting a bit higher each round.",
      "Listen for a light, clear tone — not airy, not buzzy.",
      "Stop well before anything feels tight.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/vocal-weight/`,
  },
  sirens: {
    id: "sirens",
    title: "Gentle sirens",
    why: "Gliding up and down through your range warms the voice and loosens heavy habits.",
    steps: [
      "On an 'ng' or 'oo', slide slowly from low to high and back down.",
      "Keep it quiet and smooth, like a soft siren.",
      "Five or six slides is plenty.",
    ],
    minutes: 2,
    source: "uw",
  },

  // ---------------------------------------------------- pitch & register ---
  "hum-sweet-spot": {
    id: "hum-sweet-spot",
    title: "Find a comfy home note",
    why: "Many trainers suggest starting around 200 Hz (G3) — high enough to lighten the voice, low enough to stay easy.",
    steps: [
      "Hum a note near G3 (a tuner app helps) and then a little above and below it.",
      "Pick the spot that feels easiest, not the highest one you can reach.",
      "Count to ten on that note, then say a sentence that starts there.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/getting-started/pitch.html`,
  },
  "base-pitch-anchor": {
    id: "base-pitch-anchor",
    title: "Base-pitch anchor phrase",
    why: "Your base pitch is the note you keep coming home to. Training that floor stops the voice sinking between words.",
    steps: [
      "Say an anchor phrase such as 'the north wind and the sun had a quarrel'.",
      "Let the melody rise naturally, and notice where it comes back down to.",
      "Make that 'home' note your target — hesitate slightly before dipping below it.",
      "Never force it; if it's effortful, move the home note down a touch.",
    ],
    minutes: 4,
    source: "sumian",
    url: `${S}/PIPM/basepitch.html`,
  },
  "hold-last-note": {
    id: "hold-last-note",
    title: "Hold the last note",
    why: "Endings are where the voice most often sinks. Stretching the final word lets you catch it before it falls.",
    steps: [
      "Read a sentence slowly and hold its final word for a beat ('…in the sky-y-y').",
      "Keep that held note at or above your home pitch, then let it go.",
      "Repeat with the next sentence, gradually shortening the hold until it's natural.",
    ],
    minutes: 3,
    source: "sumian",
    url: `${S}/PIPM/basepitch.html`,
  },
  "phrase-lift": {
    id: "phrase-lift",
    title: "Lift, don't drop, at the end",
    why: "Ending phrases on a small upward or level inflection keeps you in register through the final syllable.",
    steps: [
      "Pick five sentences from your passage.",
      "Read each one ending slightly up, as if there's more to say.",
      "Then read them ending level. Record both and listen for the drop.",
    ],
    minutes: 3,
    source: "sumian",
    url: `${S}/speech-patterns/`,
  },
  "onset-start-high": {
    id: "onset-start-high",
    title: "Start on your home note",
    why: "If the first syllable starts low, the voice spends the start of each phrase climbing out of chest register.",
    steps: [
      "Hum your home note, then start the sentence directly on it ('mm-hello').",
      "Drop the hum after a few tries but keep the starting note.",
      "Do this for the first word of each sentence in your passage.",
    ],
    minutes: 3,
    source: "sumian",
    url: `${S}/PIPM/basepitch.html`,
  },

  // ------------------------------------------------------------- melody ---
  "overact-phrases": {
    id: "overact-phrases",
    title: "Overact it, then dial back",
    why: "Exaggerated, emotional phrases unlock bigger melody; you can tone it down once it's in your body.",
    steps: [
      "Say 'oh my gosh, no way!', 'that's amazing!', 'ugh, seriously?' like a theatre kid.",
      "Read one paragraph of your passage with the same energy.",
      "Read it again at half the drama — that's usually the sweet spot.",
    ],
    minutes: 3,
    source: "sumian",
    url: `${S}/speech-patterns/`,
  },
  "pitch-emphasis": {
    id: "pitch-emphasis",
    title: "Emphasize with pitch, not push",
    why: "Stressing words by going up in pitch (instead of louder and heavier) is lighter and more melodic.",
    steps: [
      "Say 'I didn't say SHE took it' — stress a different word each time.",
      "Mark the stressed word by lifting the note, keeping volume steady.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/speech-patterns/`,
  },

  // -------------------------------------------------- clarity / steadiness ---
  "hum-into-speech": {
    id: "hum-into-speech",
    title: "Hum into speech",
    why: "A light, clean hum brings the vocal folds together gently — carrying it into words cuts breathiness.",
    steps: [
      "Hum softly on 'mmm' until it feels smooth and buzzy in the lips.",
      "Open straight into a word: 'mmm-many', 'mmm-morning'.",
      "Then into a whole sentence, keeping that clean start.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/clarity/breathiness.html`,
  },
  "breathiness-stepping": {
    id: "breathiness-stepping",
    title: "Breathiness stepping",
    why: "Deliberately switching breathy and clear teaches you to feel (and choose) the difference.",
    steps: [
      "Say a phrase normally, then very breathy, then fully clear (no airy noise).",
      "Finish by saying it normally again, keeping the clarity.",
      "No pushing — clarity should come from closure, not effort.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/clarity/breathiness.html`,
  },
  "firm-onsets": {
    id: "firm-onsets",
    title: "Clean starts",
    why: "Starting vowels with a slightly crisper attack stops air leaking at the start of words.",
    steps: [
      "Say 'ah' starting soft and breathy, then a little crisper each time.",
      "Use the crisp version on vowel-start words: 'and', 'only', 'every'.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/clarity/onsets.html`,
  },
  "lip-trills": {
    id: "lip-trills",
    title: "Lip trills",
    why: "Trills need steady airflow, which smooths out roughness and creak.",
    steps: [
      "Blow through loose lips for a 'brrr' (press your cheeks lightly if they won't buzz).",
      "Glide the pitch gently up and down while trilling.",
      "Say a sentence right after, keeping the same steady breath.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/clarity/creak.html`,
  },
  "steady-airflow": {
    id: "steady-airflow",
    title: "Keep air moving to the end",
    why: "Creak often appears at phrase ends when airflow runs out — a little more air keeps the tone smooth.",
    steps: [
      "Take a relaxed breath before each sentence.",
      "Aim to finish the sentence with air still flowing, not squeezed.",
      "If you hear a crackle at the end, breathe sooner rather than pushing through.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/clarity/creak.html`,
  },

  // ------------------------------------------------------------ loudness ---
  "volume-airflow": {
    id: "volume-airflow",
    title: "Get louder by brightening",
    why: "Feminine projection tends to come from brightness and airflow rather than adding weight.",
    steps: [
      "Call 'hey!' across a room in a bright, small-dog shape — not a shout.",
      "Notice the sound carries without getting heavier.",
      "Read a sentence at that 'across the room' level.",
    ],
    minutes: 2,
    source: "sumian",
    url: `${S}/speech-patterns/`,
  },

  // ----------------------------------------------------------- warm-ups ---
  "straw-bubbles": {
    id: "straw-bubbles",
    title: "Cup-bubbles warm-up",
    why: "Humming through a straw into water relaxes the voice and is a gentle, safe warm-up.",
    steps: [
      "Put a straw in a glass of water and hum through it to make steady bubbles.",
      "Slide the hum up and down for a minute.",
    ],
    minutes: 1,
    source: "uw",
  },
};

/** Gentle health reminders, rotated through the report. */
export const HEALTH_TIPS: string[] = [
  "Short and often wins: a few 2–5 minute sessions spread through the day beat one long slog.",
  "If anything feels tight, scratchy or tired, stop for the day — strain undoes progress.",
  "Sip water while you practice and give your voice quiet time after a long session.",
  "Record the same passage on the same mic each time so your takes compare fairly.",
  "Listen back to your takes and to voices you love — your ears are the real judge.",
];
