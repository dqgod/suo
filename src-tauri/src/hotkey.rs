use std::{
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};

use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

use crate::{config::ConfigState, launcher::LauncherState};

#[derive(Default)]
struct HotkeyRecordingState {
    recording: bool,
    #[cfg(target_os = "windows")]
    temporary_alt_space_guard: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ShortcutDispatch {
    Capture(String),
    Ignore,
    ToggleLauncher,
}

impl HotkeyRecordingState {
    // A temporary recording guard is not a permanent launcher registration.
    fn ensure(&self, owned: bool, register: impl FnOnce() -> bool) -> Option<bool> {
        if self.recording {
            return None;
        }
        #[cfg(target_os = "windows")]
        if self.temporary_alt_space_guard {
            return None;
        }
        Some(owned || register())
    }

    #[cfg(target_os = "windows")]
    fn begin(&mut self, already_owned: bool, acquire: impl FnOnce() -> bool) -> bool {
        self.recording = true;
        if already_owned || self.temporary_alt_space_guard {
            return true;
        }
        self.temporary_alt_space_guard = acquire();
        self.temporary_alt_space_guard
    }

    fn dispatch(&self, shortcut: &Shortcut) -> ShortcutDispatch {
        if self.recording {
            // RegisterHotKey consumes combinations such as Alt+Space and the
            // already active launcher shortcut before the WebView can receive
            // a keydown. Forward that native event to the recorder instead.
            return ShortcutDispatch::Capture(shortcut.to_string());
        }

        #[cfg(target_os = "windows")]
        if self.temporary_alt_space_guard && *shortcut == alt_space() {
            return ShortcutDispatch::Ignore;
        }

        ShortcutDispatch::ToggleLauncher
    }
}

static HOTKEY_RECORDING: Mutex<HotkeyRecordingState> = Mutex::new(HotkeyRecordingState {
    recording: false,
    #[cfg(target_os = "windows")]
    temporary_alt_space_guard: false,
});

pub struct RegisteredShortcutChange {
    previous: Shortcut,
    next: Shortcut,
    previous_was_registered: bool,
}

pub fn default_shortcut() -> String {
    #[cfg(target_os = "macos")]
    {
        "super+Space".into()
    }

    #[cfg(not(target_os = "macos"))]
    {
        "alt+Space".into()
    }
}

pub fn normalize_shortcut(value: &str) -> Result<String, String> {
    parse_shortcut(value).map(|shortcut| shortcut.to_string())
}

#[cfg(target_os = "windows")]
fn alt_space() -> Shortcut {
    Shortcut::new(Some(Modifiers::ALT), Code::Space)
}

fn registration_error(shortcut: Shortcut) -> String {
    format!(
        "{} 注册失败，请检查是否被占用或换一个组合键",
        display_shortcut(shortcut)
    )
}

pub fn start(app: &AppHandle) {
    if app.state::<Arc<ConfigState>>().refresh_hotkey(app) {
        return;
    }

    // Wait off the UI thread. Queue only one check at a time, even across sleep.
    let app = app.clone();
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(2));
        let (send, receive) = mpsc::channel();
        let handle = app.clone();
        let scheduled = app.run_on_main_thread(move || {
            let ready = handle.state::<Arc<ConfigState>>().refresh_hotkey(&handle);
            let _ = send.send(ready);
        });
        if scheduled.is_err() || receive.recv() != Ok(false) {
            break;
        }
    });
}

pub fn ensure_registered(app: &AppHandle, value: &str) -> bool {
    let launcher = app.state::<Arc<LauncherState>>();
    let shortcut = match parse_shortcut(value) {
        Ok(shortcut) => shortcut,
        Err(error) => {
            launcher.set_hotkey_status(app, error);
            return true; // Invalid syntax cannot recover by retrying.
        }
    };
    let Ok(recorder) = HOTKEY_RECORDING.try_lock() else {
        return false;
    };
    let shortcuts = app.global_shortcut();
    let Some(ready) = recorder.ensure(shortcuts.is_registered(shortcut), || {
        shortcuts.register(shortcut).is_ok()
    }) else {
        return false;
    };
    drop(recorder);
    let status = if ready {
        "已就绪"
    } else {
        "注册失败，正在自动重试"
    };
    launcher.set_hotkey_status(app, format!("{} {status}", display_shortcut(shortcut)));
    ready
}

