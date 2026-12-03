import {
    SITE, sitePath, courseId, courseUrl, decode, dispositionName, fileKey, fileParts, fileVersion, folderParts, forbidden,
    format, htmlType, loginUrl, mediaType, repairFileName, uitUrl, webUrl,
    type Course, type CourseList, type Entry, type FileInfo, type Problem, type Scan, type Session,
} from "./model.js";

export class MoodleError extends Error {
    constructor(readonly problem: Problem) { super(problem.message); }
}

export const authentication = { code: "auth", message: "Cần đăng nhập lại vào Courses UIT." } as const;
export const accountChanged = { code: "account", message: "Tài khoản UIT đã thay đổi." } as const;
const other = (message: string): MoodleError => new MoodleError({ code: "other", message });

type Page = { root: DocumentFragment; url: URL; account?: string; sesskey?: string };
type Inspection = { kind: "page"; page: Page } | { kind: "file"; file: FileInfo } | { kind: "external"; url: string };
const main = "[role=main], #region-main, main";
const ignored = "nav, header, footer, .activity-navigation, .activity-actions, .submissionstatustable, " +
    ".submissionstatus, .submissionsummarytable, .feedback, #assignsubmission, form, [data-region=activity-dates]";
const modView = /^\/mod\/(resource|folder|page|url|book|assign)\/view\.php$/;
const fileExtension = /\.(?:pdf|docx?|docm|pptx?|pptm|ppsx?|xlsx?|xlsm|odt|ods|odp|zip|rar|7z|gz|tar|csv|txt|rtf|png|jpe?g|webp|gif|mp[34]|wav|epub|ipynb|html?)$/i;

function pageFrom(html: string, url: URL): Page {
    const template = document.createElement("template");
    template.innerHTML = html;
    const root = template.content;
    if (loginUrl(url) || root.querySelector("#page-login-index, form#login, input[name=logintoken], .login-identityproviders")) {
        throw new MoodleError(authentication);
    }
    const config = Array.from(root.querySelectorAll("script")).find(node => /\bM\.cfg\s*=/.test(node.textContent || ""))?.textContent ?? "";
    const profile = root.querySelector<HTMLAnchorElement>(
        ".usermenu a[href*='/user/profile.php'], [data-region=usermenu] a[href*='/user/profile.php'], .logininfo a[href*='/user/profile.php']",
    );
    const profileUrl = webUrl(profile?.getAttribute("href") || "", url.href);
    const user = (profileUrl && sitePath(profileUrl) ? profileUrl.searchParams.get("id") : undefined)
        || /"userid"\s*:\s*"?([1-9]\d*)\b/i.exec(config)?.[1];
    return {
        root, url,
        account: user && /^[1-9]\d*$/.test(user) ? user : undefined,
        sesskey: /"sesskey"\s*:\s*"([A-Za-z0-9]+)"/.exec(config)?.[1],
    };
}

async function request(url: URL, init?: RequestInit): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(url, {
            credentials: "include", cache: "no-store", referrerPolicy: "no-referrer",
            signal: AbortSignal.timeout(15_000), ...init,
        });
    } catch {
        throw new MoodleError({ code: "temporary", message: "Courses UIT chưa phản hồi hoặc kết nối bị gián đoạn." });
    }
    const final = new URL(response.url || url.href);
    if (loginUrl(final) || response.status === 401) {
        void response.body?.cancel().catch(() => {});
        throw new MoodleError(authentication);
    }
    if (!sitePath(final) || response.ok) return response;
    void response.body?.cancel().catch(() => {});
    const status = response.status;
    if (status === 403) throw new MoodleError({ code: "denied", message: "UIT từ chối quyền xem tài liệu." });
    if (status === 404 || status === 410) throw new MoodleError({ code: "missing", message: "Không tìm thấy tài liệu trên UIT." });
    if (status === 429 || status >= 500 || status === 408) {
        const header = response.headers.get("retry-after");
        const retryAt = header ? (/^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header)) : undefined;
        throw new MoodleError({ code: "temporary", message: "Máy chủ UIT tạm bận (HTTP " + status + ").", retryAt });
    }
    throw other("UIT trả về lỗi HTTP " + status + ".");
}

