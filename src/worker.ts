import {
    DEFAULT_SITE, SITE, setSite, assignPaths, courseId, downloadKey, duplicateName, fileKey, repairFileName, uitUrl, type Course, type CourseList, type FileInfo, type Problem, type Result, type Scan, type Session,
} from "./model.js";
import { browserProblem, fail, unconfirmed, verifyDownload } from "./queue.js";
import { skippedKey } from "./messages.js";
import type { Job, ParserRequest, ScanProgress, ScanStepUpdate, ScanUpdate, SkippedFile, Snapshot, WorkerRequest, Workspace } from "./messages.js";

const alarm = "uit-downloads";
function storageKey(key: string): string {
    return SITE === DEFAULT_SITE ? key : SITE + "|" + key;
}
const parserPage = "offscreen.html";
const signIn: Problem = { code: "auth", message: "Cần đăng nhập vào Courses UIT." };
const wrongAccount: Problem = { code: "account", message: "Đã tạm dừng lượt tải vì tài khoản UIT thay đổi." };
const unknownError: Problem = { code: "other", message: "Thao tác chưa hoàn tất. Hãy thử lại." };
let sessionProblem: Problem | undefined;
let parserOpening: Promise<void> | undefined;
let tail: Promise<unknown> = chrome.storage.local.get("moodleSite").then(data => setSite(data.moodleSite || DEFAULT_SITE));
let scanRunning = false;
let progress: ScanProgress | undefined;
let scanningCourse = "";

class TaskError extends Error {
    constructor(readonly problem: Problem) { super(problem.message); }
}

function serial<T>(task: () => Promise<T>): Promise<T> {
    const current = tail.then(task);
    tail = current.catch(() => {});
    return current;
}

function background(task: () => Promise<unknown>): void {
    void serial(task).catch(() => {});
}

async function ensureParser(): Promise<void> {
    if (parserOpening) return parserOpening;
    parserOpening = (async () => {
        const contexts = await chrome.runtime.getContexts({
            contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
            documentUrls: [chrome.runtime.getURL(parserPage)],
        });
        if (!contexts.length) {
            await chrome.offscreen.createDocument({
                url: parserPage, reasons: [chrome.offscreen.Reason.DOM_PARSER],
                justification: "Đọc cấu trúc HTML của các môn UIT được sinh viên chọn.",
            });
        }
    })();
    try { await parserOpening; } finally { parserOpening = undefined; }
}

async function parser<T>(message: ParserRequest): Promise<T> {
    await ensureParser();
    const result: Result<T> = await chrome.runtime.sendMessage({ ...message, site: SITE });
    if (!result.ok) throw new TaskError(result.problem);
    return result.value;
}

async function storedSession(): Promise<Session | undefined> {
    return (await chrome.storage.local.get(storageKey("activeSession")))[storageKey("activeSession")];
}

async function loadWorkspace(account: string): Promise<Workspace> {
    const workspace: Workspace = (await chrome.storage.local.get(storageKey("account:" + account)))[storageKey("account:" + account)]
        ?? { courseList: { courses: [] }, scans: [], history: {} };
    const legacy = workspace.skippedFiles?.filter(item => !item.file);
    if (legacy?.length) {
        const sources = new Map(workspace.scans.flatMap(({ course, entries }) =>
            entries.map(({ path, file }) => [path, { file, course }] as const)));
        for (const item of legacy) Object.assign(item, sources.get(item.path));
    }
    return workspace;
}

async function save(account: string, workspace: Workspace): Promise<void> {
    await chrome.storage.local.set({ [storageKey("account:" + account)]: workspace });
}

async function matchingDownload(job: Job): Promise<chrome.downloads.DownloadItem | undefined> {
    if (job.id !== undefined) {
        const [item] = await chrome.downloads.search({ id: job.id });
        return item?.byExtensionId === chrome.runtime.id ? item : undefined;
    }
    if (job.status !== "starting" || !job.startedAt) return;
    const items = await chrome.downloads.search({ url: job.file.url, startedAfter: new Date(job.startedAt - 2000).toISOString() });
    return items.find(item => item.byExtensionId === chrome.runtime.id && !job.previousIds?.includes(item.id));
}

