#!/usr/bin/env bash
# Rebuild the browser engine into dashboard-react/src/engine/pkg/ (committed, so the
# app builds without Rust). Needs: rustup target add wasm32-unknown-unknown, and
# cargo install wasm-bindgen-cli --version 0.2.130 (must match Cargo.toml).
set -euo pipefail
cd "$(dirname "$0")"
cargo build --profile wasm --target wasm32-unknown-unknown --lib
out=../dashboard-react/src/engine/pkg
rm -rf "$out"
wasm-bindgen --target web --out-dir "$out" target/wasm32-unknown-unknown/wasm/vg_engine.wasm
echo "built $(du -h "$out/vg_engine_bg.wasm" | cut -f1) → $out"
