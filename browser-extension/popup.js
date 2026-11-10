document.addEventListener("DOMContentLoaded", () => {
    const statusBox = document.getElementById("serverStatusBox");
    const statusText = document.getElementById("statusText");
    const btnDownload = document.getElementById("btnDownloadCurrent");
    const btnCookies = document.getElementById("btnPassInstagramCookies");
    const queueSection = document.getElementById("queueSection");
    const queueCountBadge = document.getElementById("queueCountBadge");
    const queueListContainer = document.getElementById("queueListContainer");

    let isServerOnline = false;

    // Проверяем связь с локальным сервером
    function checkStatus() {
        chrome.runtime.sendMessage({ action: "check_server_status" }, (res) => {
            if (chrome.runtime.lastError || !res || !res.online) {
                isServerOnline = false;
                statusBox.className = "status-box status-offline";
                statusText.textContent = "Не запущена на ПК";
                btnDownload.disabled = true;
                return;
            }

            isServerOnline = true;
            statusBox.className = "status-box status-online";
            statusText.textContent = "Подключена";
            btnDownload.disabled = false;
        });
    }

    checkStatus();

    // Скачать видео с текущей вкладки
    btnDownload.addEventListener("click", () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0] && tabs[0].url) {
                const videoUrl = tabs[0].url;
                let videoTitle = (tabs[0].title || "")
                    .replace(/\s*-\s*YouTube$/, "")
                    .replace(/\s*-\s*VK$/, "")
                    .replace(/\s*\|\s*Дзен$/, "")
                    .replace(/\s*—\s*RUTUBE$/, "")
                    .trim();

                btnDownload.textContent = "⏳ Отправка в очередь...";
                btnDownload.disabled = true;

                chrome.runtime.sendMessage({ 
                    action: "download_video", 
                    url: videoUrl, 
                    quality: "1080",
                    title: videoTitle 
                }, (res) => {
                    if (chrome.runtime.lastError) {
                        alert("Ошибка связи: программа «DownloadIt» не запущена.");
                        btnDownload.textContent = "📥 Скачать это видео (1080p)";
                        btnDownload.disabled = false;
                        return;
                    }

                    if (res && res.success) {
                        btnDownload.textContent = "✓ Добавлено в очередь!";
                        pollQueue();
                        setTimeout(() => {
                            btnDownload.textContent = "📥 Скачать это видео (1080p)";
                            btnDownload.disabled = false;
                        }, 2500);
                    } else {
                        alert(res?.error || "Ошибка связи с программой");
                        btnDownload.textContent = "📥 Скачать это видео (1080p)";
                        btnDownload.disabled = false;
                    }
                });
            }
        });
    });

    // Опрос и отрисовка очереди скачивания
    function renderQueue(tasks) {
        if (!Array.isArray(tasks) || tasks.length === 0) {
            queueSection.style.display = "none";
            return;
        }

        queueSection.style.display = "block";

        const activeCount = tasks.filter(t => t.status === "downloading" || t.status === "processing").length;
        const pendingCount = tasks.filter(t => t.status === "pending").length;

        if (activeCount > 0 && pendingCount > 0) {
            queueCountBadge.textContent = `${activeCount} скач. • ${pendingCount} в очереди`;
        } else if (activeCount > 0) {
            queueCountBadge.textContent = `${activeCount} скачивается`;
        } else if (pendingCount > 0) {
            queueCountBadge.textContent = `${pendingCount} в очереди`;
        } else {
            queueCountBadge.textContent = "✓ Завершено";
        }

        queueListContainer.innerHTML = tasks.map((t, idx) => {
            const rawTitle = t.title || "Скачивание видео...";
            const shortTitle = rawTitle.length > 28 ? rawTitle.substring(0, 28) + "..." : rawTitle;
            const percent = Math.min(100, Math.max(0, Math.round(t.progress || 0)));

            let orderBadge = "";
            let stageBadge = "";
            let barGradient = "linear-gradient(90deg, #0284c7, #38bdf8)";
            let barWidth = `${percent}%`;
            let subText = t.message || "Скачивание видеопотока 1080p...";
            let speedText = t.speed || "";

            if (t.status === "pending") {
                const qPos = t.queue_position || (idx + 1);
                orderBadge = `<span style="background: rgba(255, 255, 255, 0.05); color: #94a3b8; border: 1px solid rgba(255, 255, 255, 0.1); font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, monospace;">#${qPos}</span>`;
                stageBadge = `<span style="background: rgba(255, 255, 255, 0.05); color: #94a3b8; border: 1px solid rgba(255, 255, 255, 0.1); font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 4px;">В очереди</span>`;
                barGradient = "rgba(255, 255, 255, 0.08)";
                barWidth = "0%";
                speedText = "Ожидание";
            } else if (t.status === "downloading") {
                orderBadge = `<span style="background: rgba(14, 165, 233, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.25); font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, monospace;">АКТИВ</span>`;
                const stageName = t.stage_text || (t.stage === "audio" ? "2/3 Звук" : "1/3 Видео");
                if (t.stage === "audio") {
                    barGradient = "linear-gradient(90deg, #6366f1, #a855f7)";
                    stageBadge = `<span style="background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(192, 132, 252, 0.25); font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 4px; font-family: ui-monospace, monospace; font-variant-numeric: tabular-nums;">${stageName} • ${percent}%</span>`;
                } else {
                    barGradient = "linear-gradient(90deg, #0284c7, #38bdf8)";
                    stageBadge = `<span style="background: rgba(14, 165, 233, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.25); font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 4px; font-family: ui-monospace, monospace; font-variant-numeric: tabular-nums;">${stageName} • ${percent}%</span>`;
                }
            } else if (t.status === "processing") {
                orderBadge = `<span style="background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(251, 191, 36, 0.25); font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px;">NVENC</span>`;
                stageBadge = `<span style="background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(251, 191, 36, 0.25); font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 4px;">Склейка</span>`;
                barGradient = "linear-gradient(90deg, #d97706, #fbbf24)";
                barWidth = "96%";
                speedText = "Обработка...";
            } else if (t.status === "completed") {
                orderBadge = `<span style="background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(52, 211, 153, 0.25); font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px;">✓</span>`;
                stageBadge = `<span style="background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(52, 211, 153, 0.25); font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 4px;">Готово</span>`;
                barGradient = "linear-gradient(90deg, #059669, #10b981)";
                barWidth = "100%";
                speedText = "Сохранено";
            } else if (t.status === "failed") {
                orderBadge = `<span style="background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(248, 113, 113, 0.25); font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px;">✕</span>`;
                stageBadge = `<span style="background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(248, 113, 113, 0.25); font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 4px;">Ошибка</span>`;
                barGradient = "#ef4444";
                barWidth = "100%";
            }

            return `
                <div class="queue-item">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px;">
                        <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1;">
                            ${orderBadge}
                            <span style="font-size: 12px; font-weight: 600; color: #f1f5f9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${rawTitle}">
                                ${shortTitle}
                            </span>
                        </div>
                        <div style="flex-shrink: 0;">
                            ${stageBadge}
                        </div>
                    </div>
                    <div style="height: 4px; background: rgba(255, 255, 255, 0.08); border-radius: 2px; overflow: hidden;">
                        <div style="height: 100%; width: ${barWidth}; background: ${barGradient}; border-radius: 2px; transition: width 0.25s ease;"></div>
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center; font-size: 10.5px;">
                        <span style="color: rgba(255, 255, 255, 0.65); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 65%;" title="${subText}">
                            ${subText}
                        </span>
                        <span style="color: #94a3b8; font-family: ui-monospace, monospace; font-variant-numeric: tabular-nums;">
                            ${speedText}
                        </span>
                    </div>
                </div>
            `;
        }).join("");
    }

    function pollQueue() {
        chrome.runtime.sendMessage({ action: "get_active_tasks" }, (res) => {
            if (chrome.runtime.lastError || !res || !res.success) return;
            renderQueue(res.tasks || []);
        });
    }

    pollQueue();
    setInterval(pollQueue, 450);

    // Передать cookies Instagram
    btnCookies.addEventListener("click", () => {
        btnCookies.textContent = "⏳ Чтение cookies...";
        btnCookies.disabled = true;

        chrome.runtime.sendMessage({ action: "export_instagram_cookies" }, (res) => {
            if (chrome.runtime.lastError) {
                alert("Ошибка связи с программой");
                btnCookies.textContent = "🔑 Синхронизировать вход Instagram";
                btnCookies.disabled = false;
                return;
            }

            if (res && res.success) {
                alert("✓ Вход Instagram успешно передан в программу на ПК!");
                btnCookies.textContent = "✓ Вход синхронизирован!";
                setTimeout(() => {
                    btnCookies.textContent = "🔑 Синхронизировать вход Instagram";
                    btnCookies.disabled = false;
                }, 3000);
            } else {
                alert(res?.error || "Не удалось передать вход");
                btnCookies.textContent = "🔑 Синхронизировать вход Instagram";
                btnCookies.disabled = false;
            }
        });
    });
});
