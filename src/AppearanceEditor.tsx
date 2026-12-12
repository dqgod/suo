import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import {
  builtinThemeIds,
  colorLuminance,
  createThemeId,
  platformMaterial,
  wallpaperImage,
  type ThemeLibrary,
  buildLauncherThemeBundle,
  buildSettingsThemeBundle,
  readDataUrl,
  parseLauncherThemeBundle,
  parseSettingsThemeBundle,
  resolveLauncherTheme,
  resolveSettingsTheme,
  validateWallpaperImageDataUrl,
  visualBounds,
  type LauncherCustomThemeConfig,
  type LauncherThemeConfig,
  type SearchBorderStyle,
  type SettingsCustomThemeConfig,
  type SettingsThemeConfig,
  type ThemeBackgroundConfig,
  type ThemeSelection,
} from "./config";
import { zhCN } from "./i18n/zh-CN";
import { appearanceRedesign as r } from "./i18n/appearance-redesign";
import SettingsDialog from "./SettingsDialog";
import "./AppearanceEditor.css";

type ThemeScope = "launcher" | "settings";
type AppearanceEditorProps = {
  launcherTheme: LauncherThemeConfig;
  settingsTheme: SettingsThemeConfig;
  persistedThemes: { launcherTheme: LauncherThemeConfig; settingsTheme: SettingsThemeConfig };
  onChange: (themes: { launcherTheme: LauncherThemeConfig; settingsTheme: SettingsThemeConfig }) => Promise<boolean>;
  saveSettingsManually: boolean;
  readOnly: boolean;
  saving?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
};

const t = zhCN.appearanceEditor;
const MAX_CUSTOM_THEMES = 12;
const MAX_THEME_BUNDLE_BYTES = Math.floor(2.5 * 1024 * 1024);
const MAX_WALLPAPER_BYTES = Math.floor(1.5 * 1024 * 1024);
const builtinLabels = { simple: r.simple, midnight: t.midnight, paper: t.paper, forest: t.forest, black: t.black } as const;
const FieldValidityContext = createContext<(label: string, valid: boolean) => void>(() => {});

function customId(theme: string) {
  return theme.startsWith("custom:") ? theme.slice("custom:".length) : null;
}

function sameId(left: string, right: string | null) {
  return right !== null && left.toLowerCase() === right.toLowerCase();
}

function themeName(scope: ThemeScope, selection: ThemeSelection, customThemes: Array<{ id: string; name: string }>) {
  if (scope === "settings" && selection === "forest") return r.graphite;
  const id = customId(selection);
  return id
    ? customThemes.find((theme) => sameId(theme.id, id))?.name ?? t.unnamedTheme
    : builtinLabels[selection as keyof typeof builtinLabels];
}

function isHexColor(value: string) {
  return /^#[\da-f]{6}$/i.test(value);
}

function contrastRatio(left: string, right: string) {
  const [bright, dark] = [colorLuminance(left), colorLuminance(right)].sort((a, b) => b - a);
  return (bright + 0.05) / (dark + 0.05);
}

function needsSceneContrastReview(theme: ThemeBackgroundConfig) {
  const material = platformMaterial(theme);
  return material.opacity < 100 || (Boolean(theme.wallpaperDataUrl) && theme.wallpaperOpacity > 0);
}

type ContrastCheck = { label: string; ratio: number; minimum: number; kind: "text" | "border" };

function launcherChecks(theme: LauncherCustomThemeConfig): ContrastCheck[] {
  const checks: ContrastCheck[] = [
    { label: t.accentColor, ratio: Math.min(contrastRatio(theme.accentColor, theme.searchBackground), contrastRatio(theme.accentColor, theme.selectedRowBackground)), minimum: 3, kind: "border" },
    { label: t.searchText, ratio: contrastRatio(theme.searchTextColor, theme.searchBackground), minimum: 4.5, kind: "text" },
    { label: t.normalPrimary, ratio: contrastRatio(theme.normalPrimaryColor, theme.normalRowBackground), minimum: 4.5, kind: "text" },
    { label: t.normalSecondary, ratio: contrastRatio(theme.normalSecondaryColor, theme.normalRowBackground), minimum: 4.5, kind: "text" },
    { label: t.selectedPrimary, ratio: contrastRatio(theme.selectedPrimaryColor, theme.selectedRowBackground), minimum: 4.5, kind: "text" },
    { label: t.selectedSecondary, ratio: contrastRatio(theme.selectedSecondaryColor, theme.selectedRowBackground), minimum: 4.5, kind: "text" },
  ];
  if (theme.windowBorderWidthPx > 0) checks.push({ label: t.windowBorder, ratio: contrastRatio(theme.windowBorder, theme.windowBackground), minimum: 3, kind: "border" });
  if (theme.searchBorderWidthPx > 0 && theme.searchBorderStyle !== "none") checks.push({ label: t.searchBorder, ratio: contrastRatio(theme.searchBorder, theme.searchBackground), minimum: 3, kind: "border" });
  return checks;
}

function settingsChecks(theme: SettingsCustomThemeConfig): ContrastCheck[] {
  return [
    { label: t.accentColor, ratio: Math.min(contrastRatio(theme.accentColor, theme.contentBackground), contrastRatio(theme.accentColor, theme.cardBackground), contrastRatio(theme.accentColor, theme.sidebarBackground)), minimum: 3, kind: "border" },
    { label: t.primaryText, ratio: contrastRatio(theme.primaryTextColor, theme.contentBackground), minimum: 4.5, kind: "text" },
    { label: t.secondaryText, ratio: contrastRatio(theme.secondaryTextColor, theme.contentBackground), minimum: 4.5, kind: "text" },
    { label: t.navText, ratio: contrastRatio(theme.navTextColor, theme.sidebarBackground), minimum: 4.5, kind: "text" },
    { label: t.borderColor, ratio: contrastRatio(theme.borderColor, theme.cardBackground), minimum: 3, kind: "border" },
  ];
}

function useFieldValidity(valid: boolean) {
  const id = useId();
  const report = useContext(FieldValidityContext);
  useEffect(() => {
    report(id, valid);
    return () => report(id, true);
  }, [id, valid, report]);
}

function ColorControl({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const valid = isHexColor(text.trim());
  useFieldValidity(valid);
  function edit(color: string) {
    setText(color);
    if (isHexColor(color.trim()) && color.trim().toLowerCase() !== value.toLowerCase()) onChange(color.trim().toLowerCase());
  }
  return <div className="appearance-control">
    <span className="appearance-control-copy"><strong>{label}</strong>
      {!valid && <small className="appearance-value-error">{r.invalidColor}</small>}
    </span>
    <span className="appearance-color-control">
      <input aria-label={t.colorAriaLabel.replace("{label}", label)} type="color" value={value} disabled={disabled} onChange={event => edit(event.target.value)} />
      <input aria-label={t.hexColorAriaLabel.replace("{label}", label)} aria-invalid={!valid} value={text} disabled={disabled}
        onChange={event => edit(event.target.value)} onKeyDown={event => {
          if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === "Escape" && !valid) { event.stopPropagation(); setText(value); }
        }} />
    </span>
  </div>;
}