async function switchAccount(previous: Session, current: Session): Promise<void> {
    const old = await loadWorkspace(previous.account);
    if (old.batch && old.batch.jobs.some(job => job.status !== "complete" && job.status !== "failed")) {
        old.batch.blocked = wrongAccount;
        for (const job of old.batch.jobs) {
            if (job.status !== "active" && job.status !== "starting") continue;
            const item = await matchingDownload(job);
            if (item?.state === "complete" && !verifyDownload(job, item)) {
                complete(old, job, item);
            } else if (item?.state === "in_progress") {
                await chrome.downloads.cancel(item.id);
                fail(job, wrongAccount);
            } else if (item || job.status === "active") {
                fail(job, wrongAccount);
            }
        }
        await save(previous.account, old);
    }
    await chrome.storage.local.set({ [storageKey("activeSession")]: current });
}

async function verify(): Promise<Session | undefined> {
    let current: Session;
    try {
        current = await parser<Session>({ target: "parser", action: "session" });
    } catch (error) {
        sessionProblem = error instanceof TaskError ? error.problem : unknownError;
        return;
    }
    const previous = await storedSession();
    if (previous && previous.account !== current.account) await switchAccount(previous, current);
    else if (!previous || previous.handle !== current.handle) await chrome.storage.local.set({ [storageKey("activeSession")]: current });
    sessionProblem = undefined;
    return current;
}

async function requireSession(): Promise<Session> {
    const session = await verify();
    if (!session) throw new TaskError(sessionProblem ?? signIn);
    return session;
}

function hasWork(workspace: Workspace): boolean {
    return workspace.batch?.jobs.some(job => ["queued", "active", "starting"].includes(job.status)) ?? false;
}

async function ensureAlarm(): Promise<void> {
    if (!await chrome.alarms.get(alarm)) await chrome.alarms.create(alarm, { periodInMinutes: 0.5 });
}

function complete(workspace: Workspace, job: Job, item: chrome.downloads.DownloadItem): void {
    job.status = "complete";
    job.id = item.id;
    job.problem = undefined;
    job.previousIds = undefined;
    job.path = item.filename.replace(/\\/g, "/").split("/").slice(-job.path.split("/").length).join("/") || job.path;
    workspace.history[fileKey(job.file.url)] = {
        version: job.file.version, path: job.path, id: item.id, completedAt: Date.now(),
    };
}

async function reconcile(workspace: Workspace): Promise<void> {
    const batch = workspace.batch;
    if (!batch) return;
    for (const job of batch.jobs) {
        if (job.status !== "active" && job.status !== "starting") continue;
        const item = await matchingDownload(job);
        if (!item) {
            if (job.status === "active") fail(job, { code: "other", message: "Lượt tải đã bị xóa khỏi trình quản lý tải xuống." });
            else if (Date.now() - (job.startedAt ?? 0) > 60_000) fail(job, { code: "other", message: unconfirmed });
            continue;
        }
        job.id = item.id;
        job.status = "active";
        const mismatch = item.finalUrl || item.state === "complete" ? verifyDownload(job, item) : undefined;
        const invalid = mismatch && batch.blocked?.code === "auth" ? batch.blocked : mismatch;
        if (invalid) {
            if (item.state === "in_progress") await chrome.downloads.cancel(item.id);
            if (item.state === "complete" && item.exists) await chrome.downloads.removeFile(item.id).catch(() => {});
            fail(job, invalid);
            if (invalid.code === "auth") batch.blocked = invalid;
        } else if (item.state === "interrupted") {
            const problem = browserProblem(item);
            fail(job, problem);
            if (problem.code === "auth") batch.blocked = problem;
        } else if (item.state === "complete") {
            complete(workspace, job, item);
        }
    }
}

