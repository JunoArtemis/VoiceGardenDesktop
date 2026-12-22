//! Voice Garden's voice analysis in Rust: a port of analyze.py on praatfan-core-rs
//! (praatfan-gpl), so the browser (WebAssembly) and Android run the same numbers as
//! the desktop. `scripts/engine_parity.py --rust` checks it against the Python.
//!
//! The functions return JSON values shaped exactly like analyze.py's output.

pub mod analysis;
pub mod stats;

pub use analysis::{analyze_take, live_frame, register_from_frames};

#[cfg(target_arch = "wasm32")]
mod wasm {
    use wasm_bindgen::prelude::*;

    /// Full take analysis → JSON string {metrics, register, detail}.
    #[wasm_bindgen(js_name = analyzeTake)]
    pub fn analyze_take(samples: &[f64], sample_rate: f64, floor: f64) -> String {
        super::analyze_take(samples.to_vec(), sample_rate, floor).to_string()
    }

    /// One Live frame from the newest ~0.6 s of mic audio → JSON string.
    /// `ref_db` < -1000 means "none".
    #[wasm_bindgen(js_name = liveFrame)]
    pub fn live_frame(samples: &[f64], sample_rate: f64, ceiling: f64, step_s: f64, ref_db: f64) -> String {
        let r = if ref_db > -1000.0 { Some(ref_db) } else { None };
        super::live_frame(samples.to_vec(), sample_rate, ceiling, step_s, r).to_string()
    }

    /// Register numbers from stored frames (a new floor needs no audio).
    /// `frames_hz`: NaN = unvoiced. `spans`: flat [start, end, start, end, …].
    /// Returns JSON [phrases, headline].
    #[wasm_bindgen(js_name = registerFromFrames)]
    pub fn register_from_frames(times: &[f64], frames_hz: &[f64], spans: &[f64], floor: f64) -> String {
        let hz: Vec<Option<f64>> = frames_hz.iter().map(|&h| if h.is_nan() { None } else { Some(h) }).collect();
        let sp: Vec<(f64, f64)> = spans.chunks(2).filter(|c| c.len() == 2).map(|c| (c[0], c[1])).collect();
        let (p, h) = super::register_from_frames(times, &hz, &sp, floor);
        serde_json::json!([p, h]).to_string()
    }

    /// Praat's FFT-based resampling (what the desktop does before Live analysis).
    #[wasm_bindgen]
    pub fn resample(samples: &[f64], sample_rate: f64, new_rate: f64) -> Vec<f64> {
        praatfan_core::Sound::from_samples_owned(samples.to_vec(), sample_rate).resample(new_rate).samples().to_vec()
    }

    #[wasm_bindgen(js_name = engineVersion)]
    pub fn engine_version() -> String {
        format!("vg-engine {} (praatfan-core-rs 0.2.0)", env!("CARGO_PKG_VERSION"))
    }
}
