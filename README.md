# PicVirac

A cross-platform desktop photo editor (Windows, macOS, Linux) with on-device AI. No photo ever leaves your computer.

## Features

- **Editor**: layers with 16 blend modes, opacity and paintable masks; exposure, contrast, highlights/shadows, temperature/tint, vibrance/saturation, vignette; tone curves (RGB + per channel); 8-band HSL; presets; crop/rotate/flip; undo/redo history (100 steps); JPEG/PNG/WebP export that keeps EXIF while stripping GPS.
- **Face detection**: [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) (MIT) via ONNX Runtime. Blur faces, crop to a face, count faces.
- **Duplicate finder** that compares photos by content:
  - exact copies: SHA-256
  - near duplicates (resized, re-compressed, converted): 64-bit DCT perceptual hash
  - visually similar (crops, edits, bursts): [CLIP ViT-B/32](https://huggingface.co/Xenova/clip-vit-base-patch32) image embeddings
  
  Results are cached, the best copy (resolution, sharpness) is suggested, and the rest can be moved to the Trash/Recycle Bin.
- **Inspector**: every EXIF/GPS/IPTC/XMP/ICC field, histogram, dominant colors, sharpness, face count; save copies without GPS or without any metadata.

## Data folder

PicVirac stores its dependent files (AI models, scan cache, settings) in a folder you choose:

- **Windows**: the installer has a "Data folder" page.
- **macOS / Linux**: the app asks on first launch.
- It can be changed later in **Settings** (existing files are moved).

The chosen path is recorded in `datadir.txt` inside the OS app-data folder (`%APPDATA%\PicVirac`, `~/Library/Application Support/PicVirac`, `~/.config/PicVirac`).

AI models are downloaded once (YuNet 0.2 MB, CLIP 89 MB), checked against SHA-256, and then work fully offline.

## Download

Every push builds installers with GitHub Actions (**Actions → Build installers → Artifacts**):

| OS | File |
|---|---|
| Windows | `PicVirac-<version>-win-x64.exe` (NSIS installer) |
| macOS | `PicVirac-<version>-mac-arm64.dmg` (Apple Silicon), `…-mac-x64.dmg` (Intel) |
| Linux | `PicVirac-<version>-linux-x86_64.AppImage` |

The builds are not code-signed. On macOS, right-click the app → **Open** the first time (or **System Settings → Privacy & Security → Open Anyway**). On Windows, click **More info → Run anyway** in SmartScreen.

## Development

Requires Node.js 20+.

```bash
npm install
npm run dev        # Vite + Electron with hot reload
npm run build      # typecheck + bundle
npm run dist:win   # or dist:mac / dist:linux, output in release/
```

macOS installers must be built on macOS and Windows installers on Windows (or via the GitHub Actions workflow).

### Layout

| Path | Purpose |
|---|---|
| `src/main` | Electron main process: data folder, model downloads, file system IPC, `pvfile://` protocol |
| `src/preload` | Typed, sandboxed bridge (`window.picvirac`) |
| `src/renderer/editor` | Document model, render pipeline, history, editor UI |
| `src/renderer/ai` | YuNet, CLIP and perceptual hash running in Web Workers (onnxruntime-web, WASM) |
| `src/renderer/duplicates` | Folder scan and duplicate grouping UI |
| `src/renderer/metadata` | Inspector |
| `build/installer.nsh` | NSIS data-folder page |

## License

MIT. Model licenses: YuNet (MIT), CLIP (MIT).
