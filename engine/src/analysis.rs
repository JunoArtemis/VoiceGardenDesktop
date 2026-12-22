//! A line-by-line port of analyze.py (take analysis, register/phrases, Live frames)
//! on praatfan-core-rs. Keep the two in step: scripts/engine_parity.py --rust checks
//! that this produces the same numbers as the Python on real voices.

use crate::stats::*;
use praatfan_core::{
    Formant, FrequencyUnit, Harmonicity, Intensity, IntensityAveraging, Interpolation,
    PeakInterpolation, Pitch, Sound, Spectrum, WindowShape,
};
use serde_json::{json, Map, Value};

pub const PITCH_FLOOR: f64 = 75.0;
pub const PITCH_CEILING: f64 = 500.0;
pub const FORMANT_CEILING: f64 = 5500.0;
pub const DEFAULT_REGISTER_FLOOR: f64 = 165.0;
pub const SEMITONE_REF: f64 = 100.0;
pub const ANALYSIS_VERSION: i64 = 2;
const PITCH_TIME_STEP: f64 = 0.01;
const MIN_VOICED_RUN_S: f64 = 0.03;
const SPIKE_SEMITONES: f64 = 5.0;
const JUMP_SEMITONES: f64 = 4.0;
const SPIKE_ABOVE_TOP: f64 = 3.0;
const FLAT_TONE_SEMITONES: f64 = 0.08;
const FLAT_TONE_MAX_S: f64 = 0.25;
const LOUDNESS_GATE_DB: f64 = 30.0;
const LIVE_RECENT_S: f64 = 0.25;

pub const REGISTER_VERSION: i64 = 3;
const CREAK_RATIO: f64 = 0.62;
const CREAK_WINDOW_S: f64 = 0.25;
const ENDING_WINDOW_S: f64 = 0.15;
const MIN_ARC_FRAMES: usize = 8;
const ENDING_RISE_ST: f64 = 1.5;
const ENDING_LEVEL_ST: f64 = -1.5;
const ENDING_SOFT_ST: f64 = -4.5;

fn opt(v: Option<f64>) -> f64 {
    v.unwrap_or(f64::NAN)
}
fn num(v: Option<f64>) -> Value {
    match v {
        Some(x) if x.is_finite() => json!(x),
        _ => Value::Null,
    }
}

// --------------------------------------------------------------- engine pieces ---
// (praat_engine.Snd in Python)

/// (frame times, F0 with 0 for unvoiced): Praat's default AC pitch.
fn pitch_ac(s: &Sound, step: f64, floor: f64, ceiling: f64) -> (Vec<f64>, Vec<f64>) {
    let p = Pitch::from_sound_full(s, step, floor, ceiling, 15, 0.03, 0.45, 0.01, 0.35, 0.14);
    let times = (0..p.num_frames()).map(|i| p.get_time_from_frame(i)).collect();
    let vals = p
        .frames()
        .iter()
        .map(|f| match f.candidates.first() {
            Some(c) if c.frequency > 0.0 => c.frequency,
            _ => 0.0,
        })
        .collect();
    (times, vals)
}

fn intensity(s: &Sound, min_pitch: f64, step: f64) -> (Vec<f64>, Vec<f64>) {
    let it = Intensity::from_sound(s, min_pitch, step, true);
    let times = (0..it.num_frames()).map(|i| it.get_time_from_frame(i)).collect();
    (times, it.values().to_vec())
}

struct Fmt(Formant);
impl Fmt {
    fn new(s: &Sound, ceiling: f64) -> Fmt {
        Fmt(Formant::from_sound_burg_f(s, 0.0, 5.0, ceiling, 0.025, 50.0))
    }
    fn value(&self, n: usize, t: f64) -> f64 {
        opt(self.0.get_value_at_time(n, t, FrequencyUnit::Hertz, Interpolation::Linear))
    }
    fn bandwidth(&self, n: usize, t: f64) -> f64 {
        opt(self.0.get_bandwidth_at_time(n, t, FrequencyUnit::Hertz, Interpolation::Linear))
    }
}

fn spectrum_power(s: &Sound) -> (Vec<f64>, Vec<f64>) {
    let sp = Spectrum::from_sound(s, true);
    let n = sp.num_bins();
    let mut f = Vec::with_capacity(n);
    let mut p = Vec::with_capacity(n);
    for k in 0..n {
        f.push(sp.get_frequency_from_bin(k));
        let (re, im) = (sp.get_real(k).unwrap_or(0.0), sp.get_imag(k).unwrap_or(0.0));
        p.push(re * re + im * im);
    }
    (f, p)
}

