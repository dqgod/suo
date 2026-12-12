import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import HotkeyRecorder from "./HotkeyRecorder";
import SettingsDialog from "./SettingsDialog";
import { settingsRedesign as ui } from "./i18n/settings-redesign";
import {
  aliasesFromText,
  AppConfig,
  AppConfigView,
  applySettingsAppearance,
  loadAppConfig,
  readDataUrl,
  resolveLauncherTheme,
  resolveSettingsTheme,
  ScriptCommandConfig,
  ScriptResultAction,
  ScriptRuntime,
  TerminalCommandConfig,
  TranslationConfig,
  TranslationProvider,
  validateCommandIconImageDataUrl,
  WebSearchConfig,
  SettingsIconStyle,
  visualBounds,
} from "./config";
import { zhCN } from "./i18n/zh-CN";
import { SuoIcon } from "./SuoIcon";
import AppearanceEditor from "./AppearanceEditor";
import "./Settings.css";

const t = zhCN.settings;
function validateVisibleFields(form: HTMLFormElement | null) {
  if (!form) return false;
  for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea")) {
    if (field.getClientRects().length && !field.disabled && !field.reportValidity()) return false;
  }
  return true;
}
type Section = "general" | "search" | "configuration" | "appearance";
type ConfigurationCategory = "builtins" | "scripts" | "web" | "services";

type Editor<K extends string, V> = { kind: K; id: string; original: V | null; value: V };
type EditorState =
  | Editor<"terminal", TerminalCommandConfig>
  | Editor<"script", ScriptCommandConfig>
  | Editor<"web", WebSearchConfig>
  | Editor<"translation", TranslationConfig>;

type PendingRemoval = {
  kind: "script" | "web";
  id: string;
  name: string;
};

const sectionCopy: Record<Section, { title: string; description: string }> = {
  general: { title: zhCN.general, description: t.generalDescription },
  search: { title: zhCN.searchAndIndex, description: t.searchDescription },
  configuration: {
    title: t.commandsAndServices,
    description: t.configurationDescription,
  },
  appearance: { title: zhCN.appearance, description: t.appearanceDescription },
};

const runtimeLabels: Record<ScriptRuntime, string> = {
  python: "Python",
  powerShell: "PowerShell",
  bash: "Bash",
  executable: "Executable",
};

const scriptResultActionLabels: Record<ScriptResultAction, string> = {
  copy: t.copyScriptResultBadge,
  executeShell: t.executeShellResultBadge,
};

const translationProviderLabels: Record<TranslationProvider, string> = {
  microsoft: t.microsoftProvider,
  google: t.googleProvider,
  youdao: t.youdaoProvider,
};

const launcherSwitches = [
  ["startAtLogin", zhCN.startAtLogin, zhCN.startAtLoginDescription],
  ["closeOnBlur", zhCN.closeOnBlur, zhCN.closeOnBlurDescription],
  ["keepLastInput", zhCN.keepLastInputSetting, zhCN.keepLastInputDescription],
  ["compactWhenEmpty", zhCN.compactWhenEmpty, zhCN.compactWhenEmptyDescription],
  ["showDockIcon", zhCN.showDockIcon, zhCN.showDockIconDescription],
] as const;

const geometry = [
  ["windowWidthPx", zhCN.launcherWindowWidth, zhCN.launcherWindowWidthDescription, 560, 1200],
  ["windowHeightPx", zhCN.launcherWindowHeight, zhCN.launcherWindowHeightDescription, 320, 720],
  ["horizontalOffsetPx", zhCN.launcherHorizontalOffset, zhCN.launcherHorizontalOffsetDescription, -400, 400],
  ["verticalOffsetPx", zhCN.launcherVerticalOffset, zhCN.launcherVerticalOffsetDescription, -240, 240],
] as const;

const delays = [
  ["emptyQueryDebounceMs", zhCN.emptyQueryDebounce, zhCN.emptyQueryDebounceDescription],
  ["nonEmptyQueryDebounceMs", zhCN.nonEmptyQueryDebounce, zhCN.nonEmptyQueryDebounceDescription],
] as const;

function NumberField({ label, value, min, max, unit, disabled, onChange }: {
  label: string; value: number; min: number; max: number; unit: string;
  disabled: boolean; onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <span className="pixel-number-input">
    <input type="number" required min={min} max={max} disabled={disabled} value={text}
      aria-label={label + " (" + unit + ")"}
      onChange={event => {
        const input = event.currentTarget;
        setText(input.value);
        if (input.validity.valid && input.valueAsNumber !== value) onChange(input.valueAsNumber);
      }}
      onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === "Escape" && text !== String(value)) {
          event.stopPropagation();
          setText(String(value));
        }
      }} />
    <span>{unit}</span>
  </span>;
}

function createId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function nextAvailableKeyword(config: AppConfig, prefix: string) {
  const used = new Set<string>([
    config.translation.keyword,
    ...config.translation.aliases,
    ...config.scriptCommands.flatMap((command) => [command.keyword, ...command.aliases]),
    ...config.webSearches.flatMap((search) => [search.keyword, ...search.aliases]),
  ].map((value) => value.toLowerCase()));
  let suffix = 1;
  while (used.has(`${prefix}${suffix}`)) suffix += 1;
  return `${prefix}${suffix}`;
}

function upsert<T extends { id: string }>(items: T[], value: T) {
  return items.some(item => item.id === value.id)
    ? items.map(item => item.id === value.id ? value : item)
    : [...items, value];
}

function applyEditor(config: AppConfig, editor: EditorState): AppConfig {
  switch (editor.kind) {
    case "terminal": return { ...config, launcher: { ...config.launcher, terminal: editor.value } };
    case "translation": return { ...config, translation: editor.value };
    case "script": return { ...config, scriptCommands: upsert(config.scriptCommands, editor.value) };
    case "web": return { ...config, webSearches: upsert(config.webSearches, editor.value) };
  }
}

