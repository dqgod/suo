import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import Settings from "./Settings";
import { SuoIcon } from "./SuoIcon";
import {
  AppConfig,
  applyLauncherAppearance,
  applySettingsAppearance,
  loadAppConfig,
} from "./config";
import { zhCN } from "./i18n/zh-CN";

type ResultAction =
  | { type: "openPath"; path: string }
  | { type: "launchApplication"; resultId: string }
  | { type: "openUrl"; url: string }
  | { type: "copyText"; text: string }
  | { type: "runScript"; commandId: string; args: string[] }
  | { type: "runScriptOutput"; actionId: string }
  | { type: "runTerminalCommand"; actionId: string }
  | { type: "openSettings" }
  | { type: "none" };

type ResultKind =
  | "app"
  | "file"
  | "directory"
  | "calculator"
  | "terminal"
  | "script"
  | "web"
  | "translation"
  | "settings"
  | "hint"
  | "error";

type SearchResult = {
  id: string;
  title: string;
  subtitle: string;
  kind: ResultKind;
  iconDataUrl: string;
  resultImageDataUrl: string;
  badge: string;
  score: number;
  action: ResultAction;
};

type SearchResponse = {
  query: string;
  provider: string;
  providerDetail: string;
  usesAppCatalog: boolean;
  hotkeyStatus: string;
  indexing: boolean;
  indexedFileCount: number;
  actionEpoch: number;
  results: SearchResult[];
};

type CancelStatus = {
  actionEpoch: number;
};

type IndexStatus = {
  indexing: boolean;
  indexedFileCount: number;
};

type NativeAppIcon = {
  width: number;
  height: number;
  pixels: number[];
};

const initialResponse: SearchResponse = {
  query: "",
  provider: zhCN.loading,
  providerDetail: zhCN.preparingIndex,
  usesAppCatalog: false,
  hotkeyStatus: zhCN.registeringHotkey,
  indexing: true,
  indexedFileCount: 0,
  actionEpoch: 0,
  results: [],
};

const pendingFeedbackDelayMs = 250;

function queryDebounceMs(query: string, config: AppConfig) {
  const { emptyQueryDebounceMs, nonEmptyQueryDebounceMs } = config.launcher;
  const keyword = query.trim().split(/\s+/, 1)[0].toLowerCase();
  const script = keyword && config.scriptCommands.find(item =>
    item.enabled && item.immediate && [item.keyword, ...item.aliases].some(key => key.toLowerCase() === keyword));
  const delay = script && Number.isFinite(script.debounceMs)
    ? Math.max(20, script.debounceMs)
    : query ? nonEmptyQueryDebounceMs : emptyQueryDebounceMs;
  return Number.isFinite(delay) ? Math.max(0, Math.min(60000, Math.trunc(delay))) : query ? 50 : 0;
}

const kindIcons: Partial<Record<ResultKind, string>> = {
  app: "◆",
  calculator: "=",
  terminal: ">_",
  script: ">_",
  web: "↗",
  translation: "译",
  settings: "⚙",
  hint: "?",
  error: "!",
};

function localImage(value: unknown, maxLength: number) {
  return typeof value === "string" && value.length <= maxLength
    && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : null;
}

function PathResultIcon({ kind }: { kind: ResultKind }) {
  if (kind === "directory") {
    return (
      <svg className="path-result-icon" viewBox="0 0 24 24" fill="none">
        <path d="M3.5 7.4A2.4 2.4 0 0 1 5.9 5h4l2 2h6.2a2.4 2.4 0 0 1 2.4 2.4v7.2a2.4 2.4 0 0 1-2.4 2.4H5.9a2.4 2.4 0 0 1-2.4-2.4V7.4Z" fill="currentColor" opacity=".95" />
        <path d="M3.8 9h16.4" stroke="rgba(255,255,255,.42)" strokeWidth="1.2" />
      </svg>
    );
  }
  if (kind === "file") {
    return (
      <svg className="path-result-icon" viewBox="0 0 24 24" fill="none">
        <path d="M6 3.5h7.1L18 8.4v12.1H6v-17Z" fill="currentColor" opacity=".22" />
        <path d="M13 3.5v5h5M6 3.5h7l5 5v12H6v-17Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M9 13h6M9 16h4.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity=".72" />
      </svg>
    );
  }
  return <>{kindIcons[kind] ?? "·"}</>;
}

