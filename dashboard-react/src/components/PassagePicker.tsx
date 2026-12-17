import { Pencil, Star } from "lucide-react";
import { useEffect, useState } from "react";
import * as api from "../api";
import type { Passage } from "../types";

// Reading-passage picker for new takes: choose a saved passage, add / edit /
// delete your own, and mark one as the default that's pre-selected next time.
// Reading the same text every time keeps takes comparable.

const FALLBACK: Passage = {
  id: 1,
  name: "The North Wind and the Sun",
  builtin: true,
  text:
    "The North Wind and the Sun were disputing which was the stronger, when a traveler came along wrapped in a warm cloak. They agreed that the one who first succeeded in making the traveler take his cloak off should be considered stronger than the other. Then the North Wind blew as hard as he could, but the more he blew the more closely did the traveler fold his cloak around him; and at last the North Wind gave up the attempt. Then the Sun shined out warmly, and immediately the traveler took off his cloak. And so the North Wind was obliged to confess that the Sun was the stronger of the two.",
};

type Editing = { id: number | null; name: string; text: string; makeDefault: boolean } | null;

export function PassagePicker({
  onChange,
  disabled,
}: {
  onChange: (p: Passage | null) => void;
  disabled?: boolean;
}) {
  const [list, setList] = useState<Passage[]>([FALLBACK]);
  const [defaultId, setDefaultId] = useState<number | null>(FALLBACK.id);
  const [selId, setSelId] = useState<number | null>(null);
  const [show, setShow] = useState(true);
  const [editing, setEditing] = useState<Editing>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);

  const apply = (r: api.PassageList, select?: number | null) => {
    setList(r.passages);
    setDefaultId(r.default_id);
    const want = select ?? selId ?? r.default_id;
    const found = r.passages.find((p) => p.id === want) ?? r.passages[0] ?? null;
    setSelId(found?.id ?? null);
  };

  useEffect(() => {
    api
      .getPassages()
      .then((r) => {
        setCanEdit(true);
        apply(r, r.default_id);
      })
      .catch(() => setSelId(FALLBACK.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = list.find((p) => p.id === selId) ?? null;
  useEffect(() => onChange(selected), [selected?.id, selected?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (p: Promise<api.PassageList>, select?: number | null) =>
    p.then((r) => {
      setErr(null);
      apply(r, select);
    }).catch((e) => setErr(String(e.message ?? e)));

  async function save() {
    if (!editing) return;
    if (!editing.text.trim()) {
      setErr("Paste or type the passage text first.");
      return;
    }
    const body = { name: editing.name.trim(), text: editing.text, make_default: editing.makeDefault };
    if (editing.id === null) {
      const before = new Set(list.map((p) => p.id));
      await api
        .addPassage(body)
        .then((r) => {
          const added = r.passages.find((p) => !before.has(p.id));
          apply(r, added?.id ?? null);
          setEditing(null);
          setErr(null);
        })
        .catch((e) => setErr(String(e.message ?? e)));
    } else {
      await run(api.editPassage(editing.id, body), editing.id);
      setEditing(null);
    }
  }

  if (editing) {
    return (
      <div className="pp-edit">
        <label>
          <span>Passage name</span>
          <input
            value={editing.name}
            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            placeholder="e.g. Rainbow Passage, my favourite poem"
          />
        </label>
        <label>
          <span>Text to read</span>
          <textarea
            rows={6}
            value={editing.text}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            placeholder="Paste the passage you read for every take…"
          />
        </label>
        <label className="pp-check">
          <input
            type="checkbox"
            checked={editing.makeDefault}
            onChange={(e) => setEditing({ ...editing, makeDefault: e.target.checked })}
          />
          use this one by default for new takes
        </label>
        {err && <p className="ntm-err">{err}</p>}
        <div className="pp-actions">
          <button className="ntm-cancel" onClick={() => { setEditing(null); setErr(null); }}>
            Cancel
          </button>
          <button className="ntm-go" onClick={save}>
            Save passage
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pp">
      <div className="pp-row">
        <label className="pp-select">
          <span>Reading passage</span>
          <select
            value={selId ?? ""}
            onChange={(e) => {
              setSelId(e.target.value ? Number(e.target.value) : null);
              setConfirmDel(false);
            }}
            disabled={disabled}
          >
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === defaultId ? "(default) " : ""}
                {p.name}
              </option>
            ))}
            <option value="">(no passage — free speech)</option>
          </select>
        </label>
        <button className="coach-link" onClick={() => setShow((s) => !s)}>
          {show ? "hide text" : "show text"}
        </button>
      </div>
      {canEdit && (
        // hidden (not removed) while recording, so the passage text below doesn't jump
        <div className="pp-tools" style={disabled ? { visibility: "hidden" } : undefined} aria-hidden={disabled || undefined}>
          {selected && selected.id !== defaultId && (
            <button onClick={() => run(api.editPassage(selected.id, { make_default: true }), selected.id)}>
              <Star size={13} aria-hidden className="inline-icon" /> set as default
            </button>
          )}
          {selected && selected.id === defaultId && <span className="pp-default">
              <Star size={13} aria-hidden className="inline-icon star-on" /> your default
            </span>}
          <button onClick={() => setEditing({ id: null, name: "", text: "", makeDefault: false })}>
            ＋ new passage
          </button>
          {selected && (
            <button
              onClick={() =>
                setEditing({ id: selected.id, name: selected.name, text: selected.text, makeDefault: selected.id === defaultId })
              }
            >
              <Pencil size={13} aria-hidden className="inline-icon" /> edit
            </button>
          )}
          {selected && list.length > 1 &&
            (confirmDel ? (
              <>
                <button onClick={() => { setConfirmDel(false); run(api.deletePassage(selected.id), null); }}>
                  yes, delete “{selected.name}”
                </button>
                <button onClick={() => setConfirmDel(false)}>keep</button>
              </>
            ) : (
              <button onClick={() => setConfirmDel(true)}>delete</button>
            ))}
        </div>
      )}
      {err && <p className="ntm-err">{err}</p>}
      {show && selected && <p className="ntm-passage">{selected.text}</p>}
    </div>
  );
}
