# PyInstaller spec for the Voice Garden analysis server (used by the desktop app).
# Build:  uv run --with pyinstaller pyinstaller voice-garden-server.spec --noconfirm \
#             --distpath build/pyinstaller --workpath build/pyinstaller-work
# NOTE: the result bundles praatfan-gpl and Praat/parselmouth (both GPLv3) and ffmpeg, so any copy you
# distribute is covered by the GPLv3 (see README).
import imageio_ffmpeg
from PyInstaller.utils.hooks import collect_all, collect_submodules

ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
# on-device speech recognition (sherpa-onnx + ONNX Runtime); the model itself is
# downloaded by the app on first use, not bundled
sherpa_datas, sherpa_bins, sherpa_hidden = collect_all("sherpa_onnx")
sherpa_datas = [d for d in sherpa_datas if "/include/" not in d[0].replace("\\", "/")]
# the compiled libraries come from the separate sherpa-onnx-core package; if
# it's missing the app silently loses speech recognition, so fail the build
if not any("onnxruntime" in src.lower() for src, _ in sherpa_bins):
    raise SystemExit("sherpa-onnx-core (ONNX Runtime) is missing from the environment — run `uv sync` and rebuild")

a = Analysis(
    ["server.py"],
    pathex=["."],
    binaries=[(ffmpeg, "imageio_ffmpeg/binaries"), *sherpa_bins],
    datas=[*sherpa_datas],
    hiddenimports=[
        *collect_submodules("uvicorn"),
        "multipart",
        "python_multipart",
        "certifi",
        *sherpa_hidden,
        # the analysis engines (praat_engine.py picks one at run time)
        "praatfan_gpl",
        "parselmouth",
    ],
    excludes=["tkinter", "matplotlib", "IPython", "pytest"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="voice-garden-server",
    console=True,
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="voice-garden-server", upx=False)