const appIconCache = new Map<string, string | null>();
const appIconRequests = new Map<string, Promise<string | null>>();
const appIconCacheCapacity = 256;
const appIconMaxConcurrent = 3;
const appIconMaxQueued = 18;
let appIconActiveRequests = 0;
const appIconQueue: Array<{
  task: () => Promise<NativeAppIcon | null>;
  resolve: (icon: NativeAppIcon | null | undefined) => void;
}> = [];

function pumpAppIconQueue() {
  while (appIconActiveRequests < appIconMaxConcurrent && appIconQueue.length) {
    const job = appIconQueue.shift();
    if (!job) return;
    appIconActiveRequests += 1;
    void job.task()
      .then(job.resolve, () => job.resolve(null))
      .finally(() => {
        appIconActiveRequests -= 1;
        pumpAppIconQueue();
      });
  }
}

function scheduleAppIconRequest(task: () => Promise<NativeAppIcon | null>) {
  if (appIconQueue.length >= appIconMaxQueued) {
    return Promise.resolve<NativeAppIcon | null | undefined>(undefined);
  }
  return new Promise<NativeAppIcon | null | undefined>((resolve) => {
    appIconQueue.push({ task, resolve });
    pumpAppIconQueue();
  });
}

function nativeIconToDataUrl(icon: NativeAppIcon) {
  if (
    icon.width <= 0 ||
    icon.height <= 0 ||
    icon.pixels.length !== icon.width * icon.height * 4
  ) return null;

  const canvas = document.createElement("canvas");
  canvas.width = icon.width;
  canvas.height = icon.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = new ImageData(
    Uint8ClampedArray.from(icon.pixels),
    icon.width,
    icon.height,
  );
  context.putImageData(image, 0, 0);
  return canvas.toDataURL("image/png");
}

function rememberAppIcon(path: string, icon: string | null) {
  if (!appIconCache.has(path) && appIconCache.size >= appIconCacheCapacity) {
    const oldest = appIconCache.keys().next().value;
    if (oldest) appIconCache.delete(oldest);
  }
  appIconCache.set(path, icon);
  return icon;
}

function loadAppIcon(resultId: string) {
  if (appIconCache.has(resultId)) {
    return Promise.resolve(appIconCache.get(resultId) ?? null);
  }
  const pending = appIconRequests.get(resultId);
  if (pending) return pending;

  const request = scheduleAppIconRequest(() =>
    invoke<NativeAppIcon | null>("get_app_icon", { resultId }),
  )
    .then((icon) => {
      if (icon === undefined) return null;
      return rememberAppIcon(resultId, icon ? nativeIconToDataUrl(icon) : null);
    })
    .finally(() => appIconRequests.delete(resultId));
  appIconRequests.set(resultId, request);
  return request;
}

