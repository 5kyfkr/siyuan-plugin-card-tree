import {menuIcon} from "./menu-icons.js";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const MONTH_FORMATTER = new Intl.DateTimeFormat("zh-CN", {year: "numeric", month: "long"});
const DATE_FORMATTER = new Intl.DateTimeFormat("zh-CN", {year: "numeric", month: "long", day: "numeric", weekday: "short"});

function dateKey(date) {
    const pad = value => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(date, days) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function sameMonth(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

function calendarRange(date, week) {
    const year = date.getFullYear();
    const month = date.getMonth();
    const first = week ? date : new Date(year, month, 1);
    const offset = (first.getDay() + 6) % 7;
    const days = new Date(year, month + 1, 0).getDate();
    return {start: addDays(first, -offset), count: week ? 7 : Math.ceil((offset + days) / 7) * 7};
}

function asMap(value) {
    return value instanceof Map ? value : new Map(Object.entries(value || {}));
}

export class DailyCalendarPrototype {
    constructor(section, {
        notebook = "",
        mode = "diary",
        week = true,
        onLoad,
        onOpen,
        onCreate,
        onActivitySelect,
        onActivityClear,
        onModeChange,
        onViewChange,
        onError,
        today = new Date(),
    } = {}) {
        this.section = section;
        this.notebook = notebook;
        this.mode = mode === "activity" ? "activity" : "diary";
        this.week = week !== false;
        this.onLoad = onLoad;
        this.onOpen = onOpen;
        this.onCreate = onCreate;
        this.onActivitySelect = onActivitySelect;
        this.onActivityClear = onActivityClear;
        this.onModeChange = onModeChange;
        this.onViewChange = onViewChange;
        this.onError = onError;
        this.today = today;
        this.selected = today;
        this.activitySelection = null;
        this.cursor = today;
        this.loading = false;
        this.existing = new Set();
        this.documents = new Map();
        this.activity = new Map();
        this.activityDocuments = new Map();
        this.requestId = 0;
        this.renderShell();
        this.render();
        this.refresh();
    }

    renderShell() {
        const heading = this.section.querySelector(".ct-tree-heading");
        heading.innerHTML = `
            <button type="button" class="ct-calendar-mode-toggle"></button>
            <button type="button" class="ct-calendar-month-label"><span></span></button>
            <div class="ct-calendar-nav">
                <button type="button" class="ct-calendar-prev"></button>
                <button type="button" class="ct-calendar-today" title="回到今天" aria-label="回到今天">今天</button>
                <button type="button" class="ct-calendar-next"></button>
            </div>`;
        this.monthLabel = heading.querySelector(".ct-calendar-month-label");
        this.modeToggle = heading.querySelector(".ct-calendar-mode-toggle");
        this.prev = heading.querySelector(".ct-calendar-prev");
        this.next = heading.querySelector(".ct-calendar-next");
        this.monthLabel.onclick = () => {
            this.week = !this.week;
            this.onViewChange?.(this.week);
            this.render();
            this.refresh();
        };
        this.modeToggle.onclick = () => this.setMode(this.mode === "diary" ? "activity" : "diary");
        this.prev.onclick = () => this.move(-1);
        this.next.onclick = () => this.move(1);
        heading.querySelector(".ct-calendar-today").onclick = () => this.goToday();

        const content = this.section.querySelector(".ct-calendar-content");
        content.innerHTML = `
            <div class="ct-calendar-weekdays" aria-hidden="true">${WEEKDAYS.map(day => `<span>${day}</span>`).join("")}</div>
            <div class="ct-calendar-grid" role="group" aria-label="日历日期"></div>`;
        this.grid = content.querySelector(".ct-calendar-grid");
        this.grid.onkeydown = event => {
            const step = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7}[event.key];
            if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            const index = Number(event.target.dataset.index);
            this.cursor = addDays(this.start, index + step);
            this.render();
            this.grid.querySelector('[tabindex="0"]')?.focus();
        };
    }

    async refresh({force = false} = {}) {
        const requestId = ++this.requestId;
        this.loading = true;
        this.render();
        try {
            const {start, count} = calendarRange(this.cursor, this.week);
            const data = await this.onLoad?.({
                date: this.cursor,
                mode: this.mode,
                notebook: this.notebook,
                start,
                end: addDays(start, count - 1),
                force,
            });
            if (requestId !== this.requestId || this.section.isConnected === false) return;
            this.existing = data?.existing instanceof Set ? data.existing : new Set(data?.existing || []);
            this.documents = data?.documents instanceof Map ? data.documents : new Map(Object.entries(data?.documents || {}));
            this.activity = asMap(data?.activity);
            this.activityDocuments = data?.activityDocuments instanceof Map ? data.activityDocuments : new Map(Object.entries(data?.activityDocuments || {}));
        } catch (error) {
            if (requestId === this.requestId) this.onError?.(error);
        } finally {
            if (requestId === this.requestId) {
                this.loading = false;
                this.render();
            }
        }
    }

    move(delta) {
        if (this.week) this.cursor = addDays(this.cursor, delta * 7);
        else {
            const first = new Date(this.cursor.getFullYear(), this.cursor.getMonth() + delta, 1);
            this.cursor = [this.selected, this.today].find(date => date && sameMonth(date, first)) || first;
        }
        this.refresh();
    }

    async goToday() {
        this.cursor = this.today;
        this.selected = this.today;
        await this.refresh();
        if (this.mode !== "activity") return;
        const key = dateKey(this.today);
        if (dateKey(this.cursor) !== key) return;
        this.activitySelection = key;
        this.render();
        this.onActivitySelect?.(key, this.notebook, {
            count: Number(this.activity.get(key) || 0),
            docs: this.activityDocuments.get(key) || [],
        });
    }

    setMode(mode) {
        if (mode !== "diary" && mode !== "activity") return;
        if (this.mode === mode) return;
        this.mode = mode;
        if (mode === "diary") this.activitySelection = null;
        this.onModeChange?.(mode, dateKey(this.selected || this.today));
        this.refresh({force: true});
    }

    render() {
        this.section.dataset.mode = this.mode;
        this.modeToggle.innerHTML = menuIcon(this.mode === "diary" ? "calendar" : "funnel");
        const nextMode = this.mode === "diary" ? "当天文档" : "日记";
        this.modeToggle.title = `切换到${nextMode}模式`;
        this.modeToggle.setAttribute("aria-label", `当前为${this.mode === "diary" ? "日记" : "当天文档"}模式，${this.modeToggle.title}`);
        this.modeToggle.dataset.mode = this.mode;
        const month = MONTH_FORMATTER.format(this.cursor);
        this.monthLabel.lastElementChild.textContent = month;
        this.monthLabel.title = this.week ? "切换到月历" : "切换到周历";
        this.monthLabel.setAttribute("aria-label", `${month}，${this.monthLabel.title}`);
        for (const [button, direction] of [[this.prev, "上"], [this.next, "下"]]) {
            button.title = direction + (this.week ? "周" : "个月");
            button.setAttribute("aria-label", button.title);
        }
        const {start, count} = calendarRange(this.cursor, this.week);
        this.start = start;
        const today = dateKey(this.today);
        const selected = this.selected && dateKey(this.selected);
        const cursor = dateKey(this.cursor);
        const fragment = document.createDocumentFragment();
        for (let index = 0; index < count; index++) {
            const date = addDays(start, index);
            const key = dateKey(date);
            const exists = this.existing.has(key);
            const activityCount = Number(this.activity.get(key) || 0);
            const button = document.createElement("button");
            button.type = "button";
            button.className = "ct-calendar-day";
            button.dataset.date = key;
            button.dataset.index = index;
            button.tabIndex = key === cursor ? 0 : -1;
            const action = this.mode === "activity"
                ? `${activityCount ? `${activityCount} 篇当天文档` : "没有当天文档"}`
                : (exists ? "打开日记" : "新建日记");
            button.title = `${DATE_FORMATTER.format(date)} · ${action}`;
            button.setAttribute("aria-label", button.title);
            button.setAttribute("aria-pressed", String(key === selected));
            if (key === today) button.setAttribute("aria-current", "date");
            button.classList.toggle("ct-calendar-day--outside", !this.week && !sameMonth(date, this.cursor));
            button.classList.toggle("ct-calendar-day--existing", this.mode === "diary" && exists);
            button.classList.toggle("ct-calendar-day--activity", this.mode === "activity" && activityCount > 0);
            button.dataset.activityCount = String(activityCount);
            button.classList.toggle("ct-calendar-day--selected", key === selected);
            button.classList.toggle("ct-calendar-day--today", key === today);
            if (this.loading) button.classList.add("ct-calendar-day--loading");
            const number = document.createElement("span");
            number.textContent = date.getDate();
            button.append(number);
            button.onclick = () => this.select(date);
            fragment.append(button);
        }
        this.grid.replaceChildren(fragment);
    }

    async select(date) {
        const restoreFocus = this.grid.contains(document.activeElement);
        const outside = !this.week && !sameMonth(date, this.cursor);
        this.selected = this.cursor = date;
        if (outside) await this.refresh();
        const key = dateKey(date);
        if (this.mode === "activity") {
            if (this.activitySelection === key) {
                this.activitySelection = null;
                this.selected = null;
                this.render();
                this.onActivityClear?.(key, this.notebook);
                return;
            }
            this.activitySelection = key;
            this.selected = date;
            this.render();
            this.onActivitySelect?.(key, this.notebook, {
                count: Number(this.activity.get(key) || 0),
                docs: this.activityDocuments.get(key) || [],
            });
        } else {
            let created = false;
            let document = this.documents.get(key) || null;
            let handled = false;
            try {
                if (document) {
                    const resolved = await this.onOpen?.(key, this.notebook, {created: false, doc: document});
                    if (resolved === null) {
                        this.documents.delete(key);
                        this.existing.delete(key);
                        document = null;
                    } else {
                        handled = true;
                        if (resolved?.doc) {
                            document = resolved.doc;
                            created = Boolean(resolved.created);
                            this.documents.set(key, document);
                            this.existing.add(key);
                        }
                    }
                }
                if (!document) created = false;
            } catch (error) {
                this.onError?.(error);
                return;
            }
            if (!document) {
                try {
                    document = await this.onCreate?.(key, this.notebook);
                } catch (error) {
                    this.onError?.(error);
                    return;
                }
                if (!document) return;
                this.documents.set(key, document);
                this.existing.add(key);
                created = true;
                if (!handled) {
                    try {
                        const resolved = await this.onOpen?.(key, this.notebook, {created: true, doc: document});
                        if (resolved?.doc) {
                            document = resolved.doc;
                            this.documents.set(key, document);
                        }
                    } catch (error) {
                        this.onError?.(error);
                        return;
                    }
                }
            }
            this.render();
        }
        if (restoreFocus) this.grid.querySelector('[tabindex="0"]')?.focus({preventScroll: true});
    }

    destroy() {
        this.requestId++;
        this.section.remove();
    }
}

export function mountDailyCalendarPrototype(section, options) {
    return new DailyCalendarPrototype(section, options);
}