/// praat_engine._ltas_db: power averaged into `bw`-wide bands, as dB.
fn ltas_db(s: &Sound, bw: f64) -> (Vec<f64>, Vec<f64>) {
    let (freqs, power) = spectrum_power(s);
    let nyq = s.sample_rate() / 2.0;
    let nb = (nyq / bw).floor() as usize;
    let (mut c, mut v) = (Vec::new(), Vec::new());
    let mut k = 0;
    for b in 0..nb {
        let (lo, hi) = (b as f64 * bw, (b + 1) as f64 * bw);
        while k < freqs.len() && freqs[k] < lo {
            k += 1;
        }
        let start = k;
        let mut end = k;
        while end < freqs.len() && freqs[end] < hi {
            end += 1;
        }
        if end > start {
            let m = np_mean(&power[start..end]);
            c.push(lo + bw / 2.0);
            v.push(if m > 0.0 { 10.0 * m.log10() } else { f64::NAN });
        }
    }
    (c, v)
}

fn parabolic_max(y: &[f64]) -> f64 {
    let mut i = 0;
    for k in 1..y.len() {
        if y[k] > y[i] {
            i = k;
        }
    }
    if i > 0 && i + 1 < y.len() {
        let (y0, y1, y2) = (y[i - 1], y[i], y[i + 1]);
        let (dy, d2y) = (0.5 * (y2 - y0), 2.0 * y1 - y0 - y2);
        if d2y > 0.0 {
            return y1 + 0.5 * dy * dy / d2y;
        }
    }
    y[i]
}

/// Praat's Intensity: To TextGrid (silences), as in praat_engine._silences.
fn sounding_spans(s: &Sound, min_pitch: f64) -> Vec<(f64, f64)> {
    let (thr_db, min_silent, min_sounding) = (-25.0f64, 0.1, 0.05);
    let (times, db) = intensity(s, min_pitch, 0.0);
    let xmin = s.start_time();
    let xmax = xmin + s.duration();
    if db.is_empty() {
        return vec![];
    }
    if min_silent > xmax - xmin {
        return vec![(xmin, xmax)];
    }
    let level = parabolic_max(&db) - thr_db.abs();
    let mut silent = db[0] < level;
    let mut iv: Vec<(f64, f64, bool)> = vec![];
    let mut start = xmin;
    for i in 1..db.len() {
        let below = db[i] < level;
        if below != silent {
            iv.push((start, times[i], !silent));
            start = times[i];
            silent = below;
        }
    }
    iv.push((start, xmax, !silent));

    fn cut_short(items: &mut Vec<(f64, f64, bool)>, sounding: bool, min_dur: f64, xmin: f64) {
        let mut i = 0;
        while i < items.len() {
            let (a, b, lab) = items[i];
            if lab == sounding && b - a < min_dur && items.len() > 1 {
                if i == 0 {
                    items[1].0 = xmin;
                } else {
                    items[i - 1].1 = b;
                }
                items.remove(i);
            } else {
                i += 1;
            }
        }
    }
    fn combine(items: Vec<(f64, f64, bool)>, sounding: bool) -> Vec<(f64, f64, bool)> {
        let mut out: Vec<(f64, f64, bool)> = vec![];
        for it in items {
            if let Some(last) = out.last_mut() {
                if it.2 == sounding && last.2 == sounding {
                    last.1 = it.1;
                    continue;
                }
            }
            out.push(it);
        }
        out
    }
    cut_short(&mut iv, true, min_sounding, xmin);
    let mut iv = combine(iv, false);
    cut_short(&mut iv, false, min_silent, xmin);
    let iv = combine(iv, true);
    iv.into_iter().filter(|x| x.2).map(|x| (x.0, x.1)).collect()
}

// ------------------------------------------------------------------ clean pitch ---
pub struct CleanPitch {
    pub times: Vec<f64>,
    pub f0: Vec<f64>,
    pub raw: Vec<f64>,
    pub floor: f64,
    pub ceiling: f64,
}

impl CleanPitch {
    fn voiced(&self) -> Vec<f64> {
        self.f0.iter().copied().filter(|&f| f > 0.0).collect()
    }
    fn rejected_pct(&self) -> f64 {
        let raw = self.raw.iter().filter(|&&f| f > 0.0).count();
        let kept = self.f0.iter().filter(|&&f| f > 0.0).count();
        if raw == 0 {
            0.0
        } else {
            py_round(100.0 * (raw - kept) as f64 / raw as f64, 1)
        }
    }
}

fn runs(f0: &[f64]) -> Vec<(usize, usize)> {
    let mut out = vec![];
    let mut start: Option<usize> = None;
    for (i, &v) in f0.iter().enumerate() {
        let m = v > 0.0;
        if m && start.is_none() {
            start = Some(i);
        } else if !m {
            if let Some(s) = start.take() {
                out.push((s, i));
            }
        }
    }
    if let Some(s) = start {
        out.push((s, f0.len()));
    }
    out
}

