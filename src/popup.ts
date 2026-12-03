import { DEFAULT_SITE, SITE, moodleSite, setSite, LOGIN, courseDisplayName, courseId, downloadKey, format, repairFileName, uitUrl, webUrl, type Course, type Entry, type Format } from "./model.js";
import { sendWorker, type ScanProgress, type ScanUpdate, type Snapshot, type Workspace } from "./messages.js";

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const courseBox = byId("courses");
const results = byId("results");
const notice = byId("notice");
const refresh = byId<HTMLButtonElement>("refresh");
const scanButton = byId<HTMLButtonElement>("scan");
const listButton = byId<HTMLButtonElement>("list");
const download = byId<HTMLButtonElement>("download");
const downloadForce = byId<HTMLButtonElement>("download-force");
const skippedList = byId("skipped-list");
let skippedSignature = "";
const resume = byId<HTMLButtonElement>("resume");
const filter = byId<HTMLSelectElement>("format");
const badge = byId("badge");
const log = byId("log");
const clearLog = byId<HTMLButtonElement>("clear-log");
const activityCard = byId("activity");
const activityBar = byId("activity-bar");
const library = byId("library");
const historyView = byId("history");
const historyToggle = byId("history-toggle");
const formats: Format[] = ["PDF", "Word", "PowerPoint", "Excel", "ZIP", "Khác"];
const fileColors = ["#ff5d73", "#1e88ff", "#ff9f2e", "#12a88a", "#7c5cff", "#7480a3"];
for (const name of ["Tất cả", ...formats]) filter.add(new Option(name));
let state: Snapshot = {};
let busy = true;
let tabUrl: URL | undefined;
let selectedCourses = new Set<string>();
let selectedFiles = new Set<string>();
let fetchingJobs = false;
let scan: ScanProgress | undefined;
let unread = 0;
let showProgress = false;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, style?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (style) node.className = style;
    return node;
}

function link(url: string, text: string): HTMLElement {
    const target = webUrl(url);
    if (!target) return element("span", text);
    const node = element("a", text);
    node.href = target.href;
    node.target = "_blank";
    node.rel = "noopener noreferrer";
    return node;
}

function choice(selected: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
    const label = element("label");
    const input = element("input");
    input.type = "checkbox";
    input.checked = selected;
    input.addEventListener("change", () => onChange(input.checked));
    const tick = element("span", undefined, "tick");
    tick.setAttribute("aria-hidden", "true");
    label.append(input, tick);
    return label;
}

function banner(message?: string, login = false): void {
    notice.replaceChildren();
    notice.hidden = !message;
    if (message) notice.append(message);
    if (login) notice.append(" ", link(LOGIN, "Đăng nhập UIT"));
}

function activeCourse(): string | undefined { return courseId(tabUrl); }

function filtered(entry: Entry): boolean {
    if (entry.kind !== "file" || !entry.file) return false;
    const type = format(entry.file.name, entry.file.mime);
    return formats.includes(type) && (filter.value === "Tất cả" || type === filter.value);
}

function eligibleEntries(): Entry[] {
    return state.workspace?.scans.flatMap(scan => scan.entries).filter(filtered) ?? [];
}

function scanning(value = scan): boolean {
    return value?.phase === "course" || value?.phase === "files";
}

function pending(batch = state.workspace?.batch): boolean {
    return batch?.jobs.some(job => job.status !== "complete" && job.status !== "failed") ?? false;
}

function updateButtons(): void {
    const online = !!state.session && !state.problem && tabUrl?.pathname !== "/login/index.php";
    const current = activeCourse();
    const single = selectedCourses.size === 1 && current && selectedCourses.has(current);
    const working = busy || scanning();
    scanButton.textContent = single ? "Quét môn này" : "Quét môn đã chọn";
    scanButton.disabled = working || !online || !selectedCourses.size;
    listButton.disabled = working || !online;
    refresh.disabled = busy;
    const count = new Set(eligibleEntries().map(entry => downloadKey(entry.file!)).filter(key => selectedFiles.has(key))).size;
    download.textContent = "Tải mục đã chọn (" + count + ")";
    download.disabled = working || !online || !count || pending();
    downloadForce.disabled = download.disabled;
    resume.disabled = busy || !online;
}

