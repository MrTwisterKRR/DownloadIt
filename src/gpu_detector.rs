use std::process::Command;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Clone, Debug, serde::Serialize)]
pub struct GpuInfo {
    pub has_nvidia: bool,
    pub gpu_name: String,
    pub nvenc_supported: bool,
}

pub fn detect_nvidia_gpu() -> GpuInfo {
    // 1. Проверяем наличие nvidia-smi
    let mut cmd = Command::new("nvidia-smi");
    cmd.arg("--query-gpu=name").arg("--format=csv,noheader");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output();

    if let Ok(out) = output {
        if out.status.success() {
            let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !name.is_empty() {
                return GpuInfo {
                    has_nvidia: true,
                    gpu_name: name,
                    nvenc_supported: true,
                };
            }
        }
    }

    // 2. Если nvidia-smi не найден, проверим кодеки в нашем ffmpeg
    let base_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        .unwrap_or_else(|| std::path::PathBuf::from("."));

    let ffmpeg_path = base_dir.join("bin").join("ffmpeg.exe");
    if ffmpeg_path.exists() {
        let mut ffmpeg_cmd = Command::new(&ffmpeg_path);
        ffmpeg_cmd.args(["-encoders"]);
        #[cfg(windows)]
        ffmpeg_cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(out) = ffmpeg_cmd.output() {
            let encoders = String::from_utf8_lossy(&out.stdout);
            if encoders.contains("h264_nvenc") {
                return GpuInfo {
                    has_nvidia: true,
                    gpu_name: "NVIDIA GeForce (NVENC)".to_string(),
                    nvenc_supported: true,
                };
            }
        }
    }

    GpuInfo {
        has_nvidia: false,
        gpu_name: "Не обнаружена".to_string(),
        nvenc_supported: false,
    }
}
