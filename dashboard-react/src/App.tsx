import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { byChrono, type Recording, type ReferenceVoice, type TargetVoice } from "./types";
import {
  PITCH_ZONES,
  LOUD_ZONES,
  SD_ZONES,
  HNR_ZONES,
  JITTER_ZONES,
  WEIGHT_ZONES,
  zoneOf,
  fmt,
} from "./zones";
import { StatCard } from "./components/StatCard";
import { MetricModal } from "./components/MetricModal";
import { METRICS, type MetricKey } from "./metrics";
import { ResonanceCard } from "./components/ResonanceCard";
import { RecordingCard } from "./components/RecordingCard";
import { CheatSheet } from "./components/CheatSheet";
import { RegisterSection } from "./components/RegisterSection";
import { NewTakeModal } from "./components/NewTakeModal";
import { TargetSection } from "./components/TargetSection";
import { TrendsSection } from "./components/TrendsSection";
import { Resources } from "./components/Resources";
import { AutoCoach } from "./coach/CoachPanel";
import { ClaudePanel, ClaudeToggle } from "./coach/ClaudePanel";
import { DataPanel } from "./components/DataPanel";
import { AnalyzeTab } from "./components/AnalyzeTab";
import { MimicTab } from "./mimic/MimicTab";
import { ConvoTab } from "./convo/ConvoTab";
import * as api from "./api";
import { APP_VERSION, BUILD_COMMIT, buildDateLabel, versionLine } from "./buildInfo";
import {
  AnnotationsProvider,
  Note,
  Region,
} from "./annotations/AnnotationsProvider";
import {
  TulipIcon,
  BowIcon,
  SparkleIcon,
  ContourIcon,
  InsightIcon,
  TrendsIcon,
  CardsIcon,
  BulbIcon,
} from "./components/icons";