async function launch(account: string, batch: NonNullable<Workspace["batch"]>, workspace: Workspace, job: Job): Promise<void> {
    job.attempts++;
    try {
        job.file = await parser<FileInfo>({ target: "parser", action: "probe", account, file: job.file });
    } catch (error) {
        const problem = error instanceof TaskError ? error.problem : unknownError;
        fail(job, problem);
        if (problem.code === "auth" || problem.code === "account") batch.blocked = problem;
        await save(account, workspace);
        return;
    }
    if (batch.jobs.some(other => other !== job && other.file.url === job.file.url && ["active", "starting"].includes(other.status))) {
        job.attempts--;
        return;
    }
    job.status = "starting";
    job.startedAt = Date.now();
    job.previousIds = (await chrome.downloads.search({
        url: job.file.url, startedAfter: new Date(job.startedAt - 2000).toISOString(),
    })).filter(item => item.byExtensionId === chrome.runtime.id).map(item => item.id);
    await save(account, workspace);
    try {
        const headers = job.file.version?.startsWith("etag:") ? [{ name: "If-Match", value: job.file.version.slice(5) }] : undefined;
        job.id = await chrome.downloads.download({ url: job.file.url, filename: job.path, conflictAction: "uniquify", saveAs: false, headers });
        job.status = "active";
        job.problem = undefined;
        job.nextAt = undefined;
    } catch {
        if (await matchingDownload(job)) await reconcile(workspace);
        else fail(job, { code: "other", message: "Trình duyệt từ chối tạo lượt tải." });
    }
    await save(account, workspace);
}

async function pump(check = true): Promise<void> {
    const prior = await storedSession();
    if (!prior) return;
    let workspace = await loadWorkspace(prior.account);
    if (!hasWork(workspace)) {
        await chrome.alarms.clear(alarm);
        return;
    }
    const current = check ? await verify() : prior;
    const account = current?.account ?? prior.account;
    workspace = await loadWorkspace(account);
    if (!hasWork(workspace)) {
        await chrome.alarms.clear(alarm);
        return;
    }
    await ensureAlarm();
    const batch = workspace.batch!;
    if (!current) batch.blocked = sessionProblem ?? signIn;
    else if (check) batch.blocked = undefined;
    await reconcile(workspace);
    if (current && !batch.blocked) {
        for (const job of batch.jobs) {
            if (batch.blocked || batch.jobs.filter(other => ["active", "starting"].includes(other.status)).length >= 3) break;
            if (job.status !== "queued" || (job.nextAt && job.nextAt > Date.now())) continue;
            if (batch.jobs.some(other => other.file.url === job.file.url && ["active", "starting"].includes(other.status))) continue;
            await launch(account, batch, workspace, job);
        }
    }
    await save(account, workspace);
    if (!hasWork(workspace)) await chrome.alarms.clear(alarm);
}

async function snapshot(): Promise<Snapshot> {
    const session = await storedSession();
    const workspace = session && await loadWorkspace(session.account);
    return { session, problem: sessionProblem, workspace, scan: progress?.account === session?.account ? progress : undefined };
}

async function markVersions(workspace: Workspace): Promise<void> {
    const present = new Map<number, boolean>();
    for (const entry of workspace.scans.flatMap(scan => scan.entries)) {
        if (!entry.file) continue;
        const history = workspace.history[fileKey(entry.file.url)];
        if (!history) entry.sync = "Mới";
        else if (entry.file.version && history.version && entry.file.version.split(":")[0] === history.version.split(":")[0]) {
            entry.sync = entry.file.version === history.version ? "Không đổi" : "Đã đổi";
        } else entry.sync = "Chưa xác định";
        if (!history) continue;
        if (!present.has(history.id)) {
            const [item] = await chrome.downloads.search({ id: history.id });
            present.set(history.id, !item || item.exists);
        }
        entry.missing = present.get(history.id) === false;
    }
}

