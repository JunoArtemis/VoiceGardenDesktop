import { useCallback, useEffect, useState } from "react";
import { CircleCheck, Laptop, RefreshCw } from "lucide-react";
import * as api from "../api";
import { Help } from "./Help";

// Sync between your own computers through a folder Syncthing shares.
// Off until set up; every person's pool is private to the folder they share.

declare global {
  interface Window {
    voiceGardenDesktop?: { pickFolder: (opts?: { title?: string; defaultPath?: string }) => Promise<string | null> };
  }
}

const ago = (iso: string | null | undefined) => {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!isFinite(s)) return iso;
  if (s < 45) return "just now";
  if (s < 90) return "a minute ago";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 1.5) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
};

const KIND_WORD: Record<string, string> = {
  take: "takes",
  target: "target voices",
  lab: "analyzed clips",
  clip: "mimic clips",
  attempt: "mimic attempts",
  answer: "conversation answers",
  passage: "reading passages",
};

const folderNote = (f: api.SyncthingFolder) =>
  f.paused
    ? "paused in Syncthing"
    : f.type === "receiveonly"
      ? "receive-only, so changes here won't be sent"
      : f.type === "sendonly"
        ? "send-only, so changes from your other computers won't arrive"
        : f.type === "receiveencrypted"
          ? "encrypted untrusted folder, can't be used"
          : f.shared_with === 0
            ? "not shared with another computer yet"
            : `shared with ${f.shared_with} other computer${f.shared_with === 1 ? "" : "s"}`;