fn drop_short_runs(f0: &mut [f64], min_frames: usize) {
    for (a, b) in runs(f0) {
        if b - a < min_frames {
            f0[a..b].iter_mut().for_each(|v| *v = 0.0);
        }
    }
}

fn st_of(f: &[f64]) -> Vec<f64> {
    f.iter().map(|&h| 12.0 * (h / 100.0).log2()).collect()
}

pub fn clean_pitch(s: &Sound) -> CleanPitch {
    let (_, v1) = pitch_ac(s, PITCH_TIME_STEP, 60.0, 700.0);
    let v: Vec<f64> = v1.into_iter().filter(|&f| f > 0.0).collect();
    let (floor, ceiling) = if v.len() >= 30 {
        let q1 = percentile(&v, 25.0);
        let med = percentile(&v, 50.0);
        ((0.75 * q1).clamp(50.0, PITCH_FLOOR), (2.0 * med).clamp(300.0, 700.0))
    } else {
        (PITCH_FLOOR, PITCH_CEILING)
    };
    let (times, raw) = pitch_ac(s, PITCH_TIME_STEP, floor, ceiling);
    let mut f0 = raw.clone();

    let (its, ivals) = intensity(s, floor.max(50.0), PITCH_TIME_STEP);
    if !ivals.is_empty() {
        let peak = ivals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        for (i, &t) in times.iter().enumerate() {
            if interp(t, &its, &ivals) < peak - LOUDNESS_GATE_DB {
                f0[i] = 0.0;
            }
        }
    }

    let min_frames = 2usize.max((MIN_VOICED_RUN_S / PITCH_TIME_STEP).round_ties_even() as usize);
    drop_short_runs(&mut f0, min_frames);
    let voiced: Vec<f64> = f0.iter().copied().filter(|&f| f > 0.0).collect();
    let mut top_st = 0.0;
    if !voiced.is_empty() {
        top_st = 12.0 * (percentile(&voiced, 75.0) / 100.0).log2();
        for (a, b) in runs(&f0) {
            let st = st_of(&f0[a..b]);
            let mut cuts = vec![0usize];
            for i in 1..st.len() {
                if (st[i] - st[i - 1]).abs() > JUMP_SEMITONES {
                    cuts.push(i);
                }
            }
            cuts.push(b - a);
            for w in cuts.windows(2) {
                let (c0, c1) = (w[0], w[1]);
                if c1 - c0 < 2 * min_frames && median(&st[c0..c1]) - top_st > JUMP_SEMITONES {
                    f0[a + c0..a + c1].iter_mut().for_each(|v| *v = 0.0);
                }
            }
        }
        for (a, b) in runs(&f0) {
            let st = st_of(&f0[a..b]);
            let n = st.len();
            let med: Vec<f64> = (0..n).map(|i| median(&st[i.saturating_sub(4)..(i + 5).min(n)])).collect();
            for i in 0..n {
                if st[i] - med[i] > SPIKE_SEMITONES && st[i] - top_st > SPIKE_ABOVE_TOP {
                    f0[a + i] = 0.0;
                }
            }
        }
    }
    drop_short_runs(&mut f0, min_frames);
    for (a, b) in runs(&f0) {
        if (b - a) as f64 * PITCH_TIME_STEP <= FLAT_TONE_MAX_S {
            let st = st_of(&f0[a..b]);
            let short_high = ((b - a) as f64 * PITCH_TIME_STEP) < 0.08
                && !voiced.is_empty()
                && median(&st) - top_st > JUMP_SEMITONES;
            if np_std(&st, 0) < FLAT_TONE_SEMITONES || short_high {
                f0[a..b].iter_mut().for_each(|v| *v = 0.0);
            }
        }
    }
    CleanPitch { times, f0, raw, floor, ceiling }
}

// ----------------------------------------------------------------------- weight ---
fn iseli_correction(f_h: f64, f_f: f64, bw: f64, fs: f64) -> f64 {
    let pi = std::f64::consts::PI;
    let r = (-pi * bw / fs).exp();
    let omega = 2.0 * pi * f_f / fs;
    let omega_h = 2.0 * pi * f_h / fs;
    let num = (r.powi(2) - 2.0 * r * omega.cos() + 1.0).powi(2);
    let den = (r.powi(2) - 2.0 * r * (omega + omega_h).cos() + 1.0)
        * (r.powi(2) - 2.0 * r * (omega - omega_h).cos() + 1.0);
    if den <= 0.0 || num <= 0.0 {
        return 0.0;
    }
    10.0 * (num / den).log10()
}

