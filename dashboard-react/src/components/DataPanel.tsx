import { Archive, Download, Undo2, Upload } from "lucide-react";
import { Help } from "./Help";
import { useCallback, useEffect, useState } from "react";
import * as api from "../api";
import { isLocalMode } from "../local/install";
import { isNative } from "../local/native";
import { SyncPanel } from "./SyncPanel";

// Your data: export everything to a .zip, import an export (merge or
// replace), automatic + manual backups with one-click restore, and recently
// removed takes. Every import/restore backs up the current data first.

const fmtBytes = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
const describe = (name: string) =>
  name.startsWith("auto-before-update")
    ? "before an app update"
    : name.startsWith("auto-before-sync")
      ? "before turning on sync"
      : name.startsWith("auto-before-import")
      ? "before an import / restore"
      : name.startsWith("manual")
        ? "made by you"
        : "backup";

const TRASH_KIND: Record<string, string> = {
  take: "take",
  target: "target",
  lab: "analyzed clip",
  clip: "mimic clip (with its attempts)",
  attempt: "mimic attempt",
  answer: "conversation answer",
  drill: "intonation drill attempt",
  log: "practice log entry",
};

export function DataPanel({ onChanged, version }: { onChanged: () => void; version: number }) {
  const [health, setHealth] = useState<api.Health | null>(null);
  const [backups, setBackups] = useState<api.BackupInfo[]>([]);
  const [trash, setTrash] = useState<api.TrashItem[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [confirm, setConfirm] = useState<string | null>(null); // "import" | backup name
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(() => {
    api.getHealth().then(setHealth).catch(() => {});
    api.listBackups().then((r) => setBackups(r.backups)).catch(() => {});
    api.listTrash().then(setTrash).catch(() => {});
  }, []);
  useEffect(refresh, [refresh, version]);

  const done = (r: api.ImportResult, what: string) => {
    const parts = [
      `${r.added_recordings} take${r.added_recordings === 1 ? "" : "s"}`,
      `${r.added_targets} target voice${r.added_targets === 1 ? "" : "s"}`,
    ];
    if (r.added_lab) parts.push(`${r.added_lab} analyzed clip${r.added_lab === 1 ? "" : "s"}`);
    if (r.added_clips) parts.push(`${r.added_clips} mimic clip${r.added_clips === 1 ? "" : "s"}`);
    if (r.added_attempts) parts.push(`${r.added_attempts} mimic attempt${r.added_attempts === 1 ? "" : "s"}`);
    if (r.added_answers) parts.push(`${r.added_answers} conversation answer${r.added_answers === 1 ? "" : "s"}`);
    if (r.added_drills) parts.push(`${r.added_drills} intonation drill${r.added_drills === 1 ? "" : "s"}`);
    setMsg({
      ok: true,
      text: `${what}: ${r.mode === "replace" ? "loaded" : "added"} ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0]}${
        r.skipped ? ` · ${r.skipped} already here, skipped` : ""
      }.${r.backup ? " Your previous data was backed up first." : ""}`,
    });
    onChanged();
    refresh();
  };
  const fail = (e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });

  async function doImport() {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      done(await api.importData(file, mode), "Import complete");
      setFile(null);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  async function doRestore(name: string) {
    setBusy(true);
    setMsg(null);
    try {
      done(await api.restoreBackup(name), "Restored");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  const shown = showAll ? backups : backups.slice(0, 5);

  return (
    <div className="dp">
      <div className="dp-card dp-where has-help">
        <Help>
          Everything lives in your own data folder, separate from the app, so updating never touches it. The app also
          makes a backup the first time a new version starts.
        </Help>
        <p>
          <b>Your takes are safe across updates.</b>
        </p>
        {health && (
          <p className="dp-path">
            data: <code>{health.data_dir}</code>
            <br />
            backups: <code>{health.backups_dir}</code>
            {health.app_version && health.app_version !== "dev" && <> · app version {health.app_version}</>}
          </p>
        )}
      </div>

      {/* sync on the phone comes in a later phase */}
      {(!isLocalMode() || isNative()) && <SyncPanel onChanged={onChanged} />}

      <div className="dp-grid">
        <div className="dp-card has-help">
          <Help>
            One .zip with every take (original audio included), target, passage and setting. Use it to move computers or
            keep a copy somewhere safe.
          </Help>
          <h4>
            <Download size={16} aria-hidden className="inline-icon" /> Export
          </h4>
          <p>Everything, in one .zip.</p>
          <a
            className="ntm-go dp-btn"
            href={api.exportUrl()}
            download
            onClick={(e) => {
              e.preventDefault();
              api.saveDownload(api.exportUrl()).catch((err) => alert(String(err)));
            }}
          >
            Export everything
          </a>
        </div>

        <div className="dp-card">
          <h4>
            <Upload size={16} aria-hidden className="inline-icon" /> Import
          </h4>
          <p>A Voice Garden .zip from another computer or an old backup.</p>
          <label className="dp-file">
            <input type="file" accept=".zip,application/zip" onChange={(e) => setFile(e.target.files?.[0] ?? null)} hidden />
            {file ? <b>{file.name}</b> : <span>choose an export file…</span>}
          </label>
          <div className="dp-modes">
            <label>
              <input type="radio" checked={mode === "merge"} onChange={() => setMode("merge")} /> <b>Add to my garden</b>{" "}
              <span>keeps everything here, adds what's new, skips doubles</span>
            </label>
            <label>
              <input type="radio" checked={mode === "replace"} onChange={() => setMode("replace")} /> <b>Replace my garden</b>{" "}
              <span>this becomes an exact copy of the export</span>
            </label>
          </div>
          {confirm === "import" ? (
            <div className="dp-confirm">
              Replace everything here with “{file?.name}”? (Backed up first.)
              <button onClick={doImport} disabled={busy}>
                yes, replace
              </button>
              <button onClick={() => setConfirm(null)}>cancel</button>
            </div>
          ) : (
            <button
              className="ntm-go dp-btn"
              disabled={!file || busy}
              onClick={() => (mode === "replace" ? setConfirm("import") : doImport())}
            >
              {busy ? "Importing…" : "Import"}
            </button>
          )}
        </div>
      </div>

      {msg && <p className={msg.ok ? "dp-ok" : "ntm-err"}>{msg.text}</p>}

      <div className="dp-card">
        <div className="dp-head">
          <h4>
            <Archive size={16} aria-hidden className="inline-icon" /> Backups
          </h4>
          <button
            className="ntm-cancel dp-small"
            disabled={busy}
            onClick={() =>
              api
                .backupNow()
                .then(() => {
                  setMsg({ ok: true, text: "Backup saved." });
                  refresh();
                })
                .catch(fail)
            }
          >
            Back up now
          </button>
        </div>
        {backups.length === 0 ? (
          <p className="cap">No backups yet. One gets made before every update and import.</p>
        ) : (
          <table className="dp-table">
            <tbody>
              {shown.map((b) => (
                <tr key={b.name}>
                  <td>{fmtWhen(b.created)}</td>
                  <td className="dp-why">{describe(b.name)}</td>
                  <td className="dp-size">{fmtBytes(b.bytes)}</td>
                  <td className="dp-acts">
                    <a
                      href={api.backupUrl(b.name)}
                      download
                      onClick={(e) => {
                        e.preventDefault();
                        api.saveDownload(api.backupUrl(b.name), b.name).catch((err) => alert(String(err)));
                      }}
                    >
                      download
                    </a>
                    {confirm === b.name ? (
                      <>
                        <button onClick={() => doRestore(b.name)} disabled={busy}>
                          yes, restore
                        </button>
                        <button onClick={() => setConfirm(null)}>cancel</button>
                      </>
                    ) : (
                      <button onClick={() => setConfirm(b.name)} disabled={busy}>
                        restore
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {backups.length > 5 && (
          <button className="coach-link" onClick={() => setShowAll((s) => !s)}>
            {showAll ? "show fewer" : `show all ${backups.length}`}
          </button>
        )}
        <p className="cap dp-note">
          Restoring makes this match that backup (your current data gets backed up first). The last 12 automatic
          backups are kept. Ones you make yourself are never removed.
        </p>
      </div>

      {trash.length > 0 && (
        <div className="dp-card">
          <h4>
            <Undo2 size={16} aria-hidden className="inline-icon" /> Recently removed
          </h4>
          <p className="cap">Kept here with their audio until you restore them.</p>
          <ul className="dp-trash">
            {trash.map((t) => (
              <li key={t.name}>
                <span>
                  {TRASH_KIND[t.kind] ?? t.kind} #{t.id} · {t.label} <span className="cap">{t.date}</span>
                </span>
                <button
                  onClick={() =>
                    api
                      .restoreTrash(t.name)
                      .then(() => {
                        setMsg({ ok: true, text: `Restored “${t.label}”.` });
                        onChanged();
                        refresh();
                      })
                      .catch(fail)
                  }
                >
                  restore
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