function renderCourses(): void {
    const courses = new Map<string, Course>(state.workspace?.courseList.courses.map(course => [course.id, course]));
    const id = activeCourse();
    if (id && !courses.has(id)) {
        const cached = state.workspace?.scans.find(scan => scan.course.id === id)?.course;
        courses.set(id, cached?.name ? cached : { ...cached, id, name: "Môn đang mở" });
    }
    const message = state.workspace?.courseList.partial || (!courses.size && state.session
        ? "Quét danh sách từ trang môn học của bạn."
        : !tabUrl && !state.session ? "Mở Courses UIT để đăng nhập và chọn môn." : "");
    const note = byId("list-note");
    note.textContent = message;
    note.hidden = !message;
    courseBox.replaceChildren();
    let index = 0;
    for (const course of courses.values()) {
        const row = element("li", undefined, "course");
        // The golden angle spreads nearby rows across the color wheel.
        row.style.setProperty("--c", `hsl(${350 + index++ * 137.508} 65% 42%)`);
        const item = choice(selectedCourses.has(course.id), checked => {
            if (checked) selectedCourses.add(course.id);
            else selectedCourses.delete(course.id);
            updateButtons();
        });
        const code = course.code;
        if (code) item.append(element("span", code, "code"));
        const name = courseDisplayName(course.name, code);
        if (name) item.append(element("span", name, "cname"));
        row.append(item);
        courseBox.append(row);
    }
}

function resetFiles(): void {
    selectedFiles = new Set(state.workspace?.scans.flatMap(scan => scan.entries)
        .filter(entry => entry.file && (entry.sync === "Mới" || entry.sync === "Đã đổi" || entry.missing))
        .map(entry => downloadKey(entry.file!)) ?? []);
}

function selectionChoice(keys: string[], selected: Set<string>, container: HTMLElement): HTMLLabelElement {
    const checked = keys.filter(key => selected.has(key)).length;
    const label = choice(!!keys.length && checked === keys.length, enable => {
        for (const key of keys) {
            if (enable) selected.add(key);
            else selected.delete(key);
        }
        syncCheckboxes(container, selected);
        updateButtons();
    });
    const input = label.querySelector("input")!;
    input.disabled = !keys.length;
    input.indeterminate = checked > 0 && checked < keys.length;
    input.dataset.keys = JSON.stringify(keys);
    return label;
}

function groupChoice(entries: Entry[], text?: string): HTMLLabelElement {
    const label = selectionChoice([...new Set(entries.map(entry => downloadKey(entry.file!)))], selectedFiles, results);
    if (text) {
        label.className = "picker";
        label.append(element("span", text));
    }
    return label;
}

function syncCheckboxes(container: HTMLElement, selected: Set<string>): void {
    for (const input of container.querySelectorAll<HTMLInputElement>("[data-keys]")) {
        const keys: string[] = JSON.parse(input.dataset.keys!);
        const count = keys.filter(key => selected.has(key)).length;
        input.checked = !!keys.length && count === keys.length;
        input.indeterminate = count > 0 && count < keys.length;
    }
}

function fileRow(name: string, mime: string, item?: HTMLLabelElement): HTMLLIElement {
    const row = element("li", undefined, "file");
    const type = format(name, mime);
    row.style.setProperty("--file-color", fileColors[formats.indexOf(type)] ?? fileColors[5]);
    const ext = element("span", /\.([a-z0-9]{1,5})$/i.exec(name)?.[1] || type, "ext");
    (item ?? row).append(ext, element("span", name, "fname"));
    if (item) row.append(item);
    return row;
}

