import { ChevronDown, Feather, Megaphone, Music, Sparkles, Waves, Wind, Activity } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { LucideIcon } from "lucide-react";

function Item({ icon: Icon, title, children, guide, tip }: { icon: LucideIcon; title: string; children: ReactNode; guide: ReactNode; tip: ReactNode }) {
  return (
    <div className="gloss-item">
      <h4>
        <Icon size={17} aria-hidden className="inline-icon" /> {title}
      </h4>
      <p>{children}</p>
      <div className="guide">{guide}</div>
      <div className="tip">{tip}</div>
    </div>
  );
}

export function CheatSheet() {
  const [open, setOpen] = useState(false);
  return (
    <details className="cheat" open={open}>
      <summary
        onClick={(e) => {
          e.preventDefault();
          setOpen((o) => !o);
        }}
      >
        <ChevronDown size={16} aria-hidden className={`inline-icon cheat-chev${open ? " open" : ""}`} />{" "}
        {open ? "close" : "open the glossary"}
      </summary>
      <div className="gloss">
        <Item
          icon={Music}
          title="Pitch"
          guide={
            <>
              masc &lt;145 · neutral 145–165 · <b>feminine 165 Hz+</b>
            </>
          }
          tip="To raise it, think light and forward and let it float up a little. Don't push from the throat."
        >
          How high your voice is on average. The cue people notice first.
        </Item>

        <Item
          icon={Activity}
          title="Range & melody"
          guide={
            <>
              melody: flat &lt;20 · <b>natural 20–40</b> · expressive 40+ Hz
            </>
          }
          tip="Read with feeling: let questions rise and lift the words that matter."
        >
          How far your pitch travels and how much it moves around. Flat is monotone, lively is expressive.
        </Item>

        <Item
          icon={Waves}
          title="Resonance"
          guide={
            <>
              F2: deeper &lt;1330 · mid 1330–1500 · <b>bright 1500 Hz+</b> (reference women ~1434, men ~1281)
            </>
          }
          tip="To brighten: a slight smile, tongue forward, voice toward the front of your mouth, less space in the throat."
        >
          How big your voice sounds, from the shape of your throat and mouth. Separate from pitch. Measured on the
          steady middle of your vowels.
        </Item>

        <Item
          icon={Megaphone}
          title="Loudness"
          guide={
            <>
              soft 45–55 · comfy 55–65 · <b>strong 65 dB+</b>
            </>
          }
          tip="Get volume from breath, not from squeezing. It also depends on how far you are from the mic."
        >
          How present your voice is. Very soft can read timid. A confident volume carries.
        </Item>

        <Item
          icon={Wind}
          title="Clarity"
          guide={
            <>
              breathy &lt;10 · clear-ish 10–18 · <b>clear 18 dB+</b>
            </>
          }
          tip="A little air can sound softer, but too much loses clarity and tires you out."
        >
          Harmonics-to-noise ratio: how clean the tone is vs breathy or rough. Higher is clearer.
        </Item>

        <Item
          icon={Sparkles}
          title="Steadiness"
          guide={
            <>
              jitter: <b>steady &lt;1%</b> · okay 1–2% · rough 2%+ · shimmer: steady &lt;3.8%
            </>
          }
          tip="Warm up and don't strain. If these jump, your voice is working too hard."
        >
          Tiny cycle-to-cycle wobbles in pitch (jitter) and loudness (shimmer). Lower is steadier.
        </Item>

        <Item
          icon={Feather}
          title="Weight"
          guide={
            <>
              <b>light &lt;9</b> · overlap 9–12.5 · heavy 12.5 dB+ (lower = lighter)
            </>
          }
          tip="Let the folds meet gently: easy, flowing tone, never pressed. Lighter is the direction, there's no magic number."
        >
          How thick and pressed vs light your voice sounds. Measured as corrected H1*–A3*: the strength of your first
          harmonic vs the one near F3, with the mouth's effect taken out, so it reflects your vocal folds and not your
          resonance. It doesn't depend on volume, so takes compare fairly.
        </Item>

        <p className="gloss-note">
          Clarity, jitter and shimmer norms come from held vowels, so on a full passage they'll look “worse”. That's
          normal. Watch your own trend. Every number here is a hint, not a verdict. How your voice feels and how people
          hear it is the real goal.
        </p>
      </div>
    </details>
  );
}
