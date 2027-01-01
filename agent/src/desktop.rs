use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::{null, null_mut},
    sync::OnceLock,
};
use windows_sys::Win32::{
    Foundation::*,
    System::{LibraryLoader::GetModuleHandleW, RemoteDesktop::*, Threading::*},
    UI::{Shell::*, WindowsAndMessaging::*},
};

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}
static URL: OnceLock<String> = OnceLock::new();
static STOP: OnceLock<tokio::sync::watch::Sender<bool>> = OnceLock::new();
type Launcher = (tokio::runtime::Handle, std::sync::Weak<crate::Agent>);
static LAUNCH: OnceLock<Launcher> = OnceLock::new();
pub fn lock() -> bool {
    unsafe { windows_sys::Win32::System::Shutdown::LockWorkStation() != 0 }
}
pub fn unlocked() -> bool {
    unsafe {
        let mut raw = null_mut();
        let mut size = 0;
        if WTSQuerySessionInformationW(
            null_mut(),
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut raw,
            &mut size,
        ) == 0
        {
            return false;
        }
        let ok = if !raw.is_null() && size >= std::mem::size_of::<WTSINFOEXW>() as u32 {
            let session = &*raw.cast::<WTSINFOEXW>();
            session.Level == 1
                && session.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_UNLOCK as i32
        } else {
            false
        };
        WTSFreeMemory(raw.cast());
        ok
    }
}
pub fn error(message: &str) {
    unsafe {
        MessageBoxW(
            null_mut(),
            wide(message).as_ptr(),
            wide("Phone Board").as_ptr(),
            MB_ICONERROR,
        );
    }
}
pub fn open() {
    if let Some(url) = URL.get() {
        unsafe {
            ShellExecuteW(
                null_mut(),
                wide("open").as_ptr(),
                wide(url).as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            );
        }
    }
}
const CALLBACK: u32 = WM_APP + 1;
unsafe extern "system" fn handler(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        CALLBACK if l as u32 == WM_LBUTTONUP => open(),
        CALLBACK if l as u32 == WM_RBUTTONUP => {
            let menu = CreatePopupMenu();
            AppendMenuW(menu, MF_STRING, 1, wide("Открыть редактор").as_ptr());
            if LAUNCH.get().is_some() {
                AppendMenuW(menu, MF_STRING, 3, wide("Открыть на телефоне").as_ptr());
            }
            AppendMenuW(menu, MF_STRING, 2, wide("Выход").as_ptr());
            let mut point = POINT::default();
            GetCursorPos(&mut point);
            SetForegroundWindow(hwnd);
            let action = TrackPopupMenu(
                menu,
                TPM_RETURNCMD | TPM_RIGHTBUTTON,
                point.x,
                point.y,
                0,
                hwnd,
                null(),
            );
            DestroyMenu(menu);
            if action == 1 {
                open()
            } else if action == 2 {
                DestroyWindow(hwnd);
            } else if action == 3 {
                if let Some((runtime, app)) = LAUNCH.get() {
                    if let Some(app) = app.upgrade() {
                        runtime.spawn(crate::usb::launch_panel(app));
                    }
                }
            }
        }
        WM_WTSSESSION_CHANGE if matches!(w as u32, WTS_SESSION_LOCK | WTS_SESSION_UNLOCK) => {
            if let Some((runtime, app)) = LAUNCH.get() {
                if let Some(app) = app.upgrade() {
                    runtime.spawn(crate::usb::windows_transition(
                        app,
                        w as u32 == WTS_SESSION_LOCK,
                    ));
                }
            }
        }
        WM_DESTROY => {
            WTSUnRegisterSessionNotification(hwnd);
            PostQuitMessage(0);
        }
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}
// An auto-reset event also remembers a request made before the tray is ready.
pub fn instance(manual: bool) -> anyhow::Result<Option<OwnedHandle>> {
    unsafe {
        let raw = CreateEventW(null(), 0, 0, wide(r"Local\PhoneBoard.OpenEditor").as_ptr());
        if raw.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let existing = GetLastError() == ERROR_ALREADY_EXISTS;
        let event = OwnedHandle::from_raw_handle(raw);
        if !existing {
            return Ok(Some(event));
        }
        if manual {
            if SetEvent(raw) == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            let root = std::env::var_os("LOCALAPPDATA").unwrap_or_default();
            let path = std::path::PathBuf::from(root).join("PhoneBoard/profile.db");
            if let Ok(db) = rusqlite::Connection::open_with_flags(
                path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            ) {
                if crate::startup::Settings::load(&db)?.autostart {
                    crate::startup::shortcut(None, true)?;
                }
            }
        }
        Ok(None)
    }
}

pub fn tray(
    url: String,
    stop: tokio::sync::watch::Sender<bool>,
    runtime: Option<Launcher>,
    event: OwnedHandle,
    show: bool,
) {
    let _ = URL.set(url);
    if let Some(runtime) = runtime {
        let _ = LAUNCH.set(runtime);
    }
    let _ = STOP.set(stop);
    unsafe {
        let name = wide("PhoneBoardTrayWindow");
        let class = WNDCLASSW {
            lpfnWndProc: Some(handler),
            hInstance: GetModuleHandleW(null()),
            lpszClassName: name.as_ptr(),
            ..Default::default()
        };
        RegisterClassW(&class);
        let hwnd = CreateWindowExW(
            0,
            name.as_ptr(),
            name.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            class.hInstance,
            null(),
        );
        let mut icon = NOTIFYICONDATAW {
            cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: hwnd,
            uID: 1,
            uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
            uCallbackMessage: CALLBACK,
            hIcon: LoadIconW(null_mut(), IDI_APPLICATION),
            ..Default::default()
        };
        let title = wide("Phone Board · редактор");
        icon.szTip[..title.len()].copy_from_slice(&title);
        if hwnd.is_null() || Shell_NotifyIconW(NIM_ADD, &icon) == 0 {
            error("Не удалось добавить значок в трей.");
        } else {
            if LAUNCH.get().is_some()
                && WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) == 0
            {
                error("Не удалось подписаться на события блокировки Windows.");
            }
            if show {
                open();
            }
            std::thread::spawn(move || {
                while WaitForSingleObject(event.as_raw_handle(), INFINITE) == WAIT_OBJECT_0 {
                    open();
                }
            });
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            Shell_NotifyIconW(NIM_DELETE, &icon);
        }
        STOP.get().unwrap().send_replace(true);
    }
}
