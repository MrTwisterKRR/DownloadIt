#![windows_subsystem = "windows"]

mod downloader;
mod gpu_detector;
mod history;
mod server;
mod updater_ytdlp;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    window::WindowBuilder,
};
use tray_icon::{
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    TrayIconBuilder, TrayIconEvent,
};
use wry::WebViewBuilder;

use crate::downloader::DownloadManager;
use crate::history::HistoryDb;
use crate::server::{create_router, AppState};

fn try_activate_existing_instance(start_minimized: bool) -> bool {
    use std::io::Write;
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;

    let addr: SocketAddr = match "127.0.0.1:18981".parse() {
        Ok(a) => a,
        Err(_) => return false,
    };

    if let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(350)) {
        log("Connected to existing instance on 127.0.0.1:18981!");
        if !start_minimized {
            let req = "POST /api/v1/app/show HTTP/1.1\r\nHost: 127.0.0.1:18981\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
            let _ = stream.write_all(req.as_bytes());
            let _ = stream.flush();
            log("Sent /app/show to existing instance");
        }
        return true;
    }
    false
}

fn get_base_dir() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            if parent.join("ui").exists() && parent.join("bin").exists() {
                return parent.to_path_buf();
            }
            if let Some(project_root) = parent.parent().and_then(|p| p.parent()) {
                if project_root.join("ui").exists() && project_root.join("bin").exists() {
                    return project_root.to_path_buf();
                }
            }
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

#[derive(Debug, Clone, Copy)]
pub enum CustomEvent {
    ShowWindow,
}

fn load_window_icon() -> Option<tao::window::Icon> {
    let bytes = include_bytes!("icon_32.rgba");
    tao::window::Icon::from_rgba(bytes.to_vec(), 32, 32).ok()
}

fn load_tray_icon() -> Option<tray_icon::Icon> {
    let bytes = include_bytes!("icon_32.rgba");
    tray_icon::Icon::from_rgba(bytes.to_vec(), 32, 32).ok()
}

fn log(msg: &str) {
    let base_dir = get_base_dir();
    let log_file = base_dir.join("app.log");
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(log_file) {
        let _ = writeln!(f, "[{}] {}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"), msg);
        let _ = f.flush();
    }
}

fn main() {
    std::panic::set_hook(Box::new(|info| {
        log(&format!("PANIC: {:?}", info));
    }));

    let args: Vec<String> = std::env::args().collect();
    let start_minimized = args.iter().any(|a| a == "--minimized" || a == "--tray");

    // Если приложение уже запущено — просто показываем его окно и выходим
    if try_activate_existing_instance(start_minimized) {
        log("Existing instance activated. Exiting duplicate process.");
        return;
    }

    if let Err(e) = run_app(start_minimized) {
        log(&format!("ERROR: {:?}", e));
    }
}

