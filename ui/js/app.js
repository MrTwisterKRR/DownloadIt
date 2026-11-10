// Главный клиентский скрипт интерфейса «DownloadIt»
const API_BASE = 'http://127.0.0.1:18981/api/v1';

class DownloadItApp {
    constructor() {
        this.currentVideoInfo = null;
        this.activeTaskId = null;
        this.statusCheckInterval = null;
        this.lastCompletedFilePath = null;
        this.settings = {
            downloadFolder: '',
            gpuEnabled: true,
            gpuName: ''
        };

        this.init();
    }

    async init() {
        this.setupEventListeners();
        await this.checkGpuStatus();
        await this.checkEngineStatus();
        await this.checkServiceStatus();
        await this.loadSettings();
        await this.loadHistory();
        this.startQueuePolling();
    }

    setupEventListeners() {
        // Навигация по вкладкам режимов
        document.getElementById('tabSingleMode')?.addEventListener('click', () => this.switchMode('single'));
        document.getElementById('tabBatchMode')?.addEventListener('click', () => this.switchMode('batch'));
        document.getElementById('tabHistoryMode')?.addEventListener('click', () => this.switchMode('history'));

        // Вставка ссылки
        document.getElementById('btnPasteUrl')?.addEventListener('click', async () => {
            try {
                const text = await navigator.clipboard.readText();
                if (text && text.trim().startsWith('http')) {
                    document.getElementById('inputVideoUrl').value = text.trim();
                    this.handleGetInfo();
                } else if (text) {
                    document.getElementById('inputVideoUrl').value = text.trim();
                }
            } catch (err) {
                console.warn('Clipboard read failed:', err);
                document.getElementById('inputVideoUrl').focus();
            }
        });

        // Нажатие Enter в поле ссылки
        document.getElementById('inputVideoUrl')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                this.handleGetInfo();
            }
        });

        // Кнопка «Найти видео»
        document.getElementById('btnGetInfo')?.addEventListener('click', () => this.handleGetInfo());

        // Кнопка «Скачать сразу (1080p)»
        document.getElementById('btnQuickDownload')?.addEventListener('click', () => {
            const input = document.getElementById('inputVideoUrl');
            const url = input?.value?.trim();
            if (!url) {
                input?.focus();
                return;
            }
            this.handleDirectDownload(url, '1080');
        });

        // Выбор качества в радио-кнопках
        document.querySelectorAll('.quality-option').forEach(el => {
            el.addEventListener('click', () => {
                document.querySelectorAll('.quality-option').forEach(opt => opt.classList.remove('active'));
                el.classList.add('active');
                const radio = el.querySelector('input[type="radio"]');
                if (radio) radio.checked = true;
            });
        });

        // Кнопка «Скачать на компьютер»
        document.getElementById('btnStartDownload')?.addEventListener('click', () => this.handleStartDownload());

        // Кнопка «Отмена превью»
        document.getElementById('btnCancelPreview')?.addEventListener('click', () => {
            document.getElementById('videoPreviewCard').classList.add('d-none');
            this.currentVideoInfo = null;
        });

        // Кнопка «Показать в папке»
        document.getElementById('btnOpenDownloadedFolder')?.addEventListener('click', () => {
            if (this.lastCompletedFilePath) {
                this.openFolder(this.lastCompletedFilePath);
            } else {
                this.openFolder(this.settings.downloadFolder);
            }
        });

        // Кнопка «Воспроизвести»
        document.getElementById('btnPlayDownloadedFile')?.addEventListener('click', () => {
            if (this.lastCompletedFilePath) {
                this.playFile(this.lastCompletedFilePath);
            }
        });

        // Кнопка «Скачать ещё одно видео»
        document.getElementById('btnNewDownload')?.addEventListener('click', () => {
            document.getElementById('progressCard').classList.add('d-none');
            document.getElementById('inputVideoUrl').value = '';
            document.getElementById('inputVideoUrl').focus();
            this.activeTaskId = null;
        });

        // Баннер GPU
        document.getElementById('btnAcceptGpu')?.addEventListener('click', () => {
            this.setGpuEnabled(true);
            document.getElementById('gpuAlertBanner').classList.add('d-none');
            localStorage.setItem('gpu_banner_dismissed', 'true');
        });
        document.getElementById('btnDismissGpu')?.addEventListener('click', () => {
            document.getElementById('gpuAlertBanner').classList.add('d-none');
            localStorage.setItem('gpu_banner_dismissed', 'true');
        });

        // Баннер Браузера
        document.getElementById('btnOpenExtensionGuide')?.addEventListener('click', () => {
            const modal = new bootstrap.Modal(document.getElementById('extensionModal'));
            modal.show();
        });
        document.getElementById('btnDismissBrowserAlert')?.addEventListener('click', () => {
            document.getElementById('browserAlertBanner').classList.add('d-none');
            localStorage.setItem('browser_banner_dismissed', 'true');
        });

        // Служба и автозапуск в трее
        document.getElementById('btnBannerEnableService')?.addEventListener('click', () => this.toggleServiceAutostart());
        document.getElementById('btnDismissServiceBanner')?.addEventListener('click', () => {
            document.getElementById('serviceAlertBanner')?.classList.add('d-none');
            localStorage.setItem('service_banner_dismissed', 'true');
        });
        document.getElementById('btnToggleServiceAutostart')?.addEventListener('click', () => this.toggleServiceAutostart());

        // Модальное окно «Инструкция»
        document.getElementById('btnOpenHelp')?.addEventListener('click', () => {
            const modal = new bootstrap.Modal(document.getElementById('helpModal'));
            modal.show();
        });

        document.getElementById('btnHelpOpenFolder')?.addEventListener('click', () => {
            this.openFolder(this.settings.downloadFolder);
        });

        document.getElementById('btnHelpOpenExtGuide')?.addEventListener('click', () => {
            bootstrap.Modal.getInstance(document.getElementById('helpModal'))?.hide();
            const modal = new bootstrap.Modal(document.getElementById('extensionModal'));
            modal.show();
        });

        // Модальное окно настроек
        document.getElementById('btnOpenSettings')?.addEventListener('click', () => {
            const modal = new bootstrap.Modal(document.getElementById('settingsModal'));
            modal.show();
        });

        document.getElementById('btnSettingsOpenExtGuide')?.addEventListener('click', () => {
            bootstrap.Modal.getInstance(document.getElementById('settingsModal'))?.hide();
            const modal = new bootstrap.Modal(document.getElementById('extensionModal'));
            modal.show();
        });

        document.getElementById('btnOpenExtFolder')?.addEventListener('click', () => {
            this.openFolder('extension');
        });

        // Копирование адреса расширений по клику (для Яндекс, Chrome, Edge)
        document.querySelectorAll('.copy-browser-badge').forEach(badge => {
            badge.addEventListener('click', async () => {
                const url = badge.getAttribute('data-copy-url');
                if (url) {
                    try {
                        await navigator.clipboard.writeText(url);
                        const originalHtml = badge.innerHTML;
                        badge.classList.add('copied');
                        badge.innerHTML = `<i class="bi bi-check2"></i> Скопировано!`;
                        this.showToast(`✓ Скопировано: ${url}. Вставьте в адресную строку браузера!`);

                        setTimeout(() => {
                            badge.classList.remove('copied');
                            badge.innerHTML = originalHtml;
                        }, 2000);
                    } catch (err) {
                        console.warn('Clipboard write error:', err);
                    }
                }
            });
        });

        document.getElementById('btnOpenCurrentFolder')?.addEventListener('click', () => {
            this.openFolder(this.settings.downloadFolder);
        });

        document.getElementById('btnChangeDownloadFolder')?.addEventListener('click', () => this.handleChangeDownloadFolder());

        document.getElementById('settingsGpuToggle')?.addEventListener('change', (e) => {
            this.setGpuEnabled(e.target.checked);
        });

        document.getElementById('btnImportCookiesFromBrowser')?.addEventListener('click', () => this.handleImportCookies());
        document.getElementById('btnCheckYtdlpUpdate')?.addEventListener('click', () => this.handleCheckUpdate());

        // Пакетная очередь
        document.getElementById('btnPasteBatchUrls')?.addEventListener('click', async () => {
            try {
                const text = await navigator.clipboard.readText();
                if (text) document.getElementById('batchUrlsTextarea').value = text;
            } catch (err) {
                console.warn(err);
            }
        });

        document.getElementById('btnAddBatchToQueue')?.addEventListener('click', () => this.handleAddBatchToQueue());
        document.getElementById('btnClearAllQueue')?.addEventListener('click', () => this.handleClearQueue());

        // История
        document.getElementById('btnClearHistoryBtn')?.addEventListener('click', () => this.handleClearHistory());
    }

    switchMode(mode) {
        document.querySelectorAll('.mode-tab').forEach(tab => tab.classList.remove('active'));
        document.getElementById('singleDownloadSection').classList.add('d-none');
        document.getElementById('batchDownloadSection').classList.add('d-none');
        document.getElementById('historySection').classList.add('d-none');

        if (mode === 'single') {
            document.getElementById('tabSingleMode').classList.add('active');
            document.getElementById('singleDownloadSection').classList.remove('d-none');
        } else if (mode === 'batch') {
            document.getElementById('tabBatchMode').classList.add('active');
            document.getElementById('batchDownloadSection').classList.remove('d-none');
            this.refreshQueueTable();
        } else if (mode === 'history') {
            document.getElementById('tabHistoryMode').classList.add('active');
            document.getElementById('historySection').classList.remove('d-none');
            this.loadHistory();
        }
    }

    // ==================== ОДИНОЧНОЕ СКАЧИВАНИЕ ====================

    async handleGetInfo() {
        const input = document.getElementById('inputVideoUrl');
        const url = input.value.trim();
        if (!url) {
            input.focus();
            return;
        }

        const btn = document.getElementById('btnGetInfo');
        const spinner = document.getElementById('infoSpinner');
        btn.disabled = true;
        spinner.classList.remove('d-none');

        try {
            const resp = await fetch(`${API_BASE}/info`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url })
            });

            const data = await resp.json();
            if (data.success && data.data) {
                this.currentVideoInfo = data.data;
                this.renderVideoPreview(data.data);
            } else {
                alert(`Не удалось найти видео: ${data.message || 'Проверьте правильность адреса ссылки'}`);
            }
        } catch (err) {
            console.error('Info fetch error:', err);
            alert('Ошибка связи с программой скачивания. Убедитесь, что приложение запущено.');
        } finally {
            btn.disabled = false;
            spinner.classList.add('d-none');
        }
    }

    renderVideoPreview(info) {
        document.getElementById('videoTitleText').textContent = info.title || 'Без названия';
        document.getElementById('videoDurationText').textContent = this.formatDuration(info.duration);
        document.getElementById('videoDurationBadge').textContent = this.formatDurationShort(info.duration);
        
        const thumb = document.getElementById('videoThumbImg');
        thumb.src = info.thumbnail || '';
        
        document.getElementById('videoPreviewCard').classList.remove('d-none');
        document.getElementById('videoPreviewCard').scrollIntoView({ behavior: 'smooth' });
    }

    async handleDirectDownload(url, quality = '1080') {
        const btn = document.getElementById('btnQuickDownload');
        const originalHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> Запуск...`;
        }

        try {
            const resp = await fetch(`${API_BASE}/download`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    url,
                    quality,
                    gpu: this.settings.gpuEnabled
                })
            });

            const data = await resp.json();
            if (data.success && data.task_id) {
                this.activeTaskId = data.task_id;
                this.showProgressCard('Загрузка видео');
                this.startProgressPolling(data.task_id);
            } else {
                alert(`Ошибка запуска скачивания: ${data.message || 'Попробуйте ещё раз'}`);
            }
        } catch (err) {
            console.error('Direct download error:', err);
            alert('Не удалось начать скачивание. Проверьте соединение.');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalHtml;
            }
        }
    }

    async handleStartDownload() {
        const url = this.currentVideoInfo?.url || document.getElementById('inputVideoUrl')?.value?.trim();
        if (!url) {
            alert('Сначала вставьте адрес видео');
            return;
        }

        const quality = document.querySelector('input[name="videoQuality"]:checked')?.value || '1080';
        const btn = document.getElementById('btnStartDownload');
        const originalHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span> Запуск...`;
        }

        try {
            const resp = await fetch(`${API_BASE}/download`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    url,
                    quality,
                    gpu: this.settings.gpuEnabled
                })
            });

            const data = await resp.json();
            if (data.success && data.task_id) {
                this.activeTaskId = data.task_id;
                this.showProgressCard(this.currentVideoInfo?.title || 'видео');
                this.startProgressPolling(data.task_id);
            } else {
                alert(`Ошибка запуска скачивания: ${data.message || 'Попробуйте ещё раз'}`);
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = originalHtml;
                }
            }
        } catch (err) {
            console.error('Download start error:', err);
            alert('Не удалось начать скачивание. Проверьте соединение.');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalHtml;
            }
        }
    }

    showProgressCard(title) {
        document.getElementById('videoPreviewCard').classList.add('d-none');
        const progressCard = document.getElementById('progressCard');
        progressCard.classList.remove('d-none');

        document.getElementById('progressTitle').innerHTML = `
            <i class="bi bi-arrow-repeat spin me-2 text-primary" id="progressIcon"></i>
            Сохранение: ${this.escapeHtml(title || 'видео')}...
        `;
        document.getElementById('progressBar').style.width = '0%';
        document.getElementById('progressPercentBadge').textContent = '0%';
        document.getElementById('progressStatusMessage').textContent = 'Подготовка к загрузке...';
        document.getElementById('progressSpeedText').textContent = 'Скорость: вычисляется...';
        document.getElementById('completedActionsBox').classList.add('d-none');
    }

    startProgressPolling(taskId) {
        clearInterval(this.statusCheckInterval);

        this.statusCheckInterval = setInterval(async () => {
            try {
                const resp = await fetch(`${API_BASE}/status/${taskId}`);
                const data = await resp.json();

                if (data.success && data.data) {
                    const status = data.data.status;
                    const progress = Math.round(data.data.progress || 0);

                    document.getElementById('progressBar').style.width = `${progress}%`;
                    if (data.data.stage_text) {
                        document.getElementById('progressPercentBadge').textContent = `${data.data.stage_text} • ${progress}%`;
                    } else {
                        document.getElementById('progressPercentBadge').textContent = `${progress}%`;
                    }

                    if (data.data.message) {
                        document.getElementById('progressStatusMessage').textContent = data.data.message;
                    }
                    if (data.data.speed) {
                        document.getElementById('progressSpeedText').textContent = `Скорость: ${data.data.speed}`;
                    }

                    if (status === 'completed') {
                        clearInterval(this.statusCheckInterval);
                        this.handleDownloadSuccess(data.data);
                    } else if (status === 'failed') {
                        clearInterval(this.statusCheckInterval);
                        this.handleDownloadFailed(data.data.error);
                    }
                }
            } catch (err) {
                console.warn('Status poll error:', err);
            }
        }, 800);
    }

    handleDownloadSuccess(taskData) {
        document.getElementById('progressTitle').innerHTML = `
            <i class="bi bi-check-circle-fill me-2 text-success"></i>
            Видео успешно сохранено на ваш компьютер!
        `;
        document.getElementById('progressBar').style.width = '100%';
        document.getElementById('progressBar').classList.remove('progress-bar-animated', 'progress-bar-striped');
        document.getElementById('progressPercentBadge').textContent = '100% Готово';
        document.getElementById('progressPercentBadge').className = 'badge bg-success fs-6 px-3 py-2';
        document.getElementById('progressStatusMessage').textContent = `Файл: ${taskData.filename || 'Видео файл'}`;
        document.getElementById('progressSpeedText').textContent = '';

        this.lastCompletedFilePath = taskData.filepath || null;
        document.getElementById('completedActionsBox').classList.remove('d-none');
        this.loadHistory();
    }

    handleDownloadFailed(errorMessage) {
        document.getElementById('progressTitle').innerHTML = `
            <i class="bi bi-x-circle-fill me-2 text-danger"></i>
            Не удалось скачать видео
        `;
        document.getElementById('progressBar').classList.remove('progress-bar-animated', 'progress-bar-striped');
        document.getElementById('progressBar').classList.add('bg-danger');
        document.getElementById('progressPercentBadge').textContent = 'Ошибка';
        document.getElementById('progressPercentBadge').className = 'badge bg-danger fs-6 px-3 py-2';
        document.getElementById('progressStatusMessage').textContent = `Причина: ${errorMessage || 'Сайт ограничил доступ'}`;
    }

    // ==================== СИСТЕМНЫЕ ФУНКЦИИ ====================

    async checkGpuStatus() {
        try {
            const resp = await fetch(`${API_BASE}/gpu/status`);
            const data = await resp.json();

            if (data.success && data.has_nvidia) {
                this.settings.gpuName = data.gpu_name || 'NVIDIA GeForce';
                document.getElementById('gpuStatusText').textContent = this.settings.gpuName;
                document.getElementById('gpuStatusPill').classList.remove('d-none');
                document.getElementById('detectedGpuName').textContent = this.settings.gpuName;
                document.getElementById('settingsGpuDescription').textContent = 
                    `Обнаружена видеокарта ${this.settings.gpuName}. Склейка видео ускоряется в 10 раз.`;

                const dismissed = localStorage.getItem('gpu_banner_dismissed');
                if (!dismissed) {
                    document.getElementById('gpuAlertBanner').classList.remove('d-none');
                }
            } else {
                document.getElementById('settingsGpuToggle').checked = false;
                document.getElementById('settingsGpuDescription').textContent = 
                    'Дискретная видеокарта NVIDIA не обнаружена. Используется надёжный режим процессора.';
            }
        } catch (err) {
            console.warn('GPU check error:', err);
        }
    }

    async checkEngineStatus() {
        try {
            const resp = await fetch(`${API_BASE}/updater/status`);
            const data = await resp.json();
            if (data.success) {
                const ver = data.version || 'актуальная';
                document.getElementById('ytdlpVersionText').textContent = `Движок: ${ver}`;
                document.getElementById('settingsYtdlpVersionLabel').textContent = `Текущая версия yt-dlp: ${ver}`;
            }
        } catch (err) {
            console.warn('Engine status check error:', err);
        }
    }

    async checkServiceStatus() {
        try {
            const resp = await fetch(`${API_BASE}/service/status`);
            const data = await resp.json();
            if (data.success) {
                this.serviceInstalled = data.installed;
                this.updateServiceUi(data.installed);
            }
        } catch (err) {
            console.warn('Service check error:', err);
        }
    }

    updateServiceUi(installed) {
        const text = document.getElementById('settingsServiceStatusText');
        const btnText = document.getElementById('btnToggleServiceText');
        const btn = document.getElementById('btnToggleServiceAutostart');
        const banner = document.getElementById('serviceAlertBanner');

        if (installed) {
            if (text) {
                text.textContent = '✓ Служба активна: программа тихо работает в трее возле часов и запускается с Windows.';
                text.className = 'text-success fw-bold small';
            }
            if (btnText) btnText.textContent = 'Отключить службу';
            if (btn) {
                btn.className = 'btn btn-outline-danger btn-sm';
            }
            if (banner) banner.classList.add('d-none');
        } else {
            if (text) {
                text.textContent = 'Служба отключена. Программа запускается только вручную.';
                text.className = 'text-muted small';
            }
            if (btnText) btnText.textContent = 'Установить службу';
            if (btn) {
                btn.className = 'btn btn-outline-success btn-sm';
            }
            const dismissed = localStorage.getItem('service_banner_dismissed');
            if (!dismissed && banner) {
                banner.classList.remove('d-none');
            }
        }
    }

    async toggleServiceAutostart() {
        const btn = document.getElementById('btnToggleServiceAutostart');
        if (btn) btn.disabled = true;

        const endpoint = this.serviceInstalled ? `${API_BASE}/service/uninstall` : `${API_BASE}/service/install`;
        try {
            const resp = await fetch(endpoint, { method: 'POST' });
            const data = await resp.json();
            if (data.success) {
                this.serviceInstalled = !this.serviceInstalled;
                this.updateServiceUi(this.serviceInstalled);
                alert(data.message || 'Настройки сохранены!');
            } else {
                alert(`Не удалось изменить службу: ${data.message}`);
            }
        } catch (err) {
            alert('Ошибка при настройке службы: ' + err.message);
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async loadSettings() {
        try {
            const resp = await fetch(`${API_BASE}/settings`);
            const data = await resp.json();
            if (data.success) {
                this.settings.downloadFolder = data.download_folder || '';
                this.settings.gpuEnabled = data.gpu_enabled !== false;

                document.getElementById('settingsDownloadFolder').value = this.settings.downloadFolder;
                document.getElementById('settingsGpuToggle').checked = this.settings.gpuEnabled;
            }
        } catch (err) {
            console.warn('Settings load error:', err);
        }
    }

    async setGpuEnabled(enabled) {
        this.settings.gpuEnabled = enabled;
        document.getElementById('settingsGpuToggle').checked = enabled;
        try {
            await fetch(`${API_BASE}/settings`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ gpu_enabled: enabled })
            });
        } catch (err) {
            console.warn(err);
        }
    }

    async openFolder(path) {
        try {
            await fetch(`${API_BASE}/open-folder`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: path || '' })
            });
        } catch (err) {
            console.warn('Open folder error:', err);
        }
    }

    async playFile(path) {
        try {
            await fetch(`${API_BASE}/open-file`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path })
            });
        } catch (err) {
            console.warn('Play file error:', err);
        }
    }

    async handleChangeDownloadFolder() {
        try {
            const resp = await fetch(`${API_BASE}/settings/choose-folder`, { method: 'POST' });
            const data = await resp.json();
            if (data.success && data.path) {
                this.settings.downloadFolder = data.path;
                document.getElementById('settingsDownloadFolder').value = data.path;
            }
        } catch (err) {
            console.warn(err);
        }
    }

    async handleImportCookies() {
        const btn = document.getElementById('btnImportCookiesFromBrowser');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Читаем браузер...';

        try {
            const resp = await fetch(`${API_BASE}/cookies/import`, { method: 'POST' });
            const data = await resp.json();
            if (data.success) {
                document.getElementById('settingsCookiesStatusText').textContent = '✓ Вход Instagram успешно прочитан из браузера!';
                document.getElementById('settingsCookiesStatusText').className = 'text-success fw-bold';
                alert('Вход Instagram успешно подключён! Теперь закрытые ролики будут скачиваться.');
            } else {
                alert(`Не удалось прочитать cookies: ${data.message || 'Войдите в Instagram в браузере и повторите'}`);
            }
        } catch (err) {
            alert('Ошибка импорта cookies. Убедитесь, что браузер открыт и вы авторизованы в Instagram.');
        } finally {
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-arrow-repeat me-1"></i> Войти через браузер';
        }
    }

    async handleCheckUpdate() {
        const btn = document.getElementById('btnCheckYtdlpUpdate');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Проверка...';

        try {
            const resp = await fetch(`${API_BASE}/updater/check`, { method: 'POST' });
            const data = await resp.json();
            if (data.success) {
                if (data.has_update) {
                    if (confirm(`Найдена новая версия алгоритмов: ${data.latest_version}. Обновить сейчас?`)) {
                        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Обновление...';
                        const updateResp = await fetch(`${API_BASE}/updater/update`, { method: 'POST' });
                        const updateData = await updateResp.json();
                        if (updateData.success) {
                            alert('Движок успешно обновлён до последней версии!');
                            this.checkEngineStatus();
                        } else {
                            alert(`Ошибка обновления: ${updateData.message}`);
                        }
                    }
                } else {
                    alert('У вас установлена самая свежая версия алгоритмов скачивания!');
                }
            }
        } catch (err) {
            alert('Не удалось проверить обновления. Проверьте интернет-соединение.');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Проверить обновления';
        }
    }

    // ==================== ПАКЕТНАЯ ОЧЕРЕДЬ ====================

    async handleAddBatchToQueue() {
        const textarea = document.getElementById('batchUrlsTextarea');
        const text = textarea.value.trim();
        if (!text) return;

        const urls = text.split('\n').map(u => u.trim()).filter(u => u.startsWith('http'));
        if (urls.length === 0) {
            alert('Вставьте хотя бы одну правильную ссылку с http:// или https://');
            return;
        }

        const quality = document.getElementById('batchQualitySelect').value;

        try {
            const resp = await fetch(`${API_BASE}/download/batch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ urls, quality, gpu: this.settings.gpuEnabled })
            });

            const data = await resp.json();
            if (data.success) {
                textarea.value = '';
                this.refreshQueueTable();
                alert(`Добавлено в очередь: ${data.added || urls.length} видео`);
            }
        } catch (err) {
            console.error('Batch error:', err);
        }
    }

    startQueuePolling() {
        setInterval(() => {
            const batchSection = document.getElementById('batchDownloadSection');
            if (batchSection && !batchSection.classList.contains('d-none')) {
                this.refreshQueueTable();
            }
        }, 2000);
    }

    async refreshQueueTable() {
        try {
            const resp = await fetch(`${API_BASE}/tasks/queue`);
            const data = await resp.json();

            if (data.success && Array.isArray(data.tasks)) {
                const tbody = document.getElementById('batchQueueTableBody');
                document.getElementById('batchQueueCount').textContent = data.tasks.length;

                if (data.tasks.length === 0) {
                    tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-4">Список очереди пуст.</td></tr>';
                    return;
                }

                tbody.innerHTML = data.tasks.map((task, idx) => {
                    const qPos = task.queue_position || (idx + 1);
                    const orderLabel = task.status === 'pending'
                        ? `<span class="badge bg-secondary me-1">#${qPos}</span>`
                        : task.status === 'completed'
                        ? `<span class="badge bg-success me-1">✓</span>`
                        : `<span class="badge bg-info text-dark me-1">АКТИВ</span>`;

                    const stageBadge = task.stage_text
                        ? `<span class="badge ${task.status === 'completed' ? 'bg-success' : task.status === 'failed' ? 'bg-danger' : task.status === 'processing' ? 'bg-warning text-dark' : 'bg-primary'} mb-1">${this.escapeHtml(task.stage_text)}</span>`
                        : '';

                    const progressVal = Math.round(task.progress || 0);

                    return `
                    <tr>
                        <td>
                            <div class="d-flex align-items-center mb-1">
                                ${orderLabel}
                                <span class="fw-bold text-truncate" style="max-width: 320px;" title="${this.escapeHtml(task.title || task.url)}">${this.escapeHtml(task.title || task.url)}</span>
                            </div>
                            <small class="text-muted d-block text-truncate" style="max-width: 340px;">${this.escapeHtml(task.message || task.url)}</small>
                            ${task.speed ? `<small class="text-info font-monospace">${this.escapeHtml(task.speed)}</small>` : ''}
                        </td>
                        <td><span class="badge bg-light text-dark border">${task.quality || '1080p'}</span></td>
                        <td style="min-width: 140px;">
                            ${stageBadge}
                            <div class="progress" style="height: 6px;">
                                <div class="progress-bar ${task.status === 'completed' ? 'bg-success' : task.status === 'failed' ? 'bg-danger' : 'progress-bar-striped progress-bar-animated'}" style="width: ${progressVal}%;"></div>
                            </div>
                            <small class="text-muted d-flex justify-content-between mt-1">
                                <span>${task.status === 'completed' ? '100%' : `${progressVal}%`}</span>
                                <span>${task.eta ? this.escapeHtml(task.eta) : ''}</span>
                            </small>
                        </td>
                        <td class="text-end">
                            ${task.filepath ? `
                                <button class="btn btn-sm btn-outline-primary" onclick="app.openFolder('${this.escapeHtml(task.filepath)}')">
                                    <i class="bi bi-folder2-open"></i> Папка
                                </button>
                            ` : ''}
                        </td>
                    </tr>
                `;}).join('');
            }
        } catch (err) {
            console.warn(err);
        }
    }

    async handleClearQueue() {
        if (!confirm('Очистить список заданий в очереди?')) return;
        try {
            await fetch(`${API_BASE}/tasks/clear`, { method: 'POST' });
            this.refreshQueueTable();
        } catch (err) {
            console.warn(err);
        }
    }

    // ==================== ИСТОРИЯ ====================

    async loadHistory() {
        try {
            const resp = await fetch(`${API_BASE}/history`);
            const data = await resp.json();

            if (data.success && Array.isArray(data.history)) {
                const container = document.getElementById('historyListContainer');
                if (data.history.length === 0) {
                    container.innerHTML = '<div class="text-center text-muted py-5">История пока пуста. Скачайте своё первое видео!</div>';
                    return;
                }

                container.innerHTML = data.history.map(item => `
                    <div class="list-group-item list-group-item-action p-3 d-flex justify-content-between align-items-center flex-wrap gap-2">
                        <div class="d-flex align-items-center gap-3">
                            <i class="bi bi-file-earmark-play-fill fs-2 text-primary"></i>
                            <div>
                                <h6 class="mb-1 fw-bold">${this.escapeHtml(item.title || 'Видео')}</h6>
                                <small class="text-muted">Сохранено: ${new Date(item.created_at).toLocaleString()}</small>
                            </div>
                        </div>
                        <div class="d-flex gap-2">
                            <button class="btn btn-outline-primary btn-sm" onclick="app.openFolder('${this.escapeHtml(item.filepath || '')}')">
                                <i class="bi bi-folder2-open me-1"></i> Папка
                            </button>
                            <button class="btn btn-outline-success btn-sm" onclick="app.playFile('${this.escapeHtml(item.filepath || '')}')">
                                <i class="bi bi-play-circle me-1"></i> Запустить
                            </button>
                        </div>
                    </div>
                `).join('');
            }
        } catch (err) {
            console.warn(err);
        }
    }

    async handleClearHistory() {
        if (!confirm('Очистить историю скачиваний? Сами файлы останутся на вашем компьютере.')) return;
        try {
            await fetch(`${API_BASE}/history/clear`, { method: 'POST' });
            this.loadHistory();
        } catch (err) {
            console.warn(err);
        }
    }

    // ==================== ВСПОМОГАТЕЛЬНЫЕ ====================

    formatDuration(seconds) {
        if (!seconds) return 'Неизвестно';
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m} мин. ${s} сек.`;
    }

    formatDurationShort(seconds) {
        if (!seconds) return '00:00';
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m}:${s.toString().padStart(2, '0')}`;
    }

    escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    showToast(message) {
        const toast = document.getElementById('copyToast');
        if (toast) {
            toast.textContent = message;
            toast.classList.add('show');
            clearTimeout(this.toastTimer);
            this.toastTimer = setTimeout(() => {
                toast.classList.remove('show');
            }, 3000);
        }
    }
}

// Запуск приложения
window.app = new DownloadItApp();
