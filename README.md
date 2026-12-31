# dsh-image-preview

> [中文版](./README.zh.md)

**Non-intrusive zoom, pan, and rotate enhancement for dsh (DeepSeek Harness) official `ImageLightbox`.**

dsh `0.3.x / 0.4.x` already ships native session thumbnails, context menus (copy image / download / save as / open with app), image drag-out export, and a zoomable sidebar image previewer—while the session `ImageLightbox` modal still lacks zoom, pan, and rotation. Instead of shadowing any slots or hijacking clicks, this plugin **observes and enhances the official `ImageLightbox` directly**, keeping every native feature intact.

## Features

| | |
| --- | --- |
| 🔎 **Smooth zoom** | Toolbar `−` / `+`, scroll wheel / trackpad pinch, double-click (`200% ↔ 100%`), or `+` / `-` keys, clamped to `25%–800%` |
| 🪶 **Controlled sensitivity** | Clamps inertial wheel bursts and uses a gentle exponential curve (separately tuned for scroll wheels and trackpad pinch) |
| ✋ **Pan while zoomed** | Drag with the primary mouse button when magnified; keeps native drag-out at 100% and never intercepts right-clicks (native context menu stays intact) |
| ↻ **90° rotation** | Toolbar ↺ / ↻ buttons or `,` / `.` keys, with shortest-path reset |
| 🧩 **Zero-conflict design** | Does not shadow `read_image`, `message.images`, `user.images`, Markdown images, or `present` cards |
| ⚡ **Zero React coupling** | Pure DOM observation and enhancement; immune to host React major upgrades (`0.2.x–0.9.x`) |
| 🌗 **Theme aware** | Uses dsh `--dsw-*` tokens for toolbar surfaces and focus rings, adapting to light/dark themes automatically |

### Controls

| Action | Control | Shortcut |
| --- | --- | --- |
| Zoom in / out | Toolbar `+` / `−`, scroll wheel, or pinch | `+` / `-` |
| Double-click / Reset | Double-click image or click zoom percentage | `0` |
| Rotate | Toolbar ↺ / ↻ | `,` / `.` |
| Pan | Left-drag (only while zoomed) | — |
| Close | Official ✕, backdrop, or `Esc` | `Esc` |

## Compatibility

Verified against **dsh `0.4.0-rc.1`**, compatible with `0.2.x`–`0.9.x` (`engines.dsh: >=0.2.0-0 <1.0.0-0`). Pure browser-side client bundle.

## How it works

```
Any session image click (user / assistant / read_image / Markdown / composer attachment)
  └─ dsh mounts official ImageLightbox (portaled to document.body)
       └─ Plugin MutationObserver matches the official ImageLightbox DOM structure
            ├─ Appends floating toolbar to backdrop (leaves stage children untouched)
            └─ Applies CSS transform zoom / pan / rotate to <img>; cleans up on close
```

- Matches the official `ImageLightbox` structurally rather than by hashed CSS module class names or localized strings, avoiding false positives on other dialogs.
- Never intercepts `Escape` or `Tab`, leaving dismissal and focus trapping to dsh itself.
- Removes listeners, timers, observers, injected toolbar, and transform styles cleanly when the lightbox closes or the plugin disposes.

## Installation

dsh uses separate profiles for the desktop app and CLI web:

- **Desktop app:** `~/.dsh/profiles/desktop`
- **CLI web:** `~/.dsh/profiles/web`

### Recommended: DSH Discover (GitHub index, no npm required)

This repository ships a format-1 [`index.json`](./index.json) at its root so dsh can install and update pinned commits straight from GitHub without publishing to npm.

1. Open **Plugins → Discover** in dsh and add the index source:
   - Repository URL: `https://github.com/mipawn/dsh-image-preview`
   - Or raw JSON URL: `https://raw.githubusercontent.com/mipawn/dsh-image-preview/main/index.json`
2. Install **Image Preview (`dsh-image-preview`)** from the index, enable it, and restart dsh.

> If you previously installed an unpinned `github:mipawn/dsh-image-preview`, reinstall once from the Discover index so the dependency is pinned to a full commit SHA; every subsequent release can then be upgraded with a single click on **Update**.

### Desktop app (CLI)

Open the in-app **Plugins** page, install `mipawn/dsh-image-preview` from GitHub, enable the bundle, and restart the app. Or quit the app first and run:

```sh
dsh plugin --profile desktop add 'github:mipawn/dsh-image-preview'
```

Then enable `"dsh-image-preview"` in the Plugins page (or add it to `dsh.profile.bundles` in `~/.dsh/profiles/desktop/package.json`) and restart.

### CLI web

```sh
dsh plugin --profile web add 'github:mipawn/dsh-image-preview'
```

Append `"dsh-image-preview"` to `dsh.profile.bundles` in `~/.dsh/profiles/web/package.json`, restart `dsh web`, and refresh.

### Local development

```sh
cd ~/.dsh/profiles/desktop   # or ~/.dsh/profiles/web
pnpm add link:/path/to/dsh-image-preview
```

Add `"dsh-image-preview"` to `dsh.profile.bundles`, restart, and refresh.

## Development & release

```sh
pnpm test          # node verify.mjs
pnpm run index:update   # write HEAD commit SHA & timestamp into index.json
```

`verify.mjs` has zero external dependencies and uses a built-in DOM + `MutationObserver` harness to verify registration, manifest compatibility, structural matching, gentle wheel/pinch sensitivity, left-drag pan + right-click preservation, rotation/shortcuts, lifecycle cleanup, and the root `index.json` format-1 contract.

### Release steps (pure GitHub index)

1. Bump `version` in `package.json`, run `pnpm test`, commit, tag (`git tag vX.Y.Z`), and push (`git push origin main vX.Y.Z`).
2. Run `pnpm run index:update` to record the committed SHA, Unix timestamp, and `engines.dsh` into `index.json`, commit `index.json`, and `git push origin main`.

## Files

```
dsh-image-preview/
├── package.json             # bundle metadata (engines.dsh: >=0.2.0-0 <1.0.0-0)
├── index.json               # DSH format-1 GitHub plugin index
├── cordis.patch.yml         # registers client entry (id: ui-image-preview)
├── lib/
│   ├── index.js             # host entry (empty — browser-only plugin)
│   └── client.js            # browser: official ImageLightbox enhancement
├── scripts/
│   └── update-index.mjs     # zero-dependency index.json updater
└── verify.mjs               # zero-dependency self-check
```

## License

MIT
