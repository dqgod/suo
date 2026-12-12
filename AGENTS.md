# Repository Guidelines

## Project Scope

Suo is a cross-platform desktop launcher for Windows and macOS. Base feature and fix branches on the latest stable `master`. Keep the core local-first and avoid adding frozen-out MVP features such as a plugin marketplace, remote scripts, full-text file search, a CLI, automatic updates, or telemetry unless the product requirements are explicitly revised.

## Repository Layout

- `src/`: React and TypeScript launcher/settings UI.
- `src-tauri/src/`: Rust application core and platform adapters.
- `src-tauri/capabilities/`: Tauri permission declarations; grant the smallest capability set needed.
- `docs/`: product requirements, the interactive HTML prototype, and rendered previews.
- `handoff/`: cross-machine status, platform validation checklists, and lessons for the next Windows/macOS agent.
- `examples/`: sample scripts used for end-to-end verification.

Keep platform-independent contracts in shared Rust modules. Put Windows Everything and application-discovery code behind Windows adapters; put Spotlight and macOS application discovery behind macOS adapters. The UI must consume typed commands/results instead of platform-specific paths or APIs.

## Build and Verification

Use pnpm for JavaScript dependencies.

```text
pnpm install --frozen-lockfile
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

Windows native commands should run from Visual Studio's Developer PowerShell so MSVC `link.exe` wins over Git for Windows tools:

```powershell
pnpm tauri dev
pnpm tauri build --no-bundle
```

Before pushing, run the frontend build and Rust tests; run `pnpm test:ui` when settings or launcher UI changes (install the Playwright browser named by `playwright.config.mjs` if missing). When platform integration changes, also run the relevant desktop application and verify the real hotkey, focus, search, and process behavior.

## Cross-machine Handoff

Machine-specific status, completed hardware evidence, active platform TODOs and cross-platform lessons live in [`handoff/README.md`](handoff/README.md). Read that index and the target platform file before compiling, validating or changing native integration on another operating system.

Keep this file limited to durable repository rules. Update `handoff/` when work moves between Windows and macOS; mark completed items explicitly and remove stale instructions instead of accumulating dated execution logs here.

## Architecture Rules

- Route queries through providers with cancellation/query IDs so stale results cannot replace newer input.
- Exact command keywords and valid calculations take precedence; apps and files are ranked together afterward.
- Windows file search order is existing Everything, bundled Everything for the installed build, then Suo's limited-directory index. The portable build must not install a service.
- macOS file search uses Spotlight; permission requests are deferred until a protected path needs them.
- Custom command keywords and aliases share one case-insensitive global namespace.
- Script execution defaults to argument arrays. Shell mode is explicit and high-risk.
- The built-in `>` prefix is an explicit high-risk terminal action, never an immediate query side effect. Typing only creates a result; activation must consume a one-time backend token bound to its query epoch and terminal-config snapshot, recheck the current configuration and run without elevation. Windows obtains System32 from the native system API and opens the selected PowerShell/CMD console; macOS opens a protected temporary `.command` through the configured terminal application. Do not trust `PATH`/`SystemRoot`, send an executable command as a WebView action payload, or capture terminal output in the launcher.
- Script argument count and meaning are owned by the script; Suo only performs quote-aware argv splitting and does not declare a parameter schema in the current MVP.
- Bundled `examples/` scripts are read-only initialization templates. On startup, copy missing templates into the platform-default app config directory's `scripts/` folder with create-new semantics; never overwrite an existing user script. Relative `scripts/...` paths resolve from that fixed user directory before bundled compatibility fallbacks, even when `config.json` is relocated.
- Query scripts may run immediately with a per-command 20–60000 ms debounce (default 50 ms); action scripts run on Enter by default. Both must support timeout and process-tree cancellation.
- Ordinary launcher queries use separate configurable empty/non-empty trailing-edge debounce values (0–60000 ms, defaults 0/50); these settings must never override an immediate script's per-command delay.
- The global launcher shortcut is persisted cross-platform and edited through a key recorder. Validate and register the replacement before persisting it; a conflict or save failure must keep or restore the previously working shortcut.
- The active `config.json` may be relocated, but discovery must always start from the platform-default app config directory and its versioned `config-location.json` pointer. Write and validate the target config before atomically switching the pointer, reject occupied custom destinations, and keep the previous config as a recovery copy.
- Launcher geometry is shared configuration, not a platform-specific path: explicit width/height and relative offsets use logical pixels, while final positioning converts with the destination monitor scale factor and clamps to its work area. A missing explicit width continues to follow the active launcher theme.
- Dock visibility is a macOS Settings-window presentation preference. When enabled, show the Dock icon only while Settings is open and hide it again when Settings closes; when disabled, keep it hidden at all times without dismissing the open Settings window. Keep the typed field cross-platform for portable configuration, but isolate native behavior behind the macOS adapter. On Windows, keep the shortcut-driven launcher out of the taskbar, keep Settings in the taskbar, and preserve the independent coloured tray icon.
- Tauri's `app.macOSPrivateApi` must remain enabled while macOS uses transparent undecorated windows; without it `transparent: true` is ignored and the rounded CSS shell exposes white native-window corners. This private transparency path is incompatible with Mac App Store distribution, which remains outside the current scope.
- Web search `{query}` expands the complete post-keyword text without requiring quotes. `{query0}`, `{query1}`… expand quote-aware positional arguments; missing arguments must produce a non-actionable error result. A valid HTTP/HTTPS URL with no placeholder is a direct-link command and must be actionable when the user enters only its keyword.
- Launcher and settings themes are independent scopes, including their custom theme libraries and accent colours. Launcher exports use the strict `suo-launcher-theme-v3` contract and retain strict v1/v2 import compatibility; Settings uses `suo-settings-theme-v1`. Imports must reject the wrong scope, the retired `suo-theme-v1`, missing/unknown fields, unsupported versions, and images that fail bounded decoding. Only fixed scope-specific CSS variables may be populated; wallpaper input is limited to local PNG/JPEG/WebP data URLs no larger than 1.5 MB or 4096 px per side, and must never load remote content or execute code.
- The settings UI uses the B split layout. New configurations select the Graphite settings skin (stored as `forest`) with a light canvas and dark sidebar. Existing theme selections and custom skins survive migration. The launcher Forest skin remains separate. Both scopes also include the independent `black` minimal skin: opaque black surfaces, neutral chrome, no blur or shadow. The skin library is bounded, searchable and independently scrollable; browsing changes the preview, and Apply changes the active skin. Keep manual-save drafts and automatic-save persistence distinct, and validate a completed command draft without persisting it until its save mode requires a write.
- Exact visual bounds are shared by the editor, strict import and Rust save validation: fonts and result icons 1–255 px; radii 0–255 px; result row height 1–1024 px; theme and launcher widths 256–2560 px; search width 128–2560 px and no wider than its theme window; search border width 0–32 px, left spacing 0–128 px, paired top/bottom spacing 0–64 px; launcher height 160–2160 px; horizontal/vertical offsets −8192–8192 px. The native runtime clamps final geometry to the destination monitor work area. Do not widen image, opacity, debounce, timeout or other security limits as part of visual-range changes.
- `settingsIconStyle` selects `transparentColor`, `monochrome` or `original` for branding inside the launcher and Settings windows only. Keep the Windows colour tray icon, macOS menu bar/Dock behaviour and operating-system app icons independent of this preference.
- Settings-window component typography, including command summaries and Appearance-editor guidance, must derive from the active settings theme's base font-size token without silently clamping the requested font size. Keep minimum control hit areas and use scrollable layouts for large text. Launcher preview typography remains scoped to the launcher theme being previewed.
- Launcher result icons follow a stable type contract: applications discovered in the runtime catalog may request native icons from their validated local paths, directories use the built-in folder icon, and other files use the built-in file icon. Script and web-search commands may embed one optional local PNG/JPEG/WebP data URL no larger than 256 KB or 512 px per side; validate and bounded-decode it in both the selection UI and Rust save path, and never load a remote icon URL. Their optional empty-argument hint is presentation copy only and must not impose a parameter schema or disable a script that validly accepts zero arguments.
- `suo-json-v1` is UTF-8. Plain text output may use a configured encoding and is capped independently for stdout/stderr.
- Successful scripts use a case-sensitive typed line protocol: legacy `SUO_RESULT:` and `SUO_RESULT:text:` select text lines, `SUO_RESULT:image:` accepts one bounded local PNG/JPEG/WebP data URL (or raw PNG Base64), and `SUO_RESULT:qrcode:` asks the native core to render one local QR PNG. QR content is limited to 500 UTF-8 bytes, declares UTF-8 ECI 26, and preserves at least 4 px per module in the generated PNG. The launcher displays all result images as complete, height-aware thumbnails capped at 240 px. A result cannot mix text and image types. If no prefix exists, preserve legacy full stdout. Never apply this parser to stderr or a subsequently executed result-shell command.
- Script result images must be decoded and validated in Rust before serialization: at most 512 KB decoded, 1024 px per side, PNG/JPEG/WebP only, no remote URLs or SVG. The webview repeats the allow-list before assigning an image source.
- Configuration v16 migrates only the built-in `timestamp-example` command from `examples/timestamp.py` to `scripts/timestamp.py`; preserve every custom or absolute script path unchanged. Configuration v17 adds the `qr-example` only when the `qr` keyword/alias and ID are unused, and never overwrites an existing user script.
- Configuration v18 adds `launcher.terminal`. Older configurations enable the built-in `>` command with PowerShell/Terminal defaults unless `>` is already owned by a translation, script or web-search keyword/alias; in that collision case preserve the user command and migrate with the built-in disabled.
- Configuration v19 adds `settingsIconStyle`, defaulting older files to `transparentColor`, and per-launcher-skin `showProviderStatus` / `showFooterHints`, defaulting old custom skins to true. The black preset disables these two rows; rendering must use the skin fields, not its name. Launcher v1 imports upgrade both fields to true, while v2 requires them. Preserve the selected launcher/settings themes, custom theme data, terminal settings and user commands; current-version files missing or carrying an unknown icon style are invalid. Older binaries must retain their newer-version read-only protection.
- Configuration v20 adds per-launcher-skin `searchLeftSpacePx` and paired `searchVerticalSpacePx`; v19 custom themes default to 30/9 px. A compact window's native height and search row must respond to paired vertical spacing, including values below the previous 74 px default. Launcher v1/v2 imports supply these defaults; v3 requires both fields. An explicit launcher width and existing custom-theme width still take precedence. Older binaries must keep the versioned read-only guard when opening v20 files.
- Configuration v21 adds the launcher-only `simple` preset. New profiles use its 720 × 74 px compact search box. Preserve existing theme selections, explicit geometry and compact mode on upgrade. The separate `black` launcher preset remains 560 px wide.

## Security and Privacy

- Never concatenate untrusted arguments into a shell command in normal execution mode.
- Never place API keys, proxy credentials, or tokens in JSON config, logs, tests, fixtures, or screenshots.
- Use the operating system credential store for secrets.
- Reject remote script URLs and administrator/root script execution in the MVP.
- Log metadata by default, not full queries, arguments, stdout, or stderr. Preserve rotation and size limits.
- Imported bundles containing scripts remain disabled until explicitly reviewed.

## Code and Documentation Style

- Prefer small modules, explicit types, and deterministic behavior over framework abstractions.
- Keep user-facing Chinese copy in localization resources rather than hard-coding new text across components.
- Document platform-specific behavior and the fallback path next to its implementation.
- Update `docs/PRODUCT_REQUIREMENTS.md` when an accepted product decision changes behavior or scope.

## Commits

Use focused commits with imperative subjects. Do not mix generated assets, dependency upgrades, and behavior changes without a clear reason. Keep `master` buildable.
