use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x08000000;

use crate::history::HistoryDb;

fn sanitize_filename(name: &str) -> String {
    let invalid_chars = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    let mut cleaned: String = name
        .chars()
        .map(|c| if invalid_chars.contains(&c) { ' ' } else { c })
        .collect();
    cleaned = cleaned.trim().to_string();
    while cleaned.ends_with('.') || cleaned.ends_with(' ') {
        cleaned.pop();
    }
    if cleaned.is_empty() {
        "Видео".to_string()
    } else if cleaned.chars().count() > 90 {
        cleaned.chars().take(90).collect()
    } else {
        cleaned
    }
}

fn format_bytes(bytes: u64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} ГБ", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else if bytes >= 1024 * 1024 {
        format!("{:.1} МБ", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.0} КБ", bytes as f64 / 1024.0)
    } else {
        format!("{} Б", bytes)
    }
}

fn clean_speed(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() || s == "NA" || s.starts_with("Unknown") {
        return String::new();
    }
    s.replace("MiB/s", " МБ/с")
        .replace("KiB/s", " КБ/с")
        .replace("GiB/s", " ГБ/с")
        .replace("B/s", " Б/с")
}

fn clean_eta(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() || s == "NA" || s.starts_with("Unknown") {
        return String::new();
    }
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() == 2 {
        if let (Ok(m), Ok(sec)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) {
            if m > 0 {
                return format!("ост. {} мин {} сек", m, sec);
            } else {
                return format!("ост. {} сек", sec);
            }
        }
    } else if parts.len() == 3 {
        if let (Ok(h), Ok(m), Ok(_sec)) = (
            parts[0].parse::<u32>(),
            parts[1].parse::<u32>(),
            parts[2].parse::<u32>(),
        ) {
            return format!("ост. {} ч {} мин", h, m);
        }
    }
    format!("ост. {}", s)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VideoInfo {
    pub url: String,
    pub title: String,
    pub duration: u64,
    pub thumbnail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DownloadTask {
    pub id: String,
    pub url: String,
    pub title: String,
    pub quality: String,
    pub status: String, // "pending", "downloading", "processing", "completed", "failed", "cancelled"
    pub progress: f32,
    pub speed: String,
    pub message: String,
    #[serde(default)]
    pub stage: String, // "queue", "connecting", "video", "audio", "muxing", "completed", "failed"
    #[serde(default)]
    pub stage_text: String, // e.g. "1/3 Видео", "2/3 Звук", "3/3 Склейка (NVENC)"
    #[serde(default)]
    pub queue_position: usize, // 0 for active, 1, 2, 3... for waiting
    #[serde(default)]
    pub downloaded_bytes: String,
    #[serde(default)]
    pub total_bytes: String,
    #[serde(default)]
    pub eta: String,
    pub filename: String,
    pub filepath: String,
    pub error: String,
    #[serde(default)]
    pub created_at: u64,
    pub completed_at: Option<u64>,
}

pub type TaskStore = Arc<Mutex<HashMap<String, DownloadTask>>>;

#[derive(Clone, Debug)]
pub struct QueueItem {
    pub task_id: String,
    pub url: String,
    pub quality: String,
    #[allow(dead_code)]
    pub custom_title: Option<String>,
    pub use_gpu: bool,
    pub output_dir: PathBuf,
}

#[derive(Clone)]
pub struct DownloadManager {
    tasks: TaskStore,
    queue: Arc<Mutex<Vec<QueueItem>>>,
    bin_dir: PathBuf,
    history_db: HistoryDb,
}

impl DownloadManager {
    pub fn new(bin_dir: PathBuf, history_db: HistoryDb) -> Self {
        Self {
            tasks: Arc::new(Mutex::new(HashMap::new())),
            queue: Arc::new(Mutex::new(Vec::new())),
            bin_dir,
            history_db,
        }
    }

    pub fn get_task_store(&self) -> TaskStore {
        self.tasks.clone()
    }

    pub fn get_ytdlp_path(&self) -> PathBuf {
        self.bin_dir.join("yt-dlp.exe")
    }

    pub fn get_ffmpeg_path(&self) -> PathBuf {
        self.bin_dir.join("ffmpeg.exe")
    }

    pub fn get_cookies_path(&self) -> PathBuf {
        self.bin_dir.join("cookies.txt")
    }

    pub fn get_qjs_path(&self) -> PathBuf {
        self.bin_dir.join("qjs.exe")
    }

    pub fn clear_queue(&self) {
        let mut q = self.queue.lock().unwrap();
        let cleared_ids: Vec<String> = q.drain(..).map(|item| item.task_id).collect();
        drop(q);

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let mut tasks = self.tasks.lock().unwrap();
        for id in cleared_ids {
            if let Some(t) = tasks.get_mut(&id) {
                if t.status == "pending" {
                    t.status = "cancelled".to_string();
                    t.stage = "failed".to_string();
                    t.stage_text = "Отменено".to_string();
                    t.message = "Удалено из очереди".to_string();
                    t.completed_at = Some(now);
                }
            }
        }
    }

    // Получение информации о видео через yt-dlp --dump-json
    pub fn get_video_info(&self, url: &str) -> Result<VideoInfo, String> {
        let ytdlp = self.get_ytdlp_path();
        if !ytdlp.exists() {
            return Err("Файл yt-dlp.exe не найден в папке bin".to_string());
        }

        let mut cmd = Command::new(&ytdlp);
        cmd.args(["--dump-json", "--no-playlist", "--skip-download"]);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let qjs = self.get_qjs_path();
        if qjs.exists() {
            cmd.arg("--js-runtimes").arg(format!("quickjs:{}", qjs.to_string_lossy()));
        }

        let cookies = self.get_cookies_path();
        if cookies.exists() {
            cmd.arg("--cookies").arg(&cookies);
        }

        cmd.arg(url);

        let output = cmd.output().map_err(|e| format!("Ошибка запуска yt-dlp: {}", e))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let mut err_line = "Сайт отклонил запрос".to_string();
            for line in stderr.lines() {
                if line.contains("ERROR:") {
                    err_line = line.replace("ERROR:", "").trim().to_string();
                    break;
                }
            }
            return Err(err_line);
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let v: serde_json::Value = serde_json::from_str(&stdout)
            .map_err(|e| format!("Ошибка разбора данных: {}", e))?;

        let title = v.get("title").and_then(|t| t.as_str()).unwrap_or("Видео").to_string();
        let duration = v.get("duration").and_then(|d| d.as_u64()).unwrap_or(0);
        let thumbnail = v.get("thumbnail").and_then(|t| t.as_str()).unwrap_or("").to_string();

        Ok(VideoInfo {
            url: url.to_string(),
            title,
            duration,
            thumbnail,
        })
    }

    // Запуск процесса скачивания (добавление в управляемую очередь)
    pub fn start_download(
        &self,
        url: &str,
        quality: &str,
        custom_title: Option<&str>,
        use_gpu: bool,
        output_dir: PathBuf,
    ) -> String {
        let task_id = Uuid::new_v4().to_string();

        let initial_title = match custom_title {
            Some(t) if !t.trim().is_empty() => t.trim().to_string(),
            _ => "Скачивание видео...".to_string(),
        };

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        {
            let mut tasks = self.tasks.lock().unwrap();
            tasks.retain(|_, t| {
                if t.status == "downloading" || t.status == "processing" || t.status == "pending" {
                    true
                } else if let Some(comp) = t.completed_at {
                    now.saturating_sub(comp) < 60
                } else {
                    false
                }
            });

            tasks.insert(task_id.clone(), DownloadTask {
                id: task_id.clone(),
                url: url.to_string(),
                title: initial_title,
                quality: quality.to_string(),
                status: "pending".to_string(),
                progress: 0.0,
                speed: "".to_string(),
                message: "В очереди на скачивание...".to_string(),
                stage: "queue".to_string(),
                stage_text: "В очереди".to_string(),
                queue_position: 0,
                downloaded_bytes: "".to_string(),
                total_bytes: "".to_string(),
                eta: "".to_string(),
                filename: "".to_string(),
                filepath: "".to_string(),
                error: "".to_string(),
                created_at: now,
                completed_at: None,
            });
        }

        {
            let mut q = self.queue.lock().unwrap();
            q.push(QueueItem {
                task_id: task_id.clone(),
                url: url.to_string(),
                quality: quality.to_string(),
                custom_title: custom_title.map(|s| s.to_string()),
                use_gpu,
                output_dir,
            });
        }

        self.process_queue();

        task_id
    }

    // Диспетчер очереди: запускает задачи по порядку
    pub fn process_queue(&self) {
        let mut q = self.queue.lock().unwrap();
        let mut tasks = self.tasks.lock().unwrap();

        let active_count = tasks
            .values()
            .filter(|t| t.status == "downloading" || t.status == "processing")
            .count();

        // Максимум 1 одновременная загрузка: гарантирует 100% выделенной скорости сети,
        // отсутствие конфликтов NVENC GPU и строгий предсказуемый порядок очереди
        let max_concurrent = 1;

        if active_count < max_concurrent && !q.is_empty() {
            let next_item = q.remove(0);
            if let Some(t) = tasks.get_mut(&next_item.task_id) {
                t.status = "downloading".to_string();
                t.progress = 5.0;
                t.stage = "connecting".to_string();
                t.stage_text = "Подключение".to_string();
                t.message = "Связь с сайтом и анализ форматов 1080p...".to_string();
                t.speed = "Подключение...".to_string();
                t.queue_position = 0;
            }

            let manager = self.clone();
            std::thread::spawn(move || {
                manager.run_download_task(
                    next_item.task_id,
                    &next_item.url,
                    &next_item.quality,
                    next_item.use_gpu,
                    next_item.output_dir,
                );
            });
        }

        // Обновляем позиции оставшихся задач в очереди
        for (idx, item) in q.iter().enumerate() {
            let pos = idx + 1;
            if let Some(t) = tasks.get_mut(&item.task_id) {
                t.queue_position = pos;
                t.status = "pending".to_string();
                t.stage = "queue".to_string();
                t.stage_text = format!("В очереди (#{})", pos);
                t.message = if pos == 1 {
                    "Следующее в очереди...".to_string()
                } else {
                    format!("В очереди (перед этим: {} видео)", pos - 1)
                };
            }
        }
    }

    fn run_download_task(
        &self,
        task_id: String,
        url: &str,
        quality: &str,
        use_gpu: bool,
        output_dir: PathBuf,
    ) {
        let ytdlp = self.get_ytdlp_path();
        let ffmpeg = self.get_ffmpeg_path();
        let qjs = self.get_qjs_path();

        if !output_dir.exists() {
            let _ = std::fs::create_dir_all(&output_dir);
        }

        // Шаблон скачивания с временным уникальным ID, чтобы избежать пропуска одинаковых названий
        let output_template = output_dir.join("%(title).90s [id_%(id)s].%(ext)s");

        let mut cmd = Command::new(&ytdlp);
        // ВАЖНО: --progress обязателен, чтобы yt-dlp выводил прогресс при наличии --print
        cmd.args([
            "--no-playlist",
            "--newline",
            "--windows-filenames",
            "--no-simulate",
            "--force-overwrites",
            "--progress",
        ]);
        cmd.arg("--print").arg("before_dl:TITLE:%(title)s");
        cmd.arg("--progress-template").arg("download:__PROG__|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s");
        cmd.arg("--progress-template").arg("postprocess:__POST__|%(progress.status)s");
        cmd.arg("--ffmpeg-location").arg(&ffmpeg);
        cmd.arg("-o").arg(output_template.to_string_lossy().to_string());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        // Отключаем буферизацию Python, чтобы yt-dlp немедленно сбрасывал каждую строку в stdout
        cmd.env("PYTHONUNBUFFERED", "1");

        // Встроенный JavaScript движок quickjs для решения challenge YouTube
        if qjs.exists() {
            cmd.arg("--js-runtimes").arg(format!("quickjs:{}", qjs.to_string_lossy()));
        }

        // Cookies
        let cookies = self.get_cookies_path();
        if cookies.exists() {
            cmd.arg("--cookies").arg(&cookies);
        }

        // Настройка форматов и кодеков
        if quality == "audio" {
            cmd.args(["-x", "--audio-format", "mp3"]);
        } else if quality == "720" {
            cmd.args([
                "-S",
                "res:720,fps",
                "-f",
                "bv*[height<=720][width<=1280][ext=mp4]+ba[ext=m4a]/bv*[height<=720][width<=1280]+ba/bv*[width<=720][height<=1280]+ba/bv*[height<=720]+ba/b[height<=720]/b",
                "--merge-output-format",
                "mp4",
            ]);
            if use_gpu {
                cmd.args([
                    "--postprocessor-args",
                    "VideoConvertor:-c:v h264_nvenc -preset p4 -c:a aac -b:a 192k",
                ]);
            }
        } else {
            // 1080p (строго до 1080p Full HD: учитывает как 16:9 1920x1080, так и широкоформатное кино 21:9 1920x804)
            cmd.args([
                "-S",
                "res:1080,fps",
                "-f",
                "bv*[height<=1080][width<=1920][ext=mp4]+ba[ext=m4a]/bv*[height<=1080][width<=1920]+ba/bv*[width<=1080][height<=1920]+ba/bv*[height<=1080]+ba/b[height<=1080]/b",
                "--merge-output-format",
                "mp4",
            ]);
            if use_gpu {
                cmd.args([
                    "--postprocessor-args",
                    "VideoConvertor:-c:v h264_nvenc -preset p4 -c:a aac -b:a 192k",
                ]);
            }
        }

        cmd.arg(url);
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        {
            let mut tasks = self.tasks.lock().unwrap();
            if let Some(t) = tasks.get_mut(&task_id) {
                t.status = "downloading".to_string();
                t.progress = t.progress.max(6.0);
                t.stage = "connecting".to_string();
                t.stage_text = "Подключение".to_string();
                t.message = "Связь с сайтом и анализ потоков...".to_string();
                t.speed = "Подключение...".to_string();
            }
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let mut tasks = self.tasks.lock().unwrap();
                if let Some(t) = tasks.get_mut(&task_id) {
                    t.status = "failed".to_string();
                    t.stage = "failed".to_string();
                    t.stage_text = "⚠️ Ошибка".to_string();
                    t.error = format!("Не удалось запустить yt-dlp: {}", e);
                    t.completed_at = Some(now);
                }
                drop(tasks);
                self.process_queue();
                return;
            }
        };

        // Читаем stderr в отдельном потоке, чтобы предотвратить дедлок буфера каналов Windows
        let stderr_handle = child.stderr.take();
        let stderr_lines = Arc::new(Mutex::new(Vec::<String>::new()));
        let stderr_lines_clone = stderr_lines.clone();

        let stderr_thread = std::thread::spawn(move || {
            if let Some(stderr) = stderr_handle {
                let reader = BufReader::new(stderr);
                for line in reader.lines().flatten() {
                    let mut lines = stderr_lines_clone.lock().unwrap();
                    if lines.len() > 60 {
                        lines.remove(0);
                    }
                    lines.push(line);
                }
            }
        });

        let progress_fallback_regex = Regex::new(r"\[download\]\s+(\d+(?:\.\d+)?)%").unwrap();
        let destination_regex = Regex::new(r"Destination:\s*(.+)").unwrap();
        let merge_regex = Regex::new(r"Merging formats into \x22?([^\x22\r\n]+)\x22?").unwrap();
        let convert_regex = Regex::new(r"Converting video from .* to .*; Destination:\s*(.+)").unwrap();
        let already_regex = Regex::new(r"\[download\]\s+(.+)\s+has already been downloaded").unwrap();

        let mut final_filepath = String::new();
        let mut final_title = String::new();
        let mut is_audio_track = false;
        let mut has_seen_video_progress = false;

        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line_res in reader.lines().flatten() {
                // Извлечение реального названия видео от yt-dlp
                if let Some(title_str) = line_res.strip_prefix("TITLE:") {
                    let clean = title_str.trim().to_string();
                    if !clean.is_empty() {
                        final_title = clean.clone();
                        let mut tasks = self.tasks.lock().unwrap();
                        if let Some(t) = tasks.get_mut(&task_id) {
                            t.title = clean;
                            t.stage = "connecting".to_string();
                            t.stage_text = "Подключение".to_string();
                            t.progress = t.progress.max(8.0);
                            t.message = "Поиск лучшего качества 1080p...".to_string();
                        }
                    }
                // Промежуточные этапы подключения к сайту (YouTube, Dzen, RuTube, Instagram)
                } else if line_res.contains("Extracting URL")
                    || line_res.contains("Downloading webpage")
                    || line_res.contains("Downloading API")
                    || line_res.contains("Redirecting")
                {
                    let mut tasks = self.tasks.lock().unwrap();
                    if let Some(t) = tasks.get_mut(&task_id) {
                        t.status = "downloading".to_string();
                        t.stage = "connecting".to_string();
                        t.stage_text = "Подключение".to_string();
                        t.progress = t.progress.max(10.0);
                        t.speed = "Анализ...".to_string();
                        t.message = "Связь с сайтом и анализ потоков...".to_string();
                    }
                } else if line_res.contains("Downloading MPD")
                    || line_res.contains("Downloading m3u8")
                    || line_res.contains("manifest")
                {
                    let mut tasks = self.tasks.lock().unwrap();
                    if let Some(t) = tasks.get_mut(&task_id) {
                        t.status = "downloading".to_string();
                        t.stage = "connecting".to_string();
                        t.stage_text = "Подключение".to_string();
                        t.progress = t.progress.max(14.0);
                        t.speed = "Подготовка...".to_string();
                        t.message = "Получение манифеста видеопотока 1080p...".to_string();
                    }
                } else if line_res.contains("Downloading 1 format")
                    || line_res.contains("Downloading 2 format")
                {
                    let mut tasks = self.tasks.lock().unwrap();
                    if let Some(t) = tasks.get_mut(&task_id) {
                        t.status = "downloading".to_string();
                        t.stage = "video".to_string();
                        t.stage_text = "1/3 Скачивание видео".to_string();
                        t.progress = t.progress.max(16.0);
                        t.speed = "Старт...".to_string();
                        t.message = "Старт скачивания видеопотока 1080p...".to_string();
                    }
                // Проверка структурированного прогресса через --progress-template
                } else if let Some(pos) = line_res.find("__PROG__|") {
                    let prog_str = &line_res[pos + 9..];
                    let parts: Vec<&str> = prog_str.split('|').collect();
                    if parts.len() >= 3 {
                        let pct_clean = parts[0].trim().trim_end_matches('%');
                        if let Ok(pct) = pct_clean.parse::<f32>() {
                            let speed_cleaned = clean_speed(parts[1]);
                            let eta_cleaned = clean_eta(parts[2]);

                            let mut dl_bytes_str = String::new();
                            let mut tot_bytes_str = String::new();

                            if parts.len() >= 6 {
                                if let Ok(dl_b) = parts[3].trim().parse::<u64>() {
                                    dl_bytes_str = format_bytes(dl_b);
                                }
                                let tot_raw = parts[4].trim();
                                let est_raw = parts[5].trim();
                                if let Ok(tot_b) = tot_raw.parse::<u64>() {
                                    tot_bytes_str = format_bytes(tot_b);
                                } else if let Ok(est_b) = est_raw.parse::<u64>() {
                                    tot_bytes_str = format!("~{}", format_bytes(est_b));
                                }
                            }

                            let mut speed_info = speed_cleaned.clone();
                            if !eta_cleaned.is_empty() {
                                if !speed_info.is_empty() {
                                    speed_info.push_str(&format!(" ({})", eta_cleaned));
                                } else {
                                    speed_info = eta_cleaned.clone();
                                }
                            }

                            let mut tasks = self.tasks.lock().unwrap();
                            if let Some(t) = tasks.get_mut(&task_id) {
                                // Если видео уже скачалось (>65%) и процент снова сбросился <25% — пошла аудиодорожка!
                                if (has_seen_video_progress || t.progress > 65.0) && pct < 25.0 {
                                    is_audio_track = true;
                                }
                                if pct > 60.0 && !is_audio_track {
                                    has_seen_video_progress = true;
                                }

                                let smooth_pct = if is_audio_track {
                                    76.0 + (pct * 0.16)
                                } else {
                                    12.0 + (pct * 0.64)
                                };

                                t.progress = smooth_pct.max(t.progress).min(93.0);
                                if !speed_info.is_empty() {
                                    t.speed = speed_info;
                                }
                                if !dl_bytes_str.is_empty() {
                                    t.downloaded_bytes = dl_bytes_str.clone();
                                }
                                if !tot_bytes_str.is_empty() {
                                    t.total_bytes = tot_bytes_str.clone();
                                }
                                if !eta_cleaned.is_empty() {
                                    t.eta = eta_cleaned;
                                }

                                t.status = "downloading".to_string();
                                if is_audio_track {
                                    t.stage = "audio".to_string();
                                    t.stage_text = "2/3 Скачивание звука".to_string();
                                    t.message = if !tot_bytes_str.is_empty() {
                                        format!("Звуковая дорожка: {} из {}", dl_bytes_str, tot_bytes_str)
                                    } else {
                                        "Загрузка звуковой дорожки...".to_string()
                                    };
                                } else {
                                    t.stage = "video".to_string();
                                    t.stage_text = "1/3 Скачивание видео".to_string();
                                    t.message = if !tot_bytes_str.is_empty() {
                                        format!("Видеопоток (1080p): {} из {}", dl_bytes_str, tot_bytes_str)
                                    } else {
                                        "Скачивание видеопотока (1080p)...".to_string()
                                    };
                                }
                            }
                        }
                    }
                } else if let Some(pos) = line_res.find("__POST__|") {
                    let post_status = line_res[pos + 9..].trim();
                    let mut tasks = self.tasks.lock().unwrap();
                    if let Some(t) = tasks.get_mut(&task_id) {
                        t.status = "processing".to_string();
                        t.stage = "muxing".to_string();
                        t.stage_text = "3/3 Склейка и обработка".to_string();
                        t.progress = t.progress.max(93.0);
                        t.speed = "Обработка...".to_string();
                        t.message = if post_status == "started" {
                            "Сведение видео- и звуковой дорожек...".to_string()
                        } else {
                            "Финальная обработка видео...".to_string()
                        };
                    }
                } else if line_res.contains("[Merger]") {
                    if let Some(caps) = merge_regex.captures(&line_res) {
                        final_filepath = caps[1].trim_matches('"').to_string();
                    }
                    let mut tasks = self.tasks.lock().unwrap();
                    if let Some(t) = tasks.get_mut(&task_id) {
                        t.status = "processing".to_string();
                        t.stage = "muxing".to_string();
                        t.stage_text = "3/3 Сведение дорожек".to_string();
                        t.progress = 94.0;
                        t.speed = "Склейка...".to_string();
                        t.message = "Склейка видео- и аудиопотоков без потери качества...".to_string();
                    }
                } else if line_res.contains("[VideoConvertor]") {
                    if let Some(caps) = convert_regex.captures(&line_res) {
                        final_filepath = caps[1].trim_matches('"').to_string();
                    }
                    let mut tasks = self.tasks.lock().unwrap();
                    if let Some(t) = tasks.get_mut(&task_id) {
                        t.status = "processing".to_string();
                        t.stage = "muxing".to_string();
                        t.stage_text = if use_gpu {
                            "3/3 Ускорение NVENC".to_string()
                        } else {
                            "3/3 Оптимизация MP4".to_string()
                        };
                        t.progress = 97.0;
                        t.speed = "NVENC...".to_string();
                        t.message = if use_gpu {
                            "Аппаратное преобразование NVIDIA (NVENC)...".to_string()
                        } else {
                            "Преобразование видео в универсальный формат MP4...".to_string()
                        };
                    }
                } else if let Some(caps) = destination_regex.captures(&line_res) {
                    let dest_path = caps[1].trim_matches('"').to_string();
                    final_filepath = dest_path.clone();
                    // Если расширение файла указывает на аудиопоток
                    if dest_path.ends_with(".m4a")
                        || dest_path.ends_with(".aac")
                        || dest_path.ends_with(".opus")
                        || dest_path.ends_with(".ba")
                    {
                        is_audio_track = true;
                        let mut tasks = self.tasks.lock().unwrap();
                        if let Some(t) = tasks.get_mut(&task_id) {
                            t.stage = "audio".to_string();
                            t.stage_text = "2/3 Скачивание звука".to_string();
                            t.progress = t.progress.max(76.0);
                            t.message = "Загрузка звуковой дорожки...".to_string();
                        }
                    }
                    let p = PathBuf::from(&dest_path);
                    if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                        let id_regex = Regex::new(r"\s*\[id_[^\]]+\]$").unwrap();
                        let clean_stem = id_regex.replace(stem.trim(), "").to_string();
                        if !clean_stem.is_empty() {
                            let mut tasks = self.tasks.lock().unwrap();
                            if let Some(t) = tasks.get_mut(&task_id) {
                                if t.title == "Скачивание видео..." || t.title.is_empty() {
                                    t.title = clean_stem;
                                }
                            }
                        }
                    }
                } else if let Some(caps) = already_regex.captures(&line_res) {
                    final_filepath = caps[1].trim_matches('"').to_string();
                } else if let Some(caps) = progress_fallback_regex.captures(&line_res) {
                    if let Ok(pct) = caps[1].parse::<f32>() {
                        let mut tasks = self.tasks.lock().unwrap();
                        if let Some(t) = tasks.get_mut(&task_id) {
                            if (has_seen_video_progress || t.progress > 65.0) && pct < 25.0 {
                                is_audio_track = true;
                            }
                            if pct > 60.0 && !is_audio_track {
                                has_seen_video_progress = true;
                            }
                            let smooth_pct = if is_audio_track {
                                76.0 + (pct * 0.16)
                            } else {
                                12.0 + (pct * 0.64)
                            };
                            t.progress = smooth_pct.max(t.progress).min(93.0);
                            t.status = "downloading".to_string();
                            t.stage = if is_audio_track { "audio".into() } else { "video".into() };
                            t.stage_text = if is_audio_track {
                                "2/3 Скачивание звука".into()
                            } else {
                                "1/3 Скачивание видео".into()
                            };
                            t.message = if is_audio_track {
                                "Загрузка звуковой дорожки...".to_string()
                            } else {
                                "Скачивание видеопотока (1080p)...".to_string()
                            };
                        }
                    }
                }
            }
        }

        let status = child.wait();
        let _ = stderr_thread.join();

        match status {
            Ok(s) if s.success() => {
                // Если yt-dlp перекодировал в mp4, проверим соответствие расширения
                let mut path_obj = PathBuf::from(&final_filepath);
                if quality != "audio" && path_obj.extension().map_or(false, |ext| ext == "webm") {
                    let mp4_candidate = path_obj.with_extension("mp4");
                    if mp4_candidate.exists() {
                        final_filepath = mp4_candidate.to_string_lossy().to_string();
                        path_obj = mp4_candidate;
                    }
                }

                // Если путь не определен или файл не найден, найдем самый свежий файл в папке загрузки
                if !path_obj.exists() {
                    if let Ok(entries) = std::fs::read_dir(&output_dir) {
                        let mut recent_file: Option<(PathBuf, std::time::SystemTime)> = None;
                        for entry in entries.flatten() {
                            let p = entry.path();
                            if p.is_file() {
                                if let Ok(meta) = p.metadata() {
                                    if let Ok(mtime) = meta.modified() {
                                        if let Some((_, prev_time)) = &recent_file {
                                            if mtime > *prev_time {
                                                recent_file = Some((p, mtime));
                                            }
                                        } else {
                                            recent_file = Some((p, mtime));
                                        }
                                    }
                                }
                            }
                        }
                        if let Some((f, _)) = recent_file {
                            final_filepath = f.to_string_lossy().to_string();
                            path_obj = f;
                        }
                    }
                }

                // Убираем временный [id_...] и делаем чистое красивое имя файла без перезаписи дубликатов
                if path_obj.exists() {
                    let id_regex = Regex::new(r"\s*\[id_[^\]]+\]$").unwrap();
                    let raw_stem = path_obj.file_stem().and_then(|s| s.to_str()).unwrap_or("Видео");
                    let clean_stem = id_regex.replace(raw_stem, "").trim().to_string();
                    let effective_title = if !final_title.is_empty() {
                        &final_title
                    } else {
                        &clean_stem
                    };

                    let sanitized = sanitize_filename(effective_title);
                    let target_dir = path_obj.parent().unwrap_or(&output_dir);
                    let ext = path_obj.extension().and_then(|e| e.to_str()).unwrap_or("mp4");

                    let mut target_path = target_dir.join(format!("{}.{}", sanitized, ext));
                    let mut counter = 1;
                    while target_path.exists() && target_path != path_obj {
                        target_path = target_dir.join(format!("{} ({}).{}", sanitized, counter, ext));
                        counter += 1;
                    }

                    if target_path != path_obj {
                        if let Ok(_) = std::fs::rename(&path_obj, &target_path) {
                            final_filepath = target_path.to_string_lossy().to_string();
                            path_obj = target_path;
                        }
                    }
                }

                let filename = path_obj
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("Видео.mp4")
                    .to_string();

                if final_title.is_empty() {
                    let id_regex = Regex::new(r"\s*\[id_[^\]]+\]$").unwrap();
                    let stem = path_obj.file_stem().and_then(|s| s.to_str()).unwrap_or("Видео");
                    final_title = id_regex.replace(stem, "").trim().to_string();
                }

                // Сохраняем в SQLite историю
                let _ = self.history_db.add_item(&final_title, url, quality, &final_filepath);

                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let mut tasks = self.tasks.lock().unwrap();
                if let Some(t) = tasks.get_mut(&task_id) {
                    t.status = "completed".to_string();
                    t.stage = "completed".to_string();
                    t.stage_text = "✓ Завершено".to_string();
                    t.progress = 100.0;
                    t.speed = "Готово".to_string();
                    t.message = format!("✓ Сохранено в Загрузки: {}", filename);
                    t.title = final_title;
                    t.filename = filename;
                    t.filepath = final_filepath;
                    t.completed_at = Some(now);
                }
                drop(tasks);
                self.process_queue();
            }
            Ok(s) => {
                let lines = stderr_lines.lock().unwrap();
                let mut err_msg = String::new();
                for l in lines.iter().rev() {
                    if l.contains("ERROR:") {
                        err_msg = l.replace("ERROR:", "").trim().to_string();
                        break;
                    }
                }
                if err_msg.is_empty() {
                    err_msg = format!("Ошибка процесса yt-dlp (код {})", s.code().unwrap_or(-1));
                }

                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let mut tasks = self.tasks.lock().unwrap();
                if let Some(t) = tasks.get_mut(&task_id) {
                    t.status = "failed".to_string();
                    t.stage = "failed".to_string();
                    t.stage_text = "⚠️ Ошибка".to_string();
                    t.error = err_msg;
                    t.completed_at = Some(now);
                }
                drop(tasks);
                self.process_queue();
            }
            Err(e) => {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let mut tasks = self.tasks.lock().unwrap();
                if let Some(t) = tasks.get_mut(&task_id) {
                    t.status = "failed".to_string();
                    t.stage = "failed".to_string();
                    t.stage_text = "⚠️ Ошибка".to_string();
                    t.error = format!("Ошибка ожидания процесса: {}", e);
                    t.completed_at = Some(now);
                }
                drop(tasks);
                self.process_queue();
            }
        }
    }
}
