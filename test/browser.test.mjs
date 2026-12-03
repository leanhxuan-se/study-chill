import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fixture } from "./fixture.mjs";

async function until(check, message, timeout = 12_000) {
    const stop = Date.now() + timeout;
    while (Date.now() < stop) {
        const result = await check();
        if (result) return result;
        await delay(125);
    }
    assert.fail(message);
}

async function launch(executable, profile) {
    const browser = spawn(executable, [
        "--headless=new", "--disable-background-networking", "--no-first-run", "--no-default-browser-check",
        "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--user-data-dir=" + profile,
        "--disable-features=DownloadBubble,Translate,BraveRewards",
    ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], windowsHide: true });
    const exited = once(browser, "exit");
    let stderr = "";
    browser.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
    await once(browser, "spawn");
    let id = 0;
    let residual = "";
    const pending = new Map();
    browser.stdio[4].setEncoding("utf8").on("data", data => {
        const messages = (residual + data).split("\0");
        residual = messages.pop();
        for (const chunk of messages) {
            const message = JSON.parse(chunk);
            pending.get(message.id)?.(message);
        }
    });
    function call(method, params = {}, sessionId) {
        const request = { id: ++id, method, params, sessionId };
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(request.id);
                reject(new Error(method + " timed out. " + stderr));
            }, 70_000);
            pending.set(request.id, response => {
                clearTimeout(timer);
                pending.delete(request.id);
                if (response.error) reject(new Error(method + " · " + response.error.message));
                else resolve(response.result);
            });
            browser.stdio[3].write(JSON.stringify(request) + "\0");
        });
    }
    return {
        call,
        async close() {
            void call("Browser.close").catch(() => {});
            await Promise.race([exited, delay(3000)]);
            if (browser.exitCode === null && browser.signalCode === null) browser.kill();
            await exited;
        },
    };
}