async function readHtml(response: Response): Promise<string> {
    const reader = response.body?.getReader();
    if (!reader) return "";
    const decoder = new TextDecoder();
    let text = "";
    let bytes = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) return text + decoder.decode();
            bytes += value.byteLength;
            if (bytes > 4 * 1024 * 1024) throw other("Trang vượt giới hạn đọc 4 MB.");
            text += decoder.decode(value, { stream: true });
        }
    } catch (error) {
        if (error instanceof MoodleError) throw error;
        throw new MoodleError({ code: "temporary", message: "Kết nối bị gián đoạn khi đọc trang UIT." });
    } finally {
        void reader.cancel().catch(() => {});
    }
}

async function inspectStart(response: Response, expectedName: string, mime: string): Promise<void> {
    const reader = response.body?.getReader();
    if (!reader) return;
    try {
        const decoder = new TextDecoder();
        let prefix = "";
        while (prefix.length < 1024) {
            const { value, done } = await reader.read();
            if (done) break;
            prefix += decoder.decode(value.subarray(0, 1024 - prefix.length), { stream: true });
        }
        if (/^\s*(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<form\b)/i.test(prefix)) {
            pageFrom(prefix, new URL(response.url));
            throw other("UIT trả về trang HTML thay cho tài liệu.");
        }
        if ((mime === "application/pdf" || /\.pdf$/i.test(expectedName)) && !prefix.includes("%PDF-")) {
            throw other("Nội dung tải về thiếu phần đầu của tệp PDF.");
        }
    } catch (error) {
        if (error instanceof MoodleError) throw error;
        throw new MoodleError({ code: "temporary", message: "Kết nối bị gián đoạn khi kiểm tra tệp." });
    } finally {
        void reader.cancel().catch(() => {});
    }
}

function safeOriginRedirect(url: URL): void {
    if (!sitePath(url)) throw new MoodleError(authentication);
}

async function loadPage(path: string): Promise<Page> {
    const response = await request(new URL(path.startsWith("/") ? SITE + path : path));
    const url = new URL(response.url);
    safeOriginRedirect(url);
    return pageFrom(await readHtml(response), url);
}

async function dashboard(): Promise<Page & { account: string }> {
    const page = await loadPage("/my/");
    if (!page.account) throw other("Không xác nhận được tài khoản UIT từ trang tổng quan.");
    return { ...page, account: page.account };
}

export async function readSession(): Promise<Session> {
    const page = await dashboard();
    const name = label(page.root.querySelector(".usermenu .usertext, .logininfo a[href*='/user/profile.php']"));
    return { account: page.account, handle: name || undefined };
}

function requireAccount(page: Page, account: string): void {
    if (page.account && page.account !== account) throw new MoodleError(accountChanged);
}

function label(node: Element | null | undefined): string {
    return (node?.textContent || "").replace(/\s+/g, " ").trim();
}

function htmlLabel(input: string): string {
    const template = document.createElement("template");
    template.innerHTML = input;
    return (template.content.textContent || "").replace(/\s+/g, " ").trim();
}

const courseOverview = ".block_myoverview, [data-region=myoverview]";