function renderEntry(entry: Entry): HTMLLIElement {
    const name = repairFileName(entry.file!.name);
    const sync = entry.missing ? "Tải lại bản bị thiếu" : entry.sync;
    const row = fileRow(name, entry.file!.mime, groupChoice([entry]));
    const source = link(entry.source, "");
    if (source instanceof HTMLAnchorElement) {
        source.className = "file-link";
        source.title = "Mở trang nguồn";
        source.setAttribute("aria-label", `Mở trang nguồn của ${name}`);
        row.append(source);
    }
    if (sync) row.append(element("span", sync, "new"));
    return row;
}

function courseGroup(container: HTMLElement, name: string, count: number, id: string, picker?: HTMLLabelElement): HTMLElement {
    const row = element("div", undefined, "preview-course");
    const header = element("div", undefined, "preview-course-header");
    const contents = element("div");
    contents.id = id;
    const title = element("button", undefined, "preview-course-title");
    title.type = "button";
    title.setAttribute("aria-expanded", "true");
    title.setAttribute("aria-controls", id);
    const arrow = element("span", undefined, "course-arrow");
    arrow.setAttribute("aria-hidden", "true");
    title.append(arrow, element("span", `${name} (${count})`));
    title.addEventListener("click", () => {
        contents.hidden = !contents.hidden;
        title.setAttribute("aria-expanded", String(!contents.hidden));
    });
    header.append(title);
    if (picker) {
        picker.className = "picker course-picker";
        picker.querySelector("input")!.setAttribute("aria-label", `Chọn tệp hiển thị trong môn ${name}`);
        header.append(picker);
    }
    row.append(header, contents);
    container.append(row);
    return contents;
}

function renderPreview(): void {
    const scans = state.workspace?.scans ?? [];
    download.hidden = downloadForce.hidden = !scans.length;
    results.replaceChildren();
    let count = 0;
    for (const scan of scans) {
        const files = scan.entries.filter(filtered);
        if (!files.length) continue;
        count += files.length;
        const name = courseDisplayName(scan.course.name, scan.course.code) || "Môn " + scan.course.id;
        const contents = courseGroup(results, name, files.length, `preview-files-${scan.course.id}`, groupChoice(files));
        const paths = new Map<string, Entry[]>();
        for (const entry of files) {
            const position = entry.sections.join(" › ");
            const group = paths.get(position) ?? [];
            group.push(entry);
            paths.set(position, group);
        }
        for (const [position, entries] of paths) {
            const group = element("div", undefined, "week");
            group.append(groupChoice(entries, position || "Trang chính của môn"));
            const items = element("ul", undefined, "file-list");
            for (const entry of entries) items.append(renderEntry(entry));
            group.append(items);
            contents.append(group);
        }
    }
    byId("count").textContent = String(count);
    if (!count) results.append(element("p", scans.length ? "Không có tệp phù hợp." : "Quét môn để xem trước tài liệu.", "empty"));
    if (scans.some(scan => scan.issues.length)) {
        results.prepend(element("p", "Một số nội dung chưa quét được.", "meta issue"));
    }
}

const dateTime = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "medium" });
function timestamp(value: number): HTMLTimeElement {
    const time = element("time", dateTime.format(value), "meta");
    time.dateTime = new Date(value).toISOString();
    return time;
}

