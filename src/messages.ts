import { SITE } from "./model.js";
import type { Course, CourseList, FileInfo, Problem, Result, Scan, Session } from "./model.js";

export type Job = {
    file: FileInfo;
    path: string;
    course?: Course;
    status: "queued" | "starting" | "active" | "complete" | "failed";
    attempts: number;
    id?: number;
    startedAt?: number;
    previousIds?: number[];
    nextAt?: number;
    problem?: string;
};
export type History = { version?: string; id: number; path: string; completedAt: number; missing?: boolean };
export type SkippedFile = { path: string; detectedAt: number; file?: FileInfo; course?: Course };
export function skippedKey(item: SkippedFile): string {
    return JSON.stringify([item.course?.id, item.path]);
}
export type Workspace = {
    courseList: CourseList;
    scans: Scan[];
    history: Record<string, History>;
    skippedFiles?: SkippedFile[];
    batch?: { id: string; createdAt: number; jobs: Job[]; skipped?: number; blocked?: Problem };
};
export type ScanProgress = {
    id: string;
    account: string;
    startedAt: number;
    courses: number;
    completed: number;
    courseFraction: number;
    files: number;
    current: string;
    phase: "course" | "files" | "done" | "error";
    finishedAt?: number;
};
export type ScanStepUpdate = { target: "scan-step"; id: string; fraction: number; name?: string };
export type ScanUpdate = {
    target: "scan-progress";
    site: string;
    scan: ScanProgress;
    message?: string;
    level?: "ok" | "warn" | "err";
};
export type Snapshot = { session?: Session; problem?: Problem; workspace?: Workspace; scan?: ScanProgress };
export type ParserRequest =
    | { target: "parser"; action: "session" }
    | { target: "parser"; action: "list"; account: string }
    | { target: "parser"; action: "scan"; account: string; course: Course; scanId: string }
    | { target: "parser"; action: "probe"; account: string; file: FileInfo };
export type WorkerRequest =
    | { target: "worker"; action: "snapshot"; verify?: boolean }
    | { target: "worker"; action: "connect" | "list" }
    | { target: "worker"; action: "scan"; courseIds: string[]; current?: string }
    | { target: "worker"; action: "start"; account?: string; paths: string[]; mode?: "force" }
    | { target: "worker"; action: "resume" };

export async function sendWorker(message: Omit<Extract<WorkerRequest, { action: "snapshot" }>, "target">
    | Omit<Extract<WorkerRequest, { action: "connect" | "list" }>, "target">
    | Omit<Extract<WorkerRequest, { action: "scan" }>, "target">
    | Omit<Extract<WorkerRequest, { action: "start" }>, "target">
    | Omit<Extract<WorkerRequest, { action: "resume" }>, "target">): Promise<Snapshot> {
    const result: Result<Snapshot> = await chrome.runtime.sendMessage({ ...message, target: "worker", site: SITE });
    if (!result.ok) throw new Error(result.problem.message);
    return result.value;
}