function RangeControl({ label, hint, value, minimum, maximum, legalMinimum = minimum, legalMaximum = maximum, unit = " px", disabled, onChange }: { label: string; hint?: string; value: number; minimum: number; maximum: number; legalMinimum?: number; legalMaximum?: number; unit?: string; disabled: boolean; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  const valid = /^\d+$/.test(draft) && Number(draft) >= legalMinimum && Number(draft) <= legalMaximum;
  const unusual = valid && (Number(draft) < minimum || Number(draft) > maximum);
  useEffect(() => setDraft(String(value)), [value]);
  useFieldValidity(valid);
  return <div className={`appearance-control appearance-number-control ${valid ? "" : "invalid"}`}>
    <span className="appearance-control-copy"><strong>{label}</strong>{hint && <small>{hint}</small>}{!valid && <small className="appearance-value-error">{r.legalRange.replace("{min}", String(legalMinimum)).replace("{max}", String(legalMaximum))}</small>}{unusual && <small className="appearance-value-warning">{r.comfortWarning.replace("{min}", String(minimum)).replace("{max}", String(maximum))}</small>}</span>
    <span className="appearance-range-control"><input aria-label={label} type="range" min={minimum} max={maximum} value={Math.max(minimum, Math.min(maximum, value))} disabled={disabled} onChange={(event) => { const next = Number(event.target.value); setDraft(String(next)); onChange(next); }} /><input aria-label={r.exactValue.replace("{label}", label)} type="number" inputMode="numeric" step="1" min={legalMinimum} max={legalMaximum} value={draft} aria-invalid={!valid} disabled={disabled} onChange={(event) => { const next = event.target.value; setDraft(next); if (/^\d+$/.test(next) && Number(next) >= legalMinimum && Number(next) <= legalMaximum) onChange(Number(next)); }} /><span>{unit.trim()}</span></span>
  </div>;
}

function ToggleControl({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return <label className="appearance-control"><span className="appearance-control-copy"><strong>{label}</strong></span><input aria-label={label} className="switch" type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} /></label>;
}

function Section({ title, hint, children, open = false }: { title: string; hint: string; children: React.ReactNode; open?: boolean }) {
  return <details className="appearance-section" open={open}>
    <summary><span><strong>{title}</strong><small>{hint}</small></span><span aria-hidden="true">⌄</span></summary>
    <div className="appearance-control-grid">{children}</div>
  </details>;
}

function BackgroundControls({ theme, disabled, onChange, onWallpaper, onRemoveWallpaper }: { theme: ThemeBackgroundConfig; disabled: boolean; onChange: (update: (theme: ThemeBackgroundConfig) => ThemeBackgroundConfig) => void; onWallpaper: (file: File) => void; onRemoveWallpaper: () => void }) {
  const wallpaperRef = useRef<HTMLInputElement>(null);
  const updatePlatform = (field: keyof ThemeBackgroundConfig["platformOverrides"], value: number | boolean) => onChange((current) => ({ ...current, platformOverrides: { ...current.platformOverrides, [field]: value } }));
  return <Section title={t.advanced} hint={t.advancedHint}>
    <RangeControl label={t.windowOpacity} value={theme.windowOpacity} minimum={70} maximum={100} unit="%" disabled={disabled} onChange={(value) => onChange((current) => ({ ...current, windowOpacity: value }))} />
    <RangeControl label={t.blur} value={theme.blurPx} minimum={0} maximum={40} disabled={disabled} onChange={(value) => onChange((current) => ({ ...current, blurPx: value }))} />
    <RangeControl label={t.shadow} value={theme.shadowPercent} minimum={0} maximum={80} unit="%" disabled={disabled} onChange={(value) => onChange((current) => ({ ...current, shadowPercent: value }))} />
    <label className="appearance-control"><span className="appearance-control-copy"><strong>{t.wallpaper}</strong><small>{theme.wallpaperDataUrl ? t.wallpaperLoaded : t.wallpaperEmpty}</small></span><span className="appearance-inline-actions"><input ref={wallpaperRef} className="appearance-hidden-input" type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled} onChange={(event) => { const file = event.target.files?.[0]; if (file) onWallpaper(file); event.currentTarget.value = ""; }} /><button type="button" disabled={disabled} onClick={() => wallpaperRef.current?.click()}>{t.chooseImage}</button>{theme.wallpaperDataUrl && <button type="button" disabled={disabled} onClick={onRemoveWallpaper}>{t.remove}</button>}</span></label>
    <RangeControl label={t.wallpaperOpacity} value={theme.wallpaperOpacity} minimum={0} maximum={60} unit="%" disabled={disabled} onChange={(value) => onChange((current) => ({ ...current, wallpaperOpacity: value }))} />
    <div className="appearance-wide-control"><ToggleControl label={t.platformOverrides} checked={theme.platformOverrides.enabled} disabled={disabled} onChange={(value) => updatePlatform("enabled", value)} />
      {theme.platformOverrides.enabled && <div className="appearance-platform-grid"><div><strong>{t.windows}</strong><RangeControl label={t.blur} value={theme.platformOverrides.windowsBlurPx} minimum={0} maximum={40} disabled={disabled} onChange={(value) => updatePlatform("windowsBlurPx", value)} /><RangeControl label={t.windowOpacity} value={theme.platformOverrides.windowsOpacity} minimum={70} maximum={100} unit="%" disabled={disabled} onChange={(value) => updatePlatform("windowsOpacity", value)} /></div><div><strong>{t.macos}</strong><RangeControl label={t.blur} value={theme.platformOverrides.macosBlurPx} minimum={0} maximum={40} disabled={disabled} onChange={(value) => updatePlatform("macosBlurPx", value)} /><RangeControl label={t.windowOpacity} value={theme.platformOverrides.macosOpacity} minimum={70} maximum={100} unit="%" disabled={disabled} onChange={(value) => updatePlatform("macosOpacity", value)} /></div></div>}
    </div>
  </Section>;
}

function ContrastAudit({ checks, sceneReview, label }: { checks: ContrastCheck[]; sceneReview: boolean; label: string }) {
  return <div className="appearance-contrast-audit" aria-live="polite"><strong>{t.contrastTitle} · {label}</strong><small>{sceneReview ? t.contrastSceneHint : t.contrastHint}</small><div>{checks.map((check) => { const ok = check.ratio >= check.minimum; const verified = ok && !sceneReview; return <span key={check.label} className={verified ? "ok" : "warning"}>{check.kind === "text" ? t.contrastText : t.contrastBorder} · {check.label} {check.ratio.toFixed(1)}:1 {verified ? t.contrastPass : ok ? t.contrastSceneReview : t.contrastAdjust}</span>; })}</div></div>;
}