fn harmonic_db(freqs: &[f64], db: &[f64], target: f64, f0: f64) -> Option<f64> {
    if target <= 0.0 || f0 <= 0.0 {
        return None;
    }
    let half = (f0 * 0.5).max(20.0);
    let mut peak = f64::NEG_INFINITY;
    let mut any = false;
    for (f, v) in freqs.iter().zip(db) {
        if *f >= target - half && *f <= target + half {
            any = true;
            if v.is_nan() {
                return None; // np.max propagates NaN
            }
            peak = peak.max(*v);
        }
    }
    if !any || !peak.is_finite() {
        return None;
    }
    Some(peak)
}

/// Corrected and raw H1–A3 (dB) at one voiced frame.
fn h1a3_frame(s: &Sound, fm: &Fmt, t: f64, f0: f64, dur: f64, fs: f64) -> Option<(f64, f64)> {
    let win = 0.025f64.max(3.0 / f0);
    let (t0, t1) = (t - win / 2.0, t + win / 2.0);
    if t0 < 0.0 || t1 > dur {
        return None;
    }
    let seg = s.extract_part(t0, t1, WindowShape::Hamming, 1.0, false).ok()?;
    let (freqs, power) = spectrum_power(&seg);
    let db: Vec<f64> = power.iter().map(|&p| if p > 0.0 { 10.0 * p.log10() } else { f64::NAN }).collect();
    let mut fb = [(0.0, 0.0); 3];
    for n in 1..=3 {
        let (fv, bv) = (fm.value(n, t), fm.bandwidth(n, t));
        if fv.is_nan() || bv.is_nan() || fv <= 0.0 || bv <= 0.0 {
            return None;
        }
        fb[n - 1] = (fv, bv);
    }
    let h1 = harmonic_db(&freqs, &db, f0, f0);
    let k3 = 1f64.max((fb[2].0 / f0).round_ties_even());
    let a3 = harmonic_db(&freqs, &db, k3 * f0, f0);
    let (h1, a3) = (h1?, a3?);
    let (mut h1c, mut a3c) = (h1, a3);
    for (fv, bv) in fb {
        h1c -= iseli_correction(f0, fv, bv, fs);
        a3c -= iseli_correction(k3 * f0, fv, bv, fs);
    }
    Some((h1c - a3c, h1 - a3))
}

fn spectral_weight(s: &Sound, cp: &CleanPitch) -> Value {
    let fs = s.sample_rate();
    let dur = s.duration();
    let fm = Fmt::new(s, FORMANT_CEILING);
    let mut voiced: Vec<(f64, f64)> =
        cp.times.iter().zip(&cp.f0).filter(|(_, &f)| f > 0.0).map(|(&t, &f)| (t, f)).collect();
    let max_frames = 250;
    if voiced.len() > max_frames {
        let step = voiced.len() as f64 / max_frames as f64;
        voiced = (0..max_frames).map(|i| voiced[(i as f64 * step) as usize]).collect();
    }
    let (mut vc, mut vr) = (vec![], vec![]);
    for (t, f0) in voiced {
        if let Some((c, r)) = h1a3_frame(s, &fm, t, f0, dur, fs) {
            if c.is_finite() {
                vc.push(c);
            }
            if r.is_finite() {
                vr.push(r);
            }
        }
    }
    let h1a3c = if vc.is_empty() { None } else { Some(np_mean(&vc)) };
    let h1a3 = if vr.is_empty() { None } else { Some(np_mean(&vr)) };
    let (c, v) = ltas_db(s, 100.0);
    let (mut fl, mut vl) = (vec![], vec![]);
    for f in (100..=5000).step_by(100) {
        let x = if c.is_empty() { f64::NAN } else { interp(f as f64, &c, &v) };
        if x.is_finite() {
            fl.push(f as f64);
            vl.push(x);
        }
    }
    let tilt = if fl.len() >= 4 { Some(slope(&fl, &vl) * 1000.0) } else { None };
    json!({"h1a3c_db": clean(h1a3c), "h1a3_db": clean(h1a3), "tilt_db_khz": clean(tilt)})
}

