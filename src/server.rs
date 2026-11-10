use axum::{
    extract::{Path, State},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use std::path::PathBuf;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x08000000;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;

use crate::downloader::DownloadManager;
use crate::gpu_detector::detect_nvidia_gpu;
use crate::history::HistoryDb;
use crate::updater_ytdlp::{check_ytdlp_update, download_latest_ytdlp, get_local_ytdlp_version};
use crate::CustomEvent;
use std::sync::{Arc, Mutex};
use tao::event_loop::EventLoopProxy;

#[derive(Clone)]
pub struct AppState {
    pub download_manager: DownloadManager,
    pub history_db: HistoryDb,
    pub ui_dir: PathBuf,
    pub event_proxy: Arc<Mutex<Option<EventLoopProxy<CustomEvent>>>>,
}

pub fn create_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let api_routes = Router::new()
        .route("/health", get(health_check))
        .route("/info", post(get_video_info))
        .route("/download", post(start_download))
        .route("/download/batch", post(start_batch_download))
        .route("/status/:task_id", get(get_task_status))
        .route("/tasks/queue", get(get_queue_tasks))
        .route("/tasks/clear", post(clear_queue_tasks))
        .route("/history", get(get_history))
        .route("/history/clear", post(clear_history))
        .route("/gpu/status", get(get_gpu_status))
        .route("/updater/status", get(get_updater_status))
        .route("/updater/check", post(check_update))
        .route("/updater/update", post(run_update))
        .route("/settings", get(get_settings).post(save_settings))
        .route("/settings/choose-folder", post(choose_folder))
        .route("/cookies/import", post(import_cookies))
        .route("/open-folder", post(open_folder))
        .route("/open-file", post(open_file))
        .route("/service/status", get(get_service_status))
        .route("/service/install", post(install_service))
        .route("/service/uninstall", post(uninstall_service))
        .route("/app/exit", post(exit_app))
        .route("/app/show", post(show_app_window));

    Router::new()
        .nest("/api/v1", api_routes)
        .fallback_service(ServeDir::new(&state.ui_dir))
        .layer(cors)
        .with_state(state)
}

async fn health_check() -> impl IntoResponse {
    Json(serde_json::json!({ "status": "ok", "app": "DownloadIt" }))
}

#[derive(Deserialize)]
struct InfoRequest {
    url: String,
}

async fn get_video_info(
    State(state): State<AppState>,
    Json(payload): Json<InfoRequest>,
) -> impl IntoResponse {
    let dm = state.download_manager.clone();
    let res = tokio::task::spawn_blocking(move || dm.get_video_info(&payload.url)).await;

    match res {
        Ok(Ok(info)) => Json(serde_json::json!({
            "success": true,
            "data": info
        })),
        Ok(Err(e)) => Json(serde_json::json!({
            "success": false,
            "message": e
        })),
        Err(e) => Json(serde_json::json!({
            "success": false,
            "message": format!("Внутренняя ошибка задачи: {}", e)
        })),
    }
}

#[derive(Deserialize)]
struct DownloadRequest {
    url: String,
    quality: Option<String>,
    gpu: Option<bool>,
    title: Option<String>,
}

fn get_download_dir(history_db: &HistoryDb) -> PathBuf {
    if let Some(custom) = history_db.get_setting("download_folder") {
        let p = PathBuf::from(custom);
        if p.exists() {
            return p;
        }
    }
    dirs::download_dir().unwrap_or_else(|| PathBuf::from("downloads"))
}

async fn start_download(
    State(state): State<AppState>,
    Json(payload): Json<DownloadRequest>,
) -> impl IntoResponse {
    let quality = payload.quality.unwrap_or_else(|| "1080".to_string());
    let use_gpu = payload.gpu.unwrap_or(true);
    let output_dir = get_download_dir(&state.history_db);

    let task_id = state
        .download_manager
        .start_download(&payload.url, &quality, payload.title.as_deref(), use_gpu, output_dir);

    Json(serde_json::json!({
        "success": true,
        "task_id": task_id
    }))
}

#[derive(Deserialize)]
struct BatchDownloadRequest {
    urls: Vec<String>,
    quality: Option<String>,
    gpu: Option<bool>,
}

