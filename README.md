<img src="assets/logo.svg" alt="Paint Studio logo" width="56" height="56" />

# Paint Studio (`agy-paint-studio`)

Paint Studio is an Antigravity side-pane MCP App for multi-layer drawing, PSD editing, and Gemini image edits.

## Install and quickstart

Paint Studio ships with a prebuilt single-file UI (`dist/index.html`) and bundled MCP server (`dist/server.mjs`). You do not need `npm install` or a build step to run the plugin.

### Install with Antigravity CLI

```bash
agy plugin install https://github.com/danicat/agy-paint-studio
```

### Install manually

Clone the repository into your global or workspace plugins folder:

```bash
git clone https://github.com/danicat/agy-paint-studio.git ~/.gemini/config/plugins/agy-paint-studio
```

For project-only use, place the folder at `.agents/plugins/agy-paint-studio` in your repository root.

### Launch in a conversation

1. Open **Customizations** in the left sidebar (or run `/plugin` in chat) and make sure **Paint Studio** is enabled.
2. Click **+** in the side pane and choose **Paint Studio**, or ask your agent to open it with `open_paint_studio`.
3. Draw on the canvas, then click **Attach** (`⇧⌘↵`) or **Send** (`⌘↵`) in the bottom **Agent Dock** to share the flattened PNG or marquee selection with your coding agent.

Paint Studio ships with zero bundled skills and no `/paint-studio` slash launcher. The `open_paint_studio` tool lives directly on the MCP server.

---

## Workspace layout

Paint Studio uses a four-zone layout built to fit narrow side panes (`380px` to `500px`) without horizontal clipping:

1. **Top bar**: Pastel app logo, active filename, and icon buttons for Undo, Redo, Canvas (`⌘N`), Open (`⌘O`), Layers, Save (`⌘S`), Fullscreen (when supported by the host), and Settings (`⌘,`).
2. **Tool strip**: Active tool size, opacity, quick color swatches, and a toggle (`R`) for the collapsible **Local Gemini Refine** strip.
3. **Canvas stage**: Left vertical tool palette with custom SVG icons and tooltips, plus a full-height canvas. Inline drawers handle **Canvas** (resize, new blank canvas, flatten, clear layer), **Layers** (with inline rename), **Open File**, and **Save & Export** with a workspace folder picker.
4. **Agent Dock**: Bottom bar dedicated to the coding agent. It shows a live `Canvas` PNG thumbnail chip, an optional `Selection` chip when a marquee is active, and a note box. Click **Attach** (`⇧⌘↵`) to queue context for your next message with a **Clear** banner, or **Send** (`⌘↵`) to send a plain-text envelope (`File:`, `Resource:`, `Target:`) right away without clearing attached items.

---

## Configuration

Settings follow a strict three-layer split so credentials stay outside the UI iframe:

| Layer | Stored in | What it controls |
| :--- | :--- | :--- |
| **Environment (read-only)** | `mcp_config.json` `env` or shell ADC | Gemini auth provider, GCP project, and refinement model (`Settings` shows live detected status and never edits keys). |
| **Workspace** | Settings (`⌘,`) and Save drawer | Default export folder (via folder picker), default new canvas size, and automatic unsaved draft recovery (`${PLUGIN_DATA}/draft/`). |
| **Local UI** | `${PLUGIN_DATA}/preferences.json` | Theme (`Follow Host`, `Light`, `Dark`), brush size, opacity, foreground and background colors, and recent files. |

### Optional Gemini image refinement auth

Local refinement calls `gemini-3.1-flash-lite-image` using either a Gemini API key or Google Cloud Application Default Credentials (ADC). Set `MODEL` to override the model name.

```bash
# Option A: Gemini API key (Google AI Studio)
export GEMINI_API_KEY="your-gemini-api-key"

# Option B: Google Cloud Vertex AI (ADC)
gcloud auth application-default login
export GOOGLE_CLOUD_PROJECT="your-gcp-project-id"
export GOOGLE_CLOUD_LOCATION="global"
```

---

