//! Native focus policy for the launcher window.
//!
//! On macOS the launcher must accept keyboard input without activating Suo or
//! replacing the menu bar of the application the user is working in. Settings
//! deliberately remains a regular Tauri window and continues to activate Suo.

#[cfg(target_os = "macos")]
use dispatch2::DispatchQueue;
#[cfg(target_os = "macos")]
use objc2::runtime::{AnyClass, NSObject, NSObjectProtocol};
#[cfg(target_os = "macos")]
use objc2::{define_class, msg_send, ClassType};
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSPanel, NSWindowCollectionBehavior, NSWindowStyleMask};
use tauri::{Emitter, Runtime, WebviewWindow};

/// WebView2 can own keyboard focus in a child HWND while the settings
/// window is still foreground. Check that exact top-level window.
#[cfg(target_os = "windows")]
pub fn settings_active(window: &WebviewWindow) -> tauri::Result<bool> {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let foreground = unsafe { GetForegroundWindow() };
    Ok(!foreground.0.is_null() && foreground.0 == window.hwnd()?.0)
}

#[cfg(not(target_os = "windows"))]
pub fn settings_active(window: &WebviewWindow) -> tauri::Result<bool> {
    window.is_focused()
}

#[cfg(target_os = "macos")]
struct SuoLauncherPanelIvars;

#[cfg(target_os = "macos")]
fn launcher_panel_style(style: NSWindowStyleMask) -> NSWindowStyleMask {
    style | NSWindowStyleMask::NonactivatingPanel
}

#[cfg(target_os = "macos")]
fn launcher_panel_collection_behavior(
    behavior: NSWindowCollectionBehavior,
) -> NSWindowCollectionBehavior {
    // A launcher invoked over a native full-screen app must be allowed into
    // that app's dedicated Space. Joining all Spaces keeps the single panel
    // available on the Space belonging to the monitor under the cursor, while
    // FullScreenAuxiliary lets it coexist above the full-screen window.
    // Clear mutually exclusive modes first so an upstream Tauri/AppKit default
    // cannot turn this combination into an invalid or ineffective policy.
    let incompatible = NSWindowCollectionBehavior::MoveToActiveSpace
        | NSWindowCollectionBehavior::FullScreenPrimary
        | NSWindowCollectionBehavior::FullScreenNone;
    (behavior - incompatible)
        | NSWindowCollectionBehavior::CanJoinAllSpaces
        | NSWindowCollectionBehavior::FullScreenAuxiliary
}

#[cfg(target_os = "macos")]
define_class!(
    #[unsafe(super = NSPanel)]
    #[name = "SuoLauncherPanel"]
    #[ivars = SuoLauncherPanelIvars]
    struct SuoLauncherPanel;

    unsafe impl NSObjectProtocol for SuoLauncherPanel {}

    impl SuoLauncherPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }
    }
);

/// Convert only the search launcher to a non-activating AppKit panel.
///
/// Tauri creates an `NSWindow`, so the conversion must happen once while the
/// window is still hidden. The underlying object and its Tauri delegate stay
/// intact; only its Objective-C class and panel style change.
#[cfg(target_os = "macos")]
pub fn prepare_launcher_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    unsafe extern "C" {
        fn object_setClass(obj: *mut NSObject, cls: *const AnyClass) -> *const AnyClass;
    }

    let native_window = window.ns_window().map_err(|error| error.to_string())?;
    if native_window.is_null() {
        return Err("macOS 主窗口句柄为空".into());
    }

    unsafe {
        let object = native_window.cast::<NSObject>();
        let already_converted: bool = msg_send![object, isKindOfClass: SuoLauncherPanel::class()];
        if !already_converted {
            let previous_class = object_setClass(object, SuoLauncherPanel::class());
            if previous_class.is_null() {
                return Err("无法把 macOS 主窗口转换为非激活面板".into());
            }
        }

        let panel = &*native_window.cast::<SuoLauncherPanel>();
        panel.setStyleMask(launcher_panel_style(panel.styleMask()));
        panel.setCollectionBehavior(launcher_panel_collection_behavior(
            panel.collectionBehavior(),
        ));
        panel.setHidesOnDeactivate(false);
        panel.setBecomesKeyOnlyIfNeeded(false);
    }

    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn prepare_launcher_window<R: Runtime>(_window: &WebviewWindow<R>) -> Result<(), String> {
    Ok(())
}