function ResultIcon({
  result,
  launcherVisible,
}: {
  result: SearchResult;
  launcherVisible: boolean;
}) {
  const configuredIcon = localImage(result.iconDataUrl, 350_000);
  const appResultId = !configuredIcon && result.kind === "app" ? result.id : null;
  const containerRef = useRef<HTMLSpanElement>(null);
  const [inViewport, setInViewport] = useState(false);
  const [icon, setIcon] = useState<string | null | undefined>(() =>
    appResultId ? appIconCache.get(appResultId) : undefined,
  );

  useEffect(() => {
    if (!launcherVisible || !appResultId) {
      setInViewport(false);
      return;
    }
    const element = containerRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setInViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setInViewport(entry.isIntersecting),
      { root: element.closest(".results"), rootMargin: "12px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [appResultId, launcherVisible]);

  useEffect(() => {
    if (!launcherVisible || !inViewport || !appResultId) {
      setIcon(undefined);
      return;
    }
    if (appIconCache.has(appResultId)) {
      setIcon(appIconCache.get(appResultId));
      return;
    }
    let active = true;
    void loadAppIcon(appResultId).then((next) => {
      if (active) setIcon(next);
    });
    return () => {
      active = false;
    };
  }, [appResultId, inViewport, launcherVisible]);

  const displayedIcon = configuredIcon ?? icon;

  return (
    <span
      ref={containerRef}
      className={`result-icon ${result.kind} ${displayedIcon ? "native-icon" : ""}`}
      aria-hidden="true"
    >
      {displayedIcon ? <img src={displayedIcon} alt="" draggable={false} /> : <PathResultIcon kind={result.kind} />}
    </span>
  );
}

function Launcher() {
  const [input, setInput] = useState({ value: "" });
  const query = input.value;
  const [response, setResponse] = useState<SearchResponse>(initialResponse);
  const [liveHotkey, setLiveHotkey] = useState<string>();
  const hotkeyStatus = liveHotkey ?? response.hotkeyStatus;
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [message, setMessage] = useState("");
  const [composing, setComposing] = useState(false);
  const [launcherVisible, setLauncherVisible] = useState(false);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedResultRef = useRef<HTMLButtonElement>(null);
  const requestId = useRef(0);
  const queryRef = useRef("");
  const actionEpochRef = useRef(0);
  const activationReadyRef = useRef(false);
  const preserveCancellationRef = useRef<number | null>(null);
  const configRef = useRef<AppConfig | null>(null);
  const catalogRevision = useRef(0);
  const usesCatalog = useRef(false);
  const compactDesiredRef = useRef(false);
  const resizeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingFeedbackTimerRef = useRef<number | null>(null);

  const clearPendingFeedback = useCallback(() => {
    if (pendingFeedbackTimerRef.current === null) return;
    window.clearTimeout(pendingFeedbackTimerRef.current);
    pendingFeedbackTimerRef.current = null;
  }, []);

  const cancelPending = useCallback(() => {
    const generation = ++requestId.current;
    activationReadyRef.current = false;
    return {
      generation,
      promise: invoke<CancelStatus>("cancel_search", { generation }),
    };
  }, []);

  const updateQuery = useCallback((value: string) => {
    preserveCancellationRef.current = null;
    queryRef.current = value;
    setInput({ value });
    // Keep the previous results visible but inactive until a slow query needs feedback.
    clearPendingFeedback();
    pendingFeedbackTimerRef.current = window.setTimeout(() => {
      pendingFeedbackTimerRef.current = null;
      if (queryRef.current !== value || activationReadyRef.current) return;
      setResponse((current) => ({
        ...current,
        provider: zhCN.loading,
        providerDetail: zhCN.waitingForInput,
        results: [],
      }));
    }, pendingFeedbackDelayMs);
    void cancelPending().promise.catch(() => undefined);
  }, [cancelPending, clearPendingFeedback]);

  const search = useCallback(async (value: string) => {
    const currentRequest = ++requestId.current;
    const catalog = catalogRevision.current;
    activationReadyRef.current = false;
    try {
      const next = await invoke<SearchResponse>("search_launcher", {
        query: value,
        generation: currentRequest,
      });
      if (currentRequest === requestId.current) {
        usesCatalog.current = next.usesAppCatalog;
        if (next.usesAppCatalog && catalog !== catalogRevision.current) {
          void search(value);
          return;
        }
        clearPendingFeedback();
        actionEpochRef.current = next.actionEpoch;
        activationReadyRef.current = true;
        setResponse(next);
        setSelectedIndex(0);
        setMessage("");
      }
    } catch (error) {
      if (currentRequest === requestId.current) {
        clearPendingFeedback();
        setMessage(String(error));
      }
    }
  }, [clearPendingFeedback]);

  useEffect(() => {
    let disposed = false;
    const applyConfig = (config: AppConfig) => {
      configRef.current = config;
      applyLauncherAppearance(config.launcherTheme, config.launcher);
      setConfig(config);
    };
    let receivedUpdate = false;
    const updated = listen<AppConfig>("app-config-updated", event => {
      if (disposed) return;
      receivedUpdate = true;
      applyConfig(event.payload);
    });
    void updated.catch(error => { if (!disposed) setMessage(String(error)); })
      .then(() => loadAppConfig()).then(view => {
        if (disposed || receivedUpdate) return;
        applyConfig(view.config);
        if (view.configLoadWarning) setMessage(view.configLoadWarning);
      }).catch(error => { if (!disposed && !receivedUpdate) setMessage(String(error)); });
    const hotkeyUpdated = listen<string>("hotkey-status-changed", ({ payload }) => setLiveHotkey(payload));
    const providersUpdated = listen("provider-config-updated", () => {
      // Provider edits invalidate the meaning of the current command. Clear it
      // instead of re-running a translation or immediate script as a side effect.
      updateQuery("");
    });
    const applicationCatalogUpdated = listen("application-catalog-updated", () => {
      // A catalog refresh must never bypass debounce or replay an immediate
      // script, translation or command. In-flight local queries retry above.
      catalogRevision.current++;
      if (usesCatalog.current && activationReadyRef.current) void search(queryRef.current);
    });
    return () => {
      disposed = true;
      for (const off of [updated, hotkeyUpdated, providersUpdated, applicationCatalogUpdated]) {
        void off.then(unlisten => unlisten(), () => undefined);
      }
    };
  }, [search, updateQuery]);

  const configReady = !!config;
  useEffect(() => {
    const current = configRef.current;
    if (composing || !current) return;
    const timer = window.setTimeout(() => void search(input.value), queryDebounceMs(input.value, current));
    return () => window.clearTimeout(timer);
  }, [composing, configReady, input, search]);

  const compactEmpty = !!config?.launcher.compactWhenEmpty && !query;

  useEffect(() => {
    if (launcherVisible && !compactEmpty) {
      selectedResultRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [compactEmpty, launcherVisible, response.results, selectedIndex]);

  useEffect(() => {
    if (!config) return;
    const requested = compactEmpty;
    compactDesiredRef.current = requested;
    resizeQueueRef.current = resizeQueueRef.current
      .then(async () => {
        if (compactDesiredRef.current !== requested) return;
        await invoke("set_launcher_compact", { compact: requested });
      })
      .catch((error) => {
        if (compactDesiredRef.current === requested) setMessage(String(error));
      });
  }, [config, compactEmpty]);

  useEffect(() => {
    const shown = listen("launcher-shown", () => {
      setLauncherVisible(true);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    });
    const hidden = listen("launcher-hidden", () => {
      setLauncherVisible(false);
      setComposing(false);
      if (configRef.current?.launcher.keepLastInput && preserveCancellationRef.current !== null) return;
      if (!configRef.current?.launcher.keepLastInput || !activationReadyRef.current) {
        updateQuery("");
      } else {
        const { generation, promise } = cancelPending();
        preserveCancellationRef.current = generation;
        void promise.then(({actionEpoch}) => {
          if (requestId.current !== generation) return;
          actionEpochRef.current = actionEpoch;
          activationReadyRef.current = true;
          setResponse(current => ({ ...current, actionEpoch }));
        }).catch(error => {
          if (requestId.current === generation) setMessage(String(error));
        }).finally(() => {
          if (preserveCancellationRef.current === generation) preserveCancellationRef.current = null;
        });
      }
      setSelectedIndex(0);
      setMessage("");
    });
    const indexStarted = listen("file-index-started", () => {
      setResponse((current) => ({ ...current, indexing: true }));
    });
    window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      clearPendingFeedback();
      void shown.then((unlisten) => unlisten());
      void hidden.then((unlisten) => unlisten());
      void indexStarted.then((unlisten) => unlisten());
    };
  }, [cancelPending, clearPendingFeedback, updateQuery]);

  useEffect(() => {
    if (!response.indexing) return;
    const timer = window.setInterval(() => {
      if (!activationReadyRef.current) return;
      const polledQuery = queryRef.current;
      const polledRequest = requestId.current;
      const polledProvider = response.provider;
      void invoke<IndexStatus>("get_index_status")
        .then((status) => {
          if (polledRequest !== requestId.current) return;
          if (!status.indexing && polledProvider.includes("限定目录索引")) {
            void search(polledQuery);
            return;
          }
          setResponse(current => ({ ...current, ...status }));
        })
        .catch((error) => setMessage(String(error)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [response.indexing, response.provider, search]);

  const hide = useCallback(async () => {
    await invoke("hide_launcher");
  }, []);

  const openSettings = useCallback(async () => {
    try {
      await invoke("open_settings");
      await hide();
    } catch (error) {
      setMessage(String(error));
    }
  }, [hide]);

  const activate = useCallback(
    async (result: SearchResult, keepOpen = false) => {
      const request = requestId.current;
      try {
        if (!activationReadyRef.current) return;
        if (result.action.type === "copyText") {
          await navigator.clipboard.writeText(result.action.text);
          if (request === requestId.current) setMessage(zhCN.copied);
          return;
        }
        if (result.action.type === "none") return;
        const output = await invoke<SearchResult | null>("activate_result", {
          action: result.action,
          keepOpen,
          actionEpoch: actionEpochRef.current,
        });
        if (request !== requestId.current) return;
        if (output) {
          setResponse((current) => ({ ...current, results: [output] }));
          setSelectedIndex(0);
          return;
        }
        if (!keepOpen) await hide();
      } catch (error) {
        if (request === requestId.current) setMessage(String(error));
      }
    },
    [hide],
  );

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      void hide();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setSelectedIndex(index => Math.max(0, Math.min(index + step, response.results.length - 1)));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.repeat || !activationReadyRef.current || response.query !== query.trim()) return;
      const result = response.results[selectedIndex];
      if (result) void activate(result, event.shiftKey);
    }
  };

  const rebuildIndex = async () => {
    try {
      const status = await invoke<IndexStatus>("rebuild_file_index");
      setResponse(current => ({ ...current, ...status }));
    } catch (error) {
      setMessage(String(error));
    }
  };

  return (
    <main className={`window-stage ${compactEmpty ? "compact-empty" : ""}`}>
      <section
        className={`launcher ${compactEmpty ? "compact-empty" : ""}`}
        aria-label={zhCN.productName}
      >
        <div className="search-box" data-tauri-drag-region>
          <svg className="search-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.8" cy="10.8" r="6.8" />
            <path d="m16 16 4.2 4.2" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => updateQuery(event.target.value)}
            onCompositionStart={(event) => {
              setComposing(true);
              updateQuery(event.currentTarget.value);
            }}
            onCompositionEnd={(event) => {
              setComposing(false);
              updateQuery(event.currentTarget.value);
            }}
            onKeyDown={onKeyDown}
            placeholder={zhCN.searchPlaceholder}
            spellCheck={false}
            autoComplete="off"
            aria-label={zhCN.searchPlaceholder}
          />
          {query && (
            <button className="clear-button" type="button" aria-label={zhCN.clearQuery} onClick={() => { updateQuery(""); inputRef.current?.focus(); }}>
              ×
            </button>
          )}
          <button
            className="brand-button"
            type="button"
            title={zhCN.openSettings}
            aria-label={zhCN.openSettings}
            onClick={() => void openSettings()}
          >
            <SuoIcon className="brand-button-icon" iconStyle={config?.settingsIconStyle} />
          </button>
        </div>

        {!compactEmpty && (
          <>
            <div className="provider-row">
              <div className="provider-copy">
                <span className={`status-dot ${response.indexing ? "busy" : ""}`} />
                <strong>{response.provider}</strong>
                <span>{response.providerDetail}</span>
              </div>
              <button className="index-button" disabled={response.indexing} type="button" onClick={() => void rebuildIndex()}>
                {zhCN.rebuildIndex}
              </button>
            </div>

            <div className="results" role="listbox" aria-label={zhCN.results}>
              {response.results.map((result, index) => (
                <button
                  className={`result ${index === selectedIndex ? "selected" : ""} ${localImage(result.resultImageDataUrl, 700_000) ? "with-result-image" : ""}`}
                  type="button"
                  key={result.id}
                  ref={index === selectedIndex ? selectedResultRef : undefined}
                  role="option"
                  aria-selected={index === selectedIndex}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onMouseDown={event => event.preventDefault()} onClick={event => void activate(result, event.shiftKey)}
                >
                  <ResultIcon result={result} launcherVisible={launcherVisible} />
                  <span className="result-copy">
                    <strong>{result.title}</strong>
                    {localImage(result.resultImageDataUrl, 700_000) && (
                      <img
                        className="script-result-image"
                        src={result.resultImageDataUrl}
                        alt={`${result.title}预览`}
                        draggable={false}
                      />
                    )}
                    <small>{result.subtitle}</small>
                  </span>
                  <span className="result-badge">{result.badge}</span>
                  {index === selectedIndex && <kbd>↵</kbd>}
                </button>
              ))}
              {!response.results.length && (
                <div className="empty-state">
                  <span>⌕</span>
                  <strong>{response.indexing ? zhCN.indexing : zhCN.noResults}</strong>
                  <small>{zhCN.tryCommands}</small>
                </div>
              )}
            </div>

            <footer>
              <div className="key-help">
                <span><kbd>↑↓</kbd>{zhCN.select}</span>
                <span><kbd>↵</kbd>{zhCN.open}</span>
                <span><kbd>Shift ↵</kbd>{zhCN.keepOpen}</span>
              </div>
              <div className={hotkeyStatus.includes("失败") ? "hotkey failed" : "hotkey"}>
                <span className="status-dot" />
                {hotkeyStatus}
              </div>
            </footer>

            {message && <div className="toast">{message}</div>}
          </>
        )}
      </section>
    </main>
  );
}

// Paint the same defaults while the persisted configuration is loading.
const settingsWindow = getCurrentWindow().label === "settings";
if (settingsWindow) applySettingsAppearance({ theme: "forest", accentColor: "", customThemes: [] });
else applyLauncherAppearance({ theme: "simple", accentColor: "", customThemes: [] });

function App() {
  return settingsWindow ? <Settings /> : <Launcher />;
}

export default App;
