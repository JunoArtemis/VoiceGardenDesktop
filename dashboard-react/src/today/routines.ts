import {
  Coffee,
  Headphones,
  Moon,
  PhoneCall,
  Sparkles,
  Sun,
  SunMedium,
  type LucideIcon,
} from "lucide-react";
import { DRILLS } from "../live/drills";
import type { TargetDrillId } from "../live/Targets";

// Routines are short, fixed sequences of steps. The daily one rotates its drills by
// day so it doesn't get stale; the short ones can be done any number of times a day.

export type Step =
  | { kind: "checkin"; title: string; when: "before" | "after" }
  | { kind: "timer"; title: string; how: string; secs: number }
  | { kind: "pitch"; title: string; how: string; secs: number; tone: boolean; text: "passage" | "prompt" }
  | { kind: "target"; drill: TargetDrillId }
  | { kind: "intonation"; drill: string };

export interface Routine {
  id: string;
  name: string;
  Icon: LucideIcon;
  blurb: string;
  daily?: boolean;
  steps: Step[];
}

const BREATHE: Step = {
  kind: "timer",
  title: "Breathe",
  how: "Slow breaths low in the belly. Shoulders and jaw loose. In for 4, out for 6.",
  secs: 45,
};
const TRILLS: Step = {
  kind: "timer",
  title: "Lip trills",
  how: "Bubble your lips (“brrr”) and glide up and down. If your lips won't buzz, press your cheeks lightly with your fingers, or do a tongue trill or a hum instead.",
  secs: 60,
};
const HUMS: Step = {
  kind: "timer",
  title: "Hums",
  how: "Hum on “mmm” around your speaking pitch, small easy slides. You want buzz on the lips and nose, not in the throat.",
  secs: 60,
};
const SIRENS: Step = {
  kind: "timer",
  title: "Sirens",
  how: "On “ng” (like the end of “sing”), slide from low to high and back, gently. Small and light, no pushing at the top.",
  secs: 60,
};
const SIGHS: Step = {
  kind: "timer",
  title: "Sighs",
  how: "Yawn-sigh from a comfy high note down to low, a few times. Let everything relax.",
  secs: 45,
};
const QUIET_HUMS: Step = {
  kind: "timer",
  title: "Soft hums",
  how: "Very quiet hums on a few comfy notes. Easy and light. Drink some water.",
  secs: 45,
};

/** Day number (local) for rotating drills. */
export function dayIndex(d = new Date()): number {
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86400000);
}

export function dailyRoutine(day = dayIndex()): Routine {
  const drill = DRILLS[day % DRILLS.length];
  const res: TargetDrillId = day % 2 ? "bright" : "steps";
  return {
    id: "daily",
    name: "Daily",
    Icon: Sun,
    blurb: "Check in, warm up, practice, talk.",
    daily: true,
    steps: [
      { kind: "checkin", title: "Check in", when: "before" },
      BREATHE,
      TRILLS,
      SIRENS,
      {
        kind: "pitch",
        title: "Float",
        how: "Read along with the tone. Set it where you want to sit today (it's remembered), and let it keep you up so you don't have to think about it.",
        secs: 120,
        tone: true,
        text: "passage",
      },
      { kind: "target", drill: "lighten" },
      { kind: "target", drill: res },
      { kind: "intonation", drill: drill.id },
      {
        kind: "pitch",
        title: "Talk",
        how: "Talk about the prompt for a minute, no tone. Watch the light.",
        secs: 60,
        tone: false,
        text: "prompt",
      },
      { kind: "checkin", title: "How was that?", when: "after" },
    ],
  };
}

export const SHORT_ROUTINES: Routine[] = [
  {
    id: "reset",
    name: "Reset",
    Icon: PhoneCall,
    blurb: "Before a call or going out. 3 minutes.",
    steps: [
      { ...BREATHE, secs: 30 },
      { ...HUMS, secs: 45 },
      {
        kind: "pitch",
        title: "Float",
        how: "Talk with the tone where you want to sit until it feels automatic.",
        secs: 60,
        tone: true,
        text: "prompt",
      },
      { kind: "target", drill: "lighten" },
    ],
  },
  {
    id: "warmup",
    name: "Warm-up",
    Icon: Coffee,
    blurb: "Breath, trills, hums, sirens. 4 minutes.",
    steps: [BREATHE, TRILLS, HUMS, SIRENS],
  },
  {
    id: "bright",
    name: "Bright check",
    Icon: SunMedium,
    blurb: "Resonance ladder, then bright talking. 2–3 minutes.",
    steps: [
      { kind: "target", drill: "steps" },
      { kind: "target", drill: "bright" },
    ],
  },
  {
    id: "talk",
    name: "Talk break",
    Icon: Headphones,
    blurb: "90 seconds of talking with the pitch light.",
    steps: [{ kind: "pitch", title: "Talk", how: "Talk about the prompt. Keep the light green.", secs: 90, tone: false, text: "prompt" }],
  },
  {
    id: "melody",
    name: "Melody",
    Icon: Sparkles,
    blurb: "Two intonation drills. 2 minutes.",
    steps: [
      { kind: "intonation", drill: "question" },
      { kind: "intonation", drill: "emphasis" },
    ],
  },
  {
    id: "cooldown",
    name: "Cool-down",
    Icon: Moon,
    blurb: "After a long day of voicing. 2 minutes.",
    steps: [SIGHS, QUIET_HUMS, { kind: "checkin", title: "How's your voice?", when: "after" }],
  },
];

export function routineById(id: string): Routine | undefined {
  return id === "daily" ? dailyRoutine() : SHORT_ROUTINES.find((r) => r.id === id);
}

export const routineMinutes = (r: Routine) =>
  Math.max(
    1,
    Math.round(
      r.steps.reduce(
        (a, s) => a + (s.kind === "timer" || s.kind === "pitch" ? s.secs : s.kind === "target" ? 45 : s.kind === "intonation" ? 40 : 20),
        0,
      ) / 60,
    ),
  );

export const PROMPTS = [
  "What did you eat today, and was it good?",
  "Describe your room like you're showing it to a friend on video.",
  "Tell me about a show or game you're into right now.",
  "What's something small that made you happy this week?",
  "Explain how to make your favorite drink.",
  "Where would you go on a trip if money didn't matter?",
  "Talk about a person you look up to.",
  "What's your morning like, start to finish?",
  "Describe the weather and what you'd wear today.",
  "Tell a story about a pet, yours or someone else's.",
  "What would your perfect lazy Sunday look like?",
  "Talk someone through your favorite song without singing it.",
  "Order food at a café, out loud, like you're really there.",
  "Leave a voicemail for a friend you haven't talked to in a while.",
  "What's a skill you'd love to learn and why?",
  "Talk about something you changed your mind about.",
];

export const CHECKIN_TAGS = ["rested", "tired", "strained", "dry", "sick", "euphoric", "dysphoric", "anxious", "calm"] as const;
export const FEEL = ["rough", "meh", "okay", "good", "great"] as const;