function byCourse<T extends { course?: Course; path: string }>(items: T[]): T[][] {
    const groups = new Map<string, T[]>();
    for (const item of items) {
        const key = item.course?.id ?? item.path.split("/")[1];
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    return [...groups.values()];
}

function courseName(item: { course?: Course; path: string }): string {
    const name = item.course?.name || item.path.split("/")[1] || "";
    return courseDisplayName(name, item.course?.code) || "Môn học";
}

function renderSkipped(): void {
    const skipped = state.workspace?.skippedFiles ?? [];
    const signature = JSON.stringify(skipped);
    if (signature === skippedSignature) return;
    skippedSignature = signature;
    byId("skipped-files").hidden = !skipped.length;
    byId("skipped-count").textContent = String(skipped.length);
    skippedList.replaceChildren();
    for (const [index, group] of byCourse(skipped).entries()) {
        const contents = courseGroup(skippedList, courseName(group[0]), group.length, "skipped-course-" + index);
        const list = element("ul", undefined, "file-list");
        for (const item of group) {
            const name = repairFileName(item.path.split("/").pop()!);
            const row = fileRow(name, item.file?.mime ?? "");
            row.querySelector(".fname")!.append(timestamp(item.detectedAt));
            list.append(row);
        }
        contents.append(list);
    }
}

function resetBadge(): void {
    unread = 0;
    badge.hidden = true;
}

function resetLog(): void {
    log.replaceChildren(element("li", "Nhật ký sẽ hiện ở đây khi bắt đầu quét.", "empty"));
    clearLog.disabled = true;
    resetBadge();
}

function addLog(message: string, level?: ScanUpdate["level"]): void {
    if (clearLog.disabled) log.replaceChildren();
    const row = element("li", undefined, level);
    const now = new Date();
    const time = element("time", now.toLocaleTimeString("vi-VN"));
    time.dateTime = now.toISOString();
    const marker = element("b", level ? { ok: "✓", warn: "!", err: "×" }[level] : "•", "log-marker");
    marker.setAttribute("aria-hidden", "true");
    row.append(marker, element("span", message), time);
    log.prepend(row);
    if (log.childElementCount > 100) log.lastElementChild?.remove();
    clearLog.disabled = false;
    if (historyView.hidden) {
        badge.textContent = String(++unread);
        badge.hidden = false;
    }
}

function toast(message: string, level?: ScanUpdate["level"]): void {
    const node = element("div", message, "toast" + (level ? " " + level : ""));
    byId("toasts").replaceChildren(node);
    setTimeout(() => {
        node.classList.add("out");
        setTimeout(() => node.remove(), 300);
    }, 3500);
}

type Activity = {
    current: string;
    count: string;
    done: number;
    total: number;
    percent?: number;
    running: boolean;
    startedAt: number;
    unit: string;
};

function scanActivity(value: ScanProgress): Activity {
    return {
        current: value.current,
        count: value.files + " tệp đã đọc",
        done: value.completed,
        total: value.courses,
        percent: value.phase === "done" ? 100 : Math.min(99, Math.ceil(100 * (value.completed + value.courseFraction) / value.courses)),
        running: scanning(value),
        startedAt: value.startedAt,
        unit: "môn",
    };
}

function downloadActivity(batch: NonNullable<Workspace["batch"]>): Activity {
    const skipped = batch.skipped ?? 0;
    const done = skipped + batch.jobs.filter(job => job.status === "complete" || job.status === "failed").length;
    const total = skipped + batch.jobs.length;
    const active = batch.jobs.find(job => job.status === "active" || job.status === "starting");
    return {
        current: batch.blocked?.message ?? active?.file.name ?? (done < total ? "Đang chờ tải…" : "Đã xử lý xong đợt tải"),
        count: `${done}/${total} tệp`,
        done,
        total,
        running: done < total && !batch.blocked,
        startedAt: batch.createdAt,
        unit: "tệp",
    };
}

function renderProgress(): void {
    const batch = state.workspace?.batch;
    const activeScan = scan;
    const showScan = activeScan && (scanning(activeScan) || !batch || (!pending(batch) && activeScan.startedAt >= batch.createdAt));
    const activity = showScan ? scanActivity(activeScan) : batch ? downloadActivity(batch) : undefined;
    showProgress ||= !!activity?.running || !!batch?.blocked;
    resume.hidden = !batch?.blocked;
    activityCard.hidden = !activity || !showProgress;
    if (!activity || activityCard.hidden) return;
    const percent = activity.percent ?? (activity.total ? Math.round(100 * activity.done / activity.total) : 0);
    byId("percent").textContent = percent + "%";
    const current = byId("current");
    current.textContent = activity.current;
    if (!showScan && batch?.blocked?.code === "auth") current.append(" ", link(LOGIN, "Đăng nhập UIT"));
    byId("counter").textContent = activity.count;
    activityCard.style.setProperty("--p", String(percent));
    activityCard.classList.toggle("running", activity.running);
    activityBar.classList.toggle("indeterminate", activity.running && !percent);

    let estimate = "";
    if (activity.running && activity.done < activity.total) {
        estimate = `${activity.done}/${activity.total} ${activity.unit}`;
        if (activity.done) {
            const seconds = Math.max(1, Math.round((Date.now() - activity.startedAt) / 1000
                * (activity.total - activity.done) / activity.done));
            const duration = seconds < 60 ? seconds + " giây" : `${Math.floor(seconds / 60)} phút ${seconds % 60} giây`;
            estimate += " · Còn khoảng " + duration;
        }
    }
    byId("eta").textContent = estimate;
}

function display(next: Snapshot, reset = false): void {
    const changed = next.session?.account !== state.session?.account;
    state = next;
    if (changed) {
        skippedSignature = "";
        selectedCourses = new Set(activeCourse() ? [activeCourse()!] : []);
        resetFiles();
        scan = next.scan;
        showProgress = false;
        resetLog();
    } else if (reset) resetFiles();
    if (!scan || (reset && next.scan?.phase === "done")) scan = next.scan;
    byId("session").textContent = next.session
        ? (next.session.handle || "Tài khoản UIT " + next.session.account) + (next.problem ? " · Dữ liệu lưu trên máy" : "")
        : tabUrl ? "Courses UIT" : "Chưa có phiên UIT";
    banner(next.problem?.message, next.problem?.code === "auth");
    if (!next.session && !next.problem && !tabUrl) banner("Mở Courses UIT để bắt đầu.", true);
    renderCourses();
    renderPreview();
    renderSkipped();
    renderProgress();
    updateButtons();
}

async function run(message: Parameters<typeof sendWorker>[0], working: string): Promise<void> {
    if (busy) return;
    busy = true;
    updateButtons();
    banner(message.action === "scan" ? undefined : working);
    const previousScan = scan?.id;
    try {
        const response = await sendWorker(message);
        if (message.action === "scan" || message.action === "start") showProgress = true;
        display(response, message.action === "scan");
        if (message.action === "start") {
            if (!library.hidden) activityCard.scrollIntoView({ block: "nearest" });
            const skipped = response.workspace?.batch?.skipped;
            if (skipped) toast(`Đã bỏ qua ${skipped} tệp trùng tên. Xem chi tiết trong Lịch sử.`);
        }
        if (message.action === "list") {
            const courses = response.workspace?.courseList;
            toast(courses?.partial || `Đã tìm thấy ${courses?.courses.length ?? 0} môn`, courses?.partial ? "warn" : "ok");
        }
        if (message.action === "snapshot" && response.session && !response.problem) toast("Phiên đăng nhập còn hiệu lực", "ok");
    } catch (error) {
        const text = error instanceof Error ? error.message : "Thao tác chưa hoàn tất.";
        try { display(await sendWorker({ action: "snapshot" })); } catch { /* Keep the visible state. */ }
        if (message.action === "scan" && scan && scan.id !== previousScan && scanning()) {
            scan = { ...scan, phase: "error", current: text };
            addLog(text, "err");
            toast(text, "err");
            renderProgress();
        } else if (message.action !== "scan" || scan?.id === previousScan || scan?.phase !== "error") {
            toast(text, "err");
        }
        banner(text, /đăng nhập/.test(text));
    } finally {
        busy = false;
        updateButtons();
    }
}

historyToggle.addEventListener("click", () => {
    const historyOpen = historyView.hidden;
    if (historyOpen) resetBadge();
    library.hidden = historyOpen;
    historyView.hidden = !historyOpen;
    historyToggle.setAttribute("aria-pressed", String(historyOpen));
    historyToggle.title = historyOpen ? "Quay lại" : "Nhật ký và lịch sử tải";
    byId("app").scrollTo(0, 0);
});
clearLog.addEventListener("click", resetLog);
listButton.addEventListener("click", () => void run({ action: "list" }, "Đang đọc danh sách môn từ UIT…"));
scanButton.addEventListener("click", () => void run({
    action: "scan", courseIds: [...selectedCourses], current: tabUrl?.href,
}, "Đang quét các môn đã chọn…"));
refresh.addEventListener("click", () => void run({ action: "snapshot", verify: true }, "Đang kiểm tra phiên UIT…"));
resume.addEventListener("click", () => void run({ action: "resume" }, "Đang kiểm tra hàng đợi…"));
function downloadSelection(force: boolean): void {
    const paths = eligibleEntries().filter(entry => selectedFiles.has(downloadKey(entry.file!))).map(entry => entry.path!);
    void run({ action: "start", paths, mode: force ? "force" : undefined, account: state.session?.account },
        force ? "Đang chuẩn bị tải…" : "Đang kiểm tra tệp trùng tên…");
}
download.addEventListener("click", () => downloadSelection(false));
downloadForce.addEventListener("click", () => downloadSelection(true));
filter.addEventListener("change", () => { renderPreview(); updateButtons(); });

async function initial(scanList = false): Promise<void> {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        tabUrl = uitUrl(tab?.url || "");
        if (activeCourse()) selectedCourses.add(activeCourse()!);
        if (scanList) {
            busy = false;
            await run({ action: "list" }, "Đang đọc danh sách môn…");
        } else display(await sendWorker({ action: "snapshot", verify: true }), true);
    } catch {
        banner("Chưa mở được dữ liệu extension. Hãy đóng và mở lại.");
    } finally {
        busy = false;
        updateButtons();
    }
}