// --------------------------------------------------------------------- formants ---
fn vowel_formants(s: &Sound, cp: &CleanPitch) -> (Option<f64>, Option<f64>, Option<f64>, Value, Value) {
    let voiced_idx: Vec<usize> = (0..cp.f0.len()).filter(|&i| cp.f0[i] > 0.0).collect();
    if voiced_idx.is_empty() {
        return (None, None, None, Value::Null, Value::Null);
    }
    let (int_ts, int_vals) = intensity(s, PITCH_FLOOR, 0.0);
    let int_max = int_vals.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let loud_floor = int_max - 10.0;
    let int_at = |t: f64| int_vals[searchsorted(&int_ts, t).min(int_vals.len() - 1)];
    let mut cand: Vec<f64> =
        voiced_idx.iter().map(|&i| cp.times[i]).filter(|&t| int_at(t) >= loud_floor).collect();
    let max_frames = 300;
    if cand.len() > max_frames {
        let step = cand.len() as f64 / max_frames as f64;
        cand = (0..max_frames).map(|k| cand[(k as f64 * step) as usize]).collect();
    }
    let measure = |ceiling: f64| -> [Vec<f64>; 3] {
        let fm = Fmt::new(s, ceiling);
        let mut rows = vec![];
        'outer: for &t in &cand {
            let mut vals = [0.0; 3];
            for n in 1..=3 {
                let v = fm.value(n, t);
                if v.is_nan() || v <= 0.0 {
                    continue 'outer;
                }
                vals[n - 1] = v;
            }
            if !(250.0..=1000.0).contains(&vals[0]) {
                continue;
            }
            rows.push(vals);
        }
        let mut out: [Vec<f64>; 3] = [vec![], vec![], vec![]];
        let mut prev: Option<f64> = None;
        for r in rows {
            if let Some(p) = prev {
                if (r[1] - p).abs() > 150.0 {
                    prev = Some(r[1]);
                    continue;
                }
            }
            for n in 0..3 {
                out[n].push(r[n]);
            }
            prev = Some(r[1]);
        }
        out
    };
    let mut best: Option<[Vec<f64>; 3]> = None;
    let mut best_ceiling = FORMANT_CEILING;
    let mut best_spread = f64::INFINITY;
    let mut by = Map::new();
    for ceiling in [FORMANT_CEILING, 5000.0] {
        let fv = measure(ceiling);
        let mut m = Map::new();
        for n in 0..3 {
            let v = if fv[n].is_empty() { None } else { clean(Some(median(&fv[n]))) };
            m.insert(format!("f{}_hz", n + 1), num(v));
        }
        by.insert(format!("{}", ceiling as i64), Value::Object(m));
        if fv[1].len() < 5 {
            continue;
        }
        let spread = stdev(&fv[1], true);
        if spread < best_spread {
            best_spread = spread;
            best = Some(fv);
            best_ceiling = ceiling;
        }
    }
    let best = best.unwrap_or_else(|| measure(FORMANT_CEILING));
    let m = |n: usize| if best[n].is_empty() { None } else { Some(median(&best[n])) };
    (m(0), m(1), m(2), json!(best_ceiling as i64), Value::Object(by))
}

fn pitch_stats(cp: &CleanPitch) -> Value {
    let v = cp.voiced();
    if v.len() < 2 {
        return json!({"mean_hz": null, "median_hz": null, "min_hz": null, "max_hz": null, "range_hz": null, "sd_hz": null});
    }
    let (p5, p95) = (percentile(&v, 5.0), percentile(&v, 95.0));
    let mn = v.iter().copied().fold(f64::INFINITY, f64::min);
    let mx = v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    json!({
        "mean_hz": clean(Some(np_mean(&v))),
        "median_hz": clean(Some(median(&v))),
        "min_hz": clean(Some(p5)),
        "max_hz": clean(Some(p95)),
        "range_hz": clean(Some(p95 - p5)),
        "sd_hz": clean(Some(np_std(&v, 1))),
        "abs_min_hz": clean(Some(mn)),
        "abs_max_hz": clean(Some(mx)),
        "ignored_pct": cp.rejected_pct(),
        "range_method": "p5-p95, cleaned",
    })
}

/// analyze.analyze: the summary metrics for the dashboard cards.
pub fn analyze_metrics(s: &Sound, cp: &CleanPitch) -> Value {
    let (f1, f2, f3, ceiling, by) = vowel_formants(s, cp);
    let hnr = Harmonicity::from_sound_cc(s, 0.01, PITCH_FLOOR, 0.1, 1.0).get_mean(0.0, 0.0);
    let pp = s.to_point_process_periodic_cc(cp.floor, cp.ceiling);
    let jitter = pp.get_jitter_local(0.0, 0.0, 0.0001, 0.02, 1.3);
    let shimmer = pp.get_shimmer(s, 0.0, 0.0, 0.0001, 0.02, 1.3, 1.6).local;
    let it = Intensity::from_sound(s, PITCH_FLOOR, 0.0, true);
    let mean_int = it.get_average(0.0, 0.0, IntensityAveraging::Energy);
    let min_int = it.get_minimum(0.0, 0.0, PeakInterpolation::Parabolic);
    let max_int = it.get_maximum(0.0, 0.0, PeakInterpolation::Parabolic);
    json!({
        "duration_s": clean(Some(s.duration())),
        "pitch": pitch_stats(cp),
        "formants": {
            "f1_hz": clean(f1), "f2_hz": clean(f2), "f3_hz": clean(f3),
            "ceiling_hz": ceiling, "by_ceiling": by,
        },
        "voice_quality": {
            "hnr_db": clean(hnr),
            "jitter_pct": clean(jitter.filter(|x| !x.is_nan()).map(|x| x * 100.0)),
            "shimmer_pct": clean(shimmer.filter(|x| !x.is_nan()).map(|x| x * 100.0)),
        },
        "intensity": {"mean_db": clean(mean_int), "min_db": clean(min_int), "max_db": clean(max_int)},
        "weight": spectral_weight(s, cp),
        "analysis_version": ANALYSIS_VERSION,
    })
}