async fn start_batch_download(
    State(state): State<AppState>,
    Json(payload): Json<BatchDownloadRequest>,
) -> impl IntoResponse {
    let quality = payload.quality.unwrap_or_else(|| "1080".to_string());
    let use_gpu = payload.gpu.unwrap_or(true);
    let output_dir = get_download_dir(&state.history_db);

    let mut added = 0;
    for url in payload.urls {
        let u = url.trim();
        if !u.is_empty() {
            state
                .download_manager
                .start_download(u, &quality, None, use_gpu, output_dir.clone());
            added += 1;
        }
    }

    Json(serde_json::json!({
        "success": true,
        "added": added
    }))
}

async fn get_task_status(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
) -> impl IntoResponse {
    let tasks = state.download_manager.get_task_store();
    let tasks = tasks.lock().unwrap();

    if let Some(task) = tasks.get(&task_id) {
        Json(serde_json::json!({
            "success": true,
            "data": task
        }))
    } else {
        Json(serde_json::json!({
            "success": false,
            "message": "Задание не найдено"
        }))
    }
}

async fn get_queue_tasks(State(state): State<AppState>) -> impl IntoResponse {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let tasks = state.download_manager.get_task_store();
    let mut tasks = tasks.lock().unwrap();

    // Оставляем только активные задачи и завершенные менее 60 секунд назад
    tasks.retain(|_, t| {
        if t.status == "downloading" || t.status == "processing" || t.status == "pending" {
            true
        } else if let Some(comp) = t.completed_at {
            now.saturating_sub(comp) < 60
        } else {
            false
        }
    });

    let mut list: Vec<_> = tasks.values().cloned().collect();

    // Стабильная сортировка элементов очереди:
    // 1. Активные задачи (downloading, processing) по времени создания
    // 2. Ожидающие задачи (pending) строго по позиции в очереди
    // 3. Недавно завершенные (completed, failed) по новизне
    list.sort_by(|a, b| {
        let rank = |status: &str| match status {
            "downloading" => 0,
            "processing" => 1,
            "pending" => 2,
            "completed" => 3,
            _ => 4,
        };
        let r_a = rank(&a.status);
        let r_b = rank(&b.status);
        if r_a != r_b {
            r_a.cmp(&r_b)
        } else if a.status == "pending" {
            a.queue_position
                .cmp(&b.queue_position)
                .then_with(|| a.created_at.cmp(&b.created_at))
        } else if a.status == "completed" || a.status == "failed" {
            b.completed_at.cmp(&a.completed_at)
        } else {
            a.created_at.cmp(&b.created_at)
        }
    });

    Json(serde_json::json!({
        "success": true,
        "tasks": list
    }))
}

async fn clear_queue_tasks(State(state): State<AppState>) -> impl IntoResponse {
    state.download_manager.clear_queue();
    Json(serde_json::json!({ "success": true }))
}

async fn get_history(State(state): State<AppState>) -> impl IntoResponse {
    let items = state.history_db.get_all().unwrap_or_default();
    Json(serde_json::json!({
        "success": true,
        "history": items
    }))
}

async fn clear_history(State(state): State<AppState>) -> impl IntoResponse {
    let _ = state.history_db.clear();
    Json(serde_json::json!({ "success": true }))
}

async fn get_gpu_status() -> impl IntoResponse {
    let info = detect_nvidia_gpu();
    Json(serde_json::json!({
        "success": true,
        "has_nvidia": info.has_nvidia,
        "gpu_name": info.gpu_name,
        "nvenc_supported": info.nvenc_supported
    }))
}

async fn get_updater_status(State(state): State<AppState>) -> impl IntoResponse {
    let ytdlp_path = state.download_manager.get_ytdlp_path();
    let ver = get_local_ytdlp_version(&ytdlp_path);
    Json(serde_json::json!({
        "success": true,
        "version": ver
    }))
}

async fn check_update(State(state): State<AppState>) -> impl IntoResponse {
    let ytdlp_path = state.download_manager.get_ytdlp_path();
    let res = check_ytdlp_update(&ytdlp_path).await;
    Json(res)
}

