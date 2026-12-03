import assert from "node:assert/strict";
import test from "node:test";
import { assignPaths, cleanPart, courseDisplayName, dispositionName, duplicateName, fileKey, fileVersion, forbidden, format, repairFileName, DEFAULT_SITE, setSite, moodleSite, courseId, courseUrl, uitUrl, ORIGIN } from "../dist/model.js";

test("Course titles remove course codes at their edges", () => {
    assert.equal(courseDisplayName("SS009.R11 - Chủ nghĩa xã hội khoa học - SS009.R1", "SS009.R11"), "Chủ nghĩa xã hội khoa học");
    assert.equal(courseDisplayName("IT008.R13 - Lập trình trực quan - IT008.R13"), "Lập trình trực quan");
    assert.equal(courseDisplayName("C++101: Lập trình C++ – C++101", "C++101"), "Lập trình C++");
    assert.equal(courseDisplayName("IT001 Đại cương - Phần 2", "IT001"), "Đại cương - Phần 2");
    assert.equal(courseDisplayName("Mạng máy tính - Phần 2", "IT001"), "Mạng máy tính - Phần 2");
});
import { browserProblem, fail, verifyDownload } from "../dist/queue.js";

const fileUrl = (ctx, revision, name) =>
    ORIGIN + "/pluginfile.php/" + ctx + "/mod_resource/content/" + revision + "/" + encodeURIComponent(name);

test("Download names match numbered copies, preserving extensions and internal numbers", () => {
    for (const name of ["Bài.pdf", "BÀI (1).PDF", "bài(2).pdf", "Bài (1) (2).pdf".normalize("NFD")]) {
        assert.equal(duplicateName(name), "bài.pdf");
    }
    assert.equal(duplicateName("readme (12)"), "readme");
    assert.equal(duplicateName("data (1).tar.gz"), "data.tar.gz");
    assert.notEqual(duplicateName("Bài (1) tuần 2.pdf"), duplicateName("Bài tuần 2.pdf"));
    assert.notEqual(duplicateName("Bài (2).docx"), duplicateName("Bài.pdf"));
});

test("P0-03 · Vietnamese, reserved names, cleaned collisions, long paths", () => {
    assert.equal(cleanPart("CON.PDF"), "_CON.PDF");
    assert.equal(cleanPart(".."), "_");
    assert.equal(cleanPart("Bài:<học> "), "Bài__học_");
    const file = (id, name, sections) => ({ kind: "file", sections, file: { url: fileUrl(id, 1, name), name, mime: "application/pdf" } });
    const scans = [
        { course: { id: "1", name: "Hệ điều hành" }, entries: [
            file(1, "Bài học?.pdf", ["Buổi 1"]),
            file(2, "Bài học*.pdf", ["Buổi 1"]),
            file(3, "Bài học?.pdf", ["Buổi 2"]),
            file(4, "😀".repeat(100) + ".pdf", Array(12).fill("Phần".repeat(30))),
        ] },
        { course: { id: "2", name: "Hệ điều hành" }, entries: [file(5, "CON.pdf", [])] },
    ];
    assignPaths(scans);
    const paths = scans.flatMap(scan => scan.entries.map(entry => entry.path));
    assert.deepEqual(paths.slice(0, 3), [
        "UIT/Hệ điều hành/Buổi 1/Bài học_.pdf",
        "UIT/Hệ điều hành/Buổi 1/Bài học_ (2).pdf",
        "UIT/Hệ điều hành/Buổi 2/Bài học_.pdf",
    ]);
    assert.ok(paths.every(path => path.length <= 176 && path.endsWith(".pdf")));
    assert.equal(paths[4], "UIT/Hệ điều hành (2)/_CON.pdf");
});

test("P1-02 · distinguish readable files and version evidence", () => {
    const first = new URL(fileUrl(10, 1, "Slide.pdf"));
    const updated = new URL(fileUrl(10, 2, "Slide.pdf") + "?forcedownload=1");
    assert.equal(fileKey(first.href), fileKey(updated.href));
    assert.notEqual(fileKey(first.href), fileKey(fileUrl(10, 1, "Other.pdf")));
    assert.notEqual(fileKey(first.href), fileKey(fileUrl(11, 1, "Slide.pdf")));
    assert.notEqual(fileVersion(first, null), fileVersion(updated, null));
    assert.equal(fileVersion(new URL(ORIGIN + "/downloads/unknown"), 'W/"1"'), undefined);
    assert.equal(format("slide", "application/pdf"), "PDF");
    assert.equal(dispositionName("attachment; filename*=UTF-8''B%C3%A0i%20%231.pdf"), "Bài #1.pdf");
    assert.equal(forbidden(new URL(ORIGIN + "/pluginfile.php/1/assignsubmission_file/submission_files/0/private.pdf")), true);
});

test("Vietnamese filenames from legacy headers and saved scans", () => {
    const name = "BÀI TẬP THỰC HÀNH WPF TUẦN 1.pdf";
    const broken = Buffer.from(name, "utf8").toString("latin1");
    assert.equal(dispositionName(`attachment; filename="${broken}"`), name);
    assert.equal(repairFileName(broken), name);
    assert.equal(repairFileName("BÃ€I Táº¬P.docx"), "BÀI TẬP.docx");
    assert.equal(repairFileName(name), name);
    assert.equal(repairFileName("Café français.pdf"), "Café français.pdf");
});

test("P1-03 · temporary retry cap, Retry-After, permanent interruption and login", () => {
    const url = fileUrl(1, 1, "test.pdf");
    const job = { file: { url, name: "test.pdf", mime: "application/pdf" }, attempts: 1, status: "active" };
    fail(job, { code: "temporary", message: "429", retryAt: 90_000 }, 1000);
    assert.equal(job.status, "queued");
    assert.equal(job.nextAt, 90_000);
    job.attempts = 4;
    fail(job, browserProblem({ error: "NETWORK_TIMEOUT" }), 1000);
    assert.equal(job.status, "failed");
    job.attempts = 1;
    fail(job, browserProblem({ error: "USER_CANCELED" }), 1000);
    assert.equal(job.status, "failed");
    assert.equal(verifyDownload(job, { finalUrl: ORIGIN + "/login/index.php", mime: "text/html", state: "complete" }).code, "auth");
    assert.equal(verifyDownload(job, { finalUrl: url, mime: "text/html", state: "complete" }).code, "other");
    assert.equal(verifyDownload(job, { finalUrl: url, mime: "application/pdf", state: "complete" }), undefined);
});

test("Detect a Moodle installation under a subdirectory and keep URLs within it", () => {
    const site = "https://school.example/moodle";
    const tab = new URL(site + "/course/view.php?id=42");
    assert.equal(moodleSite(site + "/", tab), site);
    assert.equal(moodleSite("https://other.example", tab), undefined);
    assert.equal(moodleSite(site + "/other", tab), undefined);
    setSite(site);
    try {
        assert.equal(courseId(tab), "42");
        assert.equal(courseUrl("42"), tab.href);
        assert.equal(uitUrl("https://school.example/moodle2/course/view.php?id=42"), undefined);
        assert.equal(forbidden(new URL(site + "/pluginfile.php/1/mod_assign/submission_files/private.pdf")), true);
        assert.equal(fileKey(site + "/pluginfile.php/1/mod_resource/content/7/a.pdf"), site + "/pluginfile.php/1/mod_resource/content/revision/a.pdf");
    } finally { setSite(DEFAULT_SITE); }
});