// --------------------------------------------------------------------- register ---
pub fn ending_kind(drop_st: Option<f64>, creaky: bool) -> Option<&'static str> {
    if creaky {
        return Some("creak");
    }
    let d = drop_st?;
    Some(if d >= ENDING_RISE_ST {
        "rise"
    } else if d > ENDING_LEVEL_ST {
        "level"
    } else if d >= ENDING_SOFT_ST {
        "soft"
    } else {
        "drop"
    })
}

/// analyze.register_from_frames: per-phrase + headline register numbers.
pub fn register_from_frames(times: &[f64], hz: &[Option<f64>], spans: &[(f64, f64)], floor: f64) -> (Vec<Value>, Value) {
    let voiced: Vec<(f64, f64)> = times
        .iter()
        .zip(hz)
        .filter_map(|(&t, h)| match h {
            Some(h) if *h > 0.0 => Some((t, *h)),
            _ => None,
        })
        .collect();
    let mut phrases: Vec<Value> = vec![];
    let mut bins = [[0usize; 2]; 3]; // onset, mid, offset: [sub, total]
    let mut arc: [Vec<f64>; 3] = [vec![], vec![], vec![]];
    let mut creaky: Vec<f64> = vec![];
    let mut endings = vec![];
    let mut drops = vec![];
    let mut n_creaky = 0;
    let mut landed = 0;
    let names = ["rise", "level", "soft", "drop", "creak"];
    let mut kinds = [0i64; 5];
    for &(t0, t1) in spans {
        let pv: Vec<(f64, f64)> = voiced.iter().copied().filter(|&(t, _)| t0 <= t && t <= t1).collect();
        if pv.is_empty() {
            continue;
        }
        let pm = median(&pv.iter().map(|x| x.1).collect::<Vec<_>>());
        let last_t = pv[pv.len() - 1].0;
        let crash: Vec<(f64, f64)> =
            pv.iter().copied().filter(|&(t, h)| last_t - t <= CREAK_WINDOW_S && h < CREAK_RATIO * pm).collect();
        creaky.extend(crash.iter().map(|x| x.0));
        let mut eff: Vec<(f64, f64)> = pv.iter().copied().filter(|x| !crash.contains(x)).collect();
        if eff.is_empty() {
            eff = pv.clone();
        }
        let dur = if t1 - t0 != 0.0 { t1 - t0 } else { 1e-9 };
        let (e0, e1) = (eff[0].0, eff[eff.len() - 1].0);
        let mut onset_w: Vec<f64> = eff.iter().filter(|&&(t, _)| t - e0 <= 0.08).map(|x| x.1).collect();
        if onset_w.is_empty() {
            onset_w = vec![eff[0].1];
        }
        let mut offset_w: Vec<f64> = eff.iter().filter(|&&(t, _)| e1 - t <= 0.12).map(|x| x.1).collect();
        if offset_w.is_empty() {
            offset_w = vec![eff[eff.len() - 1].1];
        }
        let onset_hz = fmean(&onset_w);
        let offset_hz = fmean(&offset_w);
        let ending_hz = median(&eff.iter().filter(|&&(t, _)| e1 - t <= ENDING_WINDOW_S).map(|x| x.1).collect::<Vec<_>>());
        let hzs: Vec<f64> = eff.iter().map(|x| x.1).collect();
        let mut middle: Vec<f64> = eff
            .iter()
            .filter(|&&(t, _)| {
                let r = (t - t0) / dur;
                1.0 / 3.0 <= r && r <= 2.0 / 3.0
            })
            .map(|x| x.1)
            .collect();
        if middle.is_empty() {
            middle = hzs.clone();
        }
        let drop_st = hz_to_st(ending_hz) - hz_to_st(median(&middle));
        let kind = ending_kind(Some(drop_st), !crash.is_empty());
        let mn = pv.iter().map(|x| x.1).fold(f64::INFINITY, f64::min);
        let sub = hzs.iter().filter(|&&h| h < floor).count();
        if offset_hz >= floor {
            landed += 1;
        }
        phrases.push(json!({
            "start": py_round(t0, 3),
            "end": py_round(t1, 3),
            "onset_hz": py_round(onset_hz, 1),
            "offset_hz": py_round(offset_hz, 1),
            "ending_hz": py_round(ending_hz, 1),
            "min_hz": py_round(mn, 1),
            "started_in_register": onset_hz >= floor,
            "ended_in_register": offset_hz >= floor,
            "creaky_end": !crash.is_empty(),
            "ending_drop_st": py_round(drop_st, 1),
            "ending_kind": kind,
            "ended_ok": kind != Some("drop"),
            "sub_register_pct": py_round(100.0 * sub as f64 / hzs.len() as f64, 1),
        }));
        if !crash.is_empty() {
            n_creaky += 1;
        }
        for &(t, h) in &eff {
            let rel = (t - t0) / dur;
            let b = if rel < 1.0 / 3.0 { 0 } else if rel < 2.0 / 3.0 { 1 } else { 2 };
            bins[b][1] += 1;
            if h < floor {
                bins[b][0] += 1;
            }
            if eff.len() >= MIN_ARC_FRAMES {
                arc[b].push(h);
            }
        }
        if eff.len() >= MIN_ARC_FRAMES {
            endings.push(ending_hz);
            drops.push(hz_to_st(ending_hz) - hz_to_st(median(&hzs)));
            let k = names.iter().position(|&n| Some(n) == kind).unwrap_or(1);
            kinds[k] += 1;
        }
    }
    let pct = |b: [usize; 2]| if b[1] > 0 { json!(py_round(100.0 * b[0] as f64 / b[1] as f64, 1)) } else { Value::Null };
    let med = |xs: &[f64]| if xs.is_empty() { Value::Null } else { json!(py_round(median(xs), 1)) };
    let all_hz: Vec<f64> = voiced.iter().filter(|(t, _)| !creaky.contains(t)).map(|x| x.1).collect();
    let in_reg: Vec<f64> = all_hz.iter().copied().filter(|&h| h >= floor).collect();
    let sd = |xs: &[f64]| if xs.len() >= 2 { clean(Some(stdev(&xs.iter().map(|&h| hz_to_st(h)).collect::<Vec<_>>(), false))) } else { None };
    let total: i64 = kinds.iter().sum();
    let mut kind_map = Map::new();
    for (i, n) in names.iter().enumerate() {
        kind_map.insert(n.to_string(), json!(kinds[i]));
    }
    let headline = json!({
        "v": REGISTER_VERSION,
        "floor_hz": floor,
        "in_register_pct": if all_hz.is_empty() { Value::Null } else { json!(py_round(100.0 * in_reg.len() as f64 / all_hz.len() as f64, 1)) },
        "semitones_sd": sd(&all_hz),
        "in_register_semitones_sd": sd(&in_reg),
        "onset_sub_pct": pct(bins[0]),
        "mid_sub_pct": pct(bins[1]),
        "offset_sub_pct": pct(bins[2]),
        "phrases_landed_pct": if phrases.is_empty() { Value::Null } else { json!(py_round(100.0 * landed as f64 / phrases.len() as f64, 0) as i64) },
        "n_phrases": phrases.len(),
        "arc_onset_hz": med(&arc[0]),
        "arc_mid_hz": med(&arc[1]),
        "arc_end_hz": med(&arc[2]),
        "ending_hz": med(&endings),
        "ending_drop_st": if drops.is_empty() { Value::Null } else { json!(py_round(fmean(&drops), 1)) },
        "creaky_endings": n_creaky,
        "ending_kinds": Value::Object(kind_map),
        "endings_ok_pct": if total > 0 { json!(py_round(100.0 * (total - kinds[3]) as f64 / total as f64, 0) as i64) } else { Value::Null },
    });
    (phrases, headline)
}