setInterval(async () => {
    if (busy || fetchingJobs || (historyView.hidden && !pending() && !scanning())) return;
    fetchingJobs = true;
    const observed = state;
    const observedScan = scan;
    try {
        const next = await sendWorker({ action: "snapshot" });
        if (!busy && state === observed) {
            if (next.session?.account !== state.session?.account) display(next);
            else if (scan === observedScan && scanning() && !next.scan) {
                scan = undefined;
                display(next, true);
            } else {
                state = next;
                renderSkipped();
                renderProgress();
                updateButtons();
            }
        }
    } catch { /* Keep the last observed progress when the worker restarts. */ }
    finally { fetchingJobs = false; }
}, 1200);

chrome.runtime.onMessage.addListener((message: ScanUpdate, sender) => {
    if (sender.id !== chrome.runtime.id || message?.target !== "scan-progress" || message.site !== SITE || message.scan.account !== state.session?.account) return;
    const started = message.scan.id !== scan?.id;
    const wasScanning = scanning();
    scan = message.scan;
    if (message.message) {
        addLog(message.message, message.level);
        if (started || !scanning()) toast(message.message, message.level);
    }
    renderProgress();
    if (scanning() !== wasScanning) updateButtons();
    if (!scanning() && !busy) {
        void sendWorker({ action: "snapshot" }).then(next => {
            if (!busy && scan?.id === message.scan.id) display(next, message.scan.phase === "done");
        }).catch(() => {});
    }
});