## Shortcuts and presets

### Keyboard shortcuts

| Key | Action |
| :--- | :--- |
| `V` | Marquee select, move, cut, copy, or paste |
| `B` / `P` / `E` | Brush / Pixel pencil / Eraser |
| `U` / `O` / `L` / `A` | Rectangle / Ellipse / Line / Arrow |
| `T` / `G` / `I` | Text / Paint bucket / Eyedropper |
| `H` / `Space` | Pan canvas (scroll to zoom) |
| `R` | Toggle Local Gemini Refine strip |
| `X` | Swap foreground and background colors |
| `[` / `]` | Decrease / increase active tool size |
| `⌘Z` / `⇧⌘Z` | Undo / Redo (`Ctrl+Z` / `Ctrl+Y` also work) |
| `⌘V` / `Ctrl+V` | Paste onto active layer (or drag and drop onto canvas) |
| `⇧⌘V` / `Ctrl+Shift+V` | Paste image or selection as a new layer |
| `⌘N` / `⌘O` | Canvas size & new blank canvas / Open file |
| `⌘S` / `⇧⌘E` | Save PSD / Export image |
| `⌘,` | Open Settings |
| `⌘↵` / `⇧⌘↵` | Send to agent / Attach to next turn (in Agent Dock) |
| `⌘0` / `⌘9` | Zoom 100% / Fit canvas to viewport |
| `⌫` | Clear active selection or layer |

### Local Gemini refine presets

Open the refine strip in Zone 2 (`R`), pick a preset or type a custom instruction, and click **Refine** (`Enter`). The refined image arrives as a new layer so your original drawing stays intact.

| Preset | Output style |
| :--- | :--- |
| **Beautify** | Turns rough sketches into finished illustrations |
| **Notes** | Applies handwritten or typed redlines and removes markup |
| **Watercolor** | Wet-on-wet watercolor on textured paper |
| **Concept** | Digital concept art with dramatic lighting |
| **Vector** | Clean geometric flat vector illustration |
| **Pixel** | 16-bit sprite pixel art |
| **3D Clay** | Studio-lit miniature clay sculpture |
| **Anime** | Cel-shaded anime linework and shading |

---

## Development and testing

Only contributors changing TypeScript (`src/`) or MCP server code (`server/`) need local dev dependencies:

```bash
npm install
npm run typecheck
npm run build
npm test
agy plugin validate --strict .
```

`npm run build` bundles the single-file UI (`dist/index.html`) and standalone Node MCP server (`dist/server.mjs`). For fast UI iteration, set `PAINT_STUDIO_APP_HTML=/path/to/dist/index.html`. After rebuilding `dist/server.mjs`, restart `agy-paint-studio_paint-studio` in **MCP Servers** settings or via `RefreshMcpServers`.

---

## Project structure

```text
agy-paint-studio/
├── plugin.json             # Plugin manifest, version, and logo path
├── mcp_config.json         # Stdio MCP server config (${PLUGIN_ROOT}, ${PLUGIN_DATA})
├── assets/logo.svg         # Pastel palette plugin icon
├── dist/
│   ├── index.html          # Single-file MCP App UI bundle (ui://paint-studio/app.html)
│   └── server.mjs          # Bundled MCP server + loopback binary HTTP server
├── server/
│   ├── index.mjs           # MCP tools, ui:// & paint-studio://staged/{id} resources
│   ├── lib/                # Logger, tokenized loopback transfer, preferences & storage
│   └── services/gemini.mjs # Gemini / Vertex AI refine service and live auth detection
├── src/                    # Canvas engine, PSD parser, ext-apps bridge, 4-zone UI
└── tests/                  # Node test suites (tools, PSD, Gemini, Agent Dock, MCP server)
```

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for details.

This is not an officially supported Google product.

---

<p align="center">
  <a href="https://github.com/danicat/speedgrapher">← Speedgrapher</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://danicat.dev">=^.^= Cat-Verse Plugins</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://github.com/danicat/agy-game-studio">Game Studio →</a>
</p>