function LauncherControls({ theme, disabled, update, onWallpaper, onRemoveWallpaper }: { theme: LauncherCustomThemeConfig; disabled: boolean; update: (update: (theme: LauncherCustomThemeConfig) => LauncherCustomThemeConfig) => void; onWallpaper: (file: File) => void; onRemoveWallpaper: () => void }) {
  return <>
    <Section title={t.launcherStructure} hint={t.launcherStructureHint} open>
      <ColorControl label={t.accentColor} value={theme.accentColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, accentColor: value }))} />
      <ColorControl label={t.windowBackground} value={theme.windowBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, windowBackground: value }))} />
      <ColorControl label={t.windowBorder} value={theme.windowBorder} disabled={disabled} onChange={(value) => update((current) => ({ ...current, windowBorder: value }))} />
      <RangeControl label={t.windowBorderWidth} value={theme.windowBorderWidthPx} minimum={0} maximum={4} disabled={disabled} onChange={(value) => update((current) => ({ ...current, windowBorderWidthPx: value }))} />
      <RangeControl label={t.windowWidth} value={theme.windowWidthPx} minimum={Math.max(620, theme.searchWidthPx)} maximum={Math.max(900, theme.searchWidthPx)} legalMinimum={Math.max(visualBounds.launcherTheme.windowWidthPx.min, theme.searchWidthPx)} legalMaximum={visualBounds.launcherTheme.windowWidthPx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, windowWidthPx: value }))} />
      <RangeControl label={t.windowRadius} value={theme.windowRadiusPx} minimum={0} maximum={28} legalMinimum={visualBounds.launcherTheme.windowRadiusPx.min} legalMaximum={visualBounds.launcherTheme.windowRadiusPx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, windowRadiusPx: value }))} />
      <ColorControl label={t.searchBackground} value={theme.searchBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, searchBackground: value }))} />
      <ColorControl label={t.searchBorder} value={theme.searchBorder} disabled={disabled} onChange={(value) => update((current) => ({ ...current, searchBorder: value, searchBorderWidthPx: current.searchBorderWidthPx || 2, searchBorderStyle: current.searchBorderStyle === "none" ? "solid" : current.searchBorderStyle }))} />
      <label className="appearance-control"><span className="appearance-control-copy"><strong>{t.searchBorderStyle}</strong></span><select value={theme.searchBorderStyle} disabled={disabled} onChange={(event) => { const style = event.target.value as SearchBorderStyle; update((current) => ({ ...current, searchBorderStyle: style, searchBorderWidthPx: style !== "none" && current.searchBorderWidthPx === 0 ? 2 : current.searchBorderWidthPx })); }}><option value="solid">{t.solid}</option><option value="dashed">{t.dashed}</option><option value="dotted">{t.dotted}</option><option value="double">{t.double}</option><option value="none">{t.none}</option></select></label>
      <RangeControl label={t.searchBorderWidth} value={theme.searchBorderWidthPx} minimum={0} maximum={12} legalMaximum={32} disabled={disabled} onChange={(value) => update((current) => ({ ...current, searchBorderWidthPx: value, searchBorderStyle: value > 0 && current.searchBorderStyle === "none" ? "solid" : current.searchBorderStyle }))} />
      <RangeControl label={t.searchWidth} hint={t.searchWidthTracksWindow} value={theme.searchWidthPx} minimum={Math.min(320, theme.windowWidthPx)} maximum={Math.max(1_200, theme.windowWidthPx)} legalMinimum={visualBounds.launcherTheme.searchWidthPx.min} legalMaximum={visualBounds.launcherTheme.searchWidthPx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, searchWidthPx: value, windowWidthPx: Math.max(current.windowWidthPx, value) }))} />
      <RangeControl label={t.searchLeftSpace} value={theme.searchLeftSpacePx} minimum={0} maximum={64} legalMaximum={128} disabled={disabled} onChange={(value) => update((current) => ({ ...current, searchLeftSpacePx: value }))} />
      <RangeControl label={t.searchVerticalSpace} hint={t.searchVerticalSpaceHint} value={theme.searchVerticalSpacePx} minimum={0} maximum={32} legalMaximum={64} disabled={disabled} onChange={(value) => update((current) => ({ ...current, searchVerticalSpacePx: value }))} />
      <ColorControl label={t.searchText} value={theme.searchTextColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, searchTextColor: value }))} />
      <RangeControl label={t.searchFontSize} value={theme.searchFontSizePx} minimum={8} maximum={64} legalMinimum={visualBounds.launcherTheme.searchFontSizePx.min} legalMaximum={visualBounds.launcherTheme.searchFontSizePx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, searchFontSizePx: value }))} />
      <ToggleControl label={t.showSearchIcon} checked={theme.showSearchIcon} disabled={disabled} onChange={(value) => update((current) => ({ ...current, showSearchIcon: value }))} />
      <ToggleControl label={t.showLogo} checked={theme.showLogo} disabled={disabled} onChange={(value) => update((current) => ({ ...current, showLogo: value }))} />
      <ToggleControl label={t.showProviderStatus} checked={theme.showProviderStatus} disabled={disabled} onChange={(value) => update((current) => ({ ...current, showProviderStatus: value }))} />
      <ToggleControl label={t.showFooterHints} checked={theme.showFooterHints} disabled={disabled} onChange={(value) => update((current) => ({ ...current, showFooterHints: value }))} />
    </Section>
    <Section title={t.normalResults} hint={t.normalResultsHint}>
      <ColorControl label={t.normalRowBackground} value={theme.normalRowBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, normalRowBackground: value }))} />
      <ColorControl label={t.normalPrimary} value={theme.normalPrimaryColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, normalPrimaryColor: value }))} />
      <RangeControl label={t.normalPrimarySize} value={theme.normalPrimaryFontSizePx} minimum={12} maximum={20} legalMinimum={visualBounds.launcherTheme.normalPrimaryFontSizePx.min} legalMaximum={visualBounds.launcherTheme.normalPrimaryFontSizePx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, normalPrimaryFontSizePx: value }))} />
      <ColorControl label={t.normalSecondary} value={theme.normalSecondaryColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, normalSecondaryColor: value }))} />
      <RangeControl label={t.normalSecondarySize} value={theme.normalSecondaryFontSizePx} minimum={10} maximum={18} legalMinimum={visualBounds.launcherTheme.normalSecondaryFontSizePx.min} legalMaximum={visualBounds.launcherTheme.normalSecondaryFontSizePx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, normalSecondaryFontSizePx: value }))} />
      <RangeControl label={t.rowHeight} value={theme.normalRowHeightPx} minimum={44} maximum={84} legalMinimum={visualBounds.launcherTheme.normalRowHeightPx.min} legalMaximum={visualBounds.launcherTheme.normalRowHeightPx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, normalRowHeightPx: value }))} />
    </Section>
    <Section title={t.selectedAndIcons} hint={t.selectedAndIconsHint}>
      <ColorControl label={t.selectedBackground} value={theme.selectedRowBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, selectedRowBackground: value }))} />
      <ColorControl label={t.selectedPrimary} value={theme.selectedPrimaryColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, selectedPrimaryColor: value }))} />
      <RangeControl label={t.selectedPrimarySize} value={theme.selectedPrimaryFontSizePx} minimum={12} maximum={20} legalMinimum={visualBounds.launcherTheme.selectedPrimaryFontSizePx.min} legalMaximum={visualBounds.launcherTheme.selectedPrimaryFontSizePx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, selectedPrimaryFontSizePx: value }))} />
      <ColorControl label={t.selectedSecondary} value={theme.selectedSecondaryColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, selectedSecondaryColor: value }))} />
      <RangeControl label={t.selectedSecondarySize} value={theme.selectedSecondaryFontSizePx} minimum={10} maximum={18} legalMinimum={visualBounds.launcherTheme.selectedSecondaryFontSizePx.min} legalMaximum={visualBounds.launcherTheme.selectedSecondaryFontSizePx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, selectedSecondaryFontSizePx: value }))} />
      <RangeControl label={t.iconSize} value={theme.iconSizePx} minimum={16} maximum={64} legalMinimum={visualBounds.launcherTheme.iconSizePx.min} legalMaximum={visualBounds.launcherTheme.iconSizePx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, iconSizePx: value }))} />
      <label className="appearance-control"><span className="appearance-control-copy"><strong>{t.maxResults}</strong></span><select value={theme.maxResults} disabled={disabled} onChange={(event) => update((current) => ({ ...current, maxResults: Number(event.target.value) as LauncherCustomThemeConfig["maxResults"] }))}>{([6, 8, 10, 12] as const).map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      <ToggleControl label={t.showSourceBadge} checked={theme.showSourceBadge} disabled={disabled} onChange={(value) => update((current) => ({ ...current, showSourceBadge: value }))} />
    </Section>
    <BackgroundControls theme={theme} disabled={disabled} onWallpaper={onWallpaper} onRemoveWallpaper={onRemoveWallpaper} onChange={(updater) => update((current) => ({ ...current, ...updater(current) }))} />
  </>;
}