function reportScan(message?: string, level?: ScanUpdate["level"]): void {
    if (!progress) return;
    const update: ScanUpdate = { target: "scan-progress", site: SITE, scan: progress, message, level };
    void chrome.runtime.sendMessage(update).catch(() => {});
}

async function scanSelected(message: Extract<WorkerRequest, { action: "scan" }> & { site?: string }): Promise<Snapshot> {
    if (scanRunning) throw new TaskError({ code: "other", message: "Đang quét một đợt tài liệu khác." });
    scanRunning = true;
    try {
        const { account } = await serial(() => {
            if (message.site && message.site !== SITE) throw new TaskError(wrongAccount);
            return requireSession();
        });
        const workspace = await loadWorkspace(account);
        const known = new Map(workspace.courseList.courses.map(course => [course.id, course]));
        const current = courseId(uitUrl(message.current || ""));
        if (current && !known.has(current)) known.set(current, { id: current, name: "" });
        const courses = [...new Set(message.courseIds)].map(id => known.get(id)).filter((course): course is Course => !!course);
        if (!courses.length) throw new TaskError({ code: "other", message: "Hãy chọn ít nhất một môn để quét." });
        progress = {
            id: crypto.randomUUID(), account, startedAt: Date.now(), phase: "course",
            courses: courses.length, completed: 0, courseFraction: 0, files: 0, current: "Đang chuẩn bị…",
        };
        reportScan("Bắt đầu quét " + courses.length + " môn");
        const scans: Scan[] = [];
        for (const course of courses) {
            scanningCourse = course.code || course.name || "Môn " + course.id;
            progress.phase = "course";
            progress.current = "Đang quét " + scanningCourse;
            reportScan();
            scans.push(await parser<Scan>({ target: "parser", action: "scan", account, course, scanId: progress.id }));
            await serial(async () => {
                const now = await requireSession();
                if (now.account !== account) throw new TaskError(wrongAccount);
                const latest = await loadWorkspace(account);
                latest.scans = scans;
                assignPaths(latest.scans);
                await markVersions(latest);
                await save(account, latest);
            });
            progress.completed = scans.length;
            progress.courseFraction = 0;
        }
        const partial = scans.some(scan => scan.issues.length);
        progress.phase = "done";
        progress.finishedAt = Date.now();
        progress.current = partial ? "Một số nội dung chưa quét được." : "Đã đọc xong tài liệu";
        reportScan(`Đã quét ${progress.courses} môn · ${progress.files} tệp` + (partial ? " · Có nội dung chưa quét được" : ""), partial ? "warn" : "ok");
        return snapshot();
    } catch (error) {
        if (progress) {
            progress.phase = "error";
            progress.current = error instanceof TaskError ? error.problem.message : unknownError.message;
            reportScan(progress.current, "err");
        }
        throw error;
    } finally {
        progress = undefined;
        scanRunning = false;
    }
}

async function existingDownloadNames(): Promise<Set<string>> {
    const downloads = await chrome.downloads.search({ state: "complete", exists: true, limit: 0 });
    const existing = new Set<string>();
    for (const item of downloads) {
        const name = item.filename.split(/[\\/]/).pop()!;
        existing.add(duplicateName(name));
    }
    return existing;
}