/// analyze.analyze_register: (detail, headline).
pub fn analyze_register(s: &Sound, floor: f64, cp: &CleanPitch) -> (Value, Value) {
    let frames_t: Vec<f64> = cp.times.iter().map(|&t| py_round(t, 3)).collect();
    let frames_hz: Vec<Option<f64>> = cp.f0.iter().map(|&h| if h > 0.0 { Some(py_round(h, 1)) } else { None }).collect();
    let spans = sounding_spans(s, PITCH_FLOOR);
    let (phrases, headline) = register_from_frames(&frames_t, &frames_hz, &spans, floor);
    let detail = json!({
        "register_floor_hz": floor,
        "semitone_ref_hz": SEMITONE_REF,
        "duration_s": py_round(s.duration(), 2),
        "time_step": 0.01,
        "frames": {"t": frames_t, "hz": frames_hz},
        "phrases": phrases,
        "summary": headline.clone(),
    });
    (detail, headline)
}

/// Everything analyze_into stores for one take: {metrics, register, detail}.
pub fn analyze_take(samples: Vec<f64>, sample_rate: f64, floor: f64) -> Value {
    let s = Sound::from_samples_owned(samples, sample_rate);
    let cp = clean_pitch(&s);
    let metrics = analyze_metrics(&s, &cp);
    let (detail, register) = analyze_register(&s, floor, &cp);
    json!({"metrics": metrics, "register": register, "detail": detail})
}