async fn run_update(State(state): State<AppState>) -> impl IntoResponse {
    let ytdlp_path = state.download_manager.get_ytdlp_path();
    match download_latest_ytdlp(&ytdlp_path).await {
        Ok(_) => Json(serde_json::json!({ "success": true })),
        Err(e) => Json(serde_json::json!({ "success": false, "message": e })),
    }
}

async fn get_settings(State(state): State<AppState>) -> impl IntoResponse {
    let folder = get_download_dir(&state.history_db);
    let gpu_enabled = state
        .history_db
        .get_setting("gpu_enabled")
        .map(|v| v == "true")
        .unwrap_or(true);

    Json(serde_json::json!({
        "success": true,
        "download_folder": folder.to_string_lossy(),
        "gpu_enabled": gpu_enabled
    }))
}

#[derive(Deserialize)]
struct SaveSettingsRequest {
    gpu_enabled: Option<bool>,
    download_folder: Option<String>,
}

async fn save_settings(
    State(state): State<AppState>,
    Json(payload): Json<SaveSettingsRequest>,
) -> impl IntoResponse {
    if let Some(gpu) = payload.gpu_enabled {
        let _ = state.history_db.set_setting("gpu_enabled", if gpu { "true" } else { "false" });
    }
    if let Some(folder) = payload.download_folder {
        let _ = state.history_db.set_setting("download_folder", &folder);
    }
    Json(serde_json::json!({ "success": true }))
}

async fn choose_folder(State(state): State<AppState>) -> impl IntoResponse {
    // В Windows используем стандартный диалог через PowerShell
    let script = r#"
        Add-Type -AssemblyName System.Windows.Forms
        $f = New-Object System.Windows.Forms.FolderBrowserDialog
        $f.Description = 'Выберите папку для сохранения скачанных видео'
        if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
            Write-Output $f.SelectedPath
        }
    "#;

    let mut cmd = std::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-Command", script]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output();

    if let Ok(out) = output {
        let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !path.is_empty() {
            let _ = state.history_db.set_setting("download_folder", &path);
            return Json(serde_json::json!({ "success": true, "path": path }));
        }
    }

    Json(serde_json::json!({ "success": false }))
}

#[derive(Deserialize)]
struct CookieImportRequest {
    cookies: Option<Vec<serde_json::Value>>,
}

async fn import_cookies(
    State(state): State<AppState>,
    Json(payload): Json<CookieImportRequest>,
) -> impl IntoResponse {
    let cookies_path = state.download_manager.get_cookies_path();

    // Если переданы cookies из браузерного расширения:
    if let Some(cookies) = payload.cookies {
        let mut netscape = String::from("# Netscape HTTP Cookie File\n");
        for c in cookies {
            let domain = c.get("domain").and_then(|v| v.as_str()).unwrap_or("");
            let name = c.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let value = c.get("value").and_then(|v| v.as_str()).unwrap_or("");
            let path = c.get("path").and_then(|v| v.as_str()).unwrap_or("/");
            let secure = if c.get("secure").and_then(|v| v.as_bool()).unwrap_or(false) {
                "TRUE"
            } else {
                "FALSE"
            };
            let expires = c.get("expirationDate").and_then(|v| v.as_i64()).unwrap_or(2147483647);

            netscape.push_str(&format!(
                "{}\tTRUE\t{}\t{}\t{}\t{}\t{}\n",
                domain, path, secure, expires, name, value
            ));
        }

        if let Ok(_) = std::fs::write(&cookies_path, netscape) {
            return Json(serde_json::json!({ "success": true }));
        }
    }

    // Либо автоматический экспорт через yt-dlp --cookies-from-browser chrome
    let ytdlp = state.download_manager.get_ytdlp_path();
    let mut cmd = std::process::Command::new(&ytdlp);
    cmd.args([
        "--cookies-from-browser",
        "chrome",
        "--cookies",
        cookies_path.to_str().unwrap_or("cookies.txt"),
        "https://www.instagram.com/",
        "--skip-download",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output();

    if let Ok(out) = output {
        if out.status.success() || cookies_path.exists() {
            return Json(serde_json::json!({ "success": true }));
        }
    }

    Json(serde_json::json!({
        "success": false,
        "message": "Не удалось прочитать cookies. Убедитесь, что вы вошли в Instagram в браузере."
    }))
}

#[derive(Deserialize)]
struct OpenPathRequest {
    path: String,
}

async fn open_folder(Json(payload): Json<OpenPathRequest>) -> impl IntoResponse {
    let p = payload.path.trim();
    if p == "extension" {
        let base_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.to_path_buf()))
            .unwrap_or_else(|| PathBuf::from("."));
        let ext_dir = base_dir.join("browser-extension");
        let _ = open::that(ext_dir);
        return Json(serde_json::json!({ "success": true }));
    }

    let path_buf = PathBuf::from(p);
    if path_buf.is_file() {
        // Открыть папку и выделить файл в Проводнике Windows
        let _ = std::process::Command::new("explorer")
            .arg(format!("/select,{}", path_buf.to_string_lossy()))
            .spawn();
    } else if path_buf.is_dir() {
        let _ = open::that(&path_buf);
    } else {
        let downloads = dirs::download_dir().unwrap_or_else(|| PathBuf::from("."));
        let _ = open::that(downloads);
    }

    Json(serde_json::json!({ "success": true }))
}

