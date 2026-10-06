# PyInstaller spec for the Voice Garden analysis server (used by the desktop app).
# Build:  uv run --with pyinstaller pyinstaller voice-garden-server.spec --noconfirm \
#             --distpath build/pyinstaller --workpath build/pyinstaller-work
# NOTE: the result bundles Praat/parselmouth (GPLv3) and ffmpeg, so any copy you
# distribute is covered by the GPLv3 (see README).
import imageio_ffmpeg
from PyInstaller.utils.hooks import collect_submodules

ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()

a = Analysis(
    ["server.py"],
    pathex=["."],
    binaries=[(ffmpeg, "imageio_ffmpeg/binaries")],
    datas=[],
    hiddenimports=[
        *collect_submodules("uvicorn"),
        "multipart",
        "python_multipart",
        "certifi",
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
