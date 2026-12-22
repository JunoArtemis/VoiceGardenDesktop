//! Test CLI for the parity check against analyze.py.
//!   vg-analyze take <file.wav> [floor]            → {metrics, register, detail}
//!   vg-analyze live <file.wav>                    → Live frames over the clip, the
//!                                                   way scripts/engine_parity.py feeds them
use praatfan_core::Sound;
use serde_json::json;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: vg-analyze take|live <file.wav> [floor]");
        std::process::exit(2);
    }
    let s = Sound::from_file(&args[2]).expect("couldn't read audio");
    match args[1].as_str() {
        "take" => {
            let floor: f64 = args.get(3).map(|x| x.parse().unwrap()).unwrap_or(165.0);
            let t0 = Instant::now();
            let mut out = vg_engine::analyze_take(s.samples().to_vec(), s.sample_rate(), floor);
            out["secs"] = json!(t0.elapsed().as_secs_f64());
            println!("{}", out);
        }
        "live" => {
            let x16 = s.resample(16000.0);
            let x = x16.samples();
            let sr = 16000.0;
            let mut ref_db: Option<f64> = None;
            let mut out = vec![];
            let t0 = Instant::now();
            let mut end = 0.6f64;
            let n = x.len() as f64 / sr;
            let mut k = 0usize;
            while end < n {
                let a = ((end - 0.6) * sr) as usize;
                let b = (end * sr) as usize;
                // the same int16 round trip the Python feeds (Live audio arrives as PCM16)
                let seg: Vec<f64> = x[a..b.min(x.len())]
                    .iter()
                    .map(|&v| ((v * 32767.0) as i16) as f64 / 32767.0)
                    .collect();
                let r = vg_engine::live_frame(seg, sr, 5500.0, 0.25, ref_db);
                if let Some(db) = r["db"].as_f64() {
                    ref_db = Some(ref_db.map_or(db, |p: f64| p.max(db)));
                }
                out.push(json!({"f0": r["f0"], "f1": r["f1"], "f2": r["f2"], "h1a3c": r["h1a3c"], "voiced": r["voiced"]}));
                k += 1;
                end = 0.6 + k as f64 * 0.25;
            }
            let ms = 1000.0 * t0.elapsed().as_secs_f64() / out.len().max(1) as f64;
            println!("{}", json!({"live": out, "ms_live": ms}));
        }
        _ => {
            eprintln!("unknown mode");
            std::process::exit(2);
        }
    }
}