export async function listCourses(account: string): Promise<CourseList> {
    const home = await dashboard();
    requireAccount(home, account);
    let page: Page = home;
    if (!home.root.querySelector(courseOverview)) {
        try {
            page = await loadPage("/my/courses.php");
            requireAccount(page, account);
        } catch (error) {
            if (!(error instanceof MoodleError) || error.problem.code !== "missing") throw error;
        }
    }
    const courses = new Map<string, Course>();
    const overview = page.root.querySelector(courseOverview);
    if (overview && (page.sesskey || home.sesskey)) {
        const method = "core_course_get_enrolled_courses_by_timeline_classification";
        const endpoint = new URL(SITE + "/lib/ajax/service.php");
        endpoint.search = new URLSearchParams({ sesskey: (page.sesskey || home.sesskey)!, info: method }).toString();
        try {
            let offset = 0;
            while (offset < 5000) {
                const response = await request(endpoint, {
                    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify([{ index: 0, methodname: method, args: {
                        classification: "allincludinghidden", offset, limit: 48, sort: "fullname",
                    } }]),
                });
                const payload = (await response.json())?.[0];
                if (payload?.error && /invalidsesskey|requirelogin/i.test(payload.exception?.errorcode || "")) {
                    throw new MoodleError(authentication);
                }
                const rows = payload?.data?.courses;
                const next = Number(payload?.data?.nextoffset);
                if (payload?.error || !Array.isArray(rows)) throw other("Nguồn phân trang Moodle chưa đọc được.");
                for (const row of rows) {
                    if (!/^[1-9]\d*$/.test(String(row?.id)) || typeof row.fullname !== "string") continue;
                    const id = String(row.id);
                    courses.set(id, { id, name: htmlLabel(row.fullname), code: typeof row.shortname === "string" ? htmlLabel(row.shortname) : undefined });
                }
                if (!rows.length) return { courses: [...courses.values()] };
                if (!Number.isSafeInteger(next) || next <= offset) throw other("Nguồn môn trả lại trang đã đọc.");
                offset = next;
            }
            return { courses: [...courses.values()], partial: "Đã đạt giới hạn phân trang môn học. Hãy thử quét lại." };
        } catch (error) {
            if (error instanceof MoodleError && ["auth", "account"].includes(error.problem.code)) throw error;
            readCourseLinks(overview, page.url, courses);
            return { courses: [...courses.values()], partial: "Chỉ đọc được một phần danh sách môn. Hãy thử quét lại." };
        }
    }

    const todo: Page[] = [page];
    const seen = new Set([page.url.href]);
    for (let index = 0; index < todo.length; index++) {
        const current = todo[index];
        const region = current.root.querySelector(courseOverview) ?? current.root.querySelector(main);
        if (!region) continue;
        readCourseLinks(region, current.url, courses);
        for (const link of region.querySelectorAll("a[rel=next][href], .pagination a[href], a[data-action=loadmore][href]")) {
            const next = webUrl(link.getAttribute("href") || "", current.url.href);
            if (!next || !sitePath(next) || next.pathname !== page.url.pathname || forbidden(next) || seen.has(next.href)) continue;
            if (seen.size >= 60) return { courses: [...courses.values()], partial: "Đã đạt giới hạn phân trang môn học." };
            seen.add(next.href);
            try {
                const child = await loadPage(next.href);
                requireAccount(child, account);
                todo.push(child);
            } catch (error) {
                if (error instanceof MoodleError && ["auth", "account"].includes(error.problem.code)) throw error;
                return { courses: [...courses.values()], partial: "Một trang danh sách môn chưa đọc được. Hãy thử quét lại." };
            }
        }
    }
    return { courses: [...courses.values()], partial: "Danh sách này lấy từ HTML. Hãy đối chiếu với danh sách môn trên UIT." };
}

function readCourseLinks(region: Element, base: URL, courses: Map<string, Course>): void {
    for (const link of region.querySelectorAll("a[href]")) {
        const id = courseId(webUrl(link.getAttribute("href") || "", base.href));
        const name = label(link);
        if (id && name && !courses.has(id)) courses.set(id, { id, name });
    }
}

function isSection(url: URL, course: Course): boolean {
    if (sitePath(url) === "/course/view.php") return courseId(url) === course.id && url.searchParams.has("section");
    return sitePath(url) === "/course/section.php" && /^[1-9]\d*$/.test(url.searchParams.get("id") || "");
}

