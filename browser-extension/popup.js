document.addEventListener("DOMContentLoaded", () => {
    const statusBox = document.getElementById("serverStatusBox");
    const statusText = document.getElementById("statusText");
    const btnDownload = document.getElementById("btnDownloadCurrent");
    const btnCookies = document.getElementById("btnPassInstagramCookies");

    // Проверяем связь с локальным сервером
    chrome.runtime.sendMessage({ action: "check_server_status" }, (res) => {
        if (chrome.runtime.lastError) {
            statusBox.className = "status-box status-offline";
            statusText.textContent = "Программа на ПК не запущена";
            btnDownload.disabled = true;
            return;
        }

        if (res && res.online) {
            statusBox.className = "status-box status-online";
            statusText.textContent = "Программа на ПК подключена";
        } else {
            statusBox.className = "status-box status-offline";
            statusText.textContent = "Программа на ПК не запущена";
            btnDownload.disabled = true;
        }
    });

    // Скачать текущую вкладку
    btnDownload.addEventListener("click", () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0] && tabs[0].url) {
                btnDownload.textContent = "⏳ Отправка в программу...";
                btnDownload.disabled = true;

                chrome.runtime.sendMessage({ action: "download_video", url: tabs[0].url, quality: "1080" }, (res) => {
                    if (chrome.runtime.lastError) {
                        alert("Ошибка связи: программа «DownloadIt» не запущена.");
                        btnDownload.textContent = "📥 Скачать это видео";
                        btnDownload.disabled = false;
                        return;
                    }

                    if (res && res.success) {
                        btnDownload.textContent = "✓ Видео сохраняется (1080p)!";
                        setTimeout(() => window.close(), 1500);
                    } else {
                        alert(res?.error || "Ошибка связи с программой");
                        btnDownload.textContent = "📥 Скачать это видео";
                        btnDownload.disabled = false;
                    }
                });
            }
        });
    });

    // Передать cookies Instagram
    btnCookies.addEventListener("click", () => {
        btnCookies.textContent = "⏳ Чтение cookies...";
        btnCookies.disabled = true;

        chrome.runtime.sendMessage({ action: "export_instagram_cookies" }, (res) => {
            if (chrome.runtime.lastError) {
                alert("Ошибка связи с программой");
                btnCookies.textContent = "🔑 Передать вход Instagram";
                btnCookies.disabled = false;
                return;
            }

            if (res && res.success) {
                alert("✓ Вход Instagram успешно передан в программу на ПК!");
                btnCookies.textContent = "✓ Вход передан!";
            } else {
                alert(res?.error || "Не удалось передать вход");
                btnCookies.textContent = "🔑 Передать вход Instagram";
                btnCookies.disabled = false;
            }
        });
    });
});
