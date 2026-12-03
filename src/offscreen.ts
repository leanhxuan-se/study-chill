import { setSite } from "./model.js";
import { listCourses, MoodleError, probe, readSession, scanCourse } from "./moodle.js";
import type { ParserRequest, ScanStepUpdate } from "./messages.js";

async function handle(message: ParserRequest) {
    switch (message.action) {
        case "session": return readSession();
        case "list": return listCourses(message.account);
        case "scan": return scanCourse(message.account, message.course, async (fraction, name) => {
            const update: ScanStepUpdate = { target: "scan-step", id: message.scanId, fraction, name };
            await chrome.runtime.sendMessage(update).catch(() => {});
        });
        case "probe": return probe(message.file, message.account);
    }
}

chrome.runtime.onMessage.addListener((message: ParserRequest & { site: string }, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.target !== "parser") return;
    setSite(message.site);
    void handle(message).then(
        value => reply({ ok: true, value }),
        error => reply({ ok: false, problem: error instanceof MoodleError
            ? error.problem : { code: "other", message: "Không đọc được dữ liệu Courses UIT." } }),
    );
    return true;
});