type TabKey = "garden" | "analyze" | "mimic" | "talk";
const TABS: { key: TabKey; label: string; emoji: string }[] = [
  { key: "garden", label: "Garden", emoji: "🌷" },
  { key: "analyze", label: "Analyze", emoji: "🔬" },
  { key: "mimic", label: "Mimic", emoji: "🎭" },
  { key: "talk", label: "Conversation", emoji: "💬" },
];
const readTab = (): TabKey => {
  const h = window.location.hash.replace(/^#\/?/, "");
  return h === "analyze" || h === "mimic" || h === "talk" ? h : "garden";
};

export function App() {
  const [tab, setTab] = useState<TabKey>(readTab);
  useEffect(() => {
    const on = () => setTab(readTab());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const goTab = (t: TabKey) => {
    if (t !== tab) {
      window.location.hash = t === "garden" ? "" : `/${t}`;
      setTab(t);
      window.scrollTo({ top: 0 });
    }
  };
  const [recordings, setRecordings] = useState<Recording[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [references, setReferences] = useState<ReferenceVoice[]>([]);
  const [targets, setTargets] = useState<TargetVoice[]>([]);
  const [activeTargetIds, setActiveTargetIds] = useState<number[] | null>(null);
  // is the local analysis server reachable? (false when opened as static files)
  const [apiOk, setApiOk] = useState(false);
  const [adding, setAdding] = useState<"take" | "target" | null>(null);
  const [confirmDel, setConfirmDel] = useState<number | null>(null);
  // bumped whenever data changes so the data panel re-reads backups / trash
  const [dataVersion, setDataVersion] = useState(0);
  // which metric's reference modal is open + the card rect it grew from
  const [modal, setModal] = useState<{ key: MetricKey; rect: DOMRect } | null>(
    null,
  );

  const loadRecordings = useCallback(
    () =>
      fetch(`${import.meta.env.BASE_URL}recordings.json?t=${Date.now()}`)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((data: Recording[]) =>
          setRecordings([...data].sort(byChrono)),
        )
        .catch((e) => setError(String(e))),
    [],
  );
  const loadTargets = useCallback(
    () => api.fetchList<TargetVoice>("targets.json").then((t) => setTargets(t.sort((a, b) => a.id - b.id))),
    [],
  );

  useEffect(() => {
    loadRecordings();
    loadTargets();
    api.health().then((ok) => {
      setApiOk(ok);
      if (ok)
        api
          .getSettings()
          .then((s) => {
            setActiveTargetIds(s.active_targets);
            setFloorHz(s.register_floor);
          })
          .catch(() => {});
    });
  }, [loadRecordings, loadTargets]);

  // after an analysis upgrade the server re-measures older takes in the
  // background — show progress, then reload so every take uses the new numbers
  const [reanalysis, setReanalysis] = useState<api.ReanalysisStatus | null>(null);
  // the register floor (Hz): changing it re-scores every take from saved pitch frames
  const [floorHz, setFloorHz] = useState<number | null>(null);
  const [floorBusy, setFloorBusy] = useState(false);
  // optional Claude analysis, shown next to the built-in coach
  const [claude, setClaude] = useState<api.ClaudeStatus | null>(null);
  useEffect(() => {
    if (apiOk) api.claudeStatus().then(setClaude).catch(() => {});
  }, [apiOk]);
  const toggleClaude = (on: boolean) => {
    setClaude((c) => (c ? { ...c, enabled: on } : c));
    api
      .putSettings({ claude_enabled: on })
      .then(() => api.claudeStatus())
      .then(setClaude)
      .catch(() => {});
  };
  const changeFloor = (hz: number) => {
    setFloorBusy(true);
    api
      .putSettings({ register_floor: hz })
      .then((s) => {
        setFloorHz(s.register_floor);
        return Promise.all([loadRecordings(), loadTargets()]);
      })
      .then(() => setDataVersion((v) => v + 1))
      .catch(() => {})
      .finally(() => setFloorBusy(false));
  };
  useEffect(() => {
    if (!apiOk) return;
    let alive = true;
    let wasRunning = false;
    const tick = () =>
      api
        .getReanalysis()
        .then((st) => {
          if (!alive) return;
          setReanalysis(st);
          if (st.running) {
            wasRunning = true;
            setTimeout(tick, 1500);
          } else if (wasRunning) {
            loadRecordings();
            loadTargets();
            setDataVersion((v) => v + 1);
          }
        })
        .catch(() => {});
    tick();
    return () => {
      alive = false;
    };
  }, [apiOk, loadRecordings, loadTargets]);

  // reference voices (real men/women) — degrade gracefully if missing.
  useEffect(() => {
    api.fetchList<ReferenceVoice>("reference.json").then(setReferences);
  }, []);

  const openModal = (key: MetricKey, rect: DOMRect) => setModal({ key, rect });

  const R = recordings ?? [];
  const latest = R.length ? R[R.length - 1] : null;
  // the recording currently in focus (defaults to the latest)
  const active =
    (selectedId != null ? R.find((r) => r.id === selectedId) : null) ?? latest;
  const pz = active ? zoneOf(PITCH_ZONES, active.pitch.mean_hz) : null;
  const isLatest = active && latest && active.id === latest.id;
  const activeIdx = active ? R.findIndex((r) => r.id === active.id) : -1;
  const prevOfActive = activeIdx > 0 ? R[activeIdx - 1] : null;

  // without the server there are no saved settings: compare with every target
  const activeIds = activeTargetIds ?? targets.map((t) => t.id);
  const activeTargets = useMemo(
    () => targets.filter((t) => activeIds.includes(t.id)),
    [targets, activeIds],
  );

  const toggleTarget = (id: number) => {
    const next = activeIds.includes(id) ? activeIds.filter((x) => x !== id) : [...activeIds, id];
    setActiveTargetIds(next);
    if (apiOk) api.putSettings({ active_targets: next }).catch(() => {});
  };

  const onAdded = (entry: Recording | TargetVoice) => {
    const mode = adding;
    setAdding(null);
    if (mode === "take") {
      loadRecordings().then(() => {
        setSelectedId(entry.id);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    } else {
      loadTargets();
      api.getSettings().then((s) => setActiveTargetIds(s.active_targets)).catch(() => {});
    }
  };

  const removeTake = (id: number) => {
    api.deleteTake(id).then(() => {
      setConfirmDel(null);
      if (selectedId === id) setSelectedId(null);
      loadRecordings();
      setDataVersion((v) => v + 1);
    });
  };
  const removeTarget = (id: number) => {
    api.deleteTarget(id).then(() => {
      setActiveTargetIds(activeIds.filter((x) => x !== id));
      loadTargets();
      setDataVersion((v) => v + 1);
    });
  };
  // sync: when changes from another computer land here, quietly refresh the lists
  const syncRev = useRef<number | null>(null);
  useEffect(() => {
    if (!apiOk) return;
    let stop = false;
    const tick = () =>
      api
        .getSyncStatus()
        .then((s) => {
          if (stop) return;
          if (syncRev.current !== null && s.data_rev !== syncRev.current) {
            loadRecordings();
            loadTargets();
            api
              .getSettings()
              .then((st) => {
                setActiveTargetIds(st.active_targets);
                setFloorHz(st.register_floor);
              })
              .catch(() => {});
            setDataVersion((v) => v + 1);
          }
          syncRev.current = s.data_rev;
        })
        .catch(() => {});
    tick();
    const t = setInterval(tick, 8000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [apiOk, loadRecordings, loadTargets]);

  // after an import / restore / undelete: reload everything
  const reloadAll = () => {
    setSelectedId(null);
    setDataVersion((v) => v + 1);
    loadRecordings();
    loadTargets();
    api.getSettings().then((s) => setActiveTargetIds(s.active_targets)).catch(() => {});
  };

  return (
    <div className="wrap">
      <header className="hero">
        <h1>
          <TulipIcon title="Voice Garden" /> Voice Garden
        </h1>
        <p>a cozy place to watch your voice bloom 🌱✨</p>
        {tab === "garden" && active && (
          <div className="latest-banner">
            🌸 <b>#{active.id}</b> &middot; {active.label} &middot;{" "}
            <span style={{ color: "#9d8ba8" }}>{active.date}</span>
          </div>
        )}
        {tab === "garden" && apiOk && (
          <div className="hero-actions">
            <button className="ntm-go" onClick={() => setAdding("take")}>
              🌱 New take
            </button>
            <button className="ntm-cancel" onClick={() => setAdding("target")}>
              🎯 Add target voice
            </button>
          </div>
        )}
      </header>

      <nav className="tabbar" role="tablist" aria-label="Sections">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={tab === t.key ? "on" : ""}
            onClick={() => goTab(t.key)}
          >
            <span aria-hidden>{t.emoji}</span> {t.label}
          </button>
        ))}
      </nav>

      {reanalysis?.running && (
        <div className="reanalysis-banner" role="status">
          {reanalysis.task === "register"
            ? "🎚️ Updating register & phrase-arc numbers for your saved clips…"
            : "🔬 Updating your earlier takes with improved noise filtering…"}{" "}
          <b>
            {reanalysis.done} / {reanalysis.total}
          </b>{" "}
          <span>
            {reanalysis.task === "register"
              ? "(from the saved pitch data — nothing is re-recorded)"
              : "(a backup was saved first — you can keep using the app)"}
          </span>
        </div>
      )}

      {tab === "analyze" && (
        <AnalyzeTab
          takes={R}
          references={references}
          apiOk={apiOk}
          version={dataVersion}
          onDataChanged={() => setDataVersion((v) => v + 1)}
          onTargetsChanged={() => {
            loadTargets();
            api.getSettings().then((s) => setActiveTargetIds(s.active_targets)).catch(() => {});
          }}
        />
      )}

      {tab === "talk" && (
        <ConvoTab
          apiOk={apiOk}
          takes={R}
          floor={floorHz ?? 165}
          claude={claude}
          onClaude={setClaude}
          version={dataVersion}
          onDataChanged={() => setDataVersion((v) => v + 1)}
        />
      )}

      {tab === "mimic" && (
        <MimicTab apiOk={apiOk} version={dataVersion} onDataChanged={() => setDataVersion((v) => v + 1)} />
      )}

      {tab === "garden" && (<>
      {error && (
        <div className="empty">
          couldn't load recordings 🌧️
          <br />
          {error}
        </div>
      )}

      {recordings && R.length === 0 && (
        <section className="welcome">
          <h2>Welcome to your voice garden 🌷</h2>
          <p>
            Record yourself reading a short passage and Voice Garden will measure your pitch,
            resonance, weight and phrasing, then coach you on the single most useful thing to
            practice next. Each new take is compared with your earlier ones, and with any target
            voice you add.
          </p>
          <ul>
            <li>Use the same passage and the same mic every time so takes compare fairly.</li>
            <li>A quiet room and 20–60 seconds of reading is plenty.</li>
            <li>Optional: add a clip of a voice you'd like to sound more like as a target.</li>
          </ul>
          {apiOk ? (
            <div className="hero-actions" style={{ justifyContent: "flex-start" }}>
              <button className="ntm-go" onClick={() => setAdding("take")}>
                🌱 Plant your first take
              </button>
              <button className="ntm-cancel" onClick={() => setAdding("target")}>
                🎯 Add a target voice
              </button>
            </div>
          ) : (
            <p className="cap">
              Start the Voice Garden app (or run <code>uv run server.py</code>) to record and analyze
              takes here.
            </p>
          )}
        </section>
      )}

      {/* recording switcher */}
      {R.length > 1 && (
        <div className="picker">
          <span className="picker-label">viewing:</span>
          {[...R].reverse().map((r) => (
            <button
              key={r.id}
              className={active && r.id === active.id ? "active" : ""}
              onClick={() => setSelectedId(r.id)}
            >
              #{r.id} · {r.label}
              {latest && r.id === latest.id ? " 🌟" : ""}
            </button>
          ))}
        </div>
      )}

      {active && (
        <AnnotationsProvider recording={active}>
          <Region id="region.top" />

          {/* 🎀 This take */}
          <section>
            <h2 className="section-title">
              <BowIcon /> {isLatest ? "Latest take" : `Take #${active.id}`}
            </h2>
            {active.pitch.mean_hz == null ? (
              <p className="take-hint">
                🌧️ No speaking voice was found in this take (it may be silence,
                music or a single tone) — try recording a sentence or two again.
              </p>
            ) : (
              <p className="take-hint">
                🔍 tap any card with a colored bar to see how you compare to real
                voices
              </p>
            )}
            <div className="stat-grid">
              <StatCard
                title="Pitch (avg)"
                value={active.pitch.mean_hz}
                unit="Hz"
                zones={PITCH_ZONES}
                lo={100}
                hi={260}
                metricKey="pitch"
                onExpand={openModal}
                sub={
                  <Note id="note.pitch">
                    {pz ? (
                      <>
                        you're in the <b>{pz.name}</b> zone — 165 Hz+ reads
                        feminine to most ears 💕
                      </>
                    ) : (
                      ""
                    )}
                  </Note>
                }
              />
              <StatCard
                title="Pitch range"
                value={active.pitch.range_hz}
                unit="Hz"
                sub={
                  active.pitch.range_method ? (
                    <>
                      typical range {fmt(active.pitch.min_hz)}–{fmt(active.pitch.max_hz)} Hz
                      (middle 90% of your voice) · wider = more melodic & expressive
                      {(active.pitch.ignored_pct ?? 0) >= 0.5 && (
                        <>
                          {" "}· {active.pitch.ignored_pct}% of pitch readings set aside as clicks,
                          squeaks or tracking errors
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      {fmt(active.pitch.min_hz)}–{fmt(active.pitch.max_hz)} Hz ·
                      wider = more melodic & expressive
                    </>
                  )
                }
              />
              <StatCard
                title="Loudness"
                value={active.intensity.mean_db}
                unit="dB"
                zones={LOUD_ZONES}
                lo={45}
                hi={78}
                metricKey="loudness"
                onExpand={openModal}
                sub={
                  <Note id="note.loudness">
                    louder = more present & confident 📣
                  </Note>
                }
              />
              <StatCard
                title="Pitch variability"
                value={active.pitch.sd_hz}
                unit="Hz"
                zones={SD_ZONES}
                lo={0}
                hi={60}
                metricKey="sd"
                onExpand={openModal}
                sub="how much your melody moves · ~20–40 Hz is lively, natural speech"
              />
              <StatCard
                title="Clarity (HNR)"
                value={active.voice_quality.hnr_db}
                unit="dB"
                zones={HNR_ZONES}
                lo={0}
                hi={30}
                metricKey="hnr"
                onExpand={openModal}
                sub="higher = clearer, lower = breathier · runs lower on full passages than a held vowel"
              />
              <StatCard
                title="Steadiness (jitter)"
                value={active.voice_quality.jitter_pct}
                unit="%"
                zones={JITTER_ZONES}
                lo={0}
                hi={3}
                metricKey="jitter"
                onExpand={openModal}
                sub={
                  <>
                    lower = steadier · shimmer{" "}
                    {fmt(active.voice_quality.shimmer_pct)}% (under ~3.8% is
                    steady)
                  </>
                }
              />
              <StatCard
                title="Weight"
                value={active.weight?.h1a3c_db ?? null}
                unit="dB"
                zones={WEIGHT_ZONES}
                lo={0}
                hi={20}
                metricKey="weight"
                onExpand={openModal}
                sub={
                  <Note id="note.weight">
                    source spectral tilt (corrected H1*–A3*) — the <i>thickness</i>{" "}
                    of the voice itself (separate from pitch & resonance) · lighter
                    leans feminine. <b>Heads up:</b> weight is hard to pin to a
                    gender across people (lots of overlap), so it's most useful as{" "}
                    <b>your own change over time</b>, not a vs-others verdict.
                  </Note>
                }
              />
            </div>
          </section>

          <Region id="region.afterLatest" />

          {/* ✨ Resonance */}
          <section>
            <h2 className="section-title">
              <SparkleIcon /> Resonance{" "}
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)" }}>
                · the "size" your voice sounds, separate from pitch
              </span>
            </h2>
            <ResonanceCard r={active} onExpand={openModal} />
          </section>

          <Region id="region.afterResonance" />

          {/* 🎚️ Register & phrasing */}
          <section>
            <h2 className="section-title">
              <ContourIcon /> Register &amp; phrasing{" "}
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)" }}>
                · where your voice holds vs. falls out of register
              </span>
            </h2>
            <RegisterSection
              floor={apiOk && floorHz != null ? { value: floorHz, busy: floorBusy, onChange: changeFloor } : undefined}
              prev={prevOfActive}
              references={references}
            />
          </section>

          <Region id="region.afterRegister" />

          {/* 🔍 Coaching for this take */}
          <section>
            <h2 className="section-title">
              <InsightIcon /> Coaching for this take{" "}
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)" }}>
                · what to work on next, from your numbers and your history
              </span>
              {claude && <ClaudeToggle on={claude.enabled} onChange={toggleClaude} />}
            </h2>
            <AutoCoach history={R} targets={activeTargets} />
            {claude?.enabled && (
              <ClaudePanel
                history={R}
                targets={activeTargets}
                status={claude}
                onStatus={setClaude}
                onAnalyzed={loadRecordings}
              />
            )}
            <Region id="region.insights" />
          </section>

          <Region id="region.bottom" />
        </AnnotationsProvider>
      )}

      {/* 🎯 Target voices */}
      {(R.length > 0 || targets.length > 0) && (
        <section>
          <h2 className="section-title">
            <span aria-hidden>🎯</span> Toward your target voice{" "}
            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)" }}>
              · which way to move, metric by metric
            </span>
          </h2>
          <TargetSection
            targets={targets}
            activeIds={activeIds}
            onToggle={toggleTarget}
            onAdd={() => setAdding("target")}
            onDelete={removeTarget}
            recording={active}
            prev={prevOfActive}
            canEdit={apiOk}
          />
        </section>
      )}

      {/* 📈 Trends over time (across all recordings) */}
      {R.length > 0 && (
        <section>
          <h2 className="section-title">
            <TrendsIcon /> Trends over time
          </h2>
          <TrendsSection recordings={R} targets={activeTargets} />
        </section>
      )}

      {/* 📖 All recordings */}
      {R.length > 0 && (
        <section>
          <h2 className="section-title">
            <CardsIcon /> All recordings
          </h2>
          <div className="rec-grid">
            {[...R].reverse().map((r) => (
              <div
                key={r.id}
                onClick={() => setSelectedId(r.id)}
                style={{ cursor: "pointer", position: "relative" }}
                title="click to view this take above"
              >
                <RecordingCard r={r} />
                {apiOk && (
                  <div className="rec-del" onClick={(e) => e.stopPropagation()}>
                    {confirmDel === r.id ? (
                      <>
                        remove take #{r.id}? (you can restore it under Your data){" "}
                        <button onClick={() => removeTake(r.id)}>yes, remove</button>
                        <button onClick={() => setConfirmDel(null)}>keep</button>
                      </>
                    ) : (
                      <button onClick={() => setConfirmDel(r.id)}>remove</button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      </>)}

      {/* 💡 Cheat sheet */}
      {tab !== "mimic" && tab !== "talk" && (
      <section>
        <h2 className="section-title">
          <BulbIcon /> What do these mean?
        </h2>
        <CheatSheet />
      </section>
      )}

      {apiOk && (
        <section>
          <h2 className="section-title">
            <span aria-hidden>🗂️</span> Your data{" "}
            <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)" }}>
              · sync, export, import, backups
            </span>
          </h2>
          <DataPanel onChanged={reloadAll} version={dataVersion} />
        </section>
      )}

      <section>
        <h2 className="section-title">
          <span aria-hidden>📚</span> Learn more
        </h2>
        <Resources />
      </section>

      <footer>
        made with 🩷 &middot; numbers are a compass, not a judge &middot; your ears
        matter most
        <div className="build-version" title={versionLine()}>
          Voice Garden v{APP_VERSION} &middot; build {BUILD_COMMIT}
          {buildDateLabel() && <> &middot; {buildDateLabel()}</>}
        </div>
      </footer>

      {modal && (
        <MetricModal
          metric={METRICS[modal.key]}
          recordings={R}
          references={references}
          targets={activeTargets}
          activeId={active?.id ?? null}
          origin={modal.rect}
          onClose={() => setModal(null)}
        />
      )}

      {adding && (
        <NewTakeModal
          mode={adding}
          onClose={() => setAdding(null)}
          onDone={onAdded}
          suggestedLabel={adding === "take" ? latest?.label : undefined}
        />
      )}
    </div>
  );
}