fn run_app(start_minimized: bool) -> Result<(), Box<dyn std::error::Error>> {
    let base_dir = get_base_dir();
    log(&format!("App starting, base_dir: {}, start_minimized: {}", base_dir.display(), start_minimized));

    let bin_dir = base_dir.join("bin");
    let ui_dir = base_dir.join("ui");
    let db_path = base_dir.join("history.db");

    let history_db = HistoryDb::new(db_path)?;
    let download_manager = DownloadManager::new(bin_dir.clone(), history_db.clone());

    let event_proxy: Arc<Mutex<Option<EventLoopProxy<CustomEvent>>>> = Arc::new(Mutex::new(None));
    let state = AppState {
        download_manager: download_manager.clone(),
        history_db,
        ui_dir,
        event_proxy: event_proxy.clone(),
    };

    // 1. Запуск асинхронного Tokio рантайма в фоновом потоке
    let server_router = create_router(state);
    let (tx, rx) = std::sync::mpsc::channel();

    let bin_dir_clone = bin_dir.clone();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async move {
            let addr = SocketAddr::from(([127, 0, 0, 1], 18981));
            let listener = match tokio::net::TcpListener::bind(addr).await {
                Ok(l) => {
                    log(&format!("Server listening on {}", addr));
                    let _ = tx.send(true);
                    l
                }
                Err(e) => {
                    log(&format!("Failed to bind port 18981: {}", e));
                    let _ = tx.send(false);
                    return;
                }
            };

            // Фоновая проверка обновления yt-dlp при запуске
            let ytdlp_path = bin_dir_clone.join("yt-dlp.exe");
            tokio::spawn(async move {
                let res = updater_ytdlp::check_ytdlp_update(&ytdlp_path).await;
                if res.has_update {
                    log(&format!("Updating yt-dlp to {}", res.latest_version));
                    let _ = updater_ytdlp::download_latest_ytdlp(&ytdlp_path).await;
                }
            });

            let res = axum::serve(listener, server_router).await;
            log(&format!("axum::serve finished: {:?}", res));
        });
    });

    // Ждем сигнала о старте сервера до 2 секунд
    let _ = rx.recv_timeout(std::time::Duration::from_secs(2));

    // 2. Создание нативного десктопного окна Windows (WebView2)
    log("Creating event loop and window...");
    let event_loop = EventLoopBuilder::<CustomEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    *event_proxy.lock().unwrap() = Some(proxy);

    log(&format!("start_minimized: {}", start_minimized));

    let window_res = WindowBuilder::new()
        .with_title("DownloadIt")
        .with_window_icon(load_window_icon())
        .with_inner_size(LogicalSize::new(1040.0, 720.0))
        .with_min_inner_size(LogicalSize::new(800.0, 580.0))
        .with_visible(!start_minimized)
        .build(&event_loop);

    let window = match window_res {
        Ok(w) => {
            log("Window built successfully");
            w
        }
        Err(e) => {
            log(&format!("Failed to build window: {:?}", e));
            return Err(Box::new(e));
        }
    };

    // Создание меню в системном трее Windows
    log("Creating tray menu...");
    let tray_menu = Menu::new();
    let open_item = MenuItem::new("Показать окно DownloadIt", true, None);
    let dl_folder_item = MenuItem::new("Открыть папку Загрузок", true, None);
    let separator = PredefinedMenuItem::separator();
    let exit_item = MenuItem::new("Выход", true, None);

    let _ = tray_menu.append(&open_item);
    let _ = tray_menu.append(&dl_folder_item);
    let _ = tray_menu.append(&separator);
    let _ = tray_menu.append(&exit_item);

    log("Building tray icon...");
    let tray_icon = if let Some(icon) = load_tray_icon() {
        match TrayIconBuilder::new()
            .with_menu(Box::new(tray_menu))
            .with_tooltip("DownloadIt (работает в фоне)")
            .with_icon(icon)
            .build()
        {
            Ok(t) => {
                log("Tray icon created successfully!");
                Some(t)
            }
            Err(e) => {
                log(&format!("Tray icon error: {:?}", e));
                None
            }
        }
    } else {
        log("No tray icon found in binary");
        None
    };

    log("Building webview...");
    let webview_data_dir = dirs::data_local_dir()
        .map(|p| p.join("DownloadIt").join("EBWebView"))
        .unwrap_or_else(|| base_dir.join("EBWebView"));
    let _ = std::fs::create_dir_all(&webview_data_dir);
    let mut web_context = wry::WebContext::new(Some(webview_data_dir));

    let webview_res = WebViewBuilder::with_web_context(&mut web_context)
        .with_url("http://127.0.0.1:18981/")
        .build(&window);

    let webview = match webview_res {
        Ok(v) => {
            log("WebView built successfully");
            v
        }
        Err(e) => {
            log(&format!("Failed to build webview: {:?}", e));
            return Err(Box::new(e));
        }
    };

    log("Entering event loop...");
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        let _ = (&window, &webview, &tray_icon);

        // Обработка кликов по пунктам меню в трее
        while let Ok(menu_event) = MenuEvent::receiver().try_recv() {
            if menu_event.id == open_item.id() {
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
            } else if menu_event.id == dl_folder_item.id() {
                let dl_dir = dirs::download_dir().unwrap_or_else(|| PathBuf::from("downloads"));
                let _ = open::that(dl_dir);
            } else if menu_event.id == exit_item.id() {
                log("Exit requested from tray menu. Terminating.");
                *control_flow = ControlFlow::Exit;
            }
        }

        // Обработка клика по самой иконке в трее (открытие окна)
        while let Ok(tray_event) = TrayIconEvent::receiver().try_recv() {
            match tray_event {
                TrayIconEvent::Click {
                    button: tray_icon::MouseButton::Left,
                    button_state: tray_icon::MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick {
                    button: tray_icon::MouseButton::Left,
                    ..
                } => {
                    window.set_visible(true);
                    window.set_minimized(false);
                    window.set_focus();
                }
                _ => {}
            }
        }

        match &event {
            Event::UserEvent(CustomEvent::ShowWindow) => {
                log("UserEvent ShowWindow received. Restoring window.");
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
            }
            Event::WindowEvent { event, .. } => {
                if let WindowEvent::CloseRequested = event {
                    log("Window close requested. Hiding to system tray.");
                    window.set_visible(false);
                }
            }
            Event::LoopDestroyed => {
                log("Loop destroyed.");
            }
            _ => {}
        }
    });
}
