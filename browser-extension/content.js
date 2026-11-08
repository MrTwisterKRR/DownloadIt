// Внедрение кнопок «Скачать видео (1080p)» на сайты: YouTube, Instagram, VK, RuTube и Дзен
(() => {
    // Безопасная проверка активности расширения
    function isExtensionValid() {
        return typeof chrome !== "undefined" && chrome.runtime && !!chrome.runtime.id;
    }

    // ==========================================
    // 1. ПЛАВАЮЩАЯ ПАНЕЛЬ С МУЛЬТИ-ПРОГРЕССОМ СКАЧИВАНИЯ
    // ==========================================
    let pollingTimer = null;
    const trackedTasks = new Map(); // id -> { task, completedAt: timestamp_ms }

    function registerNewTask(taskId, title) {
        // Очищаем ранее завершенные задачи, чтобы они не маячили при новом скачивании!
        for (const [id, entry] of trackedTasks.entries()) {
            if (entry.completedAt) {
                trackedTasks.delete(id);
            }
        }

        trackedTasks.set(taskId, {
            task: {
                id: taskId,
                title: title || "Скачивание видео...",
                status: "downloading",
                progress: 6,
                speed: "Подключение...",
                message: "Поиск лучшего качества 1080p..."
            },
            completedAt: null
        });

        showFloatingPanel();
        renderTasks([]);
    }

    function getOrCreateFloatingPanel() {
        let panel = document.getElementById("download-it-floating-panel");
        if (panel) return panel;

        panel = document.createElement("div");
        panel.id = "download-it-floating-panel";
        panel.style.cssText = `
            position: fixed;
            bottom: 96px;
            right: 28px;
            width: 380px;
            max-width: calc(100vw - 48px);
            max-height: 440px;
            background: rgba(18, 22, 31, 0.96);
            backdrop-filter: blur(14px);
            border: 1px solid rgba(255, 255, 255, 0.16);
            border-radius: 14px;
            box-shadow: 0 12px 36px rgba(0, 0, 0, 0.55);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            z-index: 2147483647;
            overflow: hidden;
            display: flex;
            flex-direction: column;
            transition: opacity 0.25s ease, transform 0.25s ease;
            opacity: 0;
            transform: translateY(20px);
            pointer-events: auto;
        `;

        panel.innerHTML = `
            <div id="download-it-panel-header" style="
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 12px 16px;
                background: rgba(255, 255, 255, 0.05);
                border-bottom: 1px solid rgba(255, 255, 255, 0.1);
            ">
                <div style="display: flex; align-items: center; gap: 8px;">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0d6efd" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                        <polyline points="7 10 12 15 17 10"/>
                        <line x1="12" y1="15" x2="12" y2="3"/>
                    </svg>
                    <span style="font-size: 14px; font-weight: 700; color: #ffffff;">DownloadIt</span>
                    <span id="download-it-tasks-count" style="
                        background: #0d6efd;
                        color: #ffffff;
                        font-size: 11px;
                        font-weight: 700;
                        padding: 2px 7px;
                        border-radius: 10px;
                    ">0</span>
                </div>
                <button type="button" id="download-it-close-panel-btn" style="
                    background: transparent;
                    border: none;
                    color: rgba(255, 255, 255, 0.6);
                    font-size: 16px;
                    line-height: 1;
                    cursor: pointer;
                    padding: 4px;
                    border-radius: 6px;
                    transition: color 0.15s;
                " title="Скрыть панель">✕</button>
            </div>
            <div id="download-it-panel-body" style="
                padding: 12px 16px;
                display: flex;
                flex-direction: column;
                gap: 12px;
                overflow-y: auto;
                max-height: 360px;
            ">
                <div style="font-size: 13px; color: rgba(255, 255, 255, 0.7); text-align: center; padding: 10px;">
                    Подготовка к скачиванию...
                </div>
            </div>
        `;

        document.body.appendChild(panel);

        const closeBtn = panel.querySelector("#download-it-close-panel-btn");
        if (closeBtn) {
            closeBtn.onmouseover = () => closeBtn.style.color = "#ffffff";
            closeBtn.onmouseout = () => closeBtn.style.color = "rgba(255, 255, 255, 0.6)";
            closeBtn.onclick = () => hideFloatingPanel();
        }

        return panel;
    }

    function showFloatingPanel() {
        const panel = getOrCreateFloatingPanel();
        panel.style.opacity = "1";
        panel.style.transform = "translateY(0)";
        startPollingActiveTasks();
    }

    function hideFloatingPanel() {
        const panel = document.getElementById("download-it-floating-panel");
        if (panel) {
            panel.style.opacity = "0";
            panel.style.transform = "translateY(20px)";
        }
        if (pollingTimer) {
            clearInterval(pollingTimer);
            pollingTimer = null;
        }
        // Удаляем завершенные задачи из отслеживаемых
        for (const [id, entry] of trackedTasks.entries()) {
            if (entry.completedAt) {
                trackedTasks.delete(id);
            }
        }
    }

    function renderTasks(serverTasks) {
        const now = Date.now();

        // Синхронизируем состояние с сервером
        if (Array.isArray(serverTasks)) {
            serverTasks.forEach(t => {
                if (trackedTasks.has(t.id)) {
                    const entry = trackedTasks.get(t.id);
                    if (t.title && t.title !== "Скачивание видео..." && t.title !== "Определение видео...") {
                        entry.task.title = t.title;
                    }
                    entry.task.status = t.status;
                    entry.task.progress = t.progress;
                    entry.task.speed = t.speed;
                    entry.task.message = t.message;
                    entry.task.error = t.error;

                    if ((t.status === "completed" || t.status === "failed") && !entry.completedAt) {
                        entry.completedAt = now;
                    }
                } else {
                    // Добавляем ТОЛЬКО реально активные сейчас задачи
                    // Ранее завершенные задачи намеренно НЕ подтягиваем, чтобы не засорять окно!
                    if (t.status === "downloading" || t.status === "processing" || t.status === "pending") {
                        trackedTasks.set(t.id, {
                            task: t,
                            completedAt: null
                        });
                    }
                }
            });
        }

        // Удаляем задачи, которые завершились более 4.5 секунд назад
        for (const [id, entry] of trackedTasks.entries()) {
            if (entry.completedAt && (now - entry.completedAt > 4500)) {
                trackedTasks.delete(id);
            }
        }

        const panel = getOrCreateFloatingPanel();
        const body = panel.querySelector("#download-it-panel-body");
        const countBadge = panel.querySelector("#download-it-tasks-count");
        if (!body) return;

        const displayEntries = Array.from(trackedTasks.values());
        const activeEntries = displayEntries.filter(e => {
            const s = e.task.status;
            return s === "downloading" || s === "processing" || s === "pending";
        });

        // Если все задачи завершились и время показа прошло — автоматически закрываем панель
        if (displayEntries.length === 0) {
            hideFloatingPanel();
            return;
        }

        if (countBadge) {
            countBadge.textContent = activeEntries.length > 0 ? `${activeEntries.length} активных` : "✓ Готово";
            countBadge.style.background = activeEntries.length > 0 ? "#0d6efd" : "#198754";
        }

        let html = "";
        displayEntries.forEach((entry) => {
            const t = entry.task;
            let rawTitle = t.title || "Скачивание видео...";
            if (rawTitle === "Определение видео..." || rawTitle === "pending" || rawTitle.startsWith("http")) {
                rawTitle = "Скачивание видео...";
            }
            const shortTitle = rawTitle.length > 38 ? rawTitle.substring(0, 38) + "..." : rawTitle;

            let statusColor = "#0dcaf0";
            let percentDisplay = "0%";
            let subStatusText = t.message || "Скачивание видеопотока Full HD...";
            let speedInfo = t.speed || "";
            let barGradient = "linear-gradient(90deg, #0d6efd, #0dcaf0)";
            let glowColor = "rgba(13, 202, 240, 0.4)";
            let percent = Math.min(100, Math.max(0, Math.round(t.progress || 0)));

            if (t.status === "pending") {
                percentDisplay = "⏳ Подготовка";
                subStatusText = "Поиск лучшего качества 1080p...";
                statusColor = "#adb5bd";
                glowColor = "rgba(173, 181, 189, 0.3)";
                percent = 8;
            } else if (t.status === "downloading") {
                percentDisplay = `${percent}%`;
                statusColor = "#0dcaf0";
                glowColor = "rgba(13, 202, 240, 0.5)";
            } else if (t.status === "processing") {
                percentDisplay = "96%";
                subStatusText = "⚡ Склейка дорожек видео и аудио (NVENC)...";
                speedInfo = "Обработка...";
                statusColor = "#ffc107";
                barGradient = "linear-gradient(90deg, #fd7e14, #ffc107)";
                glowColor = "rgba(255, 193, 7, 0.5)";
                percent = 96;
            } else if (t.status === "completed") {
                percentDisplay = "100%";
                subStatusText = "✓ Сохранено в Загрузки";
                speedInfo = "Готово";
                statusColor = "#20c997";
                barGradient = "#198754";
                glowColor = "rgba(25, 135, 84, 0.6)";
                percent = 100;
            } else if (t.status === "failed") {
                percentDisplay = "Ошибка";
                subStatusText = `⚠️ ${t.error || "Не удалось скачать видео"}`;
                speedInfo = "";
                statusColor = "#dc3545";
                barGradient = "#dc3545";
                glowColor = "rgba(220, 53, 69, 0.5)";
                percent = 100;
            }

            html += `
                <div style="background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.09); border-radius: 10px; padding: 11px; display: flex; flex-direction: column; gap: 7px;">
                    <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 8px;">
                        <span style="font-size: 13px; font-weight: 700; color: #ffffff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${t.title || ''}">
                            ${shortTitle}
                        </span>
                        <span style="font-size: 12px; font-weight: 800; color: ${statusColor}; flex-shrink: 0;">
                            ${percentDisplay}
                        </span>
                    </div>

                    <div style="height: 7px; background: rgba(255, 255, 255, 0.12); border-radius: 4px; overflow: hidden; position: relative;">
                        <div style="
                            height: 100%;
                            width: ${percent}%;
                            background: ${barGradient};
                            border-radius: 4px;
                            transition: width 0.35s ease;
                            box-shadow: 0 0 8px ${glowColor};
                        "></div>
                    </div>

                    <div style="display: flex; justify-content: space-between; align-items: center; font-size: 11px;">
                        <span style="color: rgba(255, 255, 255, 0.85); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 65%;">
                            ${subStatusText}
                        </span>
                        <span style="color: ${statusColor}; font-size: 11px; font-weight: 600; flex-shrink: 0;">
                            ${speedInfo}
                        </span>
                    </div>
                </div>
            `;
        });

        body.innerHTML = html;
    }

    function startPollingActiveTasks() {
        if (pollingTimer) return;

        function poll() {
            if (!isExtensionValid()) {
                if (pollingTimer) clearInterval(pollingTimer);
                return;
            }
            try {
                chrome.runtime.sendMessage({ action: "get_active_tasks" }, (res) => {
                    if (chrome.runtime.lastError) return;
                    if (res && res.success && res.tasks) {
                        renderTasks(res.tasks);
                    }
                });
            } catch (_) {}
        }

        poll();
        pollingTimer = setInterval(poll, 400);
    }

    // ==========================================
    // 2. СОЗДАНИЕ ПОЛУПРОЗРАЧНОЙ КНОПКИ СВЕРХУ СЛЕВА ВИДЕО
    // ==========================================
    // Кнопка находится сверху слева, по умолчанию полупрозрачная (opacity 0.38), 
    // при наведении курсора становится яркой (opacity 1.0) и не закрывает видео!
    function createOverlayButton(text, onClick) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "download-it-overlay-btn";
        btn.innerHTML = `
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 5px;">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            <span>${text}</span>
        `;
        btn.style.cssText = `
            position: absolute;
            top: 14px;
            right: 14px;
            z-index: 2147483647;
            pointer-events: auto !important;
            background: rgba(13, 110, 253, 0.85);
            color: #ffffff;
            border: 1px solid rgba(255, 255, 255, 0.45);
            border-radius: 20px;
            padding: 6px 14px;
            font-size: 13px;
            font-weight: 700;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            opacity: 0.75;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);
            backdrop-filter: blur(6px);
            transition: opacity 0.2s ease, transform 0.2s ease, background-color 0.2s ease, box-shadow 0.2s ease;
        `;

        btn.onmouseover = () => {
            btn.style.opacity = "1.0";
            btn.style.backgroundColor = "#0b5ed7";
            btn.style.transform = "scale(1.04)";
            btn.style.boxShadow = "0 6px 18px rgba(0, 0, 0, 0.6)";
        };
        btn.onmouseout = () => {
            btn.style.opacity = "0.75";
            btn.style.backgroundColor = "rgba(13, 110, 253, 0.85)";
            btn.style.transform = "scale(1.0)";
            btn.style.boxShadow = "0 2px 10px rgba(0, 0, 0, 0.45)";
        };

        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            e.stopImmediatePropagation();
            if (onClick) onClick(e);
        }, true);
        btn.addEventListener("mousedown", (e) => {
            e.stopPropagation();
            e.stopImmediatePropagation();
        }, true);
        btn.addEventListener("pointerdown", (e) => {
            e.stopPropagation();
            e.stopImmediatePropagation();
        }, true);

        return btn;
    }

    function sendDownloadRequest(videoUrl, btn) {
        if (!isExtensionValid()) {
            alert("⚠️ Расширение было обновлено. Пожалуйста, обновите страницу браузера (F5).");
            return;
        }

        let videoTitle = "";
        try {
            videoTitle = document.title
                .replace(/\s*-\s*YouTube$/, "")
                .replace(/\s*-\s*VK$/, "")
                .replace(/\s*\|\s*Дзен$/, "")
                .replace(/\s*\|\s*ВКонтакте$/, "")
                .replace(/\s*—\s*RUTUBE$/, "")
                .replace(/\s*\|\s*TikTok$/, "")
                .trim();
        } catch (_) {}

        const span = btn.querySelector("span") || btn;
        const originalText = span.textContent;
        span.textContent = "⏳ Отправка...";
        btn.style.opacity = "1.0";
        btn.disabled = true;

        // Мгновенно регистрируем задачу, чтобы анимация запустилась в ту же миллисекунду!
        const tempId = "task-" + Date.now();
        registerNewTask(tempId, videoTitle);

        try {
            chrome.runtime.sendMessage({ 
                action: "download_video", 
                url: videoUrl, 
                quality: "1080",
                title: videoTitle 
            }, (res) => {
                btn.disabled = false;
                if (chrome.runtime.lastError) {
                    console.debug("DownloadIt:", chrome.runtime.lastError.message);
                    span.textContent = "⚠️ Ошибка связи";
                    btn.style.backgroundColor = "#dc3545";
                    if (trackedTasks.has(tempId)) {
                        const entry = trackedTasks.get(tempId);
                        entry.task.status = "failed";
                        entry.task.error = "Нет связи с программой DownloadIt";
                        entry.completedAt = Date.now();
                        renderTasks([]);
                    }
                    setTimeout(() => {
                        span.textContent = originalText;
                        btn.style.backgroundColor = "rgba(13, 110, 253, 0.7)";
                        btn.style.opacity = "0.38";
                    }, 4000);
                    return;
                }

                if (res && res.success) {
                    span.textContent = "✓ Скачивается (1080p)!";
                    btn.style.backgroundColor = "#198754";
                    if (res.task_id) {
                        if (trackedTasks.has(tempId)) {
                            const entry = trackedTasks.get(tempId);
                            trackedTasks.delete(tempId);
                            entry.task.id = res.task_id;
                            trackedTasks.set(res.task_id, entry);
                        } else {
                            registerNewTask(res.task_id, videoTitle);
                        }
                    }
                    startPollingActiveTasks();
                    setTimeout(() => {
                        span.textContent = originalText;
                        btn.style.backgroundColor = "rgba(13, 110, 253, 0.7)";
                        btn.style.opacity = "0.38";
                    }, 4000);
                } else {
                    span.textContent = "⚠️ Ошибка";
                    btn.style.backgroundColor = "#dc3545";
                    if (trackedTasks.has(tempId)) {
                        const entry = trackedTasks.get(tempId);
                        entry.task.status = "failed";
                        entry.task.error = res.error || "Ошибка запуска скачивания";
                        entry.completedAt = Date.now();
                        renderTasks([]);
                    }
                    setTimeout(() => {
                        span.textContent = originalText;
                        btn.style.backgroundColor = "rgba(13, 110, 253, 0.7)";
                        btn.style.opacity = "0.38";
                    }, 4000);
                }
            });
        } catch (err) {
            btn.disabled = false;
            span.textContent = originalText;
            btn.style.opacity = "0.38";
            if (trackedTasks.has(tempId)) {
                trackedTasks.delete(tempId);
                renderTasks([]);
            }
        }
    }

    // ==========================================
    // 3. ПРОВЕРКИ И ВНЕДРЕНИЕ КНОПКИ НА САЙТАХ
    // ==========================================

    // 1. YouTube
    function checkYouTube() {
        try {
            const url = window.location.href;
            if (!url.includes("youtube.com")) return;

            // Обычные видео (/watch)
            if (url.includes("/watch")) {
                const player = document.getElementById("movie_player") ||
                               document.querySelector(".html5-video-player") ||
                               document.querySelector("ytd-player #container");
                
                if (player && !player.querySelector("#download-it-yt-overlay-btn")) {
                    const btn = createOverlayButton("Скачать (1080p)", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        sendDownloadRequest(window.location.href, btn);
                    });
                    btn.id = "download-it-yt-overlay-btn";
                    const comp = window.getComputedStyle(player).position;
                    if (comp === "static") player.style.position = "relative";
                    player.appendChild(btn);
                }
            }

            // YouTube Shorts
            if (url.includes("/shorts/")) {
                const activeShort = document.querySelector("ytd-reel-video-renderer[is-active]") ||
                                    document.querySelector("ytd-reel-video-renderer");
                if (activeShort) {
                    // Удаляем кнопки с неактивных шортсов при листании
                    document.querySelectorAll("ytd-reel-video-renderer:not([is-active]) .download-it-shorts-overlay-btn").forEach(el => el.remove());

                    const video = activeShort.querySelector("video");
                    const playerContainer = activeShort.querySelector("#player-container") ||
                                          activeShort.querySelector("#shorts-player") ||
                                          activeShort.querySelector(".html5-video-container") ||
                                          activeShort.querySelector(".video-container");

                    // Если найден точный бокс плеера (ширина < 650px), крепим строго внутрь него
                    if (playerContainer && playerContainer.getBoundingClientRect().width > 100 && playerContainer.getBoundingClientRect().width < 650) {
                        if (!playerContainer.querySelector(".download-it-shorts-overlay-btn")) {
                            const btn = createOverlayButton("Скачать (1080p)", (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                sendDownloadRequest(window.location.href, btn);
                            });
                            btn.className = "download-it-shorts-overlay-btn";
                            const comp = window.getComputedStyle(playerContainer).position;
                            if (comp === "static") playerContainer.style.position = "relative";
                            playerContainer.appendChild(btn);
                        }
                    } else if (video) {
                        // Если контейнер на весь экран, динамически позиционируем ровно в правый верхний угол видео
                        let btn = activeShort.querySelector(".download-it-shorts-overlay-btn");
                        if (!btn) {
                            btn = createOverlayButton("Скачать (1080p)", (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                sendDownloadRequest(window.location.href, btn);
                            });
                            btn.className = "download-it-shorts-overlay-btn";
                            const comp = window.getComputedStyle(activeShort).position;
                            if (comp === "static") activeShort.style.position = "relative";
                            activeShort.appendChild(btn);
                        }

                        const vRect = video.getBoundingClientRect();
                        const cRect = activeShort.getBoundingClientRect();
                        if (vRect.width > 50) {
                            const offsetRight = Math.max(14, (cRect.right - vRect.right) + 14);
                            const offsetTop = Math.max(14, (vRect.top - cRect.top) + 14);
                            btn.style.right = `${offsetRight}px`;
                            btn.style.top = `${offsetTop}px`;
                        }
                    }
                }
            }
        } catch (_) {}
    }

    // 2. Instagram
    function checkInstagram() {
        try {
            const url = window.location.href;
            if (!url.includes("instagram.com")) return;

            const videos = document.querySelectorAll("video");
            videos.forEach((video) => {
                const rect = video.getBoundingClientRect();
                if (rect.width < 120 || rect.height < 120) return;

                // Находим общий контейнер поста/ролика
                const postContainer = video.closest("article") ||
                                      video.closest("div[role='dialog']") ||
                                      video.closest("main") ||
                                      video.parentElement?.parentElement?.parentElement ||
                                      video.parentElement;
                if (!postContainer) return;

                // Находим медиа-бокс видео (не включающий колонку комментариев)
                let mediaBox = video.parentElement;
                while (mediaBox && mediaBox !== postContainer) {
                    const p = mediaBox.parentElement;
                    if (!p) break;
                    const pRect = p.getBoundingClientRect();
                    // Если родитель шире видео более чем на 40px (значит родитель уже включает колонку комментариев или страницу)
                    if (pRect.width > rect.width + 40) {
                        break;
                    }
                    mediaBox = p;
                }
                if (!mediaBox) mediaBox = video.parentElement || postContainer;

                // Проверяем, привязана ли уже кнопка именно к этому медиа-боксу
                let existingBtn = mediaBox.querySelector(":scope > .download-it-insta-overlay-btn") ||
                                  mediaBox.querySelector(".download-it-insta-overlay-btn");

                if (existingBtn) {
                    // Обновляем позицию, если размеры изменились
                    const vRect = video.getBoundingClientRect();
                    const mRect = mediaBox.getBoundingClientRect();
                    if (vRect.width > 50 && mRect.width > 50) {
                        const offsetRight = Math.max(14, Math.round((mRect.right - vRect.right) + 14));
                        const offsetTop = Math.max(14, Math.round((vRect.top - mRect.top) + 14));
                        existingBtn.style.right = `${offsetRight}px`;
                        existingBtn.style.top = `${offsetTop}px`;
                    }
                    return;
                }

                function getInstagramVideoUrl() {
                    // Если мы на прямой странице рилса или поста
                    if (window.location.pathname.startsWith("/reel/") ||
                        window.location.pathname.startsWith("/reels/") ||
                        window.location.pathname.startsWith("/p/")) {
                        return window.location.href;
                    }
                    // Ищем ссылку на пост внутри контейнера публикации
                    const links = postContainer.querySelectorAll('a[href*="/reel/"], a[href*="/p/"]');
                    for (const link of links) {
                        const href = link.getAttribute("href") || "";
                        if (/\/p\/[A-Za-z0-9_-]+/.test(href) || /\/reel\/[A-Za-z0-9_-]+/.test(href)) {
                            return link.href;
                        }
                    }
                    if (links.length > 0 && links[0].href) {
                        return links[0].href;
                    }
                    // Если ссылка не найдена, пробуем прямой src видео (yt-dlp умеет качать напрямую)
                    if (video.currentSrc && video.currentSrc.startsWith("http")) {
                        return video.currentSrc;
                    }
                    if (video.src && video.src.startsWith("http")) {
                        return video.src;
                    }
                    return window.location.href;
                }

                const btn = createOverlayButton("Скачать (1080p)", (e) => {
                    const videoUrl = getInstagramVideoUrl();
                    sendDownloadRequest(videoUrl, btn);
                });
                btn.className = "download-it-overlay-btn download-it-insta-overlay-btn";
                btn.style.zIndex = "2147483647";
                btn.style.pointerEvents = "auto";

                const comp = window.getComputedStyle(mediaBox).position;
                if (comp === "static") mediaBox.style.position = "relative";

                // Рассчитываем точное смещение, чтобы кнопка стояла строго внутри правого верхнего угла видео
                const vRect = video.getBoundingClientRect();
                const mRect = mediaBox.getBoundingClientRect();
                const offsetRight = Math.max(14, Math.round((mRect.right - vRect.right) + 14));
                const offsetTop = Math.max(14, Math.round((vRect.top - mRect.top) + 14));
                btn.style.right = `${offsetRight}px`;
                btn.style.top = `${offsetTop}px`;

                // Добавляем в конец mediaBox, чтобы кнопка была поверх всех оверлеев
                mediaBox.appendChild(btn);
            });
        } catch (_) {}
    }

    // 3. VK Видео
    function checkVK() {
        try {
            const url = window.location.href;
            if (!url.includes("vk.com") && !url.includes("vkvideo.ru")) return;

            const player = document.querySelector(".videoplayer") ||
                           document.querySelector(".video_box_wrap") ||
                           document.querySelector("[class*='VideoPlayer']");
            if (player && !player.querySelector("#download-it-vk-overlay-btn")) {
                const btn = createOverlayButton("Скачать (1080p)", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    sendDownloadRequest(window.location.href, btn);
                });
                btn.id = "download-it-vk-overlay-btn";
                const comp = window.getComputedStyle(player).position;
                if (comp === "static") player.style.position = "relative";
                player.appendChild(btn);
            }
        } catch (_) {}
    }

    // 4. RuTube
    function checkRuTube() {
        try {
            const url = window.location.href;
            if (!url.includes("rutube.ru")) return;

            const player = document.querySelector(".rutube-player") ||
                           document.querySelector("[class*='video-player']");
            if (player && !player.querySelector("#download-it-rutube-overlay-btn")) {
                const btn = createOverlayButton("Скачать (1080p)", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    sendDownloadRequest(window.location.href, btn);
                });
                btn.id = "download-it-rutube-overlay-btn";
                const comp = window.getComputedStyle(player).position;
                if (comp === "static") player.style.position = "relative";
                player.appendChild(btn);
            }
        } catch (_) {}
    }

    // 5. Дзен
    function checkDzen() {
        try {
            const url = window.location.href;
            if (!url.includes("dzen.ru")) return;

            const player = document.querySelector("[class*='video-viewer-player']") ||
                           document.querySelector("[class*='zen-video-player']");
            if (player && !player.querySelector("#download-it-dzen-overlay-btn")) {
                const btn = createOverlayButton("Скачать (1080p)", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    sendDownloadRequest(window.location.href, btn);
                });
                btn.id = "download-it-dzen-overlay-btn";
                const comp = window.getComputedStyle(player).position;
                if (comp === "static") player.style.position = "relative";
                player.appendChild(btn);
            }
        } catch (_) {}
    }

    // 6. TikTok
    function checkTikTok() {
        try {
            const url = window.location.href;
            if (!url.includes("tiktok.com")) return;

            const videos = document.querySelectorAll("video");
            videos.forEach((video) => {
                const rect = video.getBoundingClientRect();
                // Игнорируем превью/аватарки
                if (rect.width < 120 || rect.height < 120) return;

                // Находим подходящий контейнер плеера
                const container = video.closest('[data-e2e="browse-video"]') ||
                                  video.closest('.tiktok-web-player') ||
                                  video.closest('[class*="DivVideoPlayerContainer"]') ||
                                  video.closest('[class*="DivBasicPlayerWrapper"]') ||
                                  video.parentElement?.parentElement ||
                                  video.parentElement;

                if (!container) return;
                if (container.querySelector(".download-it-tiktok-overlay-btn")) return;

                function getTikTokUrl() {
                    if (window.location.pathname.includes("/video/")) {
                        return window.location.href;
                    }
                    const feedItem = container.closest('[data-e2e="recommend-item-container"]') ||
                                     container.closest('[data-e2e="feed-item"]') ||
                                     container.closest('[class*="DivItemContainer"]') ||
                                     container.closest('article') ||
                                     container;
                    const link = feedItem.querySelector('a[href*="/video/"]');
                    if (link && link.href) {
                        return link.href;
                    }
                    return window.location.href;
                }

                const btn = createOverlayButton("Скачать (1080p)", (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const videoUrl = getTikTokUrl();
                    sendDownloadRequest(videoUrl, btn);
                });
                btn.className = "download-it-tiktok-overlay-btn";

                const comp = window.getComputedStyle(container).position;
                if (comp === "static") container.style.position = "relative";
                container.appendChild(btn);
            });
        } catch (_) {}
    }

    function runAllChecks() {
        if (!isExtensionValid()) return;
        checkYouTube();
        checkInstagram();
        checkVK();
        checkRuTube();
        checkDzen();
        checkTikTok();
    }

    setInterval(runAllChecks, 1200);
    runAllChecks();
})();