async fn open_file(Json(payload): Json<OpenPathRequest>) -> impl IntoResponse {
    let path_buf = PathBuf::from(payload.path.trim());
    if path_buf.exists() {
        let _ = open::that(path_buf);
        Json(serde_json::json!({ "success": true }))
    } else {
        Json(serde_json::json!({ "success": false, "message": "Файл не найден" }))
    }
}

async fn get_service_status() -> impl IntoResponse {
    let installed = is_autostart_installed();
    let exe = std::env::current_exe().unwrap_or_default();
    Json(serde_json::json!({
        "success": true,
        "installed": installed,
        "exe_path": exe.display().to_string()
    }))
}

async fn install_service() -> impl IntoResponse {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            return Json(serde_json::json!({
                "success": false,
                "message": format!("Не удалось определить путь к exe: {}", e)
            }))
        }
    };

    let exe_str = exe.display().to_string();
    let cmd_val = format!("\"{}\" --minimized", exe_str);

    let mut cmd = std::process::Command::new("reg");
    cmd.args(&[
        "add",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
        "/v",
        "DownloadIt",
        "/t",
        "REG_SZ",
        "/d",
        &cmd_val,
        "/f",
    ]);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    match cmd.status() {
        Ok(status) if status.success() => Json(serde_json::json!({
            "success": true,
            "message": "Фоновая служба и автозапуск в трее успешно включены! Программа будет запускаться при старте Windows и тихо работать в трее."
        })),
        Ok(status) => Json(serde_json::json!({
            "success": false,
            "message": format!("Код ошибки reg.exe: {}", status)
        })),
        Err(e) => Json(serde_json::json!({
            "success": false,
            "message": format!("Не удалось запустить reg.exe: {}", e)
        })),
    }
}

async fn uninstall_service() -> impl IntoResponse {
    let mut cmd = std::process::Command::new("reg");
    cmd.args(&[
        "delete",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
        "/v",
        "DownloadIt",
        "/f",
    ]);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    match cmd.status() {
        Ok(_) => Json(serde_json::json!({
            "success": true,
            "message": "Автозапуск отключен. Теперь программа будет запускаться только вручную."
        })),
        Err(e) => Json(serde_json::json!({
            "success": false,
            "message": format!("Ошибка: {}", e)
        })),
    }
}

fn is_autostart_installed() -> bool {
    let mut cmd = std::process::Command::new("reg");
    cmd.args(&[
        "query",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
        "/v",
        "DownloadIt",
    ]);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    match cmd.status() {
        Ok(s) => s.success(),
        Err(_) => false,
    }
}

async fn exit_app() -> impl IntoResponse {
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        std::process::exit(0);
    });
    Json(serde_json::json!({ "success": true, "message": "Программа завершает работу..." }))
}

async fn show_app_window(State(state): State<AppState>) -> impl IntoResponse {
    let proxy = state.event_proxy.lock().unwrap();
    if let Some(p) = proxy.as_ref() {
        let _ = p.send_event(CustomEvent::ShowWindow);
    }
    Json(serde_json::json!({ "success": true, "message": "Окно отображено" }))
}
