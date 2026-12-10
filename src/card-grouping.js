export const CARD_GROUP_LABELS = {none: "不分组", day: "按日", week: "按周", month: "按月", pinned: "按置顶", color: "按颜色"};
const weekday = new Intl.DateTimeFormat("zh-CN", {weekday: "short"});

export function isDateGrouping(mode) {
    return mode === "day" || mode === "week" || mode === "month";
}

function localDateKey(date) {
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part, index) =>
        String(part).padStart(index === 0 ? 4 : 2, "0")).join("-");
}

function dateLabel(date, showYear) {
    const year = showYear ? `${date.getFullYear()}年` : "";
    return `${year}${date.getMonth() + 1}月${date.getDate()}日`;
}

export function dateCardGroup(time, mode, currentYear) {
    if (time === null) return {key: "undated", label: "日期未知"};
    const date = new Date(time);
    const showYear = date.getFullYear() !== currentYear;
    if (mode === "month") {
        return {key: localDateKey(date).slice(0, 7), label: `${date.getFullYear()}年${date.getMonth() + 1}月`};
    }
    if (mode === "week") {
        const monday = new Date(date);
        monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
        const sunday = new Date(monday);
        sunday.setDate(sunday.getDate() + 6);
        const crossesYear = monday.getFullYear() !== sunday.getFullYear();
        return {
            key: localDateKey(monday),
            label: `${dateLabel(monday, crossesYear || monday.getFullYear() !== currentYear)} – ${dateLabel(sunday, crossesYear)}`,
        };
    }
    return {key: localDateKey(date), label: `${dateLabel(date, showYear)} · ${weekday.format(date)}`};
}