async function handle(message: Exclude<WorkerRequest, { action: "scan" }> & { site?: string }): Promise<Snapshot> {
    if (message.action === "connect") {
        const site = message.site || DEFAULT_SITE;
        if (site !== SITE) {
            const url = new URL(site);
            if ((site !== DEFAULT_SITE && url.protocol !== "https:") || url.username || url.password || url.search || url.hash
                || !await chrome.permissions.contains({ origins: [url.origin + "/*"] })) throw new TaskError({ code: "denied", message: "Chưa có quyền truy cập trang Moodle." });
            const current = await storedSession();
            if (scanRunning || (current && hasWork(await loadWorkspace(current.account)))) throw new TaskError({ code: "other", message: "Hãy chờ đợt quét hoặc tải hiện tại hoàn tất trước khi đổi trường." });
            await chrome.storage.local.set({ moodleSite: site });
            setSite(site);
            sessionProblem = undefined;
        }
        return snapshot();
    }
    if (message.site && message.site !== SITE) throw new TaskError(wrongAccount);
    if (message.action === "snapshot") {
        if (message.verify) await verify();
        return snapshot();
    }
    const { account } = await requireSession();
    const workspace = await loadWorkspace(account);
    if (message.action === "list") {
        workspace.courseList = await parser<CourseList>({ target: "parser", action: "list", account });
        if ((await requireSession()).account !== account) throw new TaskError(wrongAccount);
        await save(account, workspace);
    } else if (message.action === "start") {
        if (message.account && message.account !== account) throw new TaskError(wrongAccount);
        if (hasWork(workspace)) throw new TaskError({ code: "other", message: "Hãy chờ đợt tải hiện tại hoàn tất." });
        const selection = new Set(message.paths);
        const files = new Set<string>();
        const existing = message.mode === "force" ? undefined : await existingDownloadNames();
        const createdAt = Date.now();
        const skipped: SkippedFile[] = [];
        const jobs: Job[] = [];
        const candidates = workspace.scans.flatMap(({ course, entries }) => entries.filter(entry => entry.path && selection.has(entry.path))
            .map(({ path, file }) => ({ path, file, course })));
        for (const { file, path, course } of candidates) {
            if (!file || !path || files.has(downloadKey(file))) continue;
            files.add(downloadKey(file));
            const name = path.split("/").pop()!;
            if (existing?.has(duplicateName(name)) || existing?.has(duplicateName(repairFileName(file.name)))) {
                skipped.push({ path, file, course, detectedAt: createdAt });
            } else jobs.push({ file, path, course, status: "queued", attempts: 0 });
        }
        if (!files.size) throw new TaskError({ code: "other", message: "Hãy chọn ít nhất một tệp để tải." });
        if (skipped.length) {
            const recent = new Set(skipped.map(skippedKey));
            workspace.skippedFiles = skipped.concat((workspace.skippedFiles ?? []).filter(file => !recent.has(skippedKey(file))));
        }
        workspace.batch = { id: crypto.randomUUID(), createdAt, jobs, skipped: skipped.length };
        await save(account, workspace);
        if (jobs.length) {
            await ensureAlarm();
            background(() => pump(true));
        }
    } else if (message.action === "resume") {
        if (workspace.batch) {
            workspace.batch.blocked = undefined;
            await save(account, workspace);
            await ensureAlarm();
            background(() => pump(true));
        }
    }
    return snapshot();
}

chrome.runtime.onMessage.addListener((message: WorkerRequest | ScanStepUpdate, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.target === "scan-step") {
        if (sender.url !== chrome.runtime.getURL(parserPage) || !progress || message.id !== progress.id) return;
        progress.courseFraction = message.fraction;
        if (message.name) {
            progress.files++;
            progress.phase = "files";
            progress.current = scanningCourse + " · " + message.name;
            reportScan("Đã đọc: " + progress.current, "ok");
        } else {
            reportScan();
        }
        reply();
        return;
    }
    if (message?.target !== "worker") return;
    const task = message.action === "scan" ? scanSelected(message) : serial(() => handle(message));
    void task.then(
        value => reply({ ok: true, value }),
        error => reply({ ok: false, problem: error instanceof TaskError ? error.problem : unknownError }),
    );
    return true;
});

chrome.downloads.onChanged.addListener(delta => {
    if (!delta.state && !delta.finalUrl && !delta.error) return;
    background(async () => {
        const session = await storedSession();
        if (!session) return;
        const workspace = await loadWorkspace(session.account);
        if (workspace.batch?.jobs.some(job => job.id === delta.id && job.status === "active")) await pump(true);
    });
});
chrome.alarms.onAlarm.addListener(event => {
    if (event.name === alarm) background(() => pump(true));
});
chrome.runtime.onStartup.addListener(() => background(() => pump(true)));
chrome.runtime.onInstalled.addListener(() => background(() => pump(true)));