const executable = process.env.UIT_TEST_BROWSER;
test("Chromium · toolbar popup, P0-01/02/03/04, P1-01/02, TK-01", { skip: !executable, timeout: 150_000 }, async t => {
    const f = await fixture();
    const temp = await realpath(tmpdir());
    const root = await mkdtemp(join(temp, "uit-browser-"));
    let client;
    t.after(async () => {
        try { await client?.close(); } finally {
            f.close();
            const target = await realpath(root);
            assert.equal(dirname(target), temp);
            assert.ok(target.startsWith(join(temp, "uit-browser-")));
            await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
        }
    });
    const extension = join(root, "extension");
    const downloads = join(root, "downloads");
    const profile = join(root, "profile");
    await mkdir(downloads);
    await mkdir(join(profile, "Default"), { recursive: true });
    await writeFile(join(profile, "Default", "Preferences"), JSON.stringify({
        download: { default_directory: downloads, directory_upgrade: true, prompt_for_download: false },
    }));
    await cp(resolve("dist"), extension, { recursive: true });
    const model = join(extension, "model.js");
    await writeFile(model, (await readFile(model, "utf8")).replace('"https://courses.uit.edu.vn"', JSON.stringify(f.origin)));
    const manifestPath = join(extension, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(manifest.name, "StudyChill");
    assert.equal(manifest.action.default_title, "StudyChill");
    manifest.host_permissions = ["http://127.0.0.1/*", "https://school.example/*"];
    await writeFile(manifestPath, JSON.stringify(manifest));

    client = await launch(executable, profile);
    const { call } = client;
    const { id } = await call("Extensions.loadUnpacked", { path: extension });
    const popup = "chrome-extension://" + id + "/popup.html";
    async function attach(url, targetId) {
        targetId ??= (await call("Target.createTarget", { url })).targetId;
        const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
        const evaluate = async expression => {
            const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "Runtime.evaluate failed");
            return result.result.value;
        };
        await until(() => evaluate("document.readyState === 'complete' && location.href === " + JSON.stringify(url)), "Page didn't load");
        return { evaluate, sessionId, close: () => call("Target.closeTarget", { targetId }) };
    }
    const session = await attach(f.origin + "/fixture/signin");
    const { targetInfos } = await call("Target.getTargets", { filter: [{ type: "tab" }] });
    const tab = targetInfos.find(target => target.url === f.origin + "/fixture/signin");
    assert.ok(tab, "Fixture tab not found");
    async function openToolbar() {
        await call("Extensions.triggerAction", { id, targetId: tab.targetId });
        const popupTarget = await until(async () => {
            const { targetInfos } = await call("Target.getTargets", { filter: [{}] });
            return targetInfos.find(target => target.url === popup)?.targetId;
        }, "Toolbar popup did not open");
        return attach(popup, popupTarget);
    }
    const toolbar = await openToolbar();
    await until(() => toolbar.evaluate("!document.querySelector('#download-setup').hidden"), "Download setup did not open");
    assert.deepEqual(await toolbar.evaluate(`({
        appHidden: document.querySelector("#app").hidden,
        finishDisabled: document.querySelector("#finish-download-setup").disabled
    })`), { appHidden: true, finishDisabled: true });
    const viewport = await until(async () => {
        const size = await toolbar.evaluate("({width: innerWidth, content: document.documentElement.scrollWidth})");
        return size.width === 420 && size;
    }, "Toolbar popup did not reach 420 px");
    assert.ok(viewport.content <= viewport.width, JSON.stringify(viewport));
    t.diagnostic("Toolbar popup: " + viewport.width + " px without horizontal overflow.");
    await toolbar.close();
    let panel = await attach(popup);
    async function openDownloadSettings() {
        await panel.evaluate("document.querySelector('#open-download-settings').click()");
        const settings = await until(async () => {
            const { targetInfos } = await call("Target.getTargets");
            return targetInfos.find(target => /^(chrome|brave):\/\/settings\/downloads\/?$/.test(target.url));
        }, "Download settings tab did not open");
        await call("Target.closeTarget", { targetId: settings.targetId });
    }
    await until(() => panel.evaluate("!document.querySelector('#download-setup').hidden"), "Setup skipped without confirmation");
    await openDownloadSettings();
    await panel.evaluate("document.querySelector('#confirm-download-settings').click()");
    assert.equal(await panel.evaluate("document.querySelector('#app').hidden"), true);
    await panel.evaluate("document.querySelector('#finish-download-setup').click()");
    await until(() => panel.evaluate("!document.querySelector('#app').hidden && document.querySelector('#download-setup').hidden"), "Confirmation did not unlock the popup");
    await until(() => panel.evaluate("chrome.storage.local.get('account:1').then(data => data['account:1']?.courseList.courses.length > 0)"), "Confirmation did not scan courses");
    await panel.close();
    panel = await attach(popup);
    await until(() => panel.evaluate("!document.querySelector('#app').hidden && document.querySelector('#download-setup').hidden"), "Confirmation was not saved after reopening");
    t.diagnostic("Download setup opened browser settings and gated first use until confirmation.");
    const command = async (action, args = {}) => {
        const value = await panel.evaluate("chrome.runtime.sendMessage(" + JSON.stringify({ target: "worker", action, ...args }) + ")");
        assert.equal(value?.ok, true, value?.problem?.message);
        return value.value;
    };
    const state = async () => (await command("snapshot")).workspace;
    const jobs = async () => (await state()).batch;
    const settled = async () => {
        const batch = await jobs();
        return batch?.jobs.every(job => ["complete", "failed"].includes(job.status)) && batch;
    };

    await until(() => panel.evaluate("!document.querySelector('#list').disabled"), "Fixture account not detected");
    assert.deepEqual(await panel.evaluate(`({
        title: document.title,
        heading: document.querySelector('#app-title').textContent,
        libraryVisible: !document.querySelector('#library').hidden,
        activityHidden: document.querySelector('#activity').hidden,
        historyHidden: document.querySelector('#history').hidden,
        actions: [...document.querySelectorAll('.header-actions button')].map(button => button.id),
        hasNavigation: !!document.querySelector('nav, #personal')
    })`), { title: "StudyChill", heading: "StudyChill", libraryVisible: true, activityHidden: true,
        historyHidden: true, actions: ["review-download-setup", "refresh", "history-toggle"], hasNavigation: false });
    const toggleHistory = () => panel.evaluate("document.querySelector('#history-toggle').click()");
    await toggleHistory();
    await panel.evaluate("document.querySelector('#review-download-setup').click()");
    assert.deepEqual(await panel.evaluate(`({
        appHidden: document.querySelector("#app").hidden,
        setupHidden: document.querySelector("#download-setup").hidden,
        confirmationHidden: document.querySelector("#download-confirmation").hidden,
        focus: document.activeElement.id
    })`), { appHidden: true, setupHidden: false, confirmationHidden: true, focus: "open-download-settings" });
    await openDownloadSettings();
    await panel.evaluate("document.querySelector('#back-from-download-setup').click()");
    assert.equal(await panel.evaluate("!document.querySelector('#app').hidden && !document.querySelector('#history').hidden && document.querySelector('#download-setup').hidden"), true);
    await toggleHistory();
    assert.equal(await panel.evaluate("!document.querySelector('#library').hidden && document.querySelector('#history').hidden"), true);
    await panel.evaluate("document.querySelector('#refresh').click()");
    await until(() => panel.evaluate("document.querySelector('#toasts').textContent.includes('Phiên đăng nhập còn hiệu lực')"), "Search button did not check the session");
    t.diagnostic("The popup opened directly to documents and returned there from history.");
    assert.deepEqual(f.offsets.splice(0), [0, 1, 2, 3], "Automatic scan should paginate once");
    await panel.evaluate("document.querySelector('#list').click()");
    await until(() => panel.evaluate("!document.querySelector('#list').disabled"), "Course list operation did not finish");
    const displayed = await panel.evaluate("({count: document.querySelectorAll('#courses input').length, note: document.querySelector('#list-note').textContent, notice: document.querySelector('#notice').textContent})");
    assert.equal(displayed.count, 3, JSON.stringify({ displayed, offsets: f.offsets, requests: [...f.requested.entries()] }));
    assert.deepEqual(f.offsets, [0, 1, 2, 3]);
    assert.deepEqual((await state()).courseList.courses.slice(0, 2).map(course => [course.id, course.name]),
        [["1", "IT001.R13 - Hệ điều hành - IT001.R1"], ["2", "Hệ điều hành"]]);
    assert.deepEqual(await panel.evaluate("Array.from(document.querySelectorAll('#courses .course'), row => [row.querySelector('.code').textContent, row.querySelector('.cname').textContent]).slice(0, 2)"),
        [["IT001.R13", "Hệ điều hành"], ["IT002", "Hệ điều hành"]]);
    assert.equal(await panel.evaluate("document.querySelector('#activity').hidden"), true);
    let releaseReadme;
    let releaseNestedPage;
    f.scan.readme = new Promise(resolve => { releaseReadme = resolve; });
    f.scan.nestedPage = new Promise(resolve => { releaseNestedPage = resolve; });
    try {
        await panel.evaluate("document.querySelector('#courses input').click(); document.querySelector('#scan').click()");
        await until(() => panel.evaluate(`!document.querySelector('#library > [aria-labelledby="course-heading"] + #activity').hidden
            && !document.querySelector('#badge').hidden
            && document.querySelector('#current').textContent.includes('Tổng quan.pdf')`), "Library progress did not report the first real file");
        const firstPercent = await panel.evaluate("parseInt(document.querySelector('#percent').textContent, 10)");
        assert.ok(firstPercent > 0 && firstPercent < 100, "The ring should advance during a single-course scan");
        await toggleHistory();
        assert.deepEqual(await panel.evaluate(`({
            visible: document.querySelector('#library').hidden && !document.querySelector('#history').hidden,
            badgeHidden: document.querySelector('#badge').hidden,
            pressed: document.querySelector('#history-toggle').getAttribute('aria-pressed'),
            log: document.querySelector('#log li').textContent.includes('Tổng quan.pdf')
        })`), { visible: true, badgeHidden: true, pressed: "true", log: true });
        await panel.evaluate("document.querySelector('#clear-log').click()");
        await toggleHistory();
        assert.equal(await panel.evaluate("!document.querySelector('#library').hidden && document.querySelector('#history').hidden"), true);
        assert.equal(await panel.evaluate("document.querySelector('#log li').className"), "empty");
        await panel.close();
        panel = await attach(popup);
        await until(() => panel.evaluate(`!document.querySelector('#library').hidden && !document.querySelector('#activity').hidden
            && document.querySelector('#counter').textContent === '1 tệp đã đọc'
            && document.querySelector('#percent').textContent === '${firstPercent}%'`), "Reopened popup did not recover the active scan");
        releaseReadme();
        await until(() => panel.evaluate("document.querySelector('#current').textContent.includes('notes.pdf')"), "Nested scan did not report the file");
        const nestedPercent = await panel.evaluate("parseInt(document.querySelector('#percent').textContent, 10)");
        assert.ok(nestedPercent > firstPercent && nestedPercent < 100, "The ring should advance while a nested branch is still being scanned");
    } finally {
        releaseReadme();
        releaseNestedPage();
    }
    await until(() => panel.evaluate("!document.querySelector('#download').disabled"), "Scan preview didn't render");
    assert.deepEqual(await panel.evaluate(`({
        files: Number(document.querySelector('#count').textContent),
        rows: document.querySelectorAll('#results .file').length,
        progress: document.querySelector('#percent').textContent,
        barPresent: !!document.querySelector('#activity-bar'),
        stages: document.querySelectorAll('#activity .stage').length,
        unread: !document.querySelector('#badge').hidden
    })`), { files: 8, rows: 8, progress: "100%", barPresent: true, stages: 0, unread: true });
    await panel.close();
    const sizedToolbar = await openToolbar();
    await until(() => sizedToolbar.evaluate("document.querySelectorAll('#results .file').length === 8"), "Toolbar did not load the saved preview");
    const popupSize = () => sizedToolbar.evaluate("({width: innerWidth, height: innerHeight})");
    const librarySize = await popupSize();
    assert.ok(librarySize.width >= 420);
    assert.ok(librarySize.height > 0 && librarySize.height <= 580);
    assert.equal(await sizedToolbar.evaluate(`(() => {
        const app = document.querySelector('#app');
        app.scrollTop = app.scrollHeight;
        return app.scrollTop > 0 && app.clientHeight === innerHeight && app.scrollWidth <= app.clientWidth;
    })()`), true);
    await sizedToolbar.evaluate("document.querySelector('#history-toggle').click()");
    assert.deepEqual(await popupSize(), librarySize);
    assert.equal(await sizedToolbar.evaluate("document.querySelector('#app').scrollTop"), 0);
    await sizedToolbar.evaluate("document.querySelector('#history-toggle').click()");
    assert.deepEqual(await popupSize(), librarySize);
    for (const selector of ["#courses .tick", ".course-picker .tick", ".week .picker .tick", ".file:last-child .tick"]) {
        const position = `(() => {
            const tick = document.querySelector(${JSON.stringify(selector)});
            const { x, y, width, height } = tick.getBoundingClientRect();
            return { x: x + width / 2, y: y + height / 2, root: document.scrollingElement.scrollTop,
                app: document.querySelector('#app').scrollTop, courses: document.querySelector('#courses').scrollTop,
                checked: tick.previousElementSibling.checked };
        })()`;
        await sizedToolbar.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block: 'end'})`);
        const before = await sizedToolbar.evaluate(position);
        const { x, y, ...expected } = before;
        await call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, sizedToolbar.sessionId);
        await call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, sizedToolbar.sessionId);
        const { x: afterX, y: afterY, ...after } = await sizedToolbar.evaluate(position);
        assert.deepEqual(after, { ...expected, checked: !expected.checked }, selector);
        assert.equal(afterY, y, selector);
        assert.deepEqual(await popupSize(), librarySize, selector);
    }
    await sizedToolbar.close();
    panel = await attach(popup);
    await until(() => panel.evaluate("!document.querySelector('#download').disabled"), "Saved preview did not reopen");
    const scan = (await state()).scans[0];
    const notes = scan.entries.find(entry => entry.file?.name === "notes.pdf");
    assert.equal(await panel.evaluate("document.querySelector('#results .preview-course-title').textContent"), "Hệ điều hành (8)");
    assert.deepEqual(await panel.evaluate(`(() => {
        const course = document.querySelector('.preview-course');
        const picker = course.querySelector('.course-picker');
        const input = picker.querySelector('input');
        const heading = course.querySelector('.preview-course-title');
        const contents = document.getElementById(heading.getAttribute('aria-controls'));
        const section = contents.querySelector('.week .picker');
        const tick = picker.querySelector('.tick');
        const tickGap = tick.getBoundingClientRect().left - heading.getBoundingClientRect().right;
        const uniformTicks = [...document.querySelectorAll('#courses .tick, #results .tick')].every(box => {
            const { width, height } = box.getBoundingClientRect();
            return width === 22 && height === 22;
        });
        contents.querySelector('.file input').click();
        const partial = input.indeterminate;
        heading.click();
        tick.click();
        const selectedWhileClosed = contents.hidden && heading.getAttribute('aria-expanded') === 'false' && input.checked
            && [...contents.querySelectorAll('input')].every(box => box.checked);
        tick.click();
        const clearedWhileClosed = contents.hidden && !input.checked
            && [...contents.querySelectorAll('input')].every(box => !box.checked);
        tick.click();
        heading.click();
        return { partial, selectedWhileClosed, clearedWhileClosed, tickGap, uniformTicks,
            reopened: !contents.hidden && heading.getAttribute('aria-expanded') === 'true',
            higherHeading: parseFloat(getComputedStyle(heading).fontSize) > parseFloat(getComputedStyle(section).fontSize),
            label: input.getAttribute('aria-label'), visibleLabel: picker.textContent };
    })()`), { partial: true, selectedWhileClosed: true, clearedWhileClosed: true, reopened: true,
        tickGap: 9, uniformTicks: true, higherHeading: true, label: "Chọn tệp hiển thị trong môn Hệ điều hành", visibleLabel: "" });
    assert.deepEqual(await panel.evaluate(`(() => {
        const name = [...document.querySelectorAll('.fname')].find(node => node.textContent === 'notes.pdf');
        const row = name.closest('.file');
        const link = row.querySelector('a.file-link');
        const tag = row.querySelector('.new');
        const gap = link.getBoundingClientRect().left - name.getBoundingClientRect().right;
        const linkColumns = [...document.querySelectorAll('.file-link')].map(node => node.getBoundingClientRect().left);
        return { href: link.href, target: link.target, label: link.getAttribute('aria-label'),
            besideName: gap >= 24 && !link.closest('label'),
            tagAtRight: tag.getBoundingClientRect().left - link.getBoundingClientRect().right >= 12
                && row.getBoundingClientRect().right - tag.getBoundingClientRect().right === 10,
            aligned: new Set(linkColumns).size === 1,
            sameColor: getComputedStyle(link).backgroundColor === getComputedStyle(row.querySelector('.ext')).backgroundColor,
            hasDetails: !!row.querySelector('details') };
    })()`), { href: notes?.source, target: "_blank", label: "Mở trang nguồn của notes.pdf",
        besideName: true, tagAtRight: true, aligned: true, sameColor: true, hasDetails: false });
    assert.ok(scan.entries.some(entry => entry.path?.endsWith("/Buổi 1/Bài đọc/Tuan 1/Phan 2/notes.pdf")));
    assert.ok(scan.entries.some(entry => entry.file?.name === "Đề bài.pdf"));
    assert.ok(scan.entries.some(entry => entry.kind === "manual" && entry.title === "Hoạt động lạ"));
    assert.ok(scan.entries.some(entry => entry.kind === "external" && entry.url === "https://example.org/slides"));
    assert.ok(scan.entries.some(entry => entry.kind === "external" && entry.url.endsWith("/outside")), JSON.stringify(scan.entries));
    assert.equal(scan.entries.filter(entry => entry.file?.name === "slide.pdf").length, 3);
    assert.equal([...f.requested.keys()].some(path => path.endsWith("private.pdf")), false);
    assert.equal(f.requested.get("/mod/folder/view.php"), 1);
    assert.ok(scan.entries.some(entry => entry.file?.name === "unknown"));
    assert.deepEqual(await panel.evaluate("Array.from(document.querySelector('#format').options, option => option.value)"),
        ["Tất cả", "PDF", "Word", "PowerPoint", "Excel", "ZIP", "Khác"]);
    const preview = () => panel.evaluate("document.querySelector('#results').textContent");
    const allFormats = await preview();
    assert.match(allFormats, /readme\.txt/);
    assert.doesNotMatch(allFormats, /unknown|Liên kết ngoài|Cần xem thủ công|Hoạt động lạ|Trao đổi/);
    const selectFormat = value => panel.evaluate(`{
        const format = document.querySelector('#format');
        format.value = ${JSON.stringify(value)};
        format.dispatchEvent(new Event('change'));
    }`);
    await selectFormat("Khác");
    assert.match(await preview(), /readme\.txt/);
    assert.doesNotMatch(await preview(), /\.pdf|unknown/);
    await selectFormat("Word");
    assert.equal(await preview(), "Không có tệp phù hợp.");
    assert.equal(await panel.evaluate("document.querySelector('#count').textContent"), "0");
    assert.equal(await panel.evaluate("document.querySelector('#download').disabled"), true);
    await selectFormat("PDF");
    assert.match(await preview(), /notes\.pdf/);
    assert.doesNotMatch(await preview(), /readme\.txt/);
    await panel.close();
    panel = await attach(popup);
    await until(() => panel.evaluate("!document.querySelector('#download').disabled"), "Saved preview did not reopen");
    await selectFormat("PDF");
    assert.equal(await panel.evaluate("document.querySelector('#activity').hidden"), true);
    const priorId = await panel.evaluate("chrome.downloads.download({url:'data:application/pdf,%25PDF-1.4', filename:'manual/notes (2).pdf', saveAs:false})");
    const manual = await until(() => panel.evaluate(`chrome.downloads.search({id:${priorId}}).then(([item]) => item?.state === 'complete' && item)`), "Manual download did not finish");
    assert.equal(manual.filename, join(downloads, "manual", "notes (2).pdf"));
    const notesRequests = f.requested.get(new URL(notes.file.url).pathname);
    await panel.evaluate("document.querySelector('#download').click()");
    const quick = await until(settled, "Quick download batch did not finish");
    await until(() => panel.evaluate(`!document.querySelector('#library').hidden
        && !document.querySelector('#activity').hidden && document.querySelector('#history').hidden
        && document.querySelector('#counter').textContent === '6/6 tệp'`), "Library download progress did not reach its final count");
    await toggleHistory();
    assert.equal(await panel.evaluate(`!document.querySelector('#history').hidden
        && document.querySelectorAll('#history > section').length === 2
        && !document.querySelector('#download-details')
        && document.querySelector('#history').firstElementChild.id === 'skipped-files'
        && !document.querySelector('#skipped-files').hidden`), true);
    assert.ok(await panel.evaluate(`document.querySelector('#skipped-list li').textContent.includes('notes.pdf')
        && !!document.querySelector('#skipped-list time').dateTime
        && !document.querySelector('#skipped-files input, #skipped-files .btn')
        && !document.querySelector('#skipped-list').textContent.includes(${JSON.stringify(manual.filename)})`));
    assert.equal(await panel.evaluate("document.querySelector('#skipped-list .preview-course-title').textContent"), "Hệ điều hành (1)");
    assert.equal(f.requested.get(new URL(notes.file.url).pathname), notesRequests);
    await toggleHistory();
    assert.equal(quick.jobs.length, 5);
    assert.ok(quick.jobs.every(job => job.status === "complete"), JSON.stringify(quick));
    for (const job of quick.jobs) {
        const [actual] = await panel.evaluate("chrome.downloads.search({id:" + job.id + "})");
        assert.equal(actual.filename, join(downloads, job.path), JSON.stringify(actual));
        const contents = await readFile(actual.filename, "utf8");
        assert.ok(contents.startsWith("%PDF-"));
    }
    assert.ok(quick.jobs.some(job => job.path.endsWith("/Buổi 1/CON_.pdf")));
    await panel.close();
    panel = await attach(popup);
    await until(() => panel.evaluate("!document.querySelector('#list').disabled"), "Popup did not reopen with the finished batch");
    assert.equal(await panel.evaluate("document.querySelector('#activity').hidden"), true);
    await toggleHistory();
    assert.ok((await panel.evaluate("document.querySelector('#skipped-list li').textContent")).includes("notes.pdf"));
    const beforeRepeat = await panel.evaluate("chrome.downloads.search({limit:0}).then(items => items.length)");
    const repeated = await command("start", { paths: [notes.path, ...quick.jobs.map(job => job.path)] });
    assert.equal(repeated.workspace.batch.skipped, 6);
    assert.deepEqual(repeated.workspace.batch.jobs, []);
    assert.equal(repeated.workspace.skippedFiles.length, 6);
    assert.equal(await panel.evaluate("chrome.downloads.search({limit:0}).then(items => items.length)"), beforeRepeat);
    await toggleHistory();
    await selectFormat("PDF");
    await panel.evaluate(`document.querySelector('#results .course-picker input').click();
        [...document.querySelectorAll('#results .file label')].find(label => label.textContent.includes('notes.pdf')).click();
        document.querySelector('#download-force').click()`);
    const forced = await until(async () => {
        const batch = await settled();
        return batch && batch.id !== repeated.workspace.batch.id && batch;
    }, "Download ignoring history did not finish");
    assert.equal(forced.skipped, 0);
    assert.deepEqual(forced.jobs.map(job => [job.file.name, job.status]), [["notes.pdf", "complete"]]);
    await panel.evaluate(`chrome.downloads.removeFile(${forced.jobs[0].id})`);
    t.diagnostic("P0-01/02/03 and duplicate locations tested with fixture UI and real browser downloads.");

    await command("scan", { courseIds: ["2"] });
    f.queue.enabled = true;
    f.queue.missing = true;
    const files = (await state()).scans[0].entries.map(entry => entry.path);
    assert.equal(files.length, 30);
    await command("start", { paths: files });
    await panel.close();
    panel = await attach(popup);
    await until(async () => f.queue.loginRedirect && (await jobs()).blocked, "Login redirect was not recognized");
    const prior = await jobs();
    assert.equal(prior.blocked.code, "auth");
    assert.equal(prior.jobs.length, 30);
    await panel.evaluate(`(async () => {
        const key = 'account:1';
        const saved = (await chrome.storage.local.get(key))[key];
        const first = saved.batch.jobs[0];
        if (first.id === undefined || !first.startedAt) throw new Error('No download to recover');
        first.status = 'starting';
        delete first.id;
        await chrome.storage.local.set({[key]: saved});
    })()`);
    await call("ServiceWorker.enable", {}, panel.sessionId);
    await call("ServiceWorker.stopAllWorkers", {}, panel.sessionId);
    await panel.close();
    await session.close();
    const signInAgain = await attach(f.origin + "/fixture/signin");
    panel = await attach(popup);
    assert.equal((await jobs()).id, prior.id);
    await until(() => panel.evaluate(`!document.querySelector('#library').hidden
        && !document.querySelector('#library #activity').hidden
        && !document.querySelector('#activity #resume').hidden && !document.querySelector('#resume').disabled
        && document.querySelector('#activity #current a')?.textContent === 'Đăng nhập UIT'`), "Resume was not available in the library progress card");
    await panel.evaluate("document.querySelector('#resume').click()");
    const recovered = await until(settled, "Recovered 30-file batch did not finish", 30_000);
    assert.equal(recovered.jobs.filter(job => job.status === "complete").length, 29, JSON.stringify(recovered));
    assert.equal(recovered.jobs.filter(job => job.status === "failed").length, 1);
    assert.equal(f.requested.get("/pluginfile.php/500/mod_resource/content/1/T%E1%BB%87p-0.pdf"), 3);
    t.diagnostic("P0-04 recovered a 30-file batch and found the accepted download whose ID was missing from storage.");

    const first = await command("scan", { courseIds: ["3"] });
    const views = result => result.workspace.scans[0].entries.filter(entry => ["Mới", "Đã đổi"].includes(entry.sync));
    const start = result => command("start", { paths: views(result).map(entry => entry.path) });
    assert.equal(views(first).length, 20);
    await start(first);
    await until(settled, "Initial 20-file batch did not finish");
    f.incremental.revision++;
    f.incremental.count++;
    const second = await command("scan", { courseIds: ["3"] });
    assert.deepEqual(views(second).map(entry => entry.sync).sort(), ["Mới", "Đã đổi"]);
    const changed = await start(second);
    assert.equal(changed.workspace.batch.skipped, 1);
    assert.equal(changed.workspace.skippedFiles[0].path, views(second).find(entry => entry.sync === "Đã đổi").path);
    assert.ok(changed.workspace.skippedFiles.some(file => file.file.url === notes.file.url));
    await until(settled, "Incremental batch did not finish");
    const third = await command("scan", { courseIds: ["3"] });
    assert.deepEqual(views(third).map(entry => entry.sync), ["Đã đổi"]);
    t.diagnostic("The skipped revision was not recorded as downloaded.");

    await toggleHistory();
    await until(() => panel.evaluate("document.querySelectorAll('#skipped-list .preview-course').length === 2"), "History did not group the two courses");
    assert.ok(await panel.evaluate(`(() => {
        const title = document.querySelector('#skipped-list .preview-course-title');
        const list = document.getElementById(title.getAttribute('aria-controls'));
        title.click();
        return list.hidden && title.getAttribute('aria-expanded') === 'false';
    })()`));
    await toggleHistory();

    const lastScan = await command("scan", { courseIds: ["2"] });
    const slow = lastScan.workspace.scans[0].entries.find(entry => entry.file?.name === "Tệp-0.pdf");
    f.queue.slowMs = 6500;
    const previousFile = recovered.jobs.find(job => job.file.url === slow.file.url);
    await panel.evaluate(`chrome.downloads.removeFile(${previousFile.id})`);
    await command("start", { paths: [slow.path] });
    const transferring = await until(async () => {
        const job = (await jobs()).jobs[0];
        return job.status === "active" && job;
    }, "Account switch fixture did not start a download");
    const secondAccount = await attach(f.origin + "/fixture/signin?user=2");
    const switched = await command("snapshot", { verify: true });
    assert.equal(switched.session.account, "2");
    assert.deepEqual(switched.workspace.scans, []);
    assert.equal(switched.workspace.batch, undefined);
    assert.equal(switched.workspace.skippedFiles, undefined);
    const old = await panel.evaluate("chrome.storage.local.get('account:1').then(data => data['account:1'].batch)");
    assert.equal(old.blocked.code, "account");
    const [interrupted] = await panel.evaluate("chrome.downloads.search({id:" + transferring.id + "})");
    assert.equal(interrupted.state, "interrupted");
    assert.deepEqual((await command("list")).workspace.courseList.courses.map(course => course.id), ["4"]);
    const site = "https://school.example/moodle";
    assert.equal((await command("connect", { site })).session, undefined);
    await panel.evaluate("chrome.storage.local.set(" + JSON.stringify({ [site + "|activeSession"]: { account: "2" } }) + ")");
    assert.deepEqual((await state()).courseList.courses, []);
    const original = await command("connect", { site: f.origin });
    assert.deepEqual(original.workspace.courseList.courses.map(course => course.id), ["4"]);
    await secondAccount.close();
    await signInAgain.close();
});