function SettingsControls({ theme, disabled, update, onWallpaper, onRemoveWallpaper }: { theme: SettingsCustomThemeConfig; disabled: boolean; update: (update: (theme: SettingsCustomThemeConfig) => SettingsCustomThemeConfig) => void; onWallpaper: (file: File) => void; onRemoveWallpaper: () => void }) {
  return <>
    <Section title={t.settingsStructure} hint={t.settingsStructureHint} open>
      <ColorControl label={t.accentColor} value={theme.accentColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, accentColor: value }))} />
      <ColorControl label={t.windowBackground} value={theme.windowBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, windowBackground: value }))} />
      <ColorControl label={t.titlebarBackground} value={theme.titlebarBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, titlebarBackground: value }))} />
      <ColorControl label={t.sidebarBackground} value={theme.sidebarBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, sidebarBackground: value }))} />
      <ColorControl label={t.contentBackground} value={theme.contentBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, contentBackground: value }))} />
      <ColorControl label={t.cardBackground} value={theme.cardBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, cardBackground: value }))} />
      <ColorControl label={t.borderColor} value={theme.borderColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, borderColor: value }))} />
    </Section>
    <Section title={t.settingsText} hint={t.settingsTextHint}>
      <ColorControl label={t.primaryText} value={theme.primaryTextColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, primaryTextColor: value }))} />
      <ColorControl label={t.secondaryText} value={theme.secondaryTextColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, secondaryTextColor: value }))} />
      <ColorControl label={t.navText} value={theme.navTextColor} disabled={disabled} onChange={(value) => update((current) => ({ ...current, navTextColor: value }))} />
      <ColorControl label={t.selectedNav} value={theme.selectedNavBackground} disabled={disabled} onChange={(value) => update((current) => ({ ...current, selectedNavBackground: value }))} />
      <RangeControl label={t.baseFontSize} value={theme.baseFontSizePx} minimum={12} maximum={20} legalMinimum={visualBounds.settingsTheme.baseFontSizePx.min} legalMaximum={visualBounds.settingsTheme.baseFontSizePx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, baseFontSizePx: value }))} />
      <RangeControl label={t.windowRadius} value={theme.radiusPx} minimum={0} maximum={28} legalMinimum={visualBounds.settingsTheme.radiusPx.min} legalMaximum={visualBounds.settingsTheme.radiusPx.max} disabled={disabled} onChange={(value) => update((current) => ({ ...current, radiusPx: value }))} />
    </Section>
    <BackgroundControls theme={theme} disabled={disabled} onWallpaper={onWallpaper} onRemoveWallpaper={onRemoveWallpaper} onChange={(updater) => update((current) => ({ ...current, ...updater(current) }))} />
  </>;
}

function LauncherPreview({ theme, compact = false }: { theme: LauncherCustomThemeConfig; compact?: boolean }) {
  const material = platformMaterial(theme);
  const scale = Math.min(1, 420 / theme.windowWidthPx);
  const scaled = (value: number) => `${value === 0 ? 0 : Math.max(1, Math.round(value * scale))}px`;
  const previewLeftSpace = Math.round(theme.searchLeftSpacePx * scale);
  const previewSideGap = Math.min(11, previewLeftSpace, Math.round((theme.windowWidthPx - theme.searchWidthPx) * scale / 2) || 11);
  const style = {
    "--preview-accent": theme.accentColor,
    "--preview-window": theme.windowBackground,
    "--preview-window-border": theme.windowBorder,
    "--preview-window-border-width": scaled(theme.windowBorderWidthPx),
    "--preview-window-opacity": material.opacity + "%",
    "--preview-blur": material.blurPx + "px",
    "--preview-shadow-opacity": String(theme.shadowPercent / 100),
    "--preview-wallpaper": wallpaperImage(theme.wallpaperDataUrl),
    "--preview-wallpaper-opacity": String(theme.wallpaperOpacity / 100),
    "--preview-search": theme.searchBackground,
    "--preview-search-border": theme.searchBorder,
    "--preview-search-border-style": theme.searchBorderStyle,
    "--preview-search-width": (theme.searchWidthPx / theme.windowWidthPx) * 100 + "%",
    "--preview-search-text": theme.searchTextColor,
    "--preview-row": theme.normalRowBackground,
    "--preview-row-primary": theme.normalPrimaryColor,
    "--preview-row-secondary": theme.normalSecondaryColor,
    "--preview-selected": theme.selectedRowBackground,
    "--preview-selected-primary": theme.selectedPrimaryColor,
    "--preview-selected-secondary": theme.selectedSecondaryColor,
    "--preview-window-width": `${Math.min(100, theme.windowWidthPx / 900 * 100)}%`,
    "--preview-radius": scaled(theme.windowRadiusPx),
    "--preview-search-size": scaled(theme.searchFontSizePx),
    "--preview-search-border-width": scaled(theme.searchBorderWidthPx),
    "--preview-search-side-gap": `${previewSideGap}px`,
    "--preview-search-left-padding": `${previewLeftSpace - previewSideGap}px`,
    "--preview-search-vertical-gap": scaled(theme.searchVerticalSpacePx),
    "--preview-row-primary-size": scaled(theme.normalPrimaryFontSizePx),
    "--preview-row-secondary-size": scaled(theme.normalSecondaryFontSizePx),
    "--preview-selected-primary-size": scaled(theme.selectedPrimaryFontSizePx),
    "--preview-selected-secondary-size": scaled(theme.selectedSecondaryFontSizePx),
    "--preview-row-height": scaled(theme.normalRowHeightPx),
    "--preview-icon-size": scaled(theme.iconSizePx),
  } as CSSProperties;
  const rows = [
    { kind: "wechat", title: t.previewAppTitle, path: t.previewAppPath, badge: t.previewAppBadge, selected: true },
    { kind: "folder", title: t.previewFolderTitle, path: t.previewFolderPath, badge: t.previewFolderBadge },
    { kind: "file", title: t.previewFileTitle, path: t.previewFilePath, badge: t.previewFileBadge },
  ];

  return <><div className="appearance-launcher-preview" style={style} data-compact={compact} data-provider-status={theme.showProviderStatus} data-footer-hints={theme.showFooterHints}>
    <div className="appearance-live-search">{theme.showSearchIcon && <span aria-hidden="true">⌕</span>}<strong>{compact ? zhCN.searchPlaceholder : t.previewQuery}</strong>{theme.showLogo && <i aria-hidden="true">◇</i>}</div>
    {!compact && <><div className="appearance-live-provider" hidden={!theme.showProviderStatus}>{t.previewProviderStatus}</div>
    <div className="appearance-live-results">{rows.map((row, index) => <div key={`${row.kind}-${index}`} className={`appearance-live-row ${row.selected ? "selected" : ""}`}><PreviewIcon kind={row.kind} /><span><strong>{row.title}</strong><small>{row.path}</small></span>{theme.showSourceBadge && <em>{row.badge}</em>}</div>)}</div>
    <div className="appearance-live-footer" hidden={!theme.showFooterHints}>{t.previewFooterHints}</div></>}
  </div>
    <p className="appearance-native-note">{compact ? r.compactHint : <>
      {t.previewLauncherDimensions.replace("{width}", String(theme.windowWidthPx)).replace("{count}", String(theme.maxResults))}
      {" · "}{t.previewSampleRows.replace("{count}", String(rows.length))}<br />{t.nativeIconNote}
    </>}</p>
  </>;
}

