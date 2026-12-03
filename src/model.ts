export const DEFAULT_SITE = "https://courses.uit.edu.vn";
export let SITE = DEFAULT_SITE;
export let ORIGIN = new URL(SITE).origin;
export let LOGIN = SITE + "/login/index.php";

export function setSite(site: string): void {
    SITE = site;
    ORIGIN = new URL(site).origin;
    LOGIN = site + "/login/index.php";
}

export function sitePath(url: URL): string {
    if (url.origin !== ORIGIN) return "";
    const prefix = SITE.slice(ORIGIN.length);
    if (url.pathname === prefix) return "/";
    return url.pathname.startsWith(prefix + "/") ? url.pathname.slice(prefix.length) : "";
}

export function moodleSite(root: unknown, tab: URL): string | undefined {
    if (typeof root !== "string") return;
    if (!/^https:\/\//i.test(root)) return;
    const url = webUrl(root);
    if (url?.protocol !== "https:" || url.origin !== tab.origin || url.search || root.includes("#")) return;
    const base = url.href.replace(/\/+$/, "");
    return tab.href.split(/[?#]/)[0] === base || tab.pathname.startsWith(new URL(base + "/").pathname) ? base : undefined;
}

export type Course = { id: string; name: string; code?: string };

export function courseDisplayName(name: string, code?: string): string {
    const uitBase = "[A-Z]{2,}\\d{3}";
    const section = "(?:\\.[A-Z]\\d+)?";
    const base = code?.match(new RegExp("^(" + uitBase + ")" + section + "$", "i"))?.[1];
    const escapedCode = code?.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
    const token = base ? base + section : escapedCode || uitBase + section;
    const separator = "\\s*[-–—·:]\\s*";
    const afterPrefix = code ? "(?:" + separator + "|\\s+|$)" : separator;
    const edges = new RegExp("^" + token + afterPrefix + "|" + separator + token + "$", "gi");
    return name.trim().replace(edges, "").trim();
}

export type Session = { account: string; handle?: string };
export type Issue = { reason: string; url: string };
export type CourseList = { courses: Course[]; partial?: string };
export type FileInfo = { url: string; name: string; mime: string; version?: string };
export type Entry = {
    kind: "file" | "external" | "manual";
    title: string;
    sections: string[];
    source: string;
    url: string;
    reason?: string;
    file?: FileInfo;
    path?: string;
    missing?: boolean;
    sync?: "Mới" | "Đã đổi" | "Không đổi" | "Chưa xác định";
};
export type Scan = { course: Course; entries: Entry[]; issues: Issue[] };
export type ErrorCode = "auth" | "account" | "denied" | "missing" | "temporary" | "other";
export type Problem = { code: ErrorCode; message: string; retryAt?: number };
export type Result<T> = { ok: true; value: T } | { ok: false; problem: Problem };

export function webUrl(input: string, base = ORIGIN): URL | undefined {
    if (!input.trim() || input.trim().startsWith("#")) return;
    try {
        const url = new URL(input, base);
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
        url.hash = "";
        return url;
    } catch {
        return;
    }
}

export function uitUrl(input: string): URL | undefined {
    const url = webUrl(input);
    return url && sitePath(url) ? url : undefined;
}

export function courseId(url?: URL): string | undefined {
    const id = url?.searchParams.get("id");
    return url && sitePath(url) === "/course/view.php" && id && /^[1-9]\d*$/.test(id)
        ? id : undefined;
}

export function courseUrl(id: string): string {
    return SITE + "/course/view.php?id=" + encodeURIComponent(id);
}

export function decode(text: string): string {
    try { return decodeURIComponent(text); } catch { return text; }
}

export function fileParts(url: URL): string[] | undefined {
    if (!/^\/pluginfile\.php(?:\/|$)/.test(sitePath(url))) return;
    const path = sitePath(url).slice("/pluginfile.php".length) || url.searchParams.get("file") || "";
    const parts = path.split("/").filter(Boolean).map(decode);
    if (!/^\d+$/.test(parts[0] || "")) return;
    const [, component, area] = parts;
    if (area === "intro" || (component === "mod_assign" && area === "introattachment")
        || (["mod_resource", "mod_folder", "mod_page"].includes(component) && area === "content")
        || (component === "mod_book" && area === "chapter")
        || (component === "course" && area === "section")) return parts;
}

export function loginUrl(url: URL): boolean {
    return url.origin === ORIGIN && /^\/(login|auth)(\/|$)/.test(sitePath(url));
}

export function forbidden(url: URL): boolean {
    if (url.origin !== ORIGIN) return false;
    return loginUrl(url) || /^\/(user|grade|admin|message|enrol|badges|report|mod\/assign\/submission)(\/|$)/.test(sitePath(url))
        || /^\/(?:draftfile|webservice\/pluginfile|tokenpluginfile)\.php/.test(sitePath(url))
        || (/^\/pluginfile\.php(?:\/|$)/.test(sitePath(url)) && !fileParts(url))
        || [...url.searchParams.keys()].some(key => /^(?:sesskey|token|action|edit|delete|confirm|submissionid|userid|attempt|try)$/i.test(key));
}

export function mediaType(header: string | null): string {
    return (header || "").split(";")[0].trim().toLowerCase();
}

export function htmlType(mime: string): boolean {
    return mime === "text/html" || mime === "application/xhtml+xml";
}

export type Format = "PDF" | "Word" | "PowerPoint" | "Excel" | "ZIP" | "Khác" | "Chưa xác định";
export function format(name: string, mime = ""): Format {
    if (/^application\/pdf$/.test(mime) || /\.pdf$/i.test(name)) return "PDF";
    if (/msword|wordprocessingml|ms-word/.test(mime) || /\.(docx?|docm|odt)$/i.test(name)) return "Word";
    if (/powerpoint|presentationml/.test(mime) || /\.(pptx?|pptm|ppsx?|odp)$/i.test(name)) return "PowerPoint";
    if (/ms-excel|spreadsheetml/.test(mime) || /\.(xlsx?|xlsm|ods)$/i.test(name)) return "Excel";
    if (/^application\/(x-)?zip(-compressed)?$/.test(mime) || /\.zip$/i.test(name)) return "ZIP";
    return /\.[a-z0-9]{1,10}$/i.test(name) || (mime && mime !== "application/octet-stream") ? "Khác" : "Chưa xác định";
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const windows1252 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

export function repairFileName(name: string): string {
    if (!/[\u00c2-\u00f4]/.test(name)) return name;
    // Legacy filename headers can expose UTF-8 bytes as Latin-1 or Windows-1252 characters.
    const bytes = Array.from(name, character => {
        const code = character.charCodeAt(0);
        if (code <= 0xff) return code;
        const index = windows1252.indexOf(character);
        return index < 0 ? -1 : 0x80 + index;
    });
    if (bytes.includes(-1)) return name;
    try { return utf8.decode(Uint8Array.from(bytes)); } catch { return name; }
}

export function dispositionName(header: string): string {
    const unicode = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i.exec(header)?.[1];
    if (unicode) return decode(unicode.trim());
    const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header);
    return repairFileName((plain?.[1]?.replace(/\\(["\\])/g, "$1") || plain?.[2] || "").trim());
}

export function fileKey(input: string): string {
    const url = new URL(input);
    const parts = fileParts(url);
    if (parts) {
        if (parts[1] === "mod_resource" && parts[2] === "content" && parts.length >= 5) parts[3] = "revision";
        return SITE + "/pluginfile.php/" + parts.map(encodeURIComponent).join("/");
    }
    url.searchParams.delete("forcedownload");
    url.searchParams.sort();
    return url.href;
}

export function fileVersion(url: URL, etag: string | null): string | undefined {
    if (etag && /^"[^"]+"$/.test(etag)) return "etag:" + etag;
    const parts = fileParts(url);
    if (parts?.[1] === "mod_resource" && parts[2] === "content" && /^\d+$/.test(parts[3]) && parts.length >= 5) {
        return "revision:" + parts[3];
    }
}

export function downloadKey(file: FileInfo): string {
    return JSON.stringify([fileKey(file.url), file.version || ""]);
}

export function duplicateName(name: string): string {
    return name.normalize("NFC").toLowerCase().replace(/(?: ?\([1-9]\d*\))+(?=\.(?:tar\.)?[^.]+$|$)/, "");
}

export function folderParts(url: URL): string[] {
    const parts = fileParts(url);
    return parts?.[1] === "mod_folder" && parts[2] === "content" ? parts.slice(4, -1) : [];
}

export function assignPaths(scans: Scan[]): void {
    const used = new Map<string, Map<string, string>>();
    const assigned = new Map<string, string>();
    function allocate(parent: string, identity: string, name: string, limit: number, file = false): string {
        const key = JSON.stringify([parent, identity]);
        const prior = assigned.get(key);
        if (prior) return prior;
        const children = used.get(parent) ?? new Map<string, string>();
        used.set(parent, children);
        const clean = cleanPart(name);
        const extension = (file && /\.[a-z0-9]{1,10}$/i.exec(clean)?.[0]) || "";
        const stem = extension ? clean.slice(0, -extension.length) : clean;
        let index = 1;
        while (true) {
            const suffix = index === 1 ? "" : " (" + index + ")";
            const candidate = cleanPart(clip(stem, limit - suffix.length - extension.length) + suffix + extension);
            const folded = candidate.toLocaleLowerCase("vi");
            if (!children.has(folded)) {
                children.set(folded, identity);
                assigned.set(key, candidate);
                return candidate;
            }
            index++;
        }
    }

    for (const { course, entries } of scans) {
        const courseName = course.code && !course.name.startsWith(course.code) ? course.code + " - " + course.name : course.name;
        const root = "UIT/" + allocate("UIT", course.id, courseName, 48);
        for (const entry of entries) {
            if (!entry.file) continue;
            let parent = root;
            for (let i = 0; i < entry.sections.length; i++) {
                const section = entry.sections[i];
                const room = 139 - parent.length;
                const hasTail = i < entry.sections.length - 1;
                if (hasTail && room < 52) {
                    const tail = entry.sections.slice(i);
                    parent += "/" + allocate(parent, "tail:" + JSON.stringify(tail), tail.join(" - "), room);
                    break;
                }
                parent += "/" + allocate(parent, "section:" + section, section, Math.min(36, room));
            }
            entry.path = parent + "/" + allocate(parent, "file:" + downloadKey(entry.file), entry.file.name, 175 - parent.length, true);
        }
    }
}

function clip(value: string, limit: number): string {
    return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "").replace(/[. ]+$/, "");
}

export function cleanPart(value: string): string {
    const clean = value.normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, "_").trim().replace(/[. ]+$/, "");
    if (!clean) return "_";
    return /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(clean) ? "_" + clean : clean;
}