function readable(url: URL, course: Course, download = false): boolean {
    return !forbidden(url) && (isSection(url, course) || modView.test(sitePath(url)) || !!fileParts(url)
        || (/\/(?:download|downloads|files|documents)(?:\/|$)/i.test(sitePath(url)) && !/\.php$/i.test(sitePath(url)))
        || (!/^\/(?:mod|course|calendar|lib|my)\//.test(sitePath(url)) && (fileExtension.test(sitePath(url)) || download)));
}

function previewTarget(url: URL): URL | undefined {
    if (!/(?:pdfjs|\/viewer(?:\.html?|\.php)?$)/i.test(sitePath(url))) return;
    return webUrl(url.searchParams.get("file") || url.searchParams.get("url") || "", url.href);
}

async function inspect(url: URL, title: string, account: string): Promise<Inspection> {
    const response = await request(url);
    const final = new URL(response.url);
    if (!sitePath(final)) {
        void response.body?.cancel().catch(() => {});
        return { kind: "external", url: final.href };
    }
    if (forbidden(final)) {
        void response.body?.cancel().catch(() => {});
        throw other("UIT chuyển sang một trang ngoài phạm vi tài liệu.");
    }
    const mime = mediaType(response.headers.get("content-type"));
    const disposition = response.headers.get("content-disposition") || "";
    const originalName = dispositionName(disposition);
    const parts = fileParts(final);
    const expectedName = parts?.at(-1) || decode(final.pathname.split("/").at(-1) || "");
    const attachment = /^\s*attachment(?:\s*;|$)/i.test(disposition) && !!originalName;
    const explicit = !!parts || attachment || fileExtension.test(expectedName);
    const downloadable = explicit || /^application\/(?:pdf|octet-stream|zip|x-zip|vnd\.)|^(?:image|audio|video)\//.test(mime);
    const unknownMime = !mime || mime === "application/octet-stream";
    if (htmlType(mime) || !downloadable) {
        const html = await readHtml(response);
        const page = pageFrom(html, final);
        requireAccount(page, account);
        const errors = page.root.querySelector(".errorcode, .errormessage, [data-rel=error], .alert-danger");
        if (errors) throw new MoodleError({ code: "denied", message: "Trang UIT báo lỗi hoặc tài liệu chưa mở quyền." });
        if (!htmlType(mime) || !(/\.x?html?$/i.test(originalName || expectedName) && (parts || attachment))) return { kind: "page", page };
    } else await inspectStart(response, originalName || expectedName, mime);
    const name = originalName || repairFileName(parts || fileExtension.test(expectedName) ? expectedName : title || "Tài liệu");
    const nameFormat = format(name);
    const mimeFormat = format("", mime);
    const officeZip = mimeFormat === "ZIP" && ["Word", "Excel", "PowerPoint"].includes(nameFormat);
    if ((!unknownMime && nameFormat === "PDF" && mime !== "application/pdf")
        || (!unknownMime && mimeFormat !== "Khác" && !["Khác", "Chưa xác định"].includes(nameFormat) && mimeFormat !== nameFormat && !officeZip)) {
        throw other("Kiểu nội dung UIT trả về không khớp với tên tài liệu.");
    }
    return { kind: "file", file: { url: final.href, name, mime, version: fileVersion(final, response.headers.get("etag")) } };
}

export async function probe(file: FileInfo, account: string): Promise<FileInfo> {
    const url = uitUrl(file.url);
    if (!url || forbidden(url)) throw other("Đường dẫn tải nằm ngoài nội dung UIT được hỗ trợ.");
    const target = await inspect(url, file.name, account);
    if (target.kind !== "file") throw other("Liên kết hiện trả về trang xem hoặc chuyển sang một website khác.");
    if (fileKey(target.file.url) !== fileKey(file.url)
        || (target.file.name !== file.name && target.file.name !== repairFileName(file.name))
        || format(target.file.name, target.file.mime) !== format(file.name, file.mime)
        || (file.version && target.file.version !== file.version)) {
        throw other("Tài liệu đã thay đổi. Hãy quét lại môn.");
    }
    return target.file;
}

type Candidate = { url: URL; title: string; sections: string[]; download: boolean; paging: boolean };

function candidates(page: Page, course: Course, home: boolean): Candidate[] {
    const region = page.root.querySelector(main);
    if (!region) return [];
    const mod = modView.exec(sitePath(page.url))?.[1];
    let contentRoots: Element[] = [region];
    if (mod === "assign") {
        contentRoots = [...region.querySelectorAll("div.activity-description, .assignintro, #intro, [data-region=activity-information]")];
    } else if (mod === "page" || mod === "book") {
        const body = [...region.querySelectorAll("[role=main] .box.generalbox, .book_content, .activity-description, #intro")];
        if (body.length) contentRoots = body;
    }
    const hits = new Set(contentRoots.flatMap(root => [...root.querySelectorAll("a[href], object[data], iframe[src], embed[src]")]));
    if (mod === "book") {
        for (const toc of page.root.querySelectorAll(".book_toc a[href]")) hits.add(toc);
    }
    const result: Candidate[] = [];
    for (const node of hits) {
        if (node.closest(ignored) && !node.closest(".pagination, .book_toc")) continue;
        const raw = node.getAttribute("href") || node.getAttribute("data") || node.getAttribute("src") || "";
        const url = webUrl(raw, page.url.href);
        if (!url || forbidden(url)) continue;
        const paging = isSection(url, course) || !!node.closest(".pagination, .book_toc") || node.getAttribute("rel") === "next";
        if (sitePath(url) === "/course/view.php" && !isSection(url, course)) continue;
        if (sitePath(url) && url.pathname === page.url.pathname && url.searchParams.get("id") !== page.url.searchParams.get("id")
            && !home && mod && !paging) continue;
        const section = node.closest("li.section, section[data-sectionid], [data-for=section]");
        const heading = section?.querySelector(":scope > .sectionname, :scope > .content > .sectionname, :scope .sectionname, :scope h2, :scope h3");
        const sectionName = home && !section?.matches("#section-0, [data-sectionnum='0']") ? label(heading) : "";
        const activity = node.closest("li.activity, [data-for=cmitem]");
        const activityName = node.closest(".activity-description, .activity-altcontent, [data-region=activity-description], .foldertree")
            ? label(activity?.querySelector(".instancename, [data-activityname]")) : "";
        result.push({
            url, title: label(node.querySelector(".instancename, .fp-filename") || node) || node.getAttribute("title") || decode(url.pathname.split("/").at(-1) || url.host),
            sections: [sectionName, activityName].filter(Boolean), download: node.hasAttribute("download"), paging,
        });
    }
    return result;
}

export async function scanCourse(
    account: string, course: Course, onProgress: (fraction: number, name?: string) => Promise<void>,
): Promise<Scan> {
    const scan: Scan = { course, entries: [], issues: [] };
    const cache = new Map<string, Promise<Inspection>>();
    const entryKeys = new Set<string>();
    let reportedPercent = 0;
    function add(entry: Entry): boolean {
        const key = JSON.stringify([entry.kind, entry.url, entry.sections, entry.source]);
        if (entryKeys.has(key)) return false;
        entryKeys.add(key);
        scan.entries.push(entry);
        return true;
    }
    async function visitAll(
        targets: Candidate[], prefix: string[], source: string, ancestors: Set<string>, start: number, end: number,
    ): Promise<void> {
        let from = start;
        for (const [index, target] of targets.entries()) {
            const to = index + 1 === targets.length ? end : start + (end - start) * ((index + 1) / targets.length);
            const name = await visit(target, [...prefix, ...target.sections], source, ancestors, from, to);
            const percent = Math.ceil(100 * to);
            if (name || percent > reportedPercent) {
                reportedPercent = percent;
                await onProgress(to, name);
            }
            from = to;
        }
    }
    async function visit(
        target: Candidate, sections: string[], source: string, ancestors: Set<string>, start: number, end: number,
    ): Promise<string | undefined> {
        const base = { title: target.title, sections, source, url: target.url.href };
        const url = previewTarget(target.url) || new URL(target.url);
        if (!sitePath(url)) {
            add({ ...base, kind: "external", url: url.href });
            return;
        }
        if (!readable(url, course, target.download)) {
            add({ ...base, kind: "manual", reason: "Chưa hỗ trợ kiểu hoạt động hoặc đường dẫn này." });
            return;
        }
        if (sitePath(url) === "/mod/url/view.php") {
            url.searchParams.delete("redirect");
            url.searchParams.set("forceview", "1");
        }
        const key = url.href;
        if (ancestors.has(key)) return;
        if (ancestors.size >= 12 || cache.size >= 160 || scan.entries.length >= 1600) {
            const reason = "Đã đạt giới hạn quét nhánh.";
            if (!scan.issues.some(issue => issue.reason === reason)) scan.issues.push({ reason, url: source });
            return;
        }
        try {
            const pending = cache.get(key) ?? inspect(url, target.title, account);
            cache.set(key, pending);
            const result = await pending;
            if (result.kind === "file") {
                const nested = folderParts(new URL(result.file.url));
                const added = add({ ...base, kind: "file", sections: [...sections, ...nested], file: result.file, url: result.file.url });
                if (added && format(result.file.name, result.file.mime) !== "Chưa xác định") return result.file.name;
            } else if (result.kind === "external") {
                add({ ...base, kind: "external", url: result.url });
            } else {
                const child = result.page;
                const childCandidates = candidates(child, course, false);
                if (childCandidates.length === 0) {
                    add({ ...base, kind: "manual", reason: "Trang xem chưa cung cấp đích tải đọc được." });
                }
                const heading = label(child.root.querySelector("[role=main] h2, .page-header-headings h1, main h1"));
                const isWrapper = /^\/mod\/(resource|url)\/view\.php$/.test(sitePath(url));
                const title = isSection(url, course) ? heading || target.title : target.title || heading;
                const prefix = isWrapper || (target.paging && !isSection(url, course)) || title === sections.at(-1)
                    ? sections : [...sections, title].filter(Boolean);
                const nextAncestors = new Set([...ancestors, key, child.url.href]);
                await visitAll(childCandidates, prefix, child.url.href, nextAncestors, start, end);
            }
        } catch (error) {
            const problem = error instanceof MoodleError ? error.problem : { code: "other", message: "Không đọc được nhánh tài liệu." };
            if (problem.code === "account") throw error;
            add({ ...base, kind: "manual", reason: problem.message });
            scan.issues.push({ reason: problem.message, url: base.url });
            if (problem.code === "auth") throw error;
        }
    }

    const rootUrl = courseUrl(course.id);
    try {
        const root = await loadPage(rootUrl);
        requireAccount(root, account);
        if (!root.root.querySelector(main)) throw other("Không tìm thấy vùng nội dung của môn học.");
        if (courseId(root.url) !== course.id || root.root.querySelector(".errormessage, [data-rel=error]")) {
            throw other("UIT chưa mở nội dung cho môn đã chọn.");
        }
        const title = label(root.root.querySelector(".page-header-headings h1, [role=main] h1, main h1"));
        if (!course.name && title) scan.course = { ...course, name: title };
        await visitAll(candidates(root, course, true), [], root.url.href, new Set([root.url.href]), 0, 1);
    } catch (error) {
        if (error instanceof MoodleError && error.problem.code === "account") throw error;
        const reason = error instanceof Error ? error.message : "Không đọc được môn.";
        if (!scan.issues.some(issue => issue.reason === reason)) scan.issues.push({ reason, url: rootUrl });
    }
    return scan;
}