/// Reveal the launcher only after Tao's pending macOS geometry changes.
///
/// Tao implements `set_inner_size` and `set_outer_position` by asynchronously
/// dispatching AppKit calls to the main queue, while `show()` calls
/// `makeKeyAndOrderFront:` synchronously. Calling the three APIs back-to-back
/// can therefore expose Tauri's default centered frame for one paint. First
/// enqueue this hand-off through Tauri's event loop, then enqueue the reveal
/// behind Tao's AppKit blocks on the same serial dispatch queue.
///
/// Once the native window is a non-activating panel, `show()` is sufficient to
/// focus its WebView. Calling Tauri's `set_focus()` would additionally activate
/// the whole app and replace the foreground application's menu bar.
#[cfg(target_os = "macos")]
pub fn show_launcher_after_geometry<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    let event_loop_window = window.clone();
    window
        .run_on_main_thread(move || {
            DispatchQueue::main().exec_async(move || {
                if let Err(error) = event_loop_window.show() {
                    eprintln!("无法在应用窗口几何后显示 Suo 主窗口：{error}");
                    return;
                }
                let _ = event_loop_window.emit("launcher-shown", ());
            });
        })
        .map_err(|error| error.to_string())
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
pub fn show_launcher_after_geometry<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    let _ = window.emit("launcher-shown", ());
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn show_launcher_after_geometry<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    let previous_taskbar_item = crate::taskbar::capture_foreground_taskbar_item();
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())?;
    if let Some(previous_taskbar_item) = previous_taskbar_item {
        if let Err(error) = crate::taskbar::preserve_taskbar_selection(previous_taskbar_item) {
            // Taskbar presentation is cosmetic. Never make a working launcher
            // unavailable when a Windows Shell implementation rejects it.
            eprintln!("{error}");
        }
    }
    let _ = window.emit("launcher-shown", ());
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::{launcher_panel_collection_behavior, launcher_panel_style};
    use objc2_app_kit::{NSWindowCollectionBehavior, NSWindowStyleMask};

    #[test]
    fn launcher_panel_style_preserves_existing_flags_and_becomes_nonactivating() {
        let style = launcher_panel_style(
            NSWindowStyleMask::Titled | NSWindowStyleMask::FullSizeContentView,
        );
        assert!(style.contains(NSWindowStyleMask::NonactivatingPanel));
        assert!(style.contains(NSWindowStyleMask::Titled));
        assert!(style.contains(NSWindowStyleMask::FullSizeContentView));
    }

    #[test]
    fn launcher_panel_joins_full_screen_spaces_without_conflicting_modes() {
        let behavior = launcher_panel_collection_behavior(
            NSWindowCollectionBehavior::MoveToActiveSpace
                | NSWindowCollectionBehavior::FullScreenPrimary
                | NSWindowCollectionBehavior::FullScreenNone
                | NSWindowCollectionBehavior::IgnoresCycle,
        );

        assert!(behavior.contains(NSWindowCollectionBehavior::CanJoinAllSpaces));
        assert!(behavior.contains(NSWindowCollectionBehavior::FullScreenAuxiliary));
        assert!(behavior.contains(NSWindowCollectionBehavior::IgnoresCycle));
        assert!(!behavior.contains(NSWindowCollectionBehavior::MoveToActiveSpace));
        assert!(!behavior.contains(NSWindowCollectionBehavior::FullScreenPrimary));
        assert!(!behavior.contains(NSWindowCollectionBehavior::FullScreenNone));
    }
}