function PreviewIcon({ kind }: { kind: string }) {
  if (kind === "wechat") return <span className="appearance-live-icon wechat" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M8 23c0-8 7-14 15-14s15 6 15 14-7 14-15 14c-2 0-4 0-6-1l-6 4 2-6c-3-3-5-7-5-11Z" fill="#20bf63"/><circle cx="18" cy="21" r="2" fill="white"/><circle cx="27" cy="21" r="2" fill="white"/><path d="M25 31c5 0 10-4 10-9 0-5-5-9-10-9" fill="none" stroke="white" strokeWidth="2" opacity=".9"/></svg></span>;
  if (kind === "folder") return <span className="appearance-live-icon folder" aria-hidden="true">▰</span>;
  return <span className="appearance-live-icon file" aria-hidden="true">▤</span>;
}

function SettingsPreview({ theme }: { theme: SettingsCustomThemeConfig }) {
  const material = platformMaterial(theme);
  const style = { "--preview-settings-accent": theme.accentColor, "--preview-settings-window": theme.windowBackground, "--preview-settings-titlebar": theme.titlebarBackground, "--preview-settings-sidebar": theme.sidebarBackground, "--preview-settings-content": theme.contentBackground, "--preview-settings-card": theme.cardBackground, "--preview-settings-border": theme.borderColor, "--preview-settings-primary": theme.primaryTextColor, "--preview-settings-secondary": theme.secondaryTextColor, "--preview-settings-nav": theme.navTextColor, "--preview-settings-selected": theme.selectedNavBackground, "--preview-settings-font-size": `${theme.baseFontSizePx}px`, "--preview-settings-radius": `${theme.radiusPx}px`, "--preview-window-opacity": `${material.opacity}%`, "--preview-blur": `${material.blurPx}px`, "--preview-shadow-opacity": String(theme.shadowPercent / 100), "--preview-wallpaper": wallpaperImage(theme.wallpaperDataUrl), "--preview-wallpaper-opacity": String(theme.wallpaperOpacity / 100) } as CSSProperties;
  return <div className="appearance-settings-preview" style={style}><header><strong>{t.previewSettingsTitle}</strong><span>×</span></header><div><aside><span>{t.previewGeneral}</span><span>{t.previewSearch}</span><span>{t.previewCommands}</span><strong>{t.previewAppearance}</strong></aside><main><h3>{t.previewPageTitle}</h3><p>{t.previewPageCopy}</p><section><strong>{t.previewCardTitle}</strong><p>{t.previewCardCopy}</p><i /><i /><i /></section></main></div></div>;
}

// Fit the same live sample to the remaining editor space, even for large legal fonts.
function CompactPreview({ name, children }: { name: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const sample = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    const outer = frame.current;
    const inner = sample.current;
    if (!expanded || !outer || !inner) return;
    const fit = () => {
      if (!inner.offsetHeight) return;
      const scale = Math.min(outer.clientWidth / inner.offsetWidth, outer.clientHeight / inner.offsetHeight, 1);
      inner.style.transform = `translateX(-50%) scale(${scale})`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    observer.observe(inner);
    fit();
    return () => observer.disconnect();
  }, [expanded]);
  return <div className="compact-preview">
    <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
      {r.livePreview} · {name}<span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
    </button>
    <div ref={frame} id={id} className="compact-preview-frame" hidden={!expanded}>
      {expanded && <div ref={sample} className="compact-preview-sample">{children}</div>}
    </div>
  </div>;
}

type Skin = LauncherCustomThemeConfig | SettingsCustomThemeConfig;

// Only the selected skin can be edited. Keep a single unsaved copy per
// scope so saving one library never replaces edits in the other.
function useSkin<T extends Skin>(
  library: ThemeLibrary<T>, resolve: (config: ThemeLibrary<T>) => T,
  defaultTheme: "simple" | "forest", save: (config: ThemeLibrary<T>) => Promise<boolean>,
) {
  const [selection, select] = useState(library.theme);
  const [draft, setDraft] = useState<T | null>(null);
  const original = library.customThemes.find(item => sameId(item.id, customId(selection)));
  const selected = draft ?? original;
  const preview = selected ?? resolve({ ...library, theme: selection,
    accentColor: selection === library.theme ? library.accentColor : "" });
  const dirty = useMemo(() => !!draft && JSON.stringify(draft) !== JSON.stringify(original), [draft, original]);
  const items = !draft ? library.customThemes : original
    ? library.customThemes.map(item => item === original ? draft : item)
    : [...library.customThemes, draft];

  function choose(next: ThemeSelection) {
    setDraft(null);
    select(next);
  }
  function add(skin: T) {
    setDraft(skin);
    select(("custom:" + skin.id) as ThemeSelection);
  }
  function update(change: (current: T) => T) {
    if (selected) setDraft(current => change(current ?? selected));
  }
  function activate(theme: ThemeSelection) {
    const accentColor = customId(theme) ? library.accentColor
      : resolve({ ...library, theme, accentColor: "" }).accentColor;
    return { ...library, theme, accentColor };
  }
  async function remove() {
    if (!original) { choose(library.theme); return true; }
    const next = selection === library.theme ? activate(defaultTheme) : library;
    if (!await save({ ...next, customThemes: library.customThemes.filter(item => item !== original) })) return false;
    choose(next.theme);
    return true;
  }
  async function commit() {
    const next = dirty ? { ...library, customThemes: items } : activate(selection);
    if (!await save(next)) return false;
    setDraft(null);
    return true;
  }
  return {
    selection, selected, original, preview, items, dirty, choose, add, update, remove, commit,
    rename: (name: string) => update(theme => ({ ...theme, name })),
    wallpaper: (wallpaperDataUrl: string) => update(theme => ({ ...theme, wallpaperDataUrl })),
    reset: () => update(({ id, name }) => ({ ...resolve({ ...library, theme: defaultTheme, accentColor: "" }), id, name })),
  };
}