// ------------------------------------------------------------------------- live ---
/// analyze.live_frame: numbers for the newest moment of a ~0.6 s rolling window.
pub fn live_frame(samples: Vec<f64>, sr: f64, ceiling: f64, step_s: f64, ref_db: Option<f64>) -> Value {
    let mut out = json!({"dur": 0.0, "frames": [], "f0": null, "f1": null, "f2": null, "f3": null,
                         "h1a3c": null, "db": null, "voiced": false});
    if samples.len() < (0.12 * sr) as usize {
        return out;
    }
    let s = Sound::from_samples_owned(samples, sr);
    let dur = s.duration();
    out["dur"] = json!(py_round(dur, 3));
    let cp = clean_pitch(&s);
    let times = cp.times.clone();
    let mut f0 = cp.f0.clone();
    let (its, ivs) = intensity(&s, 75.0, PITCH_TIME_STEP);
    if ivs.is_empty() {
        return out;
    }
    let mut peak = ivs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if let Some(r) = ref_db.filter(|r| r.is_finite()) {
        let gate = peak.max(r) - LOUDNESS_GATE_DB;
        for i in 0..times.len() {
            if interp(times[i], &its, &ivs) < gate {
                f0[i] = 0.0;
            }
        }
        peak = peak.max(r);
    }
    let db_at = |t: f64| ivs[searchsorted(&its, t).min(ivs.len() - 1)];
    let mut frames = vec![];
    for (&t, &f) in times.iter().zip(&f0) {
        if t >= dur - step_s - 1e-9 {
            frames.push(json!({"dt": py_round(t - dur, 3),
                               "f0": if f > 0.0 { json!(py_round(f, 1)) } else { Value::Null },
                               "db": py_round(db_at(t), 1)}));
        }
    }
    out["frames"] = Value::Array(frames);
    out["db"] = json!(py_round(db_at(dur - 0.03), 1));
    let recent: Vec<(f64, f64)> =
        times.iter().zip(&f0).filter(|(&t, &f)| f > 0.0 && t >= dur - LIVE_RECENT_S).map(|(&t, &f)| (t, f)).collect();
    if recent.is_empty() {
        return out;
    }
    out["voiced"] = json!(true);
    out["f0"] = json!(py_round(median(&recent.iter().map(|x| x.1).collect::<Vec<_>>()), 1));
    let fm = Fmt::new(&s, ceiling);
    let mut fv: [Vec<f64>; 3] = [vec![], vec![], vec![]];
    let mut prev_f2: Option<f64> = None;
    for &(t, _) in &recent {
        if db_at(t) < peak - 10.0 {
            continue;
        }
        let vals = [fm.value(1, t), fm.value(2, t), fm.value(3, t)];
        if vals.iter().any(|v| v.is_nan() || *v <= 0.0) || !(250.0..=1000.0).contains(&vals[0]) {
            continue;
        }
        let steady = prev_f2.map_or(true, |p| (vals[1] - p).abs() <= 150.0);
        prev_f2 = Some(vals[1]);
        if !steady {
            continue;
        }
        for n in 0..3 {
            fv[n].push(vals[n]);
        }
    }
    for n in 0..3 {
        if !fv[n].is_empty() {
            out[format!("f{}", n + 1)] = json!(py_round(median(&fv[n]), 1));
        }
    }
    let stride = 1usize.max(recent.len() / 4);
    let picks: Vec<(f64, f64)> = recent.iter().copied().step_by(stride).take(4).collect();
    let mut ws = vec![];
    for (t, f) in picks {
        if let Some((c, _)) = h1a3_frame(&s, &fm, t, f, dur, sr) {
            if c.is_finite() {
                ws.push(c);
            }
        }
    }
    if !ws.is_empty() {
        out["h1a3c"] = json!(py_round(np_mean(&ws), 2));
    }
    out
}