export function SyncPanel({ onChanged }: { onChanged: () => void }) {
  const [st, setSt] = useState<api.SyncStatus | null>(null);
  const [mode, setMode] = useState<"create" | "join" | null>(null);
  const [stFolders, setStFolders] = useState<api.SyncthingInfo | null>(null);
  const [folder, setFolder] = useState("");
  const [info, setInfo] = useState<api.SyncFolderInfo | null>(null);
  const [infoErr, setInfoErr] = useState<string | null>(null);
  const [poolName, setPoolName] = useState("");
  const [devName, setDevName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [showHow, setShowHow] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);

  const refresh = useCallback(() => api.getSyncStatus().then(setSt).catch(() => {}), []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  // poll faster while something is happening
  useEffect(() => {
    if (!st?.set_up) return;
    const t = setInterval(refresh, st.running ? 1500 : 5000);
    return () => clearInterval(t);
  }, [st?.set_up, st?.running, refresh]);

  const fail = (e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });

  function begin(m: "create" | "join") {
    setMode(m);
    setMsg(null);
    setInfo(null);
    setInfoErr(null);
    setFolder("");
    setDevName(st?.device.name || st?.suggested_name || "");
    setPoolName(st ? `${st.suggested_name}'s Voice Garden`.replace(/^this computer's /, "My ") : "");
    api.getSyncthing().then(setStFolders).catch(() => setStFolders(null));
  }

  async function pick(path: string) {
    setFolder(path);
    setInfo(null);
    setInfoErr(null);
    if (!path.trim()) return;
    try {
      setInfo(await api.inspectSyncFolder(path.trim()));
    } catch (e) {
      setInfoErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function browse() {
    const p = await window.voiceGardenDesktop?.pickFolder({
      title: mode === "join" ? "Choose the shared folder that holds your pool" : "Choose the folder Syncthing shares",
      defaultPath: folder || undefined,
    });
    if (p) pick(p);
  }

  async function go() {
    if (!info || !mode) return;
    setBusy(true);
    setMsg(null);
    try {
      const r =
        mode === "create"
          ? await api.createSyncPool(info.folder, poolName, devName)
          : await api.joinSyncPool(info.folder, devName);
      setSt(r);
      setMode(null);
      setMsg({
        ok: true,
        text:
          mode === "create"
            ? "Pool started. Your garden is being copied into the shared folder. Now join it from your other computers."
            : `Joined “${r.pool?.name}”. Your garden is being combined with the pool${r.backup ? " (a backup was made first)" : ""}.`,
      });
      onChanged();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const act = (p: Promise<api.SyncStatus>, text?: string) =>
    p
      .then((r) => {
        setSt(r);
        if (text) setMsg({ ok: true, text });
      })
      .catch(fail);

  if (!st) return null;

  // ------------------------------------------------------------ set up ---
  if (st.set_up && st.pool) {
    const state = st.last_error
      ? { dot: "err", text: "Sync needs attention" }
      : !st.enabled
        ? { dot: "off", text: "Sync paused" }
        : st.running
          ? {
              dot: "busy",
              text:
                st.progress?.total && st.progress.phase
                  ? `Syncing… ${st.progress.phase} ${st.progress.done} of ${st.progress.total}`
                  : "Syncing…",
            }
          : { dot: "ok", text: `Synced ${ago(st.last_sync)}` };
    return (
      <div className="dp-card sy">
        <div className="dp-head">
          <h4>
            <RefreshCw size={16} aria-hidden className="inline-icon" /> Sync
          </h4>
          <span className={`sy-state sy-${state.dot}`}>
            <i aria-hidden /> {state.text}
          </span>
        </div>
        <p className="sy-line">
          Pool <b>{st.pool.name || "Voice Garden"}</b> · this computer is{" "}
          {renaming !== null ? (
            <span className="sy-rename">
              <input value={renaming} onChange={(e) => setRenaming(e.target.value)} maxLength={60} autoFocus />
              <button
                onClick={() => {
                  act(api.renameSyncDevice(renaming));
                  setRenaming(null);
                }}
              >
                save
              </button>
              <button onClick={() => setRenaming(null)}>cancel</button>
            </span>
          ) : (
            <>
              <b>{st.device.name}</b>{" "}
              <button className="coach-link" onClick={() => setRenaming(st.device.name)}>
                rename
              </button>
            </>
          )}
        </p>
        <p className="dp-path">
          folder: <code>{st.pool.root}</code>
        </p>

        {st.last_error && <p className="ntm-err">{st.last_error}</p>}
        {st.warnings.map((w) => (
          <p key={w} className="sy-warn">
            {w}
          </p>
        ))}
        {st.held.count > 0 && (
          <div className="sy-warn">
            <b>
              {Object.entries(st.held.kinds)
                .map(([k, n]) => `${n} ${KIND_WORD[k] ?? k}`)
                .join(", ")}{" "}
              disappeared from this computer at once.
            </b>{" "}
            That can happen after restoring an older backup. Remove them from your other computers too? (They'd go to
            each computer's “recently removed”.)
            <div className="sy-acts">
              <button onClick={() => act(api.resolveSyncHeld("restore"), "Bringing them back from your other computers…")}>
                No, bring them back here
              </button>
              <button onClick={() => act(api.resolveSyncHeld("apply"), "Removing them everywhere…")}>
                Yes, remove everywhere
              </button>
            </div>
          </div>
        )}
        {st.waiting > 0 && (
          <p className="cap">
            {st.waiting} change{st.waiting === 1 ? " is" : "s are"} waiting for {st.waiting === 1 ? "its" : "their"} audio
            to finish arriving through Syncthing. {st.waiting === 1 ? "It lands" : "They land"} on its own.
          </p>
        )}

        <table className="dp-table sy-devs">
          <tbody>
            {st.devices.map((d) => (
              <tr key={d.id} className={d.left ? "sy-left" : undefined}>
                <td>
                  <Laptop size={14} aria-hidden className="inline-icon" /> <b>{d.name}</b>
                  {d.me && <span className="cap"> (this computer)</span>}
                </td>
                <td className="dp-why">
                  {d.platform}
                  {d.app_version && d.app_version !== "dev" ? ` · v${d.app_version}` : ""}
                </td>
                <td className="dp-size">{d.left ? "left the pool" : d.me ? "" : `seen ${ago(d.last_seen)}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {st.devices.filter((d) => !d.left).length < 2 && (
          <p className="cap">
            Only this computer so far. On your other computer, wait for Syncthing to bring the folder over, then choose{" "}
            <b>Join my pool</b> there.
          </p>
        )}

        <div className="sy-acts">
          <button className="ntm-go dp-small" disabled={!st.enabled || st.running} onClick={() => act(api.syncNow())}>
            Sync now
          </button>
          <button className="ntm-cancel dp-small" onClick={() => act(api.pauseSync(st.enabled))}>
            {st.enabled ? "Pause" : "Resume"}
          </button>
          {confirmLeave ? (
            <span className="dp-confirm">
              Stop syncing this computer? Nothing is deleted here or on your other computers.
              <button
                onClick={() => {
                  act(api.leaveSync(), "This computer left the pool. Your garden here is untouched.");
                  setConfirmLeave(false);
                }}
              >
                yes, leave
              </button>
              <button onClick={() => setConfirmLeave(false)}>cancel</button>
            </span>
          ) : (
            <button className="coach-link" onClick={() => setConfirmLeave(true)}>
              leave pool…
            </button>
          )}
        </div>
        {msg && <p className={msg.ok ? "dp-ok" : "ntm-err"}>{msg.text}</p>}
        <p className="cap dp-note">
          Changes show up within about half a minute while Voice Garden and Syncthing run on both computers. Anything
          removed on one goes to “Recently removed” on the others, so nothing gets lost by accident.
        </p>
      </div>
    );
  }

  // --------------------------------------------------------- not set up ---
  const folders = stFolders?.folders ?? [];
  const usable = (f: api.SyncthingFolder) => f.type !== "receiveencrypted";
  return (
    <div className="dp-card sy has-help">
      <Help>
        Voice Garden writes your changes into a folder that Syncthing shares between your own computers. No server, no
        account. Your pool is private: it only exists in the folder you share, so anyone else who installs Voice Garden
        starts with sync off and makes their own.
      </Help>
      <h4>
        <RefreshCw size={16} aria-hidden className="inline-icon" /> Sync
      </h4>
      <p>Keep the same garden on all your computers, through Syncthing.</p>

      {mode === null && (
        <>
          <button className="coach-link" onClick={() => setShowHow((s) => !s)}>
            {showHow ? "hide setup steps" : "how to set it up"}
          </button>
          {showHow && (
            <ol className="sy-how">
              <li>
                Install <b>Syncthing</b> on each computer (from syncthing.net: “Syncthing for macOS” on a Mac, the
                Windows installer or SyncTrayzor on Windows) and pair your computers in it.
              </li>
              <li>
                On your first computer, add a folder in Syncthing, e.g. <i>Voice Garden</i>, and share it{" "}
                <b>only with your own computers</b>. Accept it on each of them.
              </li>
              <li>
                Here, on that first computer: <b>Start a new pool</b> in that folder.
              </li>
              <li>
                On each other computer, once Syncthing has brought the folder over: <b>Join my pool</b>.
              </li>
            </ol>
          )}
          <div className="sy-acts">
            <button className="ntm-go dp-small" onClick={() => begin("create")}>
              Start a new pool
            </button>
            <button className="ntm-cancel dp-small" onClick={() => begin("join")}>
              Join my pool
            </button>
          </div>
        </>
      )}

      {mode !== null && (
        <div className="sy-setup">
          <p>
            <b>{mode === "create" ? "1. Choose the folder Syncthing shares" : "1. Choose the shared folder that holds your pool"}</b>
          </p>
          {folders.length > 0 && (
            <div className="sy-folders">
              {folders.map((f) => (
                <label key={f.id + f.path} className={usable(f) ? undefined : "sy-dim"}>
                  <input
                    type="radio"
                    name="sy-folder"
                    disabled={!usable(f)}
                    checked={folder === f.path}
                    onChange={() => pick(f.path)}
                  />{" "}
                  <b>{f.label}</b> <span className="cap">{folderNote(f)}</span>
                  <br />
                  <code>{f.path}</code>
                </label>
              ))}
            </div>
          )}
          {stFolders && !stFolders.found && (
            <p className="cap">Couldn't find Syncthing's settings here, so pick the folder yourself.</p>
          )}
          <div className="sy-pick">
            {window.voiceGardenDesktop && (
              <button className="ntm-cancel dp-small" onClick={browse}>
                Choose a folder…
              </button>
            )}
            <input
              className="sy-path"
              placeholder="…or paste the folder's full path"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              onBlur={(e) => e.target.value !== info?.folder && pick(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && pick(folder)}
            />
          </div>
          {infoErr && <p className="ntm-err">{infoErr}</p>}
          {info && (
            <div className="sy-info">
              {info.error && <p className="ntm-err">{info.error}</p>}
              {!info.writable && <p className="ntm-err">Voice Garden can't write to this folder.</p>}
              {info.syncthing_folder ? (
                <p className="cap">
                  <CircleCheck size={13} aria-hidden className="inline-icon" /> Inside the Syncthing folder {info.syncthing_folder}
                </p>
              ) : (
                <p className="sy-warn">
                  This folder doesn't look like it's shared by Syncthing (no <code>.stfolder</code> marker). It still
                  works if something else syncs it between your computers.
                </p>
              )}
              {mode === "create" && info.has_pool && (
                <p className="sy-warn">
                  This folder already holds the pool “{info.pool?.name}”.{" "}
                  <button className="coach-link" onClick={() => setMode("join")}>
                    join it instead
                  </button>
                </p>
              )}
              {mode === "join" && !info.has_pool && !info.error && (
                <p className="sy-warn">
                  No Voice Garden pool here yet. Start one on your first computer, then give Syncthing a minute to bring
                  the folder here.
                </p>
              )}
              {mode === "join" && info.pool && (
                <div className="sy-poolcard">
                  Pool <b>{info.pool.name}</b>
                  {info.pool.created_by && <> · started on {info.pool.created_by}</>}
                  {info.pool.created && <> · {new Date(info.pool.created).toLocaleDateString()}</>}
                  {info.pool.devices.length > 0 && (
                    <div className="cap">
                      computers: {info.pool.devices.map((d) => d.name + (d.left ? " (left)" : "")).join(", ")}
                    </div>
                  )}
                  {info.pool.too_new && <p className="ntm-err">Made by a newer Voice Garden. Update this app first.</p>}
                </div>
              )}
            </div>
          )}

          {info && info.writable && (mode === "create" ? !info.has_pool : info.has_pool && !info.pool?.too_new) && (
            <>
              <p>
                <b>2. Names</b>
              </p>
              <div className="sy-names">
                {mode === "create" && (
                  <label>
                    pool name <input value={poolName} onChange={(e) => setPoolName(e.target.value)} maxLength={80} />
                  </label>
                )}
                <label>
                  this computer <input value={devName} onChange={(e) => setDevName(e.target.value)} maxLength={60} />
                </label>
              </div>
              <p className="cap">
                {mode === "create"
                  ? "Everything in your garden is copied into the folder (this can take a minute the first time)."
                  : "Your garden here is combined with the pool: what's here is added to it and what's in it comes here, and the same recording is never doubled. A backup of this computer's garden is made first."}
              </p>
            </>
          )}

          <div className="sy-acts">
            <button
              className="ntm-go dp-small"
              disabled={
                busy ||
                !info ||
                !info.writable ||
                (mode === "create" ? info.has_pool : !info.has_pool || !!info.pool?.too_new)
              }
              onClick={go}
            >
              {busy ? "Working…" : mode === "create" ? "Start the pool" : "Join this pool"}
            </button>
            <button className="ntm-cancel dp-small" onClick={() => setMode(null)} disabled={busy}>
              cancel
            </button>
          </div>
        </div>
      )}
      {msg && <p className={msg.ok ? "dp-ok" : "ntm-err"}>{msg.text}</p>}
    </div>
  );
}
