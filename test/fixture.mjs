import { createServer } from "node:http";

const course = (id, name) => ({ id, fullname: name, shortname: "IT00" + id });
const doc = (context, name, revision = 1) =>
    "/pluginfile.php/" + context + "/mod_resource/content/" + revision + "/" + encodeURIComponent(name);
const a = (href, label) => '<a href="' + href + '">' + label + "</a>";
const section = (name, contents) => '<li class="section"><h3 class="sectionname">' + name + "</h3>" + contents + "</li>";
const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
const queueFile = index => doc(500 + index, "Tệp-" + index + ".pdf");

export async function fixture() {
    const offsets = [];
    const requested = new Map();
    const signedOutFile = queueFile(1);
    const queue = { enabled: false, expired: false, loginRedirect: false, missing: false, slowMs: 1800 };
    const scan = { readme: undefined, nestedPage: undefined };
    const incremental = { revision: 1, count: 20 };
    const server = createServer(async (req, res) => {
        const url = new URL(req.url, "http://" + req.headers.host);
        const path = url.pathname;
        const account = /(?:^|;\s*)moodle=([12])(?:;|$)/.exec(req.headers.cookie || "")?.[1];
        requested.set(path, (requested.get(path) || 0) + 1);
        res.setHeader("Cache-Control", "no-store");
        if (req.headers.origin) {
            res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
            res.setHeader("Access-Control-Allow-Credentials", "true");
        }
        function html(text, status = 200) {
            res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
            res.end("<!doctype html><html><body>" + text + "</body></html>");
        }
        function page(text) {
            html('<script>M.cfg = {"userId":' + account + ', "sesskey":"FixtureKey"};</script>' +
                '<div class="usermenu"><a href="/user/profile.php?id=' + account + '">Hồ sơ mẫu</a></div>' +
                '<main id="region-main">' + text + "</main>");
        }
        if (path === "/fixture/signin") {
            queue.expired = false;
            res.setHeader("Set-Cookie", "moodle=" + (url.searchParams.get("user") === "2" ? "2" : "1") + "; Path=/; HttpOnly; SameSite=Lax");
            return html("<h1>Fixture</h1>");
        }
        if (path === "/outside") return html("<h1>Website ngoài mô phỏng</h1>");
        if (!account || queue.expired || path === "/login/index.php") {
            return html('<form id="login"><input name="logintoken"></form>');
        }
        if (path === "/my/" || path === "/my/courses.php") return page('<div class="block_myoverview" data-grouping="inprogress"></div>');
        if (path === "/lib/ajax/service.php") {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const [{ methodname, args }] = JSON.parse(Buffer.concat(chunks));
            if (methodname !== "core_course_get_enrolled_courses_by_timeline_classification" || args.classification !== "allincludinghidden") {
                res.writeHead(400).end();
                return;
            }
            offsets.push(args.offset);
            const courses = account === "2" ? [course(4, "Môn của tài khoản B")] : [
                { ...course(1, "IT001.R13 - Hệ điều hành - IT001.R1"), shortname: "IT001.R13" },
                course(2, "Hệ điều hành"), course(3, "Đồng bộ"),
            ];
            res.setHeader("content-type", "application/json");
            const rows = courses.slice(args.offset, args.offset + 1);
            return res.end(JSON.stringify([{ error: false, data: { courses: rows, nextoffset: args.offset + rows.length } }]));
        }
        if (path === "/course/view.php") {
            const id = url.searchParams.get("id");
            if (id === "1") return page(
                "<h1>Hệ điều hành</h1>" + a(doc(11, "Tổng quan.pdf"), "Tổng quan") +
                a(doc(15, "readme.txt"), "Ghi chú") + a(doc(16, "unknown"), "Tệp chưa rõ định dạng") +
                section("Buổi 1", a("/mod/folder/view.php?id=11", "Bài đọc") + a(doc(12, "slide.pdf"), "Slide") +
                    a(doc(13, "CON?.pdf"), "Tên Windows") + a("/mod/assign/view.php?id=11", "Đề bài")) +
                section("Buổi 2", a(doc(14, "slide.pdf"), "Slide") + a("/mod/resource/view.php?id=12", "Trang xem trước")) +
                section("Trao đổi",
                    a("https://example.org/slides", "Liên kết ngoài") + a("/mod/forum/view.php?id=11", "Hoạt động lạ") +
                    a("/mod/url/view.php?id=19", "Chuyển hướng ra ngoài")),
            );
            if (id === "2") return page("<h1>Hệ điều hành</h1>" +
                Array.from({ length: 30 }, (_, index) => a(queueFile(index), "Tệp " + index)).join(""));
            if (id === "3") return page("<h1>Đồng bộ</h1>" + Array.from({ length: incremental.count }, (_, index) =>
                a(doc(700 + index, "Đồng bộ " + index + ".pdf", index === 0 ? incremental.revision : 1), "Tài liệu " + index),
            ).join(""));
            return page("<h1>Môn của tài khoản B</h1>");
        }
        if (path === "/mod/folder/view.php") return page(
            '<div class="foldertree">' + a("/pluginfile.php/20/mod_folder/content/0/Tuan%201/Phan%202/notes.pdf", "Ghi chú") +
            a("/mod/page/view.php?id=29", "Trang nội dung") + "</div>",
        );
        if (path === "/mod/page/view.php") {
            await scan.nestedPage;
            return page('<div class="book_content">' + a("/mod/folder/view.php?id=11", "Vòng") + "</div>");
        }
        if (path === "/mod/assign/view.php") return page(
            '<div class="activity-description">' + a("/downloads/baitap", "Xem ở đây") + "</div>" +
            '<table class="submissionstatustable"><tr><td>' + a("/pluginfile.php/77/assignsubmission_file/submission_files/0/private.pdf", "Bài nộp cá nhân") +
            '</td></tr></table><form>' + a("/mod/assign/view.php?id=11&action=editsubmission", "Sửa bài") + "</form>",
        );
        if (path === "/mod/resource/view.php") return page('<object data="/pdfjs/web/viewer.html?file=' +
            encodeURIComponent(doc(12, "slide.pdf")) + '"></object>');
        if (path === "/mod/url/view.php") {
            if (url.searchParams.get("forceview") !== "1") return res.writeHead(400).end();
            const outside = "http://localhost:" + server.address().port + "/outside";
            return res.writeHead(302, { Location: outside }).end();
        }
        if (path === doc(15, "readme.txt") || path === doc(16, "unknown")) {
            if (path === doc(15, "readme.txt")) await scan.readme;
            return res.writeHead(200, { "content-type": path.endsWith(".txt") ? "text/plain" : "application/octet-stream" })
                .end("Nội dung mẫu");
        }
        if (path === "/downloads/baitap" || path.startsWith("/pluginfile.php/")) {
            if (queue.enabled && path === signedOutFile && requested.get(path) === 3 && !queue.loginRedirect) {
                queue.expired = true;
                queue.loginRedirect = true;
                return res.writeHead(302, { Location: "/login/index.php" }).end();
            }
            if (queue.missing && path === queueFile(2)) return html("<p>Thiếu tài liệu</p>", 404);
            const size = queue.enabled && path === queueFile(0) ? 128 * 1024 : pdf.length;
            const body = size > pdf.length ? Buffer.concat([pdf, Buffer.alloc(size - pdf.length, 32)]) : pdf;
            const disposition = path === "/downloads/baitap" ? "attachment; filename*=UTF-8''%C4%90%E1%BB%81%20b%C3%A0i.pdf"
                : path === doc(11, "Tổng quan.pdf") ? 'attachment; filename="' + Buffer.from("Tổng quan.pdf").toString("latin1") + '"'
                : "attachment";
            res.writeHead(200, { "content-type": "application/pdf", "content-disposition": disposition, "content-length": size });
            if (size > pdf.length) {
                res.write(body.subarray(0, 4096));
                const timer = setTimeout(() => res.end(body.subarray(4096)), queue.slowMs);
                res.on("close", () => clearTimeout(timer));
            } else res.end(body);
            return;
        }
        return html("<h1>Không tìm thấy</h1>", 404);
    });
    await new Promise(resolve => server.listen(0, resolve));
    return {
        origin: "http://127.0.0.1:" + server.address().port,
        offsets, requested, queue, incremental, scan,
        close: () => { server.closeAllConnections(); server.close(); },
    };
}
