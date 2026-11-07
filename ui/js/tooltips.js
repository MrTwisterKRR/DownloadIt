// Умный менеджер понятных всплывающих подсказок для пожилого пользователя
class TooltipManager {
    constructor() {
        this.tooltipEl = document.createElement('div');
        this.tooltipEl.className = 'custom-tooltip';
        document.body.appendChild(this.tooltipEl);
        this.activeElement = null;
        this.hideTimer = null;
        this.showTimer = null;

        this.init();
    }

    init() {
        document.addEventListener('mouseover', (e) => {
            const target = e.target.closest('[data-tooltip]');
            if (target) {
                this.scheduleShow(target);
            }
        });

        document.addEventListener('mouseout', (e) => {
            const target = e.target.closest('[data-tooltip]');
            if (target && target === this.activeElement) {
                this.scheduleHide();
            }
        });

        document.addEventListener('focusin', (e) => {
            const target = e.target.closest('[data-tooltip]');
            if (target) {
                this.scheduleShow(target);
            }
        });

        document.addEventListener('focusout', (e) => {
            const target = e.target.closest('[data-tooltip]');
            if (target && target === this.activeElement) {
                this.scheduleHide();
            }
        });
    }

    scheduleShow(element) {
        clearTimeout(this.hideTimer);
        clearTimeout(this.showTimer);

        this.showTimer = setTimeout(() => {
            this.show(element);
        }, 150); // Легкая задержка перед появлением
    }

    scheduleHide() {
        clearTimeout(this.showTimer);
        clearTimeout(this.hideTimer);

        this.hideTimer = setTimeout(() => {
            this.hide();
        }, 100);
    }

    show(element) {
        const text = element.getAttribute('data-tooltip');
        if (!text) return;

        this.activeElement = element;
        this.tooltipEl.textContent = text;

        const rect = element.getBoundingClientRect();
        const tooltipRect = this.tooltipEl.getBoundingClientRect();

        let top = rect.bottom + 8;
        let left = rect.left;

        // Коррекция по границам экрана
        if (left + 320 > window.innerWidth) {
            left = window.innerWidth - 330;
        }
        if (left < 10) left = 10;

        // Если снизу не влезает, показываем сверху
        if (top + 80 > window.innerHeight && rect.top > 80) {
            top = rect.top - tooltipRect.height - 8;
            this.tooltipEl.className = 'custom-tooltip arrow-bottom show';
        } else {
            this.tooltipEl.className = 'custom-tooltip arrow-top show';
        }

        this.tooltipEl.style.top = `${top}px`;
        this.tooltipEl.style.left = `${left}px`;
    }

    hide() {
        this.tooltipEl.classList.remove('show');
        this.activeElement = null;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.tooltips = new TooltipManager();
});