pub fn dispatch_shortcut(shortcut: &Shortcut) -> ShortcutDispatch {
    let Ok(state) = HOTKEY_RECORDING.lock() else {
        // A poisoned recorder state is safer when it suppresses shortcuts: it
        // avoids unexpectedly opening the launcher while the user is typing.
        return ShortcutDispatch::Ignore;
    };
    state.dispatch(shortcut)
}

pub fn stop_recording(_app: &AppHandle) -> Result<(), String> {
    let mut state = HOTKEY_RECORDING
        .lock()
        .map_err(|_| "快捷键录制状态不可用，请重启 Suo".to_string())?;
    state.recording = false;
    #[cfg(target_os = "windows")]
    if state.temporary_alt_space_guard {
        _app.global_shortcut()
            .unregister(alt_space())
            .map_err(|error| format!("无法退出快捷键录制：{error}"))?;
        state.temporary_alt_space_guard = false;
    }
    Ok(())
}

#[tauri::command]
pub fn set_hotkey_recording(app: AppHandle, recording: bool) -> Result<bool, String> {
    if !recording {
        return stop_recording(&app).map(|()| true);
    }

    let mut state = HOTKEY_RECORDING
        .lock()
        .map_err(|_| "快捷键录制状态不可用，请重启 Suo".to_string())?;

    // Keep this focus check under the same lock as stop_recording. If the
    // window loses focus before a delayed begin command is handled, the
    // command is rejected instead of recreating a guard after cleanup.
    let settings = app
        .get_webview_window("settings")
        .ok_or_else(|| "找不到设置窗口".to_string())?;
    if !crate::focus::settings_active(&settings).map_err(|error| error.to_string())? {
        return Err("设置窗口已失去焦点，快捷键录制未开始".into());
    }

    // Windows may reserve Alt+Space for another application. The temporary
    // registration suppresses the system menu only when available.
    #[cfg(target_os = "windows")]
    {
        let shortcuts = app.global_shortcut();
        Ok(state.begin(shortcuts.is_registered(alt_space()), || {
            shortcuts.register(alt_space()).is_ok()
        }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        state.recording = true;
        Ok(true)
    }
}

impl RegisteredShortcutChange {
    pub fn apply(app: &AppHandle, previous: &str, next: &str) -> Result<Option<Self>, String> {
        let previous = parse_shortcut(previous)?;
        let next = parse_shortcut(next)?;
        if previous == next {
            return Ok(None);
        }

        let shortcuts = app.global_shortcut();
        let previous_was_registered = shortcuts.is_registered(previous);
        shortcuts
            .register(next)
            .map_err(|_| registration_error(next))?;

        if previous_was_registered {
            if let Err(error) = shortcuts.unregister(previous) {
                let _ = shortcuts.unregister(next);
                return Err(format!(
                    "无法停用原快捷键 {}：{error}；已撤销新快捷键",
                    display_shortcut(previous)
                ));
            }
        }

        Ok(Some(Self {
            previous,
            next,
            previous_was_registered,
        }))
    }

    pub fn rollback(self, app: &AppHandle) -> Result<(), String> {
        let shortcuts = app.global_shortcut();
        if self.previous_was_registered {
            shortcuts.register(self.previous).map_err(|error| {
                format!(
                    "配置保存失败，且无法恢复原快捷键 {}：{error}",
                    display_shortcut(self.previous)
                )
            })?;
        }
        shortcuts.unregister(self.next).map_err(|error| {
            format!(
                "配置保存失败，且无法撤销新快捷键 {}：{error}",
                display_shortcut(self.next)
            )
        })
    }
}

fn parse_shortcut(value: &str) -> Result<Shortcut, String> {
    let value = value.trim();
    let shortcut = value
        .parse::<Shortcut>()
        .map_err(|error| format!("全局快捷键无效：{error}"))?;
    let activation_modifiers = Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER;
    if !shortcut.mods.intersects(activation_modifiers) {
        return Err("全局快捷键必须包含 Command、Ctrl、Alt 或 Windows 键".into());
    }
    Ok(shortcut)
}

fn display_shortcut(shortcut: Shortcut) -> String {
    let mut parts = Vec::new();
    if shortcut.mods.contains(Modifiers::CONTROL) {
        parts.push("Ctrl".to_string());
    }
    if shortcut.mods.contains(Modifiers::ALT) {
        parts.push(if cfg!(target_os = "macos") {
            "Option".to_string()
        } else {
            "Alt".to_string()
        });
    }
    if shortcut.mods.contains(Modifiers::SHIFT) {
        parts.push("Shift".to_string());
    }
    if shortcut.mods.contains(Modifiers::SUPER) {
        parts.push(if cfg!(target_os = "macos") {
            "Command".to_string()
        } else {
            "Win".to_string()
        });
    }
    parts.push(display_key(shortcut.key));
    parts.join(" + ")
}

fn display_key(key: Code) -> String {
    let value = key.to_string();
    value
        .strip_prefix("Key")
        .or_else(|| value.strip_prefix("Digit"))
        .unwrap_or(&value)
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_recovers_after_release_without_registering_twice() {
        let mut state = HotkeyRecordingState::default();
        assert_eq!(state.ensure(false, || false), Some(false));
        state.recording = true;
        assert_eq!(state.ensure(false, || panic!("recording")), None);
        state.recording = false;
        assert_eq!(state.ensure(false, || true), Some(true));
        assert_eq!(state.ensure(true, || panic!("already owned")), Some(true));
    }

    #[test]
    fn normalizes_and_labels_supported_shortcuts() {
        assert_eq!(
            normalize_shortcut("Ctrl + Shift + K").unwrap(),
            "shift+control+KeyK"
        );
        assert_eq!(
            display_shortcut(parse_shortcut("Ctrl + Shift + K").unwrap()),
            "Ctrl + Shift + K"
        );
    }

    #[test]
    fn rejects_shortcuts_without_an_activation_modifier() {
        assert!(normalize_shortcut("KeyK").is_err());
        assert!(normalize_shortcut("Shift+KeyK").is_err());
    }

    #[test]
    fn platform_default_is_valid() {
        assert!(normalize_shortcut(&default_shortcut()).is_ok());
    }

    #[test]
    fn recording_captures_a_registered_shortcut_instead_of_toggling() {
        let state = HotkeyRecordingState {
            recording: true,
            ..Default::default()
        };
        let shortcut = parse_shortcut("alt+Space").unwrap();
        assert_eq!(
            state.dispatch(&shortcut),
            ShortcutDispatch::Capture(shortcut.to_string())
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn busy_alt_space_allows_other_keys_without_owning_the_guard() {
        let mut state = HotkeyRecordingState::default();
        assert!(!state.begin(false, || false));
        assert!(state.recording && !state.temporary_alt_space_guard);
        let other = parse_shortcut("control+KeyJ").unwrap();
        assert_eq!(
            state.dispatch(&other),
            ShortcutDispatch::Capture(other.to_string())
        );
        assert!(state.begin(true, || panic!("duplicate registration")));
        assert!(!state.temporary_alt_space_guard);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn only_a_temporary_guard_suppresses_alt_space_after_recording() {
        let mut state = HotkeyRecordingState::default();
        assert_eq!(
            state.dispatch(&alt_space()),
            ShortcutDispatch::ToggleLauncher
        );
        assert!(state.begin(false, || true));
        state.recording = false;
        assert_eq!(state.ensure(true, || unreachable!()), None);
        assert_eq!(state.dispatch(&alt_space()), ShortcutDispatch::Ignore);
    }

    #[test]
    fn an_idle_recorder_allows_the_configured_shortcut_to_toggle() {
        let state = HotkeyRecordingState::default();
        assert_eq!(
            state.dispatch(&parse_shortcut("alt+KeyB").unwrap()),
            ShortcutDispatch::ToggleLauncher
        );
    }
}
