import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { zhCN } from "./i18n/zh-CN";

const shortcutModifierCodes = new Set([
  "AltLeft", "AltRight", "ControlLeft", "ControlRight", "MetaLeft", "MetaRight", "ShiftLeft", "ShiftRight",
]);
const shortcutNamedCodes = new Set([
  "Backquote", "Backslash", "BracketLeft", "BracketRight", "Pause", "Comma", "Equal", "Minus", "Period", "Quote", "Semicolon", "Slash",
  "Backspace", "CapsLock", "Enter", "Space", "Tab", "Delete", "End", "Home", "Insert", "PageDown", "PageUp", "PrintScreen", "ScrollLock",
  "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp", "NumLock", "NumpadAdd", "NumpadDecimal", "NumpadDivide", "NumpadEnter", "NumpadEqual",
  "NumpadMultiply", "NumpadSubtract", "AudioVolumeDown", "AudioVolumeUp", "AudioVolumeMute", "MediaPlay", "MediaPause", "MediaPlayPause",
  "MediaStop", "MediaTrackNext", "MediaTrackPrevious",
]);

function isSupportedShortcutCode(code: string) {
  return /^(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/.test(code)
    || shortcutNamedCodes.has(code);
}

function shortcutFromKeyboardEvent(event: KeyboardEvent) {
  if (shortcutModifierCodes.has(event.code)) return { kind: "waiting" as const };
  if (!event.altKey && !event.ctrlKey && !event.metaKey) return { kind: "missing-modifier" as const };
  if (!isSupportedShortcutCode(event.code)) return { kind: "unsupported" as const };
  const parts: string[] = [];
  if (event.shiftKey) parts.push("shift");
  if (event.ctrlKey) parts.push("control");
  if (event.altKey) parts.push("alt");
  if (event.metaKey) parts.push("super");
  parts.push(event.code);
  return { kind: "shortcut" as const, value: parts.join("+") };
}

function displayShortcut(value: string, isMac: boolean) {
  const parts = value.split("+").map((part) => part.trim()).filter(Boolean);
  return parts.map((part) => {
    const token = part.toLowerCase();
    if (token === "control" || token === "ctrl") return "Ctrl";
    if (token === "alt" || token === "option") return isMac ? "Option" : "Alt";
    if (token === "shift") return "Shift";
    if (["super", "command", "cmd", "meta"].includes(token)) return isMac ? "Command" : "Win";
    if (/^key[a-z]$/i.test(part)) return part.slice(3).toUpperCase();
    if (/^digit[0-9]$/i.test(part)) return part.slice(5);
    return part;
  });
}

type Props = { value: string; isMac: boolean; disabled: boolean; onCapture: (value: string) => void };

export default function HotkeyRecorder({ value, isMac, disabled, onCapture }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const active = useRef(false);
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");
  // Native events and WebView keydown can describe the same key. Claim it
  // synchronously, then release the temporary guard before updating the draft.
  const pending = useRef(Promise.resolve());
  const stop = useCallback((captured?: string) => {
    if (!active.current) return;
    active.current = false;
    setRecording(false);
    setError("");
    pending.current = pending.current.then(async () => {
      await invoke("set_hotkey_recording", { recording: false });
      if (captured) onCapture(captured);
    }).catch(reason => setError(String(reason)));
  }, [onCapture]);

  function begin() {
    active.current = true;
    setRecording(true);
    setHint(zhCN.hotkeyCancel);
    setError("");
    pending.current = pending.current.then(async () => {
      if (!active.current) return;
      const available = await invoke<boolean>("set_hotkey_recording", { recording: true });
      if (available === false) setHint(zhCN.altSpaceUnavailable);
    }).catch(reason => {
      active.current = false;
      setRecording(false);
      setError(String(reason));
    });
  }

  useEffect(() => {
    const reset = (message = "") => {
      active.current = false;
      setRecording(false);
      setError(message);
    };
    const listeners = [
      listen("hotkey-recording-stopped", () => reset()),
      listen<string>("hotkey-recording-error", event => reset(event.payload)),
      listen<string>("hotkey-recording-captured", event => stop(event.payload)),
    ];
    return () => {
      stop();
      for (const off of listeners) void off.then(unlisten => unlisten());
    };
  }, [stop]);

  useEffect(() => {
    if (!recording) return;
    function keydown(event: KeyboardEvent) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (event.key === "Escape") return stop();
      const result = shortcutFromKeyboardEvent(event);
      if (result.kind === "shortcut") stop(result.value);
      if (result.kind === "missing-modifier") setError(zhCN.hotkeyRequiresModifier);
      if (result.kind === "unsupported") setError(zhCN.hotkeyUnsupportedKey);
    }
    function outside(event: PointerEvent) {
      if (!button.current?.contains(event.target as Node)) stop();
    }
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [recording, stop]);

  return <div className="setting-row">
    <div>
      <strong>{zhCN.globalHotkey}</strong>
      <small id="hotkey-help" aria-live="polite">{recording ? hint : zhCN.globalHotkeyDescription}</small>
      {error && <small role="alert">{error}</small>}
    </div>
    <button type="button" ref={button} className="hotkey-recorder" disabled={disabled}
      aria-label={zhCN.globalHotkey} aria-describedby="hotkey-help" aria-pressed={recording}
      onClick={() => recording ? stop() : begin()}>
      {recording ? zhCN.hotkeyRecording : displayShortcut(value, isMac).map(key => <kbd key={key}>{key}</kbd>)}
    </button>
  </div>;
}
