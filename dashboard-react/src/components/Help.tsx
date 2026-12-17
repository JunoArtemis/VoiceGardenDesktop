import { CircleHelp } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** The small “?” in a box's corner: hover or tap for the explanation.
 *  Put it inside a positioned box (`.has-help`), it sits in the top-right corner. */
export function Help({ children, label = "What's this?" }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [side, setSide] = useState<"left" | "right">("right");
  const ref = useRef<HTMLSpanElement | null>(null);
  const id = useId();
  useEffect(() => {
    if (!open || !ref.current) return;
    // open toward whichever side has room
    const r = ref.current.getBoundingClientRect();
    setSide(r.right < Math.min(340, window.innerWidth * 0.8) ? "left" : "right");
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setPinned(false);
      }
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setPinned(false);
      }
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <span
      className="help"
      ref={ref}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => !pinned && setOpen(false)}
    >
      <button
        type="button"
        className="help-btn"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => {
          setPinned(!pinned || !open);
          setOpen(!pinned || !open);
        }}
      >
        <CircleHelp size={16} strokeWidth={2} aria-hidden />
      </button>
      {open && (
        <span className={`help-pop${side === "left" ? " help-pop-left" : ""}`} role="tooltip" id={id}>
          {children}
        </span>
      )}
    </span>
  );
}

/** A section heading: icon, a short title, an optional “?” and extra controls. */
export function SectionTitle({
  icon: Icon,
  title,
  help,
  children,
}: {
  icon: import("lucide-react").LucideIcon;
  title: ReactNode;
  help?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <h2 className="section-title">
      <Icon size={22} strokeWidth={2.2} aria-hidden className="section-icon" />
      {title}
      {help && (
        <span className="section-help">
          <Help>{help}</Help>
        </span>
      )}
      {children}
    </h2>
  );
}
