use std::path::PathBuf;
use std::process::Command;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(serde::Serialize)]
pub struct UpdateCheckResult {
    pub success: bool,
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub message: String,
}

pub fn get_local_ytdlp_version(ytdlp_path: &PathBuf) -> String {
    if !ytdlp_path.exists() {
        return "отсутствует".to_string();
    }
    let mut cmd = Command::new(ytdlp_path);
    cmd.arg("--version");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output();
    if let Ok(out) = output {
        if out.status.success() {
            return String::from_utf8_lossy(&out.stdout).trim().to_string();
        }
    }
    "неизвестно".to_string()
}

pub async fn check_ytdlp_update(ytdlp_path: &PathBuf) -> UpdateCheckResult {
    let current_version = get_local_ytdlp_version(ytdlp_path);

    let client = reqwest::Client::builder()
        .user_agent("DownloadIt-Desktop/1.0")
        .build();

    let client = match client {
        Ok(c) => c,
        Err(e) => {
            return UpdateCheckResult {
                success: false,
                current_version,
                latest_version: String::new(),
                has_update: false,
                message: format!("Ошибка клиента: {}", e),
            }
        }
    };

    let resp = client
        .get("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest")
        .send()
        .await;

    match resp {
        Ok(res) => {
            if let Ok(json) = res.json::<serde_json::Value>().await {
                if let Some(tag) = json.get("tag_name").and_then(|t| t.as_str()) {
                    let latest = tag.trim_start_matches('v').to_string();
                    let has_update = !current_version.is_empty() 
                        && current_version != "отсутствует" 
                        && current_version != latest;

                    return UpdateCheckResult {
                        success: true,
                        current_version,
                        latest_version: latest,
                        has_update,
                        message: "Проверка завершена".to_string(),
                    };
                }
            }
            UpdateCheckResult {
                success: false,
                current_version,
                latest_version: String::new(),
                has_update: false,
                message: "Не удалось прочитать ответ GitHub".to_string(),
            }
        }
        Err(e) => UpdateCheckResult {
            success: false,
            current_version,
            latest_version: String::new(),
            has_update: false,
            message: format!("Ошибка сети: {}", e),
        },
    }
}

pub async fn download_latest_ytdlp(ytdlp_path: &PathBuf) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .user_agent("DownloadIt-Desktop/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("Ошибка загрузки: HTTP {}", resp.status()));
    }

    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;

    let temp_path = ytdlp_path.with_extension("exe.new");
    tokio::fs::write(&temp_path, &bytes)
        .await
        .map_err(|e| e.to_string())?;

    // Подменяем старый файл
    if ytdlp_path.exists() {
        let _ = tokio::fs::remove_file(ytdlp_path).await;
    }
    tokio::fs::rename(&temp_path, ytdlp_path)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}