function Settings() {
  const [section, setSection] = useState<Section>("general");
  const [category, setCategory] = useState<ConfigurationCategory>("builtins");
  const [view, setView] = useState<AppConfigView | null>(null);
  const [draft, setDraftState] = useState<AppConfig | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [youdaoAppKey, setYoudaoAppKey] = useState("");
  const [youdaoAppSecret, setYoudaoAppSecret] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [failedDraft, setFailedDraft] = useState<AppConfig | null>(null);
  const [changingConfigLocation, setChangingConfigLocation] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [appearanceDirty, setAppearanceDirty] = useState(false);
  const [appearanceResetToken, setAppearanceResetToken] = useState(0);
  const detailTarget = useRef<HTMLDivElement>(null);
  const [commandFilter, setCommandFilter] = useState("");
  const [pendingAction, setPendingAction] = useState<{ kind: "switch" | "close" | "discard"; run: () => void } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const draftRef = useRef<AppConfig | null>(null);
  const savedSignature = useMemo(() => JSON.stringify(view?.config), [view?.config]);
  const draftSignature = useMemo(() => JSON.stringify(draft), [draft]);
  const statusTimerRef = useRef<number | null>(null);

  const editorDirty = Boolean(editor && (editor.original === null || JSON.stringify(editor.value) !== JSON.stringify(editor.original)));
  const configDirty = Boolean(draft && draftSignature !== savedSignature);
  const credentialsDirty = Boolean(apiKey || youdaoAppKey || youdaoAppSecret);
  const hasUnsaved = configDirty || editorDirty || appearanceDirty || credentialsDirty;

  const setDraft = useCallback((update: AppConfig | null | ((current: AppConfig | null) => AppConfig | null)) => {
    const next = typeof update === "function" ? update(draftRef.current) : update;
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const showStatus = useCallback((message: string) => {
    if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    setStatus(message);
    statusTimerRef.current = window.setTimeout(() => {
      setStatus("");
      statusTimerRef.current = null;
    }, 1600);
  }, []);

  const updateLauncher = (patch: Partial<AppConfig["launcher"]>) =>
    setDraft(current => current && { ...current, launcher: { ...current.launcher, ...patch } });

  const captureHotkey = useCallback((globalHotkey: string) => {
    setError("");
    setDraft(current => current && { ...current, launcher: { ...current.launcher, globalHotkey } });
  }, [setDraft]);

  const hideWindow = useCallback(async () => {
    try {
      await invoke("hide_settings");
    } catch (closeError) {
      setError(String(closeError));
    }
  }, []);

  const discardDrafts = useCallback(() => {
    setFailedDraft(null);
    if (view) { setDraft(view.config); applySettingsAppearance(view.config.settingsTheme); }
    setEditor(null);
    resetTranslationCredentialDrafts();
    setAppearanceResetToken((token) => token + 1);
    setAppearanceDirty(false);
    setError("");
  }, [view, setDraft]);

  const close = useCallback(async () => {
    if (saving || autoSaving || changingConfigLocation) return;
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    if (dialog) { dialog.dispatchEvent(new Event("cancel", { cancelable: true })); return; }
    if (hasUnsaved) {
      setPendingAction({ kind: "close", run: () => { discardDrafts(); void hideWindow(); } });
    } else await hideWindow();
  }, [hasUnsaved, saving, autoSaving, changingConfigLocation, discardDrafts, hideWindow]);

  const closeRequestHandler = useRef(close);
  useLayoutEffect(() => { closeRequestHandler.current = close; }, [close]);
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen("settings-close-requested", () => {
      if (!disposed) void closeRequestHandler.current();
    }).then((off) => { if (disposed) off(); else unlisten = off; });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  const guardEditorChange = (run: () => void) => {
    if (editorDirty || credentialsDirty) setPendingAction({ kind: "switch", run });
    else run();
  };

  const persist = useCallback(async (config: AppConfig) => {
    const source = draftRef.current;
    setError("");
    const next = await invoke<AppConfigView>("save_app_config", { config });
    setFailedDraft(null);
    setView(next);
    applySettingsAppearance(next.config.settingsTheme);
    if (draftRef.current !== source) return false;
    setDraft(next.config);
    return true;
  }, [setDraft]);

  // Compare the newest draft with the last completed write. An edit can
  // revert to the previous value while its replacement is still in flight.
  useEffect(() => {
    if (failedDraft && failedDraft !== draft) {
      setFailedDraft(null);
      setError("");
    }
    if (!draft || draft.saveSettingsManually || !configDirty || view?.configReadOnly
        || saving || autoSaving || changingConfigLocation || pendingAction || draft === failedDraft) return;
    const timer = window.setTimeout(async () => {
      if (draftRef.current !== draft) return;
      setAutoSaving(true);
      try {
        if (await persist(draft)) showStatus(t.savedAutomatically);
      } catch (reason) {
        if (draft === draftRef.current) {
          setFailedDraft(draft);
          setError(t.autoSaveFailed + "，" + String(reason));
        }
      } finally {
        setAutoSaving(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [draft, configDirty, view?.configReadOnly, saving, autoSaving, changingConfigLocation, pendingAction, failedDraft, persist, showStatus]);

  useEffect(() => {
    let active = true;
    void loadAppConfig().then(next => {
      if (!active) return;
      setView(next);
      setDraft(next.config);
      applySettingsAppearance(next.config.settingsTheme);
      if (next.configLoadWarning) setError(next.configLoadWarning);
    }).catch(error => { if (active) setError(t.loadFailed + "，" + String(error)); });
    return () => {
      active = false;
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    };
  }, [setDraft]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
      if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
        event.preventDefault();
        formRef.current?.querySelector<HTMLButtonElement>(".settings-actions .primary-button:enabled")?.click();
        return;
      }
      if (event.key !== "Escape") return;
      if (saving || autoSaving) return;
      if (editor && section === "configuration" && active) {
        event.preventDefault();
        guardEditorChange(cancelEditor);
      } else {
        void close();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, editor, editorDirty, credentialsDirty, saving, autoSaving, section, category]);

  const save = async () => {
    if (!draft || saving || autoSaving || view?.configReadOnly) return;
    if (credentialsDirty) { setError(ui.credentialsUnsaved); return; }
    if (!validateVisibleFields(formRef.current)) return;
    const latest = draftRef.current ?? draft;
    const config = editor ? applyEditor(latest, editor) : latest;
    setSaving(true);
    try {
      const current = await persist(config);
      if (current) setEditor(null);
      showStatus(current ? zhCN.saved : t.savedWithPendingChanges);
    } catch (saveError) {
      setError(String(saveError));
    } finally {
      setSaving(false);
    }
  };

  const updateCredentials = async (provider: TranslationProvider, clear = false) => {
    if (saving || autoSaving || view?.configReadOnly) return;
    if (clear && !window.confirm(t.confirmClearCredentials.replace("{provider}", translationProviderLabels[provider]))) return;
    setSaving(true);
    setError("");
    try {
      const next = clear ? await invoke<AppConfigView>("clear_translation_credentials", { provider })
        : await invoke<AppConfigView>("set_translation_credentials", {
        provider,
        apiKey: provider === "youdao" ? null : apiKey,
        appKey: provider === "youdao" ? youdaoAppKey : null,
        appSecret: provider === "youdao" ? youdaoAppSecret : null,
      });
      setView(next);
      resetTranslationCredentialDrafts();
      showStatus(clear ? t.credentialsCleared : t.credentialsSaved);
    } catch (saveError) {
      setError(String(saveError));
    } finally { setSaving(false); }
  };

  const openLocation = async (configuredPath?: string) => {
    setError("");
    try {
      if (configuredPath) await invoke("reveal_script_in_folder", { configuredPath });
      else await invoke("open_config_directory");
    } catch (error) {
      setError(String(error));
    }
  };

  const relocateConfig = async (directory: string) => {
    setChangingConfigLocation(true);
    setError("");
    try {
      const next = await invoke<AppConfigView>("change_config_directory", { directory });
      setView(next);
      showStatus(t.configLocationChanged);
    } catch (locationError) {
      setError(String(locationError));
    } finally {
      setChangingConfigLocation(false);
    }
  };

  const chooseConfigDirectory = async () => {
    if (!view) return;
    setError("");
    try {
      const selected = await openDialog({
        title: t.chooseConfigDirectory,
        directory: true,
        multiple: false,
        defaultPath: view.configDirectory,
      });
      if (typeof selected === "string") await relocateConfig(selected);
    } catch (dialogError) {
      setError(String(dialogError));
    }
  };

  const resetTranslationCredentialDrafts = () => {
    setApiKey("");
    setYoudaoAppKey("");
    setYoudaoAppSecret("");
  };

  const commitEditor = async () => {
    if (!draft || !editor || saving || autoSaving || view?.configReadOnly) return;
    if (!validateVisibleFields(formRef.current)) return;
    if (credentialsDirty) { setError(ui.credentialsUnsaved); return; }
    const config = applyEditor(draft, editor);
    setSaving(true); setError("");
    try {
      await invoke("validate_app_config", { config });
      if (draft.saveSettingsManually) { setDraft(config); showStatus(ui.editorDraft); }
      else {
        await persist(config);
        showStatus(ui.editorSaved);
      }
      setEditor(null);
    } catch (saveError) { setError(String(saveError)); }
    finally { setSaving(false); }
  };

  function cancelEditor() {
    resetTranslationCredentialDrafts();
    setEditor(null);
  }

  useLayoutEffect(() => {
    formRef.current?.querySelector(".settings-scroll")?.scrollTo(0, 0);
  }, [section, category]);

  const changeSection = (next: Section) => { setSection(next); setCommandFilter(""); };
  const changeCategory = (next: ConfigurationCategory) => { setSection("configuration"); setCategory(next); setCommandFilter(""); };
  useLayoutEffect(() => { detailTarget.current?.scrollTo(0, 0); }, [editor?.id, category]);

  const openEditor = (next: EditorState) => {
    if (editor?.kind === next.kind && editor.id === next.id) return;
    guardEditorChange(() => {
      resetTranslationCredentialDrafts();
      if (!next.original) setCommandFilter("");
      setEditor(next);
    });
  };

  function addCommand(kind: "script" | "web") {
    if (!draft) return;
    const id = createId(kind);
    const common = { id, description: "", iconDataUrl: "", inputHint: "", aliases: [], enabled: true };
    if (kind === "web") {
      openEditor({ kind, id, original: null, value: {
        ...common, name: t.newWebSearch, keyword: nextAvailableKeyword(draft, "web"),
        urlTemplate: "https://example.com/search?q={query}",
      } });
    } else {
      openEditor({ kind, id, original: null, value: {
        ...common, name: t.newScript, keyword: nextAvailableKeyword(draft, "cmd"), runtime: "python",
        scriptPath: "", resultAction: "copy", immediate: false, debounceMs: 50, timeoutMs: 3000,
      } });
    }
  }

  function confirmRemoval() {
    if (!draft || !pendingRemoval) return;
    const { kind, id } = pendingRemoval;
    setDraft(kind === "script"
      ? { ...draft, scriptCommands: draft.scriptCommands.filter(item => item.id !== id) }
      : { ...draft, webSearches: draft.webSearches.filter(item => item.id !== id) });
    setEditor(null);
    setPendingRemoval(null);
  }

  const changeSaveMode = async (saveSettingsManually: boolean) => {
    if (!draft || saving || autoSaving || view?.configReadOnly) return;
    if (hasUnsaved) { setError(ui.saveModeDirty); return; }
    setSaving(true);
    try {
      await persist({ ...draft, saveSettingsManually });
      showStatus(saveSettingsManually ? t.manualSaveEnabled : t.instantSaveEnabled);
    } catch (saveError) {
      setError(String(saveError));
    } finally {
      setSaving(false);
    }
  };

  const setCommandIcon = (iconDataUrl: string) => setEditor(current => {
    if (current?.kind === "script") return { ...current, value: { ...current.value, iconDataUrl } };
    if (current?.kind === "web") return { ...current, value: { ...current.value, iconDataUrl } };
    return current;
  });

  function toggleCommand(item: EditorState, enabled: boolean) {
    const next = { ...item };
    next.value = { ...item.value, enabled };
    if (item === editor) setEditor(next);
    else setDraft(current => current && applyEditor(current, next));
  }

  const updateAppearanceThemes = async (themes: Pick<AppConfig, "launcherTheme" | "settingsTheme">) => {
    const current = draftRef.current;
    if (!current || view?.configReadOnly) return false;
    const nextConfig = { ...current, ...themes };
    if (current.saveSettingsManually) {
      setDraft(nextConfig);
      return true;
    }
    if (saving || autoSaving) return false;

    setSaving(true);
    try {
      await persist(nextConfig);
      showStatus(t.savedAutomatically);
      return true;
    } catch (saveError) {
      setError(String(saveError));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const browserPlatform = `${navigator.platform} ${navigator.userAgent}`;
  const categoryCopy = {
    builtins: { title: t.builtinsTab, description: ui.builtinDescription },
    scripts: { title: t.scriptsTab, description: ui.scriptDescription },
    web: { title: t.webTab, description: ui.webDescription },
    services: { title: t.translation, description: ui.serviceDescription },
  };
  const active = editor && editorCategories[editor.kind] === category ? editor : null;
  const credentialConfigured = active?.kind === "translation" && !!view?.translationCredentialStatus[active.value.provider];
  const removable = active?.kind === "script" || active?.kind === "web" ? active : null;
  const rows = draft && section === "configuration" ? commandRows(draft, category, active, commandFilter) : [];
  const readOnly = Boolean(view?.configReadOnly);
  const isMac = /Mac/i.test(browserPlatform);
  const isWindows = /Win/i.test(browserPlatform);

  return (
    <main className="settings-stage" data-large-text={Boolean(view && resolveSettingsTheme(view.config.settingsTheme).baseFontSizePx > 20)}>
      <header className="settings-titlebar" data-tauri-drag-region>
        <div className="settings-brand" data-tauri-drag-region>
          <SuoIcon className="settings-brand-icon" iconStyle={draft?.settingsIconStyle} />
          <strong data-tauri-drag-region>{zhCN.settingsTitle}</strong>
        </div>
        <button type="button" onClick={() => void close()} aria-label={zhCN.closeSettings}>×</button>
      </header>

      <div className="settings-layout" inert={saving}>
        <aside className="settings-sidebar">
          <div className="workspace-brand"><SuoIcon className="workspace-logo" iconStyle={draft?.settingsIconStyle} /><strong>Suo</strong></div>
          <nav aria-label={zhCN.settingsTitle}>
            <span className="nav-group-label">{ui.preferences}</span>
            {(["general", "search"] as Section[]).map((key) => <button type="button" key={key} aria-current={section === key ? "page" : undefined} onClick={() => changeSection(key)}><NavIcon name={key} />{sectionCopy[key].title}</button>)}
            <span className="nav-group-label">{ui.capabilities}</span>
            {(["builtins", "scripts", "web", "services"] as ConfigurationCategory[]).map((key) => <button type="button" key={key} aria-current={section === "configuration" && category === key ? "page" : undefined} onClick={() => changeCategory(key)}><NavIcon name={key} />{categoryCopy[key].title}</button>)}
            <span className="nav-group-label">{ui.personalization}</span>
            <button type="button" aria-current={section === "appearance" ? "page" : undefined} onClick={() => changeSection("appearance")}><NavIcon name="appearance" />{zhCN.appearance}</button>
          </nav>
          <small className="sidebar-bottom">{ui.localFirst}</small>
        </aside>

        <form ref={formRef} className="settings-content" aria-busy={saving} onSubmit={(event) => event.preventDefault()}>
          <div className="settings-heading">
              <h1>{(section === "configuration" ? categoryCopy[category] : sectionCopy[section]).title}</h1>
              <p>{(section === "configuration" ? categoryCopy[category] : sectionCopy[section]).description}</p>
          </div>

          <div className={`settings-scroll ${section}-page`}>
          {!draft ? (
            <div className="settings-note">{t.loading}</div>
          ) : (
            <>
              {section === "general" && (
                <div className="general-settings" key={appearanceResetToken}>
                  <section className="settings-group settings-card">
                    <HotkeyRecorder value={draft.launcher.globalHotkey} isMac={isMac} disabled={readOnly} onCapture={captureHotkey} />
                    {launcherSwitches.map(([key, label, description]) => (key !== "showDockIcon" || isMac) &&
                      <label className="setting-row" key={key}>
                        <div><strong>{label}</strong><small>{description}</small></div>
                        <input className="switch" type="checkbox" disabled={readOnly} checked={draft.launcher[key]}
                          onChange={event => updateLauncher({ [key]: event.target.checked })} />
                      </label>)}
                  </section>
                  <h2>{ui.windowGeometry}</h2>
                  <section className="settings-group">
                    {geometry.map(([key, label, description, min, max]) => {
                      const value = draft.launcher[key] ?? resolveLauncherTheme(draft.launcherTheme).windowWidthPx;
                      return <div className="setting-row" key={key}>
                        <div><strong>{label}</strong><small>{description}</small>
                          {key === "windowWidthPx" && draft.launcher.windowWidthPx !== null &&
                            <button type="button" className="draft-return" disabled={readOnly}
                              onClick={() => updateLauncher({ windowWidthPx: null })}>{ui.followSkin}</button>}
                        </div>
                        <span className="pixel-range-control">
                          <input type="range" aria-label={label} min={min} max={max} title={ui.comfortableRange}
                            disabled={readOnly} value={value} onChange={event => updateLauncher({ [key]: event.target.valueAsNumber })} />
                          <NumberField label={label} value={value} {...visualBounds.launcher[key]} unit={zhCN.pixels}
                            disabled={readOnly} onChange={next => updateLauncher({ [key]: next })} />
                        </span>
                      </div>;
                    })}
                  </section>
                  <h2>{ui.queryTiming}</h2>
                  <section className="settings-group">
                    {delays.map(([key, label, description]) => <div className="setting-row" key={key}>
                      <div><strong>{label}</strong><small>{description}</small></div>
                      <NumberField label={label} value={draft.launcher[key]} min={0} max={60000} unit={zhCN.milliseconds}
                        disabled={readOnly} onChange={next => updateLauncher({ [key]: next })} />
                    </div>)}
                  </section>
                  <h2>{ui.appSettings}</h2>
                  <section className="settings-group">
                  <div className="setting-row icon-style-row">
                    <div><strong>{ui.iconStyle}</strong><small>{ui.iconStyleDescription}</small></div>
                    <div className="brand-style-options" role="group" aria-label={ui.iconStyle}>
                      {(["transparentColor", "monochrome", "original"] as SettingsIconStyle[]).map((style) => <button type="button" key={style} aria-pressed={draft.settingsIconStyle === style} disabled={readOnly} onClick={() => setDraft({ ...draft, settingsIconStyle: style })}><SuoIcon iconStyle={style} /><span>{ui[style]}</span></button>)}
                    </div>
                  </div>
                  {view && (
                    <div className="setting-row config-location-row">
                      <div>
                        <strong>{t.configFileLocation}</strong>
                        <small>{t.configFileLocationDescription}</small>
                        {!view.usingDefaultConfigLocation && (
                          <small className="config-default-path">{t.defaultConfigLocation}：{view.defaultConfigFilePath}</small>
                        )}
                      </div>
                      <div className="config-location-control">
                        <code title={view.configFilePath}>{view.configFilePath}</code>
                        <span className="config-location-actions">
                          <button className="secondary-button" type="button" onClick={() => void openLocation()}>{t.openConfigDirectory}</button>
                          <button
                            className="secondary-button"
                            type="button"
                            disabled={saving || autoSaving || changingConfigLocation || hasUnsaved || view.configReadOnly}
                            onClick={() => void chooseConfigDirectory()}
                          >
                            {changingConfigLocation ? t.changingConfigLocation : t.changeConfigLocation}
                          </button>
                          {(!view.usingDefaultConfigLocation || view.configLocationNeedsReset) && (
                            <button
                              className="secondary-button"
                              type="button"
                              disabled={saving || autoSaving || changingConfigLocation || hasUnsaved || view.configReadOnly}
                              onClick={() => void relocateConfig(view.defaultConfigDirectory)}
                            >
                              {t.restoreDefaultConfigLocation}
                            </button>
                          )}
                        </span>
                      </div>
                    </div>
                  )}
                  <div className="setting-row">
                    <div><strong>{zhCN.trayIcon}</strong><small>{zhCN.trayIconDescription}</small></div>
                    <span className="setting-status">{zhCN.enabled}</span>
                  </div>
                  </section>
                </div>
              )}

              {section === "search" && <SearchIndex />}

              {section === "configuration" && (
                <div className="configuration-section">
                  <div className="configuration-toolbar">
                    {(category === "scripts" || category === "web") && <input type="search" className="command-filter" aria-label={ui.filterCommands} placeholder={ui.filterCommands} value={commandFilter} onChange={(event) => setCommandFilter(event.target.value)} />}
                    {category === "scripts" && <button className="add-button" type="button" disabled={readOnly} onClick={() => addCommand("script")}>＋ {t.addScript}</button>}
                    {category === "web" && <button className="add-button" type="button" disabled={readOnly} onClick={() => addCommand("web")}>＋ {t.addWeb}</button>}
                  </div>

                  <div className="configuration-workspace">
                    <div className="configuration-list" aria-label={categoryCopy[category].title}>
                      {!rows.length && <div className="configuration-empty">{commandFilter ? ui.noMatches : category === "scripts" ? t.emptyScripts : t.emptyWebSearches}</div>}
                      {rows.map(item => <ConfigurationItem key={item.id}
                        {...commandSummary(item, view, isMac, isWindows)}
                        open={item === active} enabled={item.value.enabled} readOnly={readOnly}
                        onToggle={() => openEditor(item)} onEnabledChange={enabled => toggleCommand(item, enabled)} />)}
                    </div>
                    <div className="configuration-detail" id="command-details" ref={detailTarget}>
                      {!active ? <div className="editor-placeholder"><NavIcon name={category} /><p>{ui.selectCommand}</p></div> :
                      <fieldset className="configuration-editor" key={active.kind + active.id} disabled={readOnly}>
                        <div className="configuration-editor-header">
                          <span>{draft.saveSettingsManually ? t.pageDraftHint : t.itemInstantHint}</span>
                        </div>
                        {active.kind === "terminal" && (
                        <div className="form-grid">
                          {isWindows && (
                            <Field label={zhCN.windowsTerminalShell} wide>
                              <select value={active.value.windowsShell} onChange={(event) => setEditor({ ...active, value: { ...active.value, windowsShell: event.target.value as TerminalCommandConfig["windowsShell"] } })}>
                                <option value="powerShell">{zhCN.windowsPowerShell}</option>
                                <option value="commandPrompt">{zhCN.windowsCommandPrompt}</option>
                              </select>
                              <small className="form-help">{zhCN.windowsTerminalShellDescription}</small>
                            </Field>
                          )}
                          {isMac && (
                            <Field label={zhCN.macosTerminalApplication} wide>
                              <input type="text" maxLength={160} value={active.value.macosTerminalApplication} placeholder={zhCN.macosTerminalApplicationPlaceholder} onChange={(event) => setEditor({ ...active, value: { ...active.value, macosTerminalApplication: event.target.value } })} />
                              <small className="form-help">{zhCN.macosTerminalApplicationDescription}</small>
                            </Field>
                          )}
                          <Field label={t.executionSafety} wide><small className="form-help shell-result-warning">{t.terminalCommandWarning}</small></Field>
                        </div>
                        )}
                        {active.kind === "script" && <>
                        <div className="form-grid">
                          <Field label={t.name}><input required maxLength={80} value={active.value.name} onChange={(event) => setEditor({ ...active, value: { ...active.value, name: event.target.value } })} /></Field>
                          <Field label={t.keyword}><input required value={active.value.keyword} onChange={(event) => setEditor({ ...active, value: { ...active.value, keyword: event.target.value } })} /></Field>
                          <Field label={t.description} wide><textarea maxLength={200} value={active.value.description} placeholder={t.descriptionPlaceholder} onChange={(event) => setEditor({ ...active, value: { ...active.value, description: event.target.value } })} /></Field>
                          <Field label={t.aliases}><AliasesInput key={`script-aliases-${active.id}`} value={active.value.aliases} onChange={(aliases) => setEditor({ ...active, value: { ...active.value, aliases } })} /></Field>
                          <Field label={t.runtime}><select value={active.value.runtime} onChange={(event) => setEditor({ ...active, value: { ...active.value, runtime: event.target.value as ScriptRuntime } })}><option value="python">Python</option><option value="powerShell">PowerShell</option><option value="bash">Bash</option><option value="executable">Executable</option></select></Field>
                          <div className="form-field wide">
                            <span id={`script-path-label-${active.id}`}>{t.scriptPath}</span>
                            <div className="script-path-row">
                              <input required aria-labelledby={`script-path-label-${active.id}`} value={active.value.scriptPath} onChange={(event) => setEditor({ ...active, value: { ...active.value, scriptPath: event.target.value } })} placeholder={ui.scriptPathPlaceholder} />
                              <button className="secondary-button reveal-script-button" type="button" disabled={!active.value.scriptPath.trim()} onClick={() => void openLocation(active.value.scriptPath)}>{t.revealScript}</button>
                            </div>
                          </div>
                        </div>
                        <details className="script-advanced" open key={active.id}><summary>{ui.advanced}</summary><div className="form-grid">
                          <CommandIconField key={`script-icon-${active.id}`} value={active.value.iconDataUrl} disabled={readOnly} onChange={setCommandIcon} />
                          <Field label={t.inputHint} wide><input maxLength={160} value={active.value.inputHint} placeholder={t.scriptInputHintPlaceholder} onChange={(event) => setEditor({ ...active, value: { ...active.value, inputHint: event.target.value } })} /></Field>
                          <Field label={t.scriptResultAction} wide>
                            <select value={active.value.resultAction} onChange={(event) => setEditor({ ...active, value: { ...active.value, resultAction: event.target.value as ScriptResultAction } })}>
                              <option value="copy">{t.copyScriptResult}</option>
                              <option value="executeShell">{t.executeShellResult}</option>
                            </select>
                            {active.value.resultAction === "executeShell" && <small className="form-help shell-result-warning">{t.executeShellResultWarning}</small>}
                          </Field>
                          <Field label={t.timeout}><input type="number" min={100} max={60000} value={active.value.timeoutMs} onChange={(event) => setEditor({ ...active, value: { ...active.value, timeoutMs: Number(event.target.value) } })} /></Field>
                          <Field label={t.executionMode}><select value={active.value.immediate ? "immediate" : "enter"} onChange={(event) => setEditor({ ...active, value: { ...active.value, immediate: event.target.value === "immediate" } })}><option value="enter">{t.enterMode}</option><option value="immediate">{t.immediateMode}</option></select></Field>
                          {active.value.immediate && <Field label={t.debounce}><input type="number" min={20} max={60000} value={active.value.debounceMs} onChange={(event) => setEditor({ ...active, value: { ...active.value, debounceMs: Number(event.target.value) } })} /></Field>}
                        </div></details>
                        </>}
                        {active.kind === "web" && (
                        <div className="form-grid">
                          <Field label={t.name}><input required maxLength={80} value={active.value.name} onChange={(event) => setEditor({ ...active, value: { ...active.value, name: event.target.value } })} /></Field>
                          <Field label={t.keyword}><input required value={active.value.keyword} onChange={(event) => setEditor({ ...active, value: { ...active.value, keyword: event.target.value } })} /></Field>
                          <Field label={t.description} wide><textarea maxLength={200} value={active.value.description} placeholder={t.descriptionPlaceholder} onChange={(event) => setEditor({ ...active, value: { ...active.value, description: event.target.value } })} /></Field>
                          <CommandIconField key={`web-icon-${active.id}`} value={active.value.iconDataUrl} disabled={readOnly} onChange={setCommandIcon} />
                          <Field label={t.inputHint} wide><input maxLength={160} value={active.value.inputHint} placeholder={t.webInputHintPlaceholder} onChange={(event) => setEditor({ ...active, value: { ...active.value, inputHint: event.target.value } })} /></Field>
                          <Field label={t.aliases}><AliasesInput key={`web-aliases-${active.id}`} value={active.value.aliases} onChange={(aliases) => setEditor({ ...active, value: { ...active.value, aliases } })} /></Field>
                          <Field label={t.urlTemplate} wide><input required value={active.value.urlTemplate} onChange={(event) => setEditor({ ...active, value: { ...active.value, urlTemplate: event.target.value } })} /></Field>
                        </div>
                        )}
                        {active.kind === "translation" && (
                        <div className="form-grid">
                          <Field label={t.keyword}><input required value={active.value.keyword} onChange={(event) => setEditor({ ...active, value: { ...active.value, keyword: event.target.value } })} /></Field>
                          <Field label={t.translationProvider}><select value={active.value.provider} onChange={(event) => {
                            const provider = event.target.value as TranslationProvider;
                            resetTranslationCredentialDrafts();
                            setEditor({ ...active, value: { ...active.value, provider } });
                          }}><option value="microsoft">{t.microsoftProvider}</option><option value="google">{t.googleProvider}</option><option value="youdao">{t.youdaoProvider}</option></select></Field>
                          <Field label={t.description} wide><textarea maxLength={200} value={active.value.description} placeholder={t.descriptionPlaceholder} onChange={(event) => setEditor({ ...active, value: { ...active.value, description: event.target.value } })} /></Field>
                          <Field label={t.aliases}><AliasesInput key="translation-aliases" value={active.value.aliases} onChange={(aliases) => setEditor({ ...active, value: { ...active.value, aliases } })} /></Field>
                          {active.value.provider === "microsoft" && <Field label={t.region}><input value={active.value.region} onChange={(event) => setEditor({ ...active, value: { ...active.value, region: event.target.value } })} placeholder="eastasia" /></Field>}
                          <Field label={t.defaultTarget}><input value={active.value.defaultTargetLanguage} onChange={(event) => setEditor({ ...active, value: { ...active.value, defaultTargetLanguage: event.target.value } })} /></Field>
                          <Field label={t.chineseTarget}><input value={active.value.chineseTargetLanguage} onChange={(event) => setEditor({ ...active, value: { ...active.value, chineseTargetLanguage: event.target.value } })} /></Field>
                          {active.value.provider === "youdao" ? (
                            <>
                              <Field label={t.youdaoAppKey}><input type="password" data-independent-config disabled={readOnly} value={youdaoAppKey} onChange={(event) => setYoudaoAppKey(event.target.value)} placeholder={t.youdaoAppKeyPlaceholder} /></Field>
                              <Field label={t.youdaoAppSecret}><input type="password" data-independent-config disabled={readOnly} value={youdaoAppSecret} onChange={(event) => setYoudaoAppSecret(event.target.value)} placeholder={t.youdaoAppSecretPlaceholder} /></Field>
                              <Field label={t.translationCredentials} wide><div className="credential-status-row" data-independent-config><small className={credentialConfigured ? "credential-ok" : "credential-missing"}>{credentialConfigured ? t.credentialsConfigured : t.credentialsMissing}</small><div className="credential-actions"><button className="secondary-button" type="button" disabled={readOnly || !youdaoAppKey.trim() || !youdaoAppSecret.trim()} onClick={() => void updateCredentials("youdao")}>{t.saveCredentials}</button><button className="danger-button" type="button" disabled={readOnly || !credentialConfigured} onClick={() => void updateCredentials("youdao", true)}>{t.clearCredentials}</button></div></div></Field>
                            </>
                          ) : (
                            <Field label={active.value.provider === "microsoft" ? t.microsoftApiKey : t.googleApiKey} wide><div className="credential-row" data-independent-config><input type="password" disabled={readOnly} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={t.apiKeyPlaceholder} /><button className="secondary-button" type="button" disabled={readOnly || !apiKey.trim()} onClick={() => void updateCredentials(active.value.provider)}>{t.saveCredentials}</button><button className="danger-button" type="button" disabled={readOnly || !credentialConfigured} onClick={() => void updateCredentials(active.value.provider, true)}>{t.clearCredentials}</button></div><small className={credentialConfigured ? "credential-ok" : "credential-missing"}>{credentialConfigured ? t.credentialsConfigured : t.credentialsMissing}</small></Field>
                          )}
                          <Field label={t.providerLanguageHint} wide><small className="form-help">{active.value.provider === "youdao" ? t.youdaoLanguageHint : t.commonLanguageHint}</small></Field>
                        </div>
                        )}
                        <EditorActions onCancel={cancelEditor} onDone={commitEditor}
                          onRemove={!removable ? undefined : () => setPendingRemoval({
                            kind: removable.kind, id: removable.id, name: removable.value.name || t.unnamed,
                          })} />
                      </fieldset>}
                    </div>
                  </div>
                  <p className="configuration-hint">{draft.saveSettingsManually ? t.configurationHint : t.configurationHintInstant}</p>
                </div>
              )}

              <div hidden={section !== "appearance"}>
                <AppearanceEditor
                  persistedThemes={view?.config ?? draft}
                  onDirtyChange={setAppearanceDirty}
                  key={appearanceResetToken}
                  launcherTheme={draft.launcherTheme}
                  settingsTheme={draft.settingsTheme}
                  onChange={updateAppearanceThemes}
                  saveSettingsManually={draft.saveSettingsManually}
                  readOnly={readOnly}
                  saving={saving || autoSaving}
                />
              </div>
            </>
          )}

          </div>
          <div className="settings-notices" aria-live="polite">
          {view?.credentialStoreError && <div className="settings-error">{t.credentialWarning}：{view.credentialStoreError}</div>}
          {error && <div role="alert" className="settings-error">{error}</div>}
          </div>
          <footer className="settings-footer">
            {appearanceDirty && section !== "appearance" && <button type="button" className="draft-return" onClick={() => changeSection("appearance")}>{ui.returnToAppearance}</button>}
            {editorDirty && editor && (section !== "configuration" || !active) && <button type="button" className="draft-return" onClick={() => changeCategory(editorCategories[editor.kind])}>{ui.returnToEditor.replace("{name}", editor.kind === "script" || editor.kind === "web" ? editor.value.name || t.unnamed : editor.kind === "terminal" ? zhCN.terminalCommand : t.translation)}</button>}
            <span className="settings-save-state" data-dirty={hasUnsaved} role="status">{view?.configReadOnly ? ui.readOnly : appearanceDirty ? ui.appearanceUnsaved : credentialsDirty ? ui.credentialsUnsaved : editorDirty ? ui.editorUnsaved : configDirty ? ui.unsaved : ui.saved}</span>
            <div className="settings-actions">
              {(status || autoSaving) && <span className="saved-indicator">{autoSaving ? t.savingAutomatically : status}</span>}
              {draft && (
                <label className="settings-save-mode">
                  <span><strong>{t.unifiedSave}</strong><small>{draft.saveSettingsManually ? t.unifiedSaveManual : t.unifiedSaveInstant}</small></span>
                  <input
                    className="switch"
                    type="checkbox"
                    checked={draft.saveSettingsManually}
                    disabled={saving || autoSaving || hasUnsaved || view?.configReadOnly}
                    title={hasUnsaved ? ui.saveModeDirty : undefined}
                    aria-label={t.unifiedSave}
                    onChange={(event) => void changeSaveMode(event.target.checked)}
                  />
                </label>
              )}
              {draft?.saveSettingsManually && (
                <button className="primary-button" type="button" disabled={saving || autoSaving || view?.configReadOnly || !configDirty && !editorDirty} onClick={() => void save()}>
                  {saving ? t.saving : t.save}
                </button>
              )}
              {draft && !draft.saveSettingsManually && draft === failedDraft && (
                <button className="secondary-button" type="button" disabled={saving || autoSaving || view?.configReadOnly} onClick={() => setFailedDraft(null)}>
                  {t.retrySave}
                </button>
              )}
            </div>
            {hasUnsaved && <button type="button" className="secondary-button" disabled={saving || autoSaving} onClick={() => setPendingAction({ kind: "discard", run: discardDrafts })}>{ui.discardAll}</button>}
          </footer>
        </form>
      </div>
      <SettingsDialog open={Boolean(pendingRemoval)} title={t.confirmRemoveTitle} onClose={() => setPendingRemoval(null)} footer={<><button className="secondary-button" type="button" onClick={() => setPendingRemoval(null)}>{t.cancel}</button><button className="danger-button" type="button" onClick={confirmRemoval}>{t.confirmDelete}</button></>}>
        <p>{(draft?.saveSettingsManually ? t.confirmRemove : t.confirmRemoveInstant).replace("{name}", pendingRemoval?.name ?? "")}</p>
      </SettingsDialog>
      <SettingsDialog open={Boolean(pendingAction)} title={pendingAction?.kind === "discard" ? ui.discardTitle : ui.unsavedTitle} onClose={() => setPendingAction(null)} footer={<><button className="secondary-button" type="button" onClick={() => setPendingAction(null)}>{ui.keepEditing}</button><button className="danger-button" type="button" onClick={() => { const action = pendingAction; setPendingAction(null); action?.run(); }}>{pendingAction?.kind === "close" ? ui.closeAndDiscard : ui.discardAndContinue}</button></>}>
        <p>{pendingAction?.kind === "switch" ? ui.switchDescription : pendingAction?.kind === "discard" ? ui.discardDescription : ui.unsavedDescription}</p>
      </SettingsDialog>
    </main>
  );
}

function SearchIndex() {
  const [index, setIndex] = useState<{ indexing: boolean; indexedFileCount: number }>();
  const [error, setError] = useState("");
  const [rebuild, setRebuild] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function refresh(start = false) {
      try {
        const result = await invoke<NonNullable<typeof index>>(start ? "rebuild_file_index" : "get_index_status");
        if (!active) return;
        setIndex(result);
        setError("");
        if (start) setRebuild(false);
        else if (result.indexing) timer = window.setTimeout(refresh, 1000);
      } catch (reason) {
        if (active) { setError(String(reason)); setRebuild(false); }
      }
    }
    void refresh(rebuild);
    return () => { active = false; window.clearTimeout(timer); };
  }, [rebuild]);
  return <section className="settings-group">
    <div className="setting-row">
      <div><strong>{ui.localIndex}</strong><small role="status">{index?.indexing || rebuild ? zhCN.indexing
        : index ? ui.fileCount.replace("{count}", index.indexedFileCount.toLocaleString()) : zhCN.loading}</small>
        {error && <small role="alert">{error}</small>}
      </div>
      <button className="secondary-button" type="button" disabled={rebuild || index?.indexing} onClick={() => setRebuild(true)}>{t.rebuildNow}</button>
    </div>
  </section>;
}

function NavIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    general: "M4 7h16M4 17h16M8 4v6M16 14v6",
    search: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
    scripts: "m8 5-6 7 6 7m8-14 6 7-6 7m-2-16-4 18",
    web: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18",
    services: "M3 5h12M9 2v3M5 8c2 5 5 8 9 9M13 5c-1 6-4 10-10 13M14 21l4-11 4 11m-6-4h4",
    builtins: "m5 7 5 5-5 5m8 0h6",
    appearance: "M12 3a9 9 0 1 0 9 9c0-3-3-2-5-2s-4 0-4-3V3Z",
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name] ?? paths.general} /></svg>;
}

const editorCategories: Record<EditorState["kind"], ConfigurationCategory> = {
  terminal: "builtins", translation: "services", script: "scripts", web: "web",
};

function commandRows(config: AppConfig, category: ConfigurationCategory, active: EditorState | null, filter: string) {
  const items: EditorState[] = [];
  switch (category) {
    case "builtins": {
      const value = config.launcher.terminal;
      items.push({ kind: "terminal", id: "terminal", original: value, value });
      break;
    }
    case "services": {
      const value = config.translation;
      items.push({ kind: "translation", id: "translation", original: value, value });
      break;
    }
    case "scripts":
      for (const value of config.scriptCommands) items.push({ kind: "script", id: value.id, original: value, value });
      break;
    case "web":
      for (const value of config.webSearches) items.push({ kind: "web", id: value.id, original: value, value });
  }
  if (active && !active.original) items.unshift(active);
  const query = filter.trim().toLocaleLowerCase();
  return items.map(item => item.id === active?.id ? active : item).filter(({value, id}) =>
    !query || id === active?.id || !("name" in value) ||
    [value.name, value.keyword, value.description, ...value.aliases].some(text => text.toLocaleLowerCase().includes(query)));
}

function commandSummary(item: EditorState, view: AppConfigView | null, isMac: boolean, isWindows: boolean) {
  switch (item.kind) {
    case "terminal": {
      const target = isWindows
        ? item.value.windowsShell === "powerShell" ? zhCN.windowsPowerShell : zhCN.windowsCommandPrompt
        : isMac ? item.value.macosTerminalApplication || zhCN.macosTerminalApplication : "Bash";
      return { name: zhCN.terminalCommand, keyword: ">", description: zhCN.terminalCommandDescription, badges: [t.builtinBadge, target] };
    }
    case "translation": {
      const { provider, keyword, description } = item.value;
      const status = view?.translationCredentialStatus[provider] ? t.credentialsConfiguredBadge : t.credentialsMissingBadge;
      return { name: t.translation, keyword, description, badges: [translationProviderLabels[provider], status] };
    }
    case "script": {
      const { runtime, resultAction, immediate, debounceMs } = item.value;
      return { ...item.value, badges: [runtimeLabels[runtime], scriptResultActionLabels[resultAction], immediate ? debounceMs + " ms " + t.immediateBadge : t.enterBadge] };
    }
    case "web": return { ...item.value, badges: [t.browserBadge] };
  }
}

function ConfigurationItem({ open, enabled, name, keyword, description, badges, onToggle, onEnabledChange, readOnly }: {
  open: boolean;
  enabled: boolean;
  name: string;
  keyword: string;
  description: string;
  badges: string[];
  onToggle: () => void;
  onEnabledChange: (enabled: boolean) => void;
  readOnly: boolean;
}) {
  return (
    <article className={`configuration-item ${open ? "open" : ""} ${enabled ? "" : "disabled"}`}>
      <div className="configuration-summary">
        <button className="configuration-summary-main" type="button" aria-expanded={open} aria-controls="command-details" onClick={onToggle}>
          <span className="configuration-summary-copy">
            <span className="configuration-title-line"><strong>{name || t.unnamed}</strong><code>{keyword || "—"}</code></span>
            <span className={`configuration-description ${description ? "" : "empty"}`}>{description || t.noDescription}</span>
          </span>
          <span className="configuration-badges">{badges.map((badge) => <span className="configuration-badge" key={badge}>{badge}</span>)}</span>
        </button>
        <label className="configuration-enable-switch">
          <input
            className="switch" type="checkbox"
            checked={enabled}
            disabled={readOnly}
            aria-label={(enabled ? t.disableItem : t.enableItem).replace("{name}", name || t.unnamed)}
            onChange={(event) => onEnabledChange(event.target.checked)}
          />
        </label>
      </div>
    </article>
  );
}

function EditorActions({ onRemove, onCancel, onDone }: { onRemove?: () => void; onCancel: () => void; onDone: () => void }) {
  return (
    <div className="editor-actions">
      <div>{onRemove && <button className="danger-button" type="button" onClick={onRemove}>{t.remove}</button>}</div>
      <div className="editor-actions-right"><button className="secondary-button" type="button" onClick={onCancel}>{t.cancel}</button><button className="primary-button" type="button" onClick={onDone}>{t.completeEdit}</button></div>
    </div>
  );
}

function CommandIconField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef(0);
  const [notice, setNotice] = useState("");

  useEffect(() => () => {
    requestRef.current += 1;
  }, []);

  const loadIcon = async (file: File) => {
    const request = ++requestRef.current;
    setNotice("");
    if (!/^image\/(?:png|jpeg|webp)$/.test(file.type) || file.size > 256 * 1024) {
      setNotice(t.commandIconInvalid);
      return;
    }
    try {
      const url = await readDataUrl(file);
      await validateCommandIconImageDataUrl(url);
      if (request === requestRef.current) onChange(url);
    } catch (error) {
      if (request === requestRef.current) setNotice(error instanceof DOMException ? t.commandIconReadFailed : t.commandIconInvalid);
    }
  };

  return (
    <div className="form-field wide command-icon-field">
      <span>{t.commandIcon}</span>
      <div className="command-icon-control">
        <span className={`command-icon-preview ${value ? "loaded" : ""}`} aria-hidden="true">
          {value ? <img src={value} alt="" draggable={false} /> : "?"}
        </span>
        <span className="command-icon-copy">
          <strong>{value ? t.commandIconLoaded : t.commandIconEmpty}</strong>
          <small>{notice || t.commandIconRequirements}</small>
        </span>
        <span className="command-icon-actions">
          <input
            ref={inputRef}
            className="command-icon-file-input"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={disabled}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) loadIcon(file);
              event.currentTarget.value = "";
            }}
          />
          <button className="secondary-button" type="button" disabled={disabled} onClick={() => inputRef.current?.click()}>{t.chooseCommandIcon}</button>
          {value && <button className="secondary-button" type="button" disabled={disabled} onClick={() => { requestRef.current += 1; setNotice(""); onChange(""); }}>{t.removeCommandIcon}</button>}
        </span>
      </div>
    </div>
  );
}

function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  return <label className={`form-field ${wide ? "wide" : ""}`}><span>{label}</span>{children}</label>;
}

function AliasesInput({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  const [text, setText] = useState(() => value.join(", "));
  return (
    <input
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        onChange(aliasesFromText(event.target.value));
      }}
    />
  );
}

export default Settings;