export default function AppearanceEditor({ launcherTheme, settingsTheme, persistedThemes, onChange, saveSettingsManually, readOnly, saving = false, onDirtyChange }: AppearanceEditorProps) {
  const [scope, setScope] = useState<ThemeScope>("launcher");
  const launcher = useSkin(launcherTheme, resolveLauncherTheme, "simple", next => onChange({ launcherTheme: next, settingsTheme }));
  const settings = useSkin(settingsTheme, resolveSettingsTheme, "forest", next => onChange({ launcherTheme, settingsTheme: next }));
  const skin = scope === "launcher" ? launcher : settings;
  const { selected: selectedCustom, selection: editingSelection, items: editingCustomThemes, dirty: hasThemeChanges } = skin;
  const launcherPreview = launcher.preview;
  const settingsPreview = settings.preview;
  const [compactPreview, setCompactPreview] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [notice, setNotice] = useState("");
  // Drop the two-step save hint once a successful global save updates the persisted view.
  useEffect(() => {
    setNotice(current => [t.activeThemeAddedToDraft, t.savedThemeToDraft, t.deletedThemeToDraft].some(hint => current.startsWith(hint)) ? "" : current);
  }, [persistedThemes.launcherTheme, persistedThemes.settingsTheme]);
  const [importing, setImporting] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryWarning, setLibraryWarning] = useState("");
  const [libraryFilter, setLibraryFilter] = useState<"all" | "builtin" | "custom">("all");
  const [librarySearch, setLibrarySearch] = useState("");
  const [invalidIds, setInvalidIds] = useState<Set<string>>(() => new Set());
  const editPanel = useRef<HTMLElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Record<ThemeScope, HTMLButtonElement | null>>({ launcher: null, settings: null });
  const disabled = readOnly || saving || importing;
  const reportValidity = useCallback((id: string, valid: boolean) => {
    setInvalidIds((current) => {
      if (valid && !current.has(id) || !valid && current.has(id)) return current;
      const next = new Set(current);
      if (valid) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const checks = scope === "launcher" ? launcherChecks(launcherPreview) : settingsChecks(settingsPreview);
  const checksPass = checks.every((check) => check.ratio >= check.minimum);
  const sceneReview = needsSceneContrastReview(scope === "launcher" ? launcherPreview : settingsPreview);
  const contrastVerified = checksPass && !sceneReview;
  const contrastLabel = contrastVerified ? t.contrastPass : checksPass ? t.contrastSceneReview
    : checks.some(check => check.kind === "text" && check.ratio < check.minimum) ? t.contrastAdjust : r.faintBorder;
  const missingName = !!selectedCustom && !selectedCustom.name.trim();
  const dirty = launcher.dirty || settings.dirty || invalidIds.size > 0;
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const chooseScope = (next: ThemeScope) => {
    if (importing || saving) return;
    if (invalidIds.size) { setNotice(r.invalidValues); returnToEdit(); return; }
    setScope(next);
    tabRefs.current[next]?.focus();
    setNotice("");
  };
  const onScopeKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next = event.key === "Home" ? "launcher" : event.key === "End" ? "settings" : scope === "launcher" ? "settings" : "launcher";
    chooseScope(next);
  };
  const returnToEdit = () => {
    setLibraryOpen(false);
    requestAnimationFrame(() => {
      const panel = editPanel.current;
      const field = panel?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')
        ?? panel?.querySelector<HTMLInputElement>(".appearance-custom-editor header input");
      field?.focus();
    });
  };
  const chooseEditingTheme = (selection: ThemeSelection) => {
    if (selection === editingSelection) return true;
    if (invalidIds.size || hasThemeChanges) {
      setLibraryWarning(invalidIds.size ? r.invalidValues : t.saveBeforeSwitchingTheme);
      return false;
    }
    skin.choose(selection);
    setNotice("");
    return true;
  };
  const canAdd = () => {
    if (invalidIds.size) setNotice(r.invalidValues);
    else if (hasThemeChanges) setNotice(t.saveBeforeSwitchingTheme);
    else if (editingCustomThemes.length >= MAX_CUSTOM_THEMES) setNotice(t.customThemeLimit.replace("{max}", String(MAX_CUSTOM_THEMES)));
    else return true;
    return false;
  };
  const createTheme = () => {
    if (!canAdd()) return;
    const suffix = t.copyName.replace("{name}", "");
    const name = editingName.slice(0, 40 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix;
    const id = createThemeId(scope);
    if (scope === "launcher") launcher.add({ ...launcherPreview, id, name });
    else settings.add({ ...settingsPreview, id, name });
    setNotice(t.createdTheme);
    returnToEdit();
  };
  const deleteTheme = async () => {
    setConfirmDelete(false);
    if (disabled) return;
    if (!await skin.remove()) return setNotice(t.themeSaveFailed);
    setNotice(!skin.original ? t.deletedUnsavedTheme : saveSettingsManually ? t.deletedThemeToDraft : t.deletedTheme);
  };
  const resetTheme = () => {
    skin.reset();
    setResetKey(key => key + 1);
    setNotice(t.resetTheme);
  };
  const importError = (targetScope: ThemeScope, value: unknown, error: unknown) => {
    const schemas = targetScope === "launcher" ? ["suo-launcher-theme-v1", "suo-launcher-theme-v2", "suo-launcher-theme-v3"] : ["suo-settings-theme-v1"];
    const expectedSchema = schemas.join(" / ");
    const schema = value && typeof value === "object" && "schema" in value ? (value as { schema?: unknown }).schema : "";
    const version = value && typeof value === "object" && "version" in value ? (value as { version?: unknown }).version : undefined;
    const detail = error instanceof Error ? error.message.trim() : "";
    if (error instanceof SyntaxError) return t.invalidJson;
    if (schema === "suo-theme-v1") return t.legacySchema;
    const wrongScope = targetScope === "launcher" ? schema === "suo-settings-theme-v1" : schema === "suo-launcher-theme-v1" || schema === "suo-launcher-theme-v2" || schema === "suo-launcher-theme-v3";
    if (wrongScope) return t.wrongScope.replace("{scope}", targetScope === "launcher" ? t.settingsScope : t.launcherScope);
    const knownSchema = typeof schema === "string" && schemas.includes(schema);
    const expectedVersion = schema === "suo-launcher-theme-v3" ? 3 : schema === "suo-launcher-theme-v2" ? 2 : 1;
    if (knownSchema && version !== expectedVersion) {
      return typeof version === "number"
        ? t.unsupportedThemeVersion.replace("{version}", `v${version}`).replace("{supported}", `v${expectedVersion}`)
        : t.invalidThemeVersion.replace("{supported}", String(expectedVersion));
    }
    if (knownSchema) {
      return detail
        ? t.invalidThemeFieldsWithReason.replace("{reason}", detail)
        : t.invalidThemeFields;
    }
    return t.invalidSchema.replace("{schema}", expectedSchema);
  };
  const importTheme = async (file: File) => {
    if (disabled || !canAdd()) return;
    if (file.size > MAX_THEME_BUNDLE_BYTES) return setNotice(t.bundleTooLarge);
    setImporting(true);
    let value: unknown;
    try {
      value = JSON.parse(await file.text());
      const id = createThemeId(scope);
      if (scope === "launcher") {
        const { theme } = parseLauncherThemeBundle(value);
        await validateWallpaperImageDataUrl(theme.wallpaperDataUrl);
        launcher.add({ ...theme, id });
        setNotice(t.importedTheme.replace("{name}", theme.name));
      } else {
        const { theme } = parseSettingsThemeBundle(value);
        await validateWallpaperImageDataUrl(theme.wallpaperDataUrl);
        settings.add({ ...theme, id });
        setNotice(t.importedTheme.replace("{name}", theme.name));
      }
    } catch (error) {
      setNotice(error instanceof DOMException ? t.unableToReadBundle
        : t.importFailed.replace("{reason}", importError(scope, value, error)));
    } finally {
      setImporting(false);
    }
  };
  const exportTheme = () => {
    try {
      const bundle = scope === "launcher" ? buildLauncherThemeBundle(launcherPreview) : buildSettingsThemeBundle(settingsPreview);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob); const anchor = document.createElement("a");
      anchor.href = url; anchor.download = `${scope}-theme.json`; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setNotice(t.exportedTheme);
    } catch {
      setNotice(t.invalidThemeDraft);
    }
  };
  const loadWallpaper = async (file: File) => {
    if (disabled || !/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > MAX_WALLPAPER_BYTES) return setNotice(t.wallpaperTooLarge);
    setImporting(true);
    try {
      const dataUrl = await readDataUrl(file);
      await validateWallpaperImageDataUrl(dataUrl);
      skin.wallpaper(dataUrl);
      setNotice(t.wallpaperLoaded);
    } catch (error) {
      setNotice(error instanceof DOMException ? t.wallpaperUnableToRead : t.wallpaperInvalid);
    } finally {
      setImporting(false);
    }
  };
  const removeWallpaper = () => skin.wallpaper("");
  const draftScope = scope === "launcher" ? launcherTheme : settingsTheme;
  const persistedScope = scope === "launcher" ? persistedThemes.launcherTheme : persistedThemes.settingsTheme;
  const activeSelection = persistedScope.theme;
  const pendingSelection = draftScope.theme !== activeSelection;
  const editingName = themeName(scope, editingSelection, editingCustomThemes);
  const editingIsActive = editingSelection === activeSelection;
  const canApplySavedInactiveTheme = editingSelection !== draftScope.theme && !hasThemeChanges;
  const primaryActionLabel = canApplySavedInactiveTheme
    ? t.applyTheme
    : !saveSettingsManually && editingIsActive ? t.saveAndApply : t.saveTheme;
  const primaryActionHint = hasThemeChanges
    ? (saveSettingsManually ? t.saveThemeManualHint : editingIsActive ? t.saveActiveThemeHint : t.saveInactiveThemeHint)
    : canApplySavedInactiveTheme ? t.applySavedThemeHint : t.noThemeChanges;
  const runPrimaryAction = async () => {
    if (disabled || invalidIds.size) return;
    try {
      if (scope === "launcher") buildLauncherThemeBundle(launcherPreview);
      else buildSettingsThemeBundle(settingsPreview);
    } catch {
      return setNotice(t.invalidThemeDraft);
    }
    if (!await skin.commit()) return setNotice(t.themeSaveFailed);
    if (canApplySavedInactiveTheme) return setNotice(saveSettingsManually ? t.activeThemeAddedToDraft : t.activeThemeApplied);
    const message = saveSettingsManually ? t.savedThemeToDraft : editingIsActive ? t.savedThemeAndApplied : t.savedThemeWithoutSwitching;
    setNotice(contrastVerified ? message : message + " " + t.savedWithReadabilityWarning);
  };
  const editingSwatchStyle = {
    "--appearance-swatch-background": scope === "launcher" ? launcherPreview.windowBackground : settingsPreview.windowBackground,
    "--appearance-swatch-accent": scope === "launcher" ? launcherPreview.selectedRowBackground : settingsPreview.selectedNavBackground,
    "--appearance-swatch-ink": scope === "launcher" ? launcherPreview.searchTextColor : settingsPreview.primaryTextColor,
  } as CSSProperties;
  const colors = scope === "launcher"
    ? [launcherPreview.windowBackground, launcherPreview.searchBackground, launcherPreview.selectedRowBackground, launcherPreview.accentColor, launcherPreview.searchTextColor]
    : [settingsPreview.sidebarBackground, settingsPreview.selectedNavBackground, settingsPreview.accentColor, settingsPreview.contentBackground, settingsPreview.primaryTextColor];
  const libraryItems = [
    ...builtinThemeIds[scope].map((id) => {
      const theme = scope === "launcher"
        ? resolveLauncherTheme({ theme: id, accentColor: "", customThemes: [] })
        : resolveSettingsTheme({ theme: id, accentColor: "", customThemes: [] });
      return { selection: id as ThemeSelection, name: themeName(scope, id, []), kind: "builtin" as const, swatch: id, style: { background: `linear-gradient(135deg, ${theme.windowBackground}, ${scope === "launcher" ? (theme as LauncherCustomThemeConfig).selectedRowBackground : (theme as SettingsCustomThemeConfig).selectedNavBackground})` } as CSSProperties };
    }),
    ...editingCustomThemes.map((theme) => ({ selection: `custom:${theme.id}` as ThemeSelection, name: theme.name, kind: "custom" as const, swatch: "", style: { background: `linear-gradient(135deg, ${theme.windowBackground}, ${scope === "launcher" ? (theme as LauncherCustomThemeConfig).selectedRowBackground : (theme as SettingsCustomThemeConfig).selectedNavBackground})` } as CSSProperties })),
  ].filter((item) => (libraryFilter === "all" || item.kind === libraryFilter) && item.name.toLocaleLowerCase().includes(librarySearch.trim().toLocaleLowerCase()));
  return <FieldValidityContext.Provider value={reportValidity}><section className="appearance-editor" aria-label={t.ariaLabel} onInput={() => setNotice("")}>
    <section className="appearance-scope-zone">
      <div className="appearance-top">
        <nav className="appearance-scope-tabs" role="tablist" aria-label={t.scopeTabs} onKeyDown={onScopeKeyDown}>
          {(["launcher", "settings"] as const).map((id) => <button ref={(node) => { tabRefs.current[id] = node; }} key={id} id={`appearance-${id}-tab`} type="button" role="tab" aria-label={id === "launcher" ? t.launcherScope : t.settingsScope} aria-selected={scope === id} aria-controls={`appearance-${id}-panel`} tabIndex={scope === id ? 0 : -1} className={scope === id ? "active" : ""} onClick={() => chooseScope(id)}>{id === "launcher" ? r.launcherTab : r.settingsTab}</button>)}
        </nav>
        <p className="appearance-active-theme" aria-live="polite"><span className="appearance-active-dot" aria-hidden="true" />{r.activeSkin.replace("{name}", themeName(scope, activeSelection, persistedScope.customThemes))}
          {pendingSelection && <span>{r.pendingSkin.replace("{name}", themeName(scope, draftScope.theme, draftScope.customThemes))}</span>}
        </p>
      </div>
      <section className="appearance-theme-picker" aria-label={r.selectedSkin}>
        <span className="appearance-theme-thumbnail" style={editingSwatchStyle} aria-hidden="true"><span /><i /><i /></span>
        <span className="appearance-theme-copy"><small>{r.previewing}</small><span className="appearance-theme-identity"><strong>{editingName}</strong><span>{selectedCustom ? r.custom : r.builtin}</span></span></span>
        <div className="appearance-theme-actions"><small>{r.libraryCount.replace("{count}", String(builtinThemeIds[scope].length + editingCustomThemes.length))}</small><button type="button" disabled={saving || importing} onClick={() => { setLibraryWarning(""); setLibraryFilter("all"); setLibrarySearch(""); setLibraryOpen(true); }}>{r.changeSkin}<span aria-hidden="true">›</span></button></div>
      </section>
    </section>
    <div id={`appearance-${scope}-panel`} role="tabpanel" aria-labelledby={`appearance-${scope}-tab`} className="appearance-workbench">
      <section className="appearance-edit-panel" ref={editPanel}>
        <CompactPreview name={editingName}>
          {scope === "launcher" ? <LauncherPreview theme={launcherPreview} compact={compactPreview} /> : <SettingsPreview theme={settingsPreview} />}
        </CompactPreview>
        <div className="appearance-toolbar">
          <input ref={importRef} className="appearance-hidden-input" hidden type="file" accept="application/json,.json" disabled={disabled}
            onChange={event => { const file = event.target.files?.[0]; if (file) void importTheme(file); event.currentTarget.value = ""; }} />
          <button type="button" disabled={disabled} onClick={() => importRef.current?.click()}>{t.importTheme}</button>
          <button type="button" disabled={saving || importing || !!invalidIds.size || !!missingName} onClick={exportTheme}>{t.exportTheme}</button>
          {selectedCustom && <button type="button" disabled={disabled} onClick={createTheme}>{t.createTheme}</button>}
        </div>
        {selectedCustom ? <div className="appearance-custom-editor" key={editingSelection + ":" + resetKey}>
          <header>
            <label><span>{t.themeName}</span>
              <input value={selectedCustom.name} maxLength={40} title={t.themeNameHint} disabled={disabled} aria-invalid={missingName}
                onChange={event => skin.rename(event.target.value)} />
              {missingName && <small>{r.requiredName}</small>}
            </label>
            <div>
              <button type="button" disabled={disabled} onClick={resetTheme}>{t.restoreDefault}</button>
              <button type="button" className="danger" disabled={disabled} onClick={() => setConfirmDelete(true)}>{t.delete}</button>
            </div>
          </header>
          {scope === "launcher"
            ? <LauncherControls theme={launcherPreview} disabled={disabled} update={launcher.update} onWallpaper={loadWallpaper} onRemoveWallpaper={removeWallpaper} />
            : <SettingsControls theme={settingsPreview} disabled={disabled} update={settings.update} onWallpaper={loadWallpaper} onRemoveWallpaper={removeWallpaper} />}
        </div> : <div className="appearance-builtin-empty">
          <div className="skin-palette">{colors.map((color, index) =>
            <span key={index} title={color} style={{background: color}} />)}</div>
          <p>{t.builtinReadOnly.replace("{name}", editingName)}</p>
          <button type="button" className="primary" disabled={disabled} onClick={createTheme}>{t.createTheme}</button>
        </div>}
        <footer className="appearance-edit-footer">
          <span aria-live="polite">{missingName ? r.requiredName : invalidIds.size ? r.invalidValues : notice || primaryActionHint}</span>
          {selectedCustom && (hasThemeChanges || invalidIds.size > 0) &&
            <button type="button" disabled={disabled} onClick={() => {
              skin.choose(skin.original ? editingSelection : draftScope.theme);
              setResetKey(key => key + 1);
              setNotice("");
            }}>{r.undoSkin}</button>}
          <button type="button" className="primary" disabled={disabled || !!invalidIds.size || !!missingName || (!hasThemeChanges && !canApplySavedInactiveTheme)}
            onClick={runPrimaryAction}>{primaryActionLabel}</button>
        </footer>
      </section>
      <aside className="appearance-preview-panel" aria-label={t.previewAriaLabel}>
        <header>
          <div>
            <strong>{scope === "launcher" ? t.previewLauncher : t.previewSettings} · {editingName}</strong>
            <small>{editingIsActive ? t.previewEditingActive : t.previewEditingInactive}</small>
          </div>
          {scope === "launcher" && <button type="button" aria-pressed={compactPreview}
            onClick={() => setCompactPreview(!compactPreview)}>{compactPreview ? r.withResults : r.emptyInput}</button>}
        </header>
        <div className="appearance-preview-canvas">
          {scope === "launcher" ? <LauncherPreview theme={launcherPreview} compact={compactPreview} /> : <SettingsPreview theme={settingsPreview} />}
        </div>
        <ContrastAudit checks={checks} sceneReview={sceneReview} label={contrastLabel} />
      </aside>
    </div>
    <SettingsDialog open={confirmDelete} title={r.deleteTitle} onClose={() => setConfirmDelete(false)}
      footer={<><button type="button" data-dialog-autofocus onClick={() => setConfirmDelete(false)}>{zhCN.settings.cancel}</button>
        <button type="button" className="danger" onClick={deleteTheme}>{zhCN.settings.confirmDelete}</button></>}>
      <p>{r.deleteMessage.replace("{name}", editingName)}</p>
    </SettingsDialog>
    <SettingsDialog open={libraryOpen} title={r.libraryTitle} onClose={() => setLibraryOpen(false)} className="appearance-library-dialog" footer={<div className="appearance-library-footer"><span role="status">{r.libraryCount.replace("{count}", String(libraryItems.length))}</span>{libraryWarning ? <><span role="alert">{libraryWarning}</span><button type="button" onClick={returnToEdit}>{r.returnToEdit}</button></> : <span>{r.libraryHint}</span>}</div>}>
      <div className="appearance-library-toolbar"><input data-dialog-autofocus type="search" aria-label={r.librarySearch} placeholder={r.librarySearch} value={librarySearch} onChange={(event) => setLibrarySearch(event.target.value)} /><div className="appearance-library-filters" role="group" aria-label={r.libraryFilter}>{(["all", "builtin", "custom"] as const).map((filter) => <button key={filter} type="button" aria-pressed={libraryFilter === filter} onClick={() => setLibraryFilter(filter)}>{r[filter]}</button>)}</div></div>
      <div className="appearance-library-results" aria-label={r.libraryTitle}>{libraryItems.length ? libraryItems.map((item) => <button key={item.selection} type="button" aria-pressed={editingSelection === item.selection} onClick={() => { if (chooseEditingTheme(item.selection)) setLibraryOpen(false); }}><span className={`appearance-theme-swatch appearance-theme-swatch-${item.swatch}`} style={item.style} aria-hidden="true" /><span><strong>{item.name}</strong><small>{item.kind === "builtin" ? r.builtin : r.custom}{item.selection === activeSelection ? ` · ${t.inUse}` : ""}</small></span>{editingSelection === item.selection && <em>{r.previewing}</em>}</button>) : <p className="appearance-library-empty">{r.noResults}</p>}</div>
    </SettingsDialog>
  </section></FieldValidityContext.Provider>;
}
