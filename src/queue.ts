import { fileKey, fileVersion, forbidden, htmlType, loginUrl, mediaType, uitUrl, type Problem } from "./model.js";
import type { Job } from "./messages.js";

const retryDelays = [30_000, 60_000, 120_000];
export const unconfirmed = "Chưa xác minh được lượt tải đã gửi cho trình duyệt. Hãy kiểm tra trang Tải xuống trước khi tải lại.";

export function fail(job: Job, problem: Problem, now = Date.now()): void {
    job.problem = problem.message;
    job.id = undefined;
    job.startedAt = undefined;
    job.previousIds = undefined;
    job.nextAt = undefined;
    if (problem.code === "auth" || problem.code === "account") {
        job.attempts = Math.max(0, job.attempts - 1);
        job.status = "queued";
    } else if (problem.code === "temporary" && job.attempts <= retryDelays.length) {
        job.status = "queued";
        job.nextAt = Math.max(now + retryDelays[Math.max(0, job.attempts - 1)], problem.retryAt || 0);
    } else {
        job.status = "failed";
    }
}

export function browserProblem(item: Pick<chrome.downloads.DownloadItem, "error">): Problem {
    const reason = item.error || "UNKNOWN";
    if (reason === "SERVER_UNAUTHORIZED") return { code: "auth", message: "UIT yêu cầu đăng nhập." };
    if (["NETWORK_FAILED", "NETWORK_TIMEOUT", "NETWORK_DISCONNECTED", "NETWORK_SERVER_DOWN", "SERVER_FAILED"].includes(reason)) {
        return { code: "temporary", message: "Kết nối tải bị gián đoạn (" + reason + ")." };
    }
    const messages: Record<string, string> = {
        USER_CANCELED: "Lượt tải đã bị hủy.",
        FILE_NO_SPACE: "Ổ đĩa không còn đủ dung lượng.",
        FILE_ACCESS_DENIED: "Trình duyệt không được ghi vào thư mục đích.",
        SERVER_FORBIDDEN: "UIT từ chối quyền tải tệp.",
        SERVER_BAD_CONTENT: "UIT không trả về nội dung tệp hợp lệ.",
    };
    return { code: "other", message: messages[reason] || "Trình duyệt dừng lượt tải (" + reason + ")." };
}

export function verifyDownload(job: Job, item: Pick<chrome.downloads.DownloadItem, "finalUrl" | "mime" | "state">): Problem | undefined {
    if (!item.finalUrl && item.state === "in_progress") return;
    const final = uitUrl(item.finalUrl || "");
    if (final && loginUrl(final)) return { code: "auth", message: "Lượt tải chuyển về trang đăng nhập UIT." };
    if (!final || forbidden(final) || fileKey(final.href) !== fileKey(job.file.url)
        || fileVersion(final, null) !== fileVersion(new URL(job.file.url), null)) {
        return { code: "other", message: "Đích tải cuối khác tài liệu đã xem trước." };
    }
    const mime = mediaType(item.mime);
    if (!mime && item.state === "in_progress") return;
    if (htmlType(mime) && !htmlType(job.file.mime)) {
        return { code: "other", message: "UIT trả về trang HTML thay cho tài liệu." };
    }
    if (mime && job.file.mime && mime !== job.file.mime && mime !== "application/octet-stream" && job.file.mime !== "application/octet-stream") {
        return { code: "other", message: "Kiểu nội dung tải về khác tài liệu đã xem trước." };
    }
}
