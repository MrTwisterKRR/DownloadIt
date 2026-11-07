const SERVER_URLS = [
    "http://127.0.0.1:18981/api/v1",
    "http://localhost:18981/api/v1"
];

let activeServerUrl = SERVER_URLS[0];

// Обработка сообщений от content.js и popup.js
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "download_video") {
        downloadVideo(request.url, request.quality || "1080", request.title || "")
            .then(res => sendResponse(res))
            .catch(err => sendResponse({ success: false, error: err.message }));
        return true; // Асинхронный ответ
    }

    if (request.action === "export_instagram_cookies") {
        exportInstagramCookies()
            .then(res => sendResponse(res))
            .catch(err => sendResponse({ success: false, error: err.message }));
        return true;
    }

    if (request.action === "check_server_status") {
        checkServer()
            .then(res => sendResponse(res))
            .catch(() => sendResponse({ online: false }));
        return true;
    }

    if (request.action === "get_active_tasks") {
        getActiveTasks()
            .then(res => sendResponse(res))
            .catch(err => sendResponse({ success: false, error: err.message, tasks: [] }));
        return true;
    }
});

async function getWorkingServerUrl() {
    for (const url of SERVER_URLS) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 1200);
            const resp = await fetch(`${url}/health`, { method: "GET", signal: controller.signal });
            clearTimeout(timer);
            if (resp.ok) {
                activeServerUrl = url;
                return url;
            }
        } catch (_) {}
    }
    return activeServerUrl;
}

async function checkServer() {
    try {
        const sUrl = await getWorkingServerUrl();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        const resp = await fetch(`${sUrl}/health`, { signal: controller.signal });
        clearTimeout(timer);
        const data = await resp.json();
        return { online: data.status === "ok" };
    } catch (_) {
        return { online: false };
    }
}

async function getActiveTasks() {
    try {
        const sUrl = await getWorkingServerUrl();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2000);
        const resp = await fetch(`${sUrl}/tasks/queue`, { signal: controller.signal });
        clearTimeout(timer);
        if (!resp.ok) return { success: false, tasks: [] };
        const data = await resp.json();
        return { success: true, tasks: data.tasks || [] };
    } catch (err) {
        return { success: false, error: err.message, tasks: [] };
    }
}

async function downloadVideo(url, quality, title = "") {
    try {
        // Если ссылка из Instagram — синхронизируем cookies автоматически
        if (url.includes("instagram.com")) {
            try {
                await exportInstagramCookies();
            } catch (_) {}
        }

        const sUrl = await getWorkingServerUrl();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);

        const resp = await fetch(`${sUrl}/download`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url, quality, title, gpu: true }),
            signal: controller.signal
        });
        clearTimeout(timer);

        const data = await resp.json();

        if (data.success) {
            chrome.notifications.create({
                type: "basic",
                iconUrl: "icons/icon128.png",
                title: "DownloadIt",
                message: "Видео добавлено в загрузку (1080p) и сохраняется на ваш компьютер!"
            });

            // Наблюдаем за завершением задачи
            if (data.task_id) {
                pollTaskStatus(sUrl, data.task_id);
            }

            return { success: true, task_id: data.task_id };
        } else {
            return { success: false, error: data.message || "Ошибка сервера" };
        }
    } catch (err) {
        return {
            success: false,
            error: "Программа «DownloadIt» не запущена на вашем компьютере. Пожалуйста, запустите её."
        };
    }
}

function pollTaskStatus(sUrl, taskId) {
    let attempts = 0;
    const interval = setInterval(async () => {
        attempts++;
        if (attempts > 300) { // 10 минут максимум
            clearInterval(interval);
            return;
        }

        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 2000);
            const resp = await fetch(`${sUrl}/status/${taskId}`, { signal: controller.signal });
            clearTimeout(timer);

            if (!resp.ok) return;
            const data = await resp.json();
            if (data.success && data.data) {
                const task = data.data;
                if (task.status === "completed") {
                    clearInterval(interval);
                    chrome.notifications.create({
                        type: "basic",
                        iconUrl: "icons/icon128.png",
                        title: "DownloadIt",
                        message: `✓ «${task.title || task.filename || "Видео"}» успешно сохранено в Загрузки!`
                    });
                } else if (task.status === "failed") {
                    clearInterval(interval);
                    chrome.notifications.create({
                        type: "basic",
                        iconUrl: "icons/icon128.png",
                        title: "DownloadIt — Ошибка",
                        message: `Не удалось скачать видео: ${task.error || "ошибка"}`
                    });
                }
            }
        } catch (_) {}
    }, 2000);
}

async function exportInstagramCookies() {
    return new Promise((resolve) => {
        chrome.cookies.getAll({ domain: "instagram.com" }, async (cookies) => {
            if (!cookies || cookies.length === 0) {
                resolve({ success: false, error: "Вы не авторизованы в Instagram в этом браузере" });
                return;
            }

            try {
                const sUrl = await getWorkingServerUrl();
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 2500);
                const resp = await fetch(`${sUrl}/cookies/import`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ cookies }),
                    signal: controller.signal
                });
                clearTimeout(timer);
                const data = await resp.json();
                resolve(data);
            } catch (err) {
                resolve({ success: false, error: "Не удалось связаться с программой «DownloadIt»" });
            }
        });
    });
}