chrome.storage.onChanged.addListener(changes => {
    if (busy || !changes[SITE === DEFAULT_SITE ? "activeSession" : SITE + "|activeSession"]) return;
    void sendWorker({ action: "snapshot" }).then(next => {
        if (!busy && next.session?.account !== state.session?.account) display(next);
    }).catch(() => {});
});

async function detectTabSite(): Promise<{ site?: string; unsupported?: boolean }> {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !tab.id) return {};
    const url = new URL(tab.url);
    if (url.origin === DEFAULT_SITE) return { site: DEFAULT_SITE };
    if (url.protocol !== "https:") return {};
    try {
        const [frame] = await chrome.scripting.executeScript({
            target: { tabId: tab.id }, world: "MAIN",
            func: () => (window as Window & { M?: { cfg?: { wwwroot?: string } } }).M?.cfg?.wwwroot,
        });
        const site = moodleSite(frame?.result, url);
        if (site) return { site };
    } catch { /* The browser can restrict scripts on protected pages. */ }
    return { unsupported: true };
}

async function setupDownloads(): Promise<void> {
    const key = "downloadsSetupConfirmed";
    const setup = byId("download-setup");
    const app = byId("app");
    const status = byId("setup-status");
    const review = byId("review-download-setup");
    const settings = byId("open-download-settings");
    const back = byId("back-from-download-setup");
    const showApp = () => {
        setup.hidden = true;
        app.hidden = false;
    };
    review.addEventListener("click", () => {
        byId("download-confirmation").hidden = true;
        back.hidden = false;
        status.textContent = "";
        app.hidden = true;
        setup.hidden = false;
        settings.focus();
    });
    back.addEventListener("click", () => {
        showApp();
        review.focus();
    });
    let candidate = DEFAULT_SITE;
    let unsupported = false;
    settings.addEventListener("click", async () => {
        try {
            if (!unsupported && !setup.querySelector<HTMLElement>("#download-confirmation")?.hidden) await chrome.storage.session.set({ setupSite: candidate });
            await chrome.tabs.create({ url: "chrome://settings/downloads" });
        } catch {
            status.textContent = "Nhập chrome://settings/downloads (Chrome) hoặc brave://settings/downloads (Brave) vào thanh địa chỉ.";
        }
    });

    try {
        const [saved, tab, pending] = await Promise.all([
            chrome.storage.local.get([key, "moodleSite"]), detectTabSite(), chrome.storage.session.get("setupSite"),
        ]);
        candidate = tab.site || pending.setupSite || saved.moodleSite || DEFAULT_SITE;
        unsupported = !!tab.unsupported && !saved[key] && !pending.setupSite;
        const granted = await chrome.permissions.contains({ origins: [new URL(candidate).origin + "/*"] });
        if (saved[key] && granted) {
            setSite(candidate);
            await sendWorker({ action: "connect" });
            await chrome.storage.session.remove("setupSite");
            showApp();
            void initial(candidate !== (saved.moodleSite || DEFAULT_SITE));
            return;
        }
    } catch {
        status.textContent = "Chưa đọc được thiết lập đã lưu. Hãy xác nhận lại.";
    }

    const confirmation = byId<HTMLInputElement>("confirm-download-settings");
    const finish = byId<HTMLButtonElement>("finish-download-setup");
    confirmation.addEventListener("change", () => { finish.disabled = !confirmation.checked; });
    setup.querySelector("form")!.addEventListener("submit", async event => {
        event.preventDefault();
        if (!confirmation.checked || confirmation.disabled) return;
        confirmation.disabled = finish.disabled = true;
        try {
            if (unsupported) throw new Error("Hãy mở trang Moodle của trường rồi mở lại extension để xác nhận.");
            if (candidate !== DEFAULT_SITE && !await chrome.permissions.request({ origins: [new URL(candidate).origin + "/*"] })) {
                throw new Error("Cần quyền truy cập trang Moodle của trường để quét môn.");
            }
            setSite(candidate);
            await sendWorker({ action: "connect" });
            await chrome.storage.local.set({ [key]: true });
            await chrome.storage.session.remove("setupSite");
            showApp();
            await initial(true);
            byId("app-title").focus();
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : "Chưa lưu được xác nhận. Hãy thử lại.";
            confirmation.disabled = finish.disabled = false;
        }
    });
    setup.hidden = false;
}

void setupDownloads();
