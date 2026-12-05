// 시험 세트 (조각 4 8단계, 명세 「시험 세트」)
//
// 쌓기: N29가 작업을 끝낼 때마다 .4dd/replay/<T>.yaml을 남긴다 (시작 커밋 = 그 작업의 N21 커밋, 작업 유형, 처음 실행의 지표).
//       하네스만 쓰고 N29 커밋에 함께 들어간다. 세션은 .4dd/를 쓸 수 없다 (lock.ts).
// 돌리기: 4dd replay가 시험 프로젝트를 시작 커밋으로 임시 폴더에 꺼내고, 하네스 버전(커밋)마다 그 작업의 Stage 2를 사람 없이 돌린다.
//       사람이 필요해지면 그 자리에서 멈추고 「멈춤」으로 센다. 결과는 원장의 replay 이벤트와 비교표(.4dd/replay/runs/RP1.md)로 남는다.
// 흔들림: 같은 버전을 두 번 돌린 비교(base = candidate)가 지표마다 흔들림 폭을 정한다. 그보다 작은 차이는 나아짐·나빠짐으로 치지 않는다.
// 조각 5: 같은 하네스 커밋에 넣는 승격된 주의점 목록(notes)만 다르게 두 번 돌려 학습 후보를 시험한다. 주의점까지 같아야 흔들림 재기다.

import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { killMarked, markerEnv } from "./proc.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, parseDocument, stringify } from "yaml";
import { z } from "zod";
import type { Agent } from "./adapters.ts";
import { loadConfig, type Config } from "./config.ts";
import { taskPlatforms } from "./gate.ts";
import { git } from "./git.ts";
import { appendEvent, DIR, nextId, readEvents, type LedgerEvent } from "./ledger.ts";
import { loadNodes, type NodeSet } from "./nodes.ts";
import { featureOfTask, featurePath, featureWorkType, PLATFORMS, STORY_TYPES, type Platform } from "./plan.ts";
import { ownCosts, taskMetrics } from "./report.ts";
import { checkProject } from "./trace.ts";
import { NOTES_ENV, notesHash, writeNotesFile, type Note } from "./notes.ts";

export const REPLAY_DIR = `${DIR}/replay`;
/** 비교표 (원장으로 다시 만들 수 있어 git에 올리지 않음) */
export const REPLAY_RUNS_DIR = `${REPLAY_DIR}/runs`;
/** 이 하네스 폴더 (src/, nodes/, package.json) */
export const HARNESS_ROOT = fileURLToPath(new URL("..", import.meta.url));

export type ReplaySet = "small" | "large";
type ReplayEvent = Extract<LedgerEvent, { type: "replay" }>;

const Sha = z.string().regex(/^[0-9a-f]{7,40}$/);
const RunMetrics = z.strictObject({
  /** done: 끝까지 감 · stopped: 사람이 필요해져 멈춤 · error: 하네스 오류 */
  result: z.enum(["done", "stopped", "error"]),
  first_pass: z.number().int().min(0),
  decisions: z.number().int().min(0),
  backtracks: z.number().int().min(0),
  tokens: z.number().int().min(0),
  cost_usd: z.number().min(0).optional(),
  minutes: z.number().min(0),
  stopped: z.number().int().min(0),
  humans: z.number().int().min(0).optional(),
});
export type RunMetrics = z.infer<typeof RunMetrics>;

const EntrySchema = z.strictObject({
  task: z.string().regex(/^T\d+$/),
  title: z.string(),
  feature: z.string().min(1),
  type: z.enum(STORY_TYPES),
  /** 처음 실행에서 인수 테스트를 돌린 플랫폼 (백엔드는 없음) */
  platforms: z.array(z.enum(PLATFORMS)).default([]),
  /** 그 작업의 N21 커밋. 다시 돌릴 때 프로젝트를 이 커밋으로 꺼낸다 */
  start_commit: Sha,
  sprint: z.string().regex(/^SP\d+$/).optional(),
  agent: z.enum(["claude", "codex"]).optional(),
  /** 처음 실행한 하네스의 버전과 커밋 (커밋은 하네스가 git 저장소 안에 있을 때만, dirty는 커밋하지 않은 변경이 있었음) */
  harness: z.string(),
  harness_commit: Sha.optional(),
  harness_dirty: z.boolean().optional(),
  recorded: z.string(),
  first_run: RunMetrics,
});
export type ReplayEntry = z.infer<typeof EntrySchema>;

export class ReplayError extends Error {
  /** 2: 환경 (커밋을 못 꺼냄, 설치 실패, 하네스 의존 패키지가 다름) */
  code: 1 | 2;
  constructor(message: string, code: 1 | 2 = 2) {
    super(message);
    this.name = "ReplayError";
    this.code = code;
  }
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const taskNum = (t: string) => Number(t.slice(1));
const short = (sha: string) => sha.slice(0, 8);

// ---------------------------------------------------------------- 지표

/**
 * 작업 하나를 한 번 돈 지표. 처음 실행(원장 전체)과 다시 돌린 실행(꺼낸 프로젝트에서 새로 붙은 이벤트)을 같은 식으로 잰다.
 * N21(작업 고르기)은 다시 돌릴 때 이미 지난 노드이므로 둘 다 뺀다.
 */
export function runMetrics(events: LedgerEvent[], nodes: NodeSet, task: string): Omit<RunMetrics, "result"> {
  const mine = events.filter((e) => !(e.type === "node_end" && e.node === "N21"));
  const t = taskMetrics(mine, nodes, task, ownCosts(mine));
  const runs = new Set(mine.flatMap((e) => (e.type === "node_end" && e.task === task ? [e.id] : [])));
  const stopped = mine.filter((e) => e.type === "classify" && e.needs_human && runs.has(e.run)).length;
  return {
    first_pass: t.firstPass,
    decisions: t.decisions,
    backtracks: Object.values(t.backtracks).reduce((a, b) => a + b, 0),
    tokens: t.tokensIn + t.tokensOut,
    cost_usd: t.costUsd,
    minutes: t.minutes,
    stopped,
    humans: t.humans,
  };
}

// ---------------------------------------------------------------- 쌓기 (N29)

let harnessGit: { sha: string | null; dirty: boolean } | undefined;
/** 이 하네스의 커밋 (git 저장소 밖이면 null). 한 프로세스에서 한 번만 묻는다 */
export function harnessCommit(): { sha: string | null; dirty: boolean } {
  if (harnessGit) return harnessGit;
  try {
    const sha = execFileSync("git", ["-C", HARNESS_ROOT, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["-C", HARNESS_ROOT, "status", "--porcelain", "--", "."], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() !== "";
    harnessGit = { sha, dirty };
  } catch {
    harnessGit = { sha: null, dirty: false };
  }
  return harnessGit;
}

export const replayFile = (task: string) => `${REPLAY_DIR}/${task}.yaml`;

/**
 * N29: 끝낸 작업을 시험 세트에 쌓는다. 시작 커밋(N21 커밋)을 원장에서 찾지 못하면 쌓지 않고 null.
 * 파일은 프로젝트 기준 상대 경로로 돌려준다 (노드 커밋에 함께 들어감).
 */
export function recordReplayTask(root: string, nodes: NodeSet, config: Config, task: string): string | null {
  const { events } = readEvents(root);
  const start = events.filter((e): e is Extract<LedgerEvent, { type: "commit" }> => e.type === "commit" && e.node === "N21" && e.task === task).at(-1);
  const feature = featureOfTask(root, task);
  if (!start || !feature) return null;
  const title = checkProject(root).flatMap((t) => t.tasks).find((x) => x.id === task)?.title ?? "";
  const sprint = events.filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end" && e.task === task && !!e.sprint).at(-1)?.sprint;
  const sprintOpen = [...events].reverse().find((e) => e.type === "sprint" && e.action === "start");
  const agent = [...events].reverse().find((e) => e.type === "run_start");
  const h = harnessCommit();
  const entry: ReplayEntry = {
    task,
    title,
    feature,
    type: featureWorkType(root, feature, config.work_type),
    platforms: taskPlatforms(root, config, task),
    start_commit: start.sha,
    ...(sprint ? { sprint } : sprintOpen?.type === "sprint" ? { sprint: sprintOpen.id } : {}),
    ...(agent?.type === "run_start" ? { agent: agent.agent } : {}),
    harness: nodes.version,
    ...(h.sha ? { harness_commit: h.sha } : {}),
    ...(h.dirty ? { harness_dirty: true } : {}),
    recorded: new Date().toISOString(),
    first_run: { result: "done", ...runMetrics(events, nodes, task) },
  };
  const rel = replayFile(task);
  mkdirSync(join(root, REPLAY_DIR), { recursive: true });
  writeFileSync(join(root, rel), `# 시험 세트의 작업 (4dd가 N29에서 씀. 고치지 않음)\n${stringify(EntrySchema.parse(entry))}`, "utf8");
  return rel;
}

/** 쌓인 작업. 읽지 못한 파일은 notes로 */
export function readReplayEntries(root: string): { entries: ReplayEntry[]; notes: string[] } {
  const dir = join(root, REPLAY_DIR);
  if (!existsSync(dir)) return { entries: [], notes: [] };
  const entries: ReplayEntry[] = [];
  const notes: string[] = [];
  for (const f of readdirSync(dir).filter((x) => /^T\d+\.yaml$/.test(x)).sort((a, b) => taskNum(a.split(".")[0]) - taskNum(b.split(".")[0]))) {
    try {
      entries.push(EntrySchema.parse(parse(readFileSync(join(dir, f), "utf8"))));
    } catch (e) {
      notes.push(`${REPLAY_DIR}/${f}를 읽지 못해 뺐습니다: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  return { entries, notes };
}

/** 다시 돌릴 수 있나: 시작 커밋이 저장소에 있고, 그 커밋의 tasks.md에 그 작업이 끝나지 않은 채 있다. 안 되면 이유 */
export function checkEntry(root: string, e: ReplayEntry): string | null {
  try {
    git(root, ["cat-file", "-e", `${e.start_commit}^{commit}`]);
  } catch {
    return `시작 커밋 ${short(e.start_commit)}이 저장소에 없습니다`;
  }
  const file = featurePath(e.feature, "tasks.md");
  let text: string;
  try {
    text = git(root, ["show", `${e.start_commit}:${file}`]);
  } catch {
    return `시작 커밋에 ${file}이 없습니다`;
  }
  if (!new RegExp(`^\\s*[-*]\\s+\\[ \\]\\s+${e.task}\\b`, "m").test(text)) return `시작 커밋의 ${file}에 끝나지 않은 ${e.task}가 없습니다`;
  return null;
}

// ---------------------------------------------------------------- 세트 고르기

export interface SetItem {
  entry: ReplayEntry;
  /** 이 세트에서 인수 테스트를 돌릴 플랫폼 (작은 세트의 화면 작업은 웹만) */
  platforms: Platform[];
}

/** 사람 손 없이 끝까지 간 작업을 먼저, 그다음 작업 번호 순 (오래된 작업일수록 세트가 덜 바뀜) */
const byClean = (a: ReplayEntry, b: ReplayEntry) => {
  const clean = (x: ReplayEntry) => ((x.first_run.humans ?? 0) === 0 && x.first_run.stopped === 0 ? 0 : 1);
  return clean(a) - clean(b) || taskNum(a.task) - taskNum(b.task);
};

/**
 * 작은 세트: Android를 돌리지 않는 작업 셋 (백엔드 둘, 웹에서 돌릴 수 있는 화면 작업 하나 — 화면 작업은 웹에서만).
 * 큰 세트: 쌓인 작업 모두, 처음 실행의 플랫폼 모두. tasks를 주면 그 작업만 (세트의 플랫폼 규칙은 그대로).
 */
export function pickSet(entries: ReplayEntry[], set: ReplaySet, tasks?: string[]): { items: SetItem[]; notes: string[] } {
  const notes: string[] = [];
  const small = (e: ReplayEntry): Platform[] => (e.type === "backend" ? [] : ["web"]);
  if (tasks?.length) {
    const items: SetItem[] = [];
    for (const t of tasks) {
      const e = entries.find((x) => x.task === t);
      if (!e) notes.push(`${t}는 쌓인 작업에 없습니다`);
      else if (set === "small" && e.type !== "backend" && !e.platforms.includes("web")) notes.push(`${t}는 웹에서 돌리지 않는 화면 작업이라 작은 세트에 넣지 않습니다`);
      else items.push({ entry: e, platforms: set === "small" ? small(e) : e.platforms });
    }
    return { items, notes };
  }
  if (set === "large") return { items: [...entries].sort((a, b) => taskNum(a.task) - taskNum(b.task)).map((e) => ({ entry: e, platforms: e.platforms })), notes };
  const backend = entries.filter((e) => e.type === "backend").sort(byClean).slice(0, 2);
  const screen = entries.filter((e) => e.type !== "backend" && e.platforms.includes("web")).sort(byClean).slice(0, 1);
  if (backend.length < 2) notes.push(`작은 세트에 넣을 백엔드 작업이 ${backend.length}개뿐입니다 (둘이어야 함)`);
  if (!screen.length) notes.push("작은 세트에 넣을 웹 화면 작업이 없습니다 (웹에서 돌린 화면 작업이 쌓이면 들어감)");
  const items = [...backend, ...screen].sort((a, b) => taskNum(a.task) - taskNum(b.task)).map((e) => ({ entry: e, platforms: small(e) }));
  return { items, notes };
}

// ---------------------------------------------------------------- 하네스 버전 꺼내기

export interface HarnessVersion {
  /** 사람이 준 이름 (커밋, 가지) */
  rev: string;
  sha: string;
  /** 그 버전의 하네스 폴더 (src/cli.ts, nodes/) */
  dir: string;
}

/** 이 하네스가 든 git 저장소와 그 안의 하네스 폴더 경로 */
function harnessRepo(): { top: string; sub: string } {
  try {
    const top = execFileSync("git", ["-C", HARNESS_ROOT, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return { top, sub: relative(top, HARNESS_ROOT).split("\\").join("/") || "." };
  } catch {
    throw new ReplayError(`하네스가 git 저장소 안에 있지 않아 버전을 꺼낼 수 없습니다: ${HARNESS_ROOT}`);
  }
}

export function resolveRev(repo: string, rev: string): string {
  try {
    return execFileSync("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `${rev}^{commit}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new ReplayError(`하네스 저장소에 없는 커밋입니다: ${rev}`, 1);
  }
}

/** package.json의 의존 패키지 (이름@버전, 이름순) */
const deps = (dir: string) => {
  const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const list = (o: Record<string, string> = {}) => Object.keys(o).sort().map((k) => `${k}@${o[k]}`).join(",");
  return `${list(p.dependencies)} | ${list(p.devDependencies)}`;
};

/**
 * 하네스 저장소의 커밋에서 하네스 폴더만 꺼낸다 (git archive, 저장소와 작업 트리를 건드리지 않음).
 * 하네스 폴더 안에서 설치하지 않는다(규칙): 지금 하네스의 node_modules를 링크하고, 의존 패키지가 다르면 돌리지 않는다.
 */
export function materializeVersion(rev: string, dest: string, repo: { top: string; sub: string } = harnessRepo()): HarnessVersion {
  const sha = resolveRev(repo.top, rev);
  const out = join(dest, `harness-${short(sha)}`);
  const dir = repo.sub === "." ? out : join(out, repo.sub);
  if (!existsSync(join(dir, "src", "cli.ts"))) {
    mkdirSync(out, { recursive: true });
    const tar = join(dest, `harness-${short(sha)}.tar`);
    try {
      execFileSync("git", ["-C", repo.top, "archive", "--format=tar", "-o", tar, sha, repo.sub], { stdio: ["ignore", "ignore", "pipe"] });
      execFileSync("tar", ["-xf", tar, "-C", out], { stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
      throw new ReplayError(`하네스 ${short(sha)}를 꺼내지 못했습니다: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      rmSync(tar, { force: true });
    }
    if (!existsSync(join(dir, "src", "cli.ts"))) throw new ReplayError(`하네스 ${short(sha)}에 src/cli.ts가 없습니다`);
  }
  if (deps(dir) !== deps(HARNESS_ROOT)) throw new ReplayError(`하네스 ${short(sha)}의 의존 패키지가 지금 하네스와 다릅니다. 하네스 폴더 안에서는 설치하지 않으므로 돌리지 않습니다 (package.json을 맞춘 커밋으로 비교)`);
  if (!existsSync(join(dir, "node_modules"))) symlinkSync(join(HARNESS_ROOT, "node_modules"), join(dir, "node_modules"), "dir");
  return { rev, sha, dir };
}

// ---------------------------------------------------------------- 프로젝트 꺼내기

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

/** 시험 프로젝트의 의존 패키지를 꺼낸 폴더에 설치한다 (하네스 폴더가 아니라 시험 프로젝트. init과 같음) */
export function npmInstall(root: string): void {
  const skip = new Set(["node_modules", ".git", DIR]);
  const dirs = [root, ...readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !skip.has(e.name)).map((e) => join(root, e.name))];
  for (const dir of dirs) {
    if (!existsSync(join(dir, "package-lock.json"))) continue;
    try {
      execFileSync("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], { cwd: dir, stdio: ["ignore", "ignore", "pipe"], timeout: 30 * 60_000 });
    } catch (e) {
      throw new ReplayError(`${relative(root, dir) || "."}에 의존 패키지를 설치하지 못했습니다: ${String((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split("\n").slice(-3).join(" ")}`);
    }
  }
}

export interface PrepareOptions {
  /** 꺼낸 프로젝트에 의존 패키지를 넣는 법 (기본 npm ci). 시험은 링크로 */
  install?: (root: string) => void;
  label?: string;
}

/**
 * 시험 프로젝트를 시작 커밋으로 꺼낸다 (git clone, 원래 프로젝트는 건드리지 않음). 그 위에 「다시 돌리기 준비」 커밋 하나를 둔다:
 * 훅(git pre-commit, Claude 훅)이 그 하네스 버전을 부르게 하고, 작은 세트의 화면 작업은 웹에서만 돌게 설정의 플랫폼을 바꾸고,
 * 바꾼 잠긴 파일의 기준 해시만 고친다. 하네스가 작업 시작으로 보는 곳(원장에 N21 커밋이 없으면 HEAD)이 이 커밋이 되어, 준비 변경은 작업의 변경에 섞이지 않는다.
 * 돌리기 전 원장 이벤트 수를 돌려준다 (그 뒤에 붙은 것이 다시 돌린 기록).
 */
export function prepareProject(source: string, item: SetItem, version: HarnessVersion, dest: string, opts: PrepareOptions = {}): { root: string; startEvents: number } {
  try {
    execFileSync("git", ["clone", "-q", "--no-checkout", source, dest], { stdio: ["ignore", "ignore", "pipe"] });
    git(dest, ["checkout", "-q", "--detach", item.entry.start_commit]);
  } catch (e) {
    throw new ReplayError(`${item.entry.task}의 시작 커밋 ${short(item.entry.start_commit)}을 꺼내지 못했습니다: ${(e as Error).message.split("\n")[0]}`);
  }
  const cli = join(version.dir, "src", "cli.ts");
  const call = (args: string) => `${q(process.execPath)} ${q(cli)} ${args}`;
  const changed: string[] = [];
  const preCommit = join(dest, ".githooks", "pre-commit");
  if (existsSync(preCommit)) {
    writeFileSync(preCommit, `#!/bin/sh\n# 4DD 잠금 검사 (4dd replay가 이 하네스 버전으로 바꿈)\nexec ${call("check commit")}\n`, { mode: 0o755 });
    changed.push(".githooks/pre-commit");
  }
  const claudeHooks = join(dest, DIR, "hooks", "claude.json");
  if (existsSync(claudeHooks)) {
    const text = readFileSync(claudeHooks, "utf8").replace(/"command": "[^"\n]*check hook --tool claude"/g, `"command": ${JSON.stringify(call("check hook --tool claude"))}`);
    writeFileSync(claudeHooks, text);
  }
  const want = [...item.platforms].sort().join(",");
  const config = loadConfig(dest);
  const now = taskPlatforms(dest, config, item.entry.task).sort().join(",");
  if (item.entry.type !== "backend" && want !== now) {
    // 작은 세트: 화면 작업을 웹에서만 (Android를 돌리지 않음)
    const file = join(dest, "4dd.config.yaml");
    const doc = parseDocument(readFileSync(file, "utf8"));
    doc.set("platforms", item.platforms);
    writeFileSync(file, String(doc));
    changed.push("4dd.config.yaml");
  }
  const baselineFile = join(dest, DIR, "baseline.json");
  if (existsSync(baselineFile)) {
    const baseline = JSON.parse(readFileSync(baselineFile, "utf8")) as Record<string, string>;
    let touched = false;
    for (const f of changed) {
      if (f in baseline) {
        baseline[f] = sha256(readFileSync(join(dest, f)));
        touched = true;
      }
    }
    if (touched) writeFileSync(baselineFile, JSON.stringify(baseline, null, 2) + "\n", "utf8");
  }
  git(dest, ["add", "-A"]);
  git(dest, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", `replay: ${opts.label ?? item.entry.task} (${short(version.sha)})\n\n4DD-Node: replay`]);
  if (existsSync(preCommit)) git(dest, ["config", "core.hooksPath", ".githooks"]);
  (opts.install ?? npmInstall)(dest);
  return { root: dest, startEvents: readEvents(dest).events.length };
}

// ---------------------------------------------------------------- 돌리기

export interface RunnerArgs {
  version: HarnessVersion;
  root: string;
  task: string;
  agent?: Agent;
  timeoutMs: number;
  /** 그 실행에 넘길 환경 (조각 5: 넣을 주의점 목록 FOURDD_NOTES) */
  env?: Record<string, string>;
}
/** code: 0 끝·잠시 멈춤 · 3 사람 대기 · 1 오류 (4dd run과 같음) */
export interface RunnerResult {
  code: number | null;
  timedOut: boolean;
  output: string;
}
export type Runner = (a: RunnerArgs) => RunnerResult;

/** 그 버전의 4dd run을 작업 하나만 돌린다 (--max-tasks 1). 작업을 끝내면 다음 작업을 고르기 전에 멈춘다 */
export const spawnRunner: Runner = ({ version, root, agent, timeoutMs, env: extra }) => {
  // FOURDD_REPLAY: 다시 돌리는 실행에서는 회고 뒤 시험을 다시 부르지 않는다 (조각 5)
  // 이 실행이 띄운 프로세스(후보 백엔드 서버 등)에 표식을 붙여, 끝나면(성공·실패·시간 초과 모두) 남은 것을 끈다 (2026-12-05)
  const group = `replay-${randomUUID()}`;
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|FOURDD_)/.test(k))), FOURDD_REPLAY: "1", ...markerEnv(group), ...(extra ?? {}) };
  let r: ReturnType<typeof spawnSync>;
  let stopped = 0;
  try {
    r = spawnSync(process.execPath, [join(version.dir, "src", "cli.ts"), "run", "--root", root, "--max-tasks", "1", ...(agent ? ["--agent", agent] : [])], {
      encoding: "utf8",
      timeout: timeoutMs,
      env,
      maxBuffer: 64 * 1024 * 1024,
    });
  } finally {
    stopped = killMarked(group);
  }
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-20).join("\n");
  return { code: r.status, timedOut, output: stopped ? `${output}\n[4DD] 이 실행이 띄우고 남긴 프로세스 ${stopped}개를 껐습니다` : output };
};

/** 꺼낸 프로젝트에서 다시 돌린 결과: 새로 붙은 원장 이벤트로 잰다 */
export function measureRun(root: string, startEvents: number, nodes: NodeSet, task: string, run: RunnerResult): RunMetrics {
  let events: LedgerEvent[] = [];
  try {
    events = readEvents(root).events.slice(startEvents);
  } catch {
    events = [];
  }
  const done = events.some((e) => e.type === "node_end" && e.task === task && e.task_done);
  const m = runMetrics(events, nodes, task);
  const result: RunMetrics["result"] = done ? "done" : run.code === 1 && !run.timedOut ? "error" : "stopped";
  return { result, ...m, stopped: done ? m.stopped : Math.max(1, m.stopped) };
}

// ---------------------------------------------------------------- 비교

export const METRICS = [
  { key: "rate", label: "판단 노드 첫 통과율", better: "up" },
  { key: "backtracks", label: "되돌림", better: "down" },
  { key: "tokens", label: "토큰", better: "down" },
  { key: "minutes", label: "시간(분)", better: "down" },
  { key: "stopped", label: "멈춤", better: "down" },
] as const;
type MetricKey = (typeof METRICS)[number]["key"];

export interface Totals {
  tasks: number;
  done: number;
  firstPass: number;
  decisions: number;
  rate: number | null;
  backtracks: number;
  tokens: number;
  minutes: number;
  costUsd: number;
  stopped: number;
}

export interface Judged {
  key: MetricKey;
  label: string;
  base: number | null;
  candidate: number | null;
  band: number | null;
  verdict: "나아짐" | "나빠짐" | "흔들림 안" | "판정 안 함";
}

export interface Comparison {
  id: string;
  set: ReplaySet;
  base: string;
  candidate: string;
  /** 같은 버전을 두 번 돌림: 흔들림을 잼 */
  noise: boolean;
  rows: { task: string; platforms: string[]; base?: ReplayEvent; candidate?: ReplayEvent }[];
  totals: { base: Totals; candidate: Totals };
  judged: Judged[];
  /** 후보가 끝까지 가지 못한 작업 */
  unfinished: string[];
  /** 흔들림 폭을 가져온 비교 */
  noiseFrom: string | null;
  /** 후보가 시험한 학습 항목 (조각 5: 같은 하네스 커밋에 주의점 한 줄을 더함) */
  learning: string | null;
  verdict: "나빠짐" | "나아짐" | "차이 없음" | "끝까지 감" | "흔들림을 잼" | "다 돌지 못함";
  notes: string[];
}

export function totalsOf(runs: ReplayEvent[]): Totals {
  const sum = (f: (r: ReplayEvent) => number) => runs.reduce((n, r) => n + f(r), 0);
  const firstPass = sum((r) => r.first_pass);
  const decisions = sum((r) => r.decisions);
  return {
    tasks: runs.length,
    done: runs.filter((r) => r.result === "done").length,
    firstPass,
    decisions,
    rate: decisions ? round(firstPass / decisions) : null,
    backtracks: sum((r) => r.backtracks),
    tokens: sum((r) => r.tokens),
    minutes: round(sum((r) => r.minutes)),
    costUsd: round(sum((r) => r.cost_usd ?? 0), 3),
    stopped: sum((r) => r.stopped),
  };
}

const metricOf = (t: Totals, k: MetricKey): number | null => (k === "rate" ? t.rate : t[k]);
const rowKey = (r: { task: string; platforms: string[] }) => `${r.task}:${[...r.platforms].sort().join("+")}`;
const taskKey = (rows: { task: string; platforms: string[] }[]) => rows.map(rowKey).sort().join(",");
/** 같은 하네스 커밋, 같은 주의점으로 두 번 돌렸나 (흔들림 재기) */
const isNoise = (runs: ReplayEvent[]) => {
  const b = runs.find((r) => r.role === "base");
  const c = runs.find((r) => r.role === "candidate");
  return !!b && !!c && b.harness_commit === c.harness_commit && (b.notes ?? "") === (c.notes ?? "");
};

/** 원장의 replay 이벤트를 비교마다 묶는다 */
export function comparisonsOf(events: LedgerEvent[]): Map<string, ReplayEvent[]> {
  const out = new Map<string, ReplayEvent[]>();
  for (const e of events) if (e.type === "replay") out.set(e.compare, [...(out.get(e.compare) ?? []), e]);
  return out;
}

function rowsOf(runs: ReplayEvent[]): Comparison["rows"] {
  const tasks = [...new Set(runs.map((r) => r.task))].sort((a, b) => taskNum(a) - taskNum(b));
  return tasks.map((task) => {
    const base = runs.filter((r) => r.task === task && r.role === "base").at(-1);
    const candidate = runs.filter((r) => r.task === task && r.role === "candidate").at(-1);
    return { task, platforms: (base ?? candidate)?.platforms ?? [], ...(base ? { base } : {}), ...(candidate ? { candidate } : {}) };
  });
}

const complete = (rows: Comparison["rows"]) => rows.length > 0 && rows.every((r) => r.base && r.candidate);

/**
 * 비교 하나를 판정한다. 흔들림 폭은 이 비교 앞의 가장 최근 흔들림 재기(같은 세트, 같은 작업·플랫폼, 다 돈 것)에서 지표마다 |기준 - 후보|.
 * - 흔들림 재기(base = candidate)는 판정하지 않는다.
 * - 후보가 한 작업이라도 끝까지 가지 못하면 나빠짐 (명세).
 * - 흔들림을 재지 않았으면 지표 차이는 판정하지 않는다 (끝까지 감).
 * - 흔들림보다 큰 차이가 하나라도 나쁜 쪽이면 나빠짐, 좋은 쪽만 있으면 나아짐, 없으면 차이 없음.
 */
export function compareRuns(events: LedgerEvent[], id: string): Comparison | null {
  const all = comparisonsOf(events);
  const runs = all.get(id);
  if (!runs?.length) return null;
  const rows = rowsOf(runs);
  const first = runs[0];
  const base = runs.find((r) => r.role === "base")?.harness_commit ?? "";
  const candidate = runs.find((r) => r.role === "candidate")?.harness_commit ?? "";
  const baseNotes = runs.find((r) => r.role === "base")?.notes ?? "";
  const learning = runs.find((r) => r.role === "candidate" && r.learning)?.learning ?? null;
  const noise = !!base && isNoise(runs);
  const totals = { base: totalsOf(rows.flatMap((r) => (r.base ? [r.base] : []))), candidate: totalsOf(rows.flatMap((r) => (r.candidate ? [r.candidate] : []))) };
  const notes: string[] = [];
  const unfinished = rows.filter((r) => r.candidate && r.candidate.result !== "done").map((r) => r.task);

  // 흔들림 폭: 이 비교보다 앞의 흔들림 재기. 이 비교의 작업을 모두 담은 흔들림 재기면 그 작업들로만 잰다 (조각 5: 후보마다 세트가 조금씩 다름).
  // 주의점을 넣어 돌린 비교는 같은 주의점(기준)으로 잰 흔들림만 쓴다
  const order = [...all.keys()];
  const before = order.slice(0, order.indexOf(id));
  let noiseFrom: string | null = null;
  let bands: Partial<Record<MetricKey, number>> | null = null;
  if (!noise) {
    const want = new Set(rows.map(rowKey));
    for (const nid of [...before].reverse()) {
      const nr = all.get(nid)!;
      const allRows = rowsOf(nr);
      if (!isNoise(nr) || nr[0].set !== first.set || !complete(allRows)) continue;
      if ((nr.find((r) => r.role === "base")?.notes ?? "") !== baseNotes) continue;
      const nrows = allRows.filter((r) => want.has(rowKey(r)));
      if (nrows.length !== want.size) {
        notes.push(`가장 가까운 흔들림 재기(${nid})는 작업이 달라 쓰지 않았습니다`);
        break;
      }
      const tb = totalsOf(nrows.map((r) => r.base!));
      const tc = totalsOf(nrows.map((r) => r.candidate!));
      bands = Object.fromEntries(METRICS.map((m) => [m.key, Math.abs((metricOf(tb, m.key) ?? 0) - (metricOf(tc, m.key) ?? 0))]));
      noiseFrom = nid;
      break;
    }
  }
  const judged: Judged[] = METRICS.map((m) => {
    const b = metricOf(totals.base, m.key);
    const c = metricOf(totals.candidate, m.key);
    const band = bands ? round(bands[m.key] ?? 0, 4) : null;
    let verdict: Judged["verdict"] = "판정 안 함";
    if (!noise && bands && b !== null && c !== null) {
      const delta = c - b;
      const good = m.better === "up" ? delta > 0 : delta < 0;
      verdict = Math.abs(delta) > (band ?? 0) ? (good ? "나아짐" : "나빠짐") : "흔들림 안";
    }
    return { key: m.key, label: m.label, base: b, candidate: c, band, verdict };
  });
  let verdict: Comparison["verdict"];
  if (!complete(rows)) verdict = "다 돌지 못함";
  else if (noise) verdict = "흔들림을 잼";
  else if (unfinished.length) verdict = "나빠짐";
  else if (!bands) verdict = "끝까지 감";
  else if (judged.some((j) => j.verdict === "나빠짐")) verdict = "나빠짐";
  else if (judged.some((j) => j.verdict === "나아짐")) verdict = "나아짐";
  else verdict = "차이 없음";
  if (!noise && !bands && complete(rows)) notes.push("흔들림을 아직 재지 않아 지표 차이는 판정하지 않았습니다. 같은 세트를 --base와 --candidate에 같은 커밋으로 먼저 돌립니다");
  return { id, set: first.set, base, candidate, noise, rows, totals, judged, unfinished, noiseFrom, learning, verdict, notes };
}

const fmt = (k: MetricKey | "done", v: number | null | undefined): string => {
  if (v === null || v === undefined) return "-";
  if (k === "rate") return `${Math.round(v * 100)}%`;
  if (k === "tokens") return v >= 10_000 ? `${Math.round(v / 1000).toLocaleString("en-US")}k` : String(v);
  if (k === "minutes") return `${v}분`;
  return String(v);
};
const arrow = (a: string, b: string) => (a === b ? a : `${a} → ${b}`);
const runCell = (r: ReplayEvent | undefined, f: (r: ReplayEvent) => string) => (r ? f(r) : "-");
const resultWord = (r: ReplayEvent | undefined) => (!r ? "-" : r.result === "done" ? "예" : r.result === "stopped" ? "멈춤" : "오류");

export function renderComparison(c: Comparison): string {
  const lines = [
    `# 시험 세트 비교 ${c.id} (${c.set === "small" ? "작은 세트" : "큰 세트"})`,
    "",
    c.learning
      ? c.learning.startsWith("LC")
        ? // 공통 층 사본 (조각 5 5단계): 그 줄은 이미 기준에 있어 후보가 그 줄을 뺀 것이다 (9단계 실제 실행에서 「더함」으로 잘못 적혔음)
          `- 기준: 하네스 ${short(c.base)}와 지금 주의점(공통 층 ${c.learning} 포함) · 후보: 같은 하네스에서 공통 층 줄 ${c.learning}을 뺌`
        : `- 기준: 하네스 ${short(c.base)}와 지금 주의점 · 후보: 같은 하네스에 시험 중인 주의점 ${c.learning} 한 줄을 더함`
      : `- 기준: 하네스 ${short(c.base)} · 후보: 하네스 ${short(c.candidate)}${c.noise ? " (같은 버전: 흔들림 재기)" : ""}`,
    `- 판정: **${c.verdict}**${c.unfinished.length ? ` (후보가 끝까지 가지 못한 작업: ${c.unfinished.join(", ")})` : ""}`,
    ...(c.learning?.startsWith("LC") ? [`- 공통 층 줄 ${c.learning}로 읽으면 판정을 뒤집습니다: 후보(그 줄을 뺀 것)가 나빠졌으면 그 줄은 나아짐입니다`] : []),
    ...(c.noiseFrom ? [`- 흔들림 폭: ${c.noiseFrom}에서 잰 값 (이보다 작은 차이는 나아짐·나빠짐으로 치지 않음)`] : []),
    ...c.notes.map((n) => `- ${n}`),
    "",
    "| 작업 | 플랫폼 | 끝까지 (기준 → 후보) | 판단 노드 첫 통과 | 되돌림 | 토큰 | 시간 | 멈춤 |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const r of c.rows) {
    lines.push(
      `| ${r.task} | ${r.platforms.join(", ") || "backend"} | ${arrow(resultWord(r.base), resultWord(r.candidate))} | ${arrow(runCell(r.base, (x) => `${x.first_pass}/${x.decisions}`), runCell(r.candidate, (x) => `${x.first_pass}/${x.decisions}`))} | ${arrow(runCell(r.base, (x) => String(x.backtracks)), runCell(r.candidate, (x) => String(x.backtracks)))} | ${arrow(runCell(r.base, (x) => fmt("tokens", x.tokens)), runCell(r.candidate, (x) => fmt("tokens", x.tokens)))} | ${arrow(runCell(r.base, (x) => fmt("minutes", x.minutes)), runCell(r.candidate, (x) => fmt("minutes", x.minutes)))} | ${arrow(runCell(r.base, (x) => String(x.stopped)), runCell(r.candidate, (x) => String(x.stopped)))} |`,
    );
  }
  const tb = c.totals.base;
  const tc = c.totals.candidate;
  lines.push(`| 합계 | - | ${arrow(`${tb.done}/${tb.tasks}`, `${tc.done}/${tc.tasks}`)} | ${arrow(`${tb.firstPass}/${tb.decisions}`, `${tc.firstPass}/${tc.decisions}`)} | ${arrow(String(tb.backtracks), String(tc.backtracks))} | ${arrow(fmt("tokens", tb.tokens), fmt("tokens", tc.tokens))} | ${arrow(fmt("minutes", tb.minutes), fmt("minutes", tc.minutes))} | ${arrow(String(tb.stopped), String(tc.stopped))} |`);
  lines.push("", "| 지표 | 기준 | 후보 | 흔들림 폭 | 판정 |", "|---|---|---|---|---|");
  for (const j of c.judged) lines.push(`| ${j.label} | ${fmt(j.key, j.base)} | ${fmt(j.key, j.candidate)} | ${j.band === null ? "-" : fmt(j.key, j.band)} | ${j.verdict} |`);
  lines.push("", `표시 가격: 기준 $${tb.costUsd} · 후보 $${tc.costUsd}`);
  return lines.join("\n") + "\n";
}

/** 보고서 칸 (4dd report): 시험 세트 비교마다 한 줄 */
export function renderReplayReport(events: LedgerEvent[]): string {
  const ids = [...comparisonsOf(events).keys()];
  const lines = ["## 시험 세트 비교 (조각 4)", ""];
  if (!ids.length) return [...lines, "- 아직 돌린 비교가 없습니다 (4dd replay). 하네스를 바꿀 때만 돌립니다", ""].join("\n");
  lines.push("| 비교 | 세트 | 기준 → 후보 | 작업 | 끝까지 | 첫 통과율 | 되돌림 | 토큰 | 시간 | 판정 |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const id of ids) {
    const c = compareRuns(events, id)!;
    const tb = c.totals.base;
    const tc = c.totals.candidate;
    lines.push(
      `| ${id} | ${c.set === "small" ? "작은" : "큰"} | ${c.learning ? `${short(c.base)} + ${c.learning}` : `${short(c.base)} → ${short(c.candidate)}`} | ${c.rows.length} | ${tb.done} → ${tc.done} | ${arrow(fmt("rate", tb.rate), fmt("rate", tc.rate))} | ${arrow(String(tb.backtracks), String(tc.backtracks))} | ${arrow(fmt("tokens", tb.tokens), fmt("tokens", tc.tokens))} | ${arrow(fmt("minutes", tb.minutes), fmt("minutes", tc.minutes))} | ${c.verdict} |`,
    );
  }
  lines.push("", "- 흔들림 재기(같은 버전 두 번)보다 작은 차이는 나아짐·나빠짐으로 치지 않습니다. 후보가 한 작업이라도 끝까지 가지 못하면 나빠짐입니다.", "");
  return lines.join("\n");
}

// ---------------------------------------------------------------- 4dd replay

export interface ReplayOptions {
  root: string;
  set: ReplaySet;
  base: string;
  candidate: string;
  agent?: Agent;
  tasks?: string[];
  timeoutMin?: number;
  /** 꺼낸 폴더를 지우지 않음 (살펴보기) */
  keep?: boolean;
  /** 기준 버전의 결과가 같은 세트·작업으로 앞 비교에 있으면 다시 돌리지 않고 씀 */
  reuseBase?: boolean;
  /** 역할마다 넣을 승격된 주의점 (조각 5). 없으면 주의점 없이 돎 */
  notes?: { base: Note[]; candidate: Note[] };
  /** 후보가 시험하는 학습 항목 (조각 5) */
  learning?: string;
  /** 시험: 버전 꺼내기, 돌리기, 설치를 바꿔 끼움 */
  versions?: { base: HarnessVersion; candidate: HarnessVersion };
  runner?: Runner;
  install?: (root: string) => void;
  log?: (line: string) => void;
}

export interface ReplayOutcome {
  /** 0 통과 · 1 나빠짐(또는 잘못된 사용) · 2 환경 */
  code: 0 | 1 | 2;
  compare: string | null;
  text: string;
  file: string | null;
}

/** 쌓인 작업과 검증, 작은 세트 (4dd replay list) */
export function describeReplaySet(root: string): string {
  const { entries, notes } = readReplayEntries(root);
  if (!entries.length) return ["쌓인 작업이 없습니다. N29가 작업을 끝낼 때마다 .4dd/replay/에 쌓습니다", ...notes].join("\n");
  const lines = [`쌓인 작업 ${entries.length}개 (${REPLAY_DIR}/)`, "", "| 작업 | 유형 | 플랫폼 | 시작 커밋 | 처음 실행 (첫 통과 · 되돌림 · 토큰 · 시간 · 사람) | 다시 돌릴 수 있나 |", "|---|---|---|---|---|---|"];
  for (const e of entries) {
    const bad = checkEntry(root, e);
    const f = e.first_run;
    lines.push(`| ${e.task} ${e.title} | ${e.type} | ${e.platforms.join(", ") || "-"} | ${short(e.start_commit)} | ${f.first_pass}/${f.decisions} · ${f.backtracks} · ${fmt("tokens", f.tokens)} · ${f.minutes}분 · ${f.humans ?? 0} | ${bad ? `아니오: ${bad} (정리 대상)` : "예"} |`);
  }
  const ok = entries.filter((e) => !checkEntry(root, e));
  const small = pickSet(ok, "small");
  lines.push("", `작은 세트: ${small.items.map((i) => `${i.entry.task}(${i.platforms.join(", ") || "backend"})`).join(", ") || "없음"}`, ...small.notes.map((n) => `- ${n}`), ...notes.map((n) => `- ${n}`));
  return lines.join("\n");
}

export function runReplay(opts: ReplayOptions): ReplayOutcome {
  const root = resolve(opts.root);
  const log = opts.log ?? (() => {});
  const nodes = loadNodes();
  const H = nodes.version;
  const fail = (code: 1 | 2, text: string): ReplayOutcome => ({ code, compare: null, text, file: null });

  const { entries, notes: readNotes } = readReplayEntries(root);
  const picked = pickSet(entries, opts.set, opts.tasks);
  const notes = [...readNotes, ...picked.notes];
  const items: SetItem[] = [];
  for (const it of picked.items) {
    const bad = checkEntry(root, it.entry);
    if (bad) notes.push(`${it.entry.task}를 세트에서 뺐습니다: ${bad} (정리 대상: ${replayFile(it.entry.task)})`);
    else items.push(it);
  }
  if (!items.length) return fail(2, ["다시 돌릴 작업이 없습니다", ...notes.map((n) => `- ${n}`)].join("\n"));

  const work = mkdtempSync(join(tmpdir(), "4dd-replay-"));
  try {
    let versions: { base: HarnessVersion; candidate: HarnessVersion };
    try {
      versions = opts.versions ?? { base: materializeVersion(opts.base, work), candidate: materializeVersion(opts.candidate, work) };
    } catch (e) {
      if (e instanceof ReplayError) return fail(e.code, e.message);
      throw e;
    }
    const noteHash = { base: notesHash(opts.notes?.base), candidate: notesHash(opts.notes?.candidate) };
    const noise = versions.base.sha === versions.candidate.sha && noteHash.base === noteHash.candidate;
    // 역할마다 넣을 주의점 목록 파일 (다시 돌리는 실행의 4dd context가 읽음)
    const noteEnv: Record<"base" | "candidate", Record<string, string>> = { base: {}, candidate: {} };
    for (const role of ["base", "candidate"] as const) {
      // 목록이 비어도 파일을 넘긴다: 넘기지 않으면 꺼낸 프로젝트의 승격된 주의점(두 층)이 들어가 기준이 달라진다 (조각 5 4단계)
      const list = opts.notes?.[role];
      if (!list) continue;
      const file = join(work, `notes-${role}.yaml`);
      writeNotesFile(file, list);
      noteEnv[role] = { [NOTES_ENV]: file };
    }
    const before = readEvents(root).events;

    // 큰 세트는 작은 세트를 통과한 후보만 (명세)
    if (opts.set === "large" && !noise) {
      const passedSmall = [...comparisonsOf(before).keys()].map((id) => compareRuns(before, id)!).some((c) => c.set === "small" && c.candidate === versions.candidate.sha && !c.noise && ["나아짐", "차이 없음", "끝까지 감"].includes(c.verdict));
      if (!passedSmall) return fail(1, `후보 ${short(versions.candidate.sha)}가 아직 작은 세트를 통과하지 않았습니다. 작은 세트를 먼저 돌립니다 (4dd replay --set small)`);
    }

    const compare = nextId(before, "RP");
    const timeoutMs = (opts.timeoutMin ?? 120) * 60_000;
    const runner = opts.runner ?? spawnRunner;
    log(
      opts.learning
        ? `${compare}: 작은 세트 ${items.map((i) => i.entry.task).join(", ")}를 하네스 ${short(versions.base.sha)}에 지금 주의점(기준)과 주의점 ${opts.learning}을 더한 것(후보)으로 돌립니다`
        : `${compare}: ${opts.set === "small" ? "작은" : "큰"} 세트 ${items.map((i) => i.entry.task).join(", ")}를 하네스 ${short(versions.base.sha)}(기준)와 ${short(versions.candidate.sha)}(후보)로 돌립니다${noise ? " (같은 버전: 흔들림 재기)" : ""}`,
    );

    // 기준 결과 다시 쓰기: 같은 세트·작업·플랫폼으로 기준 버전이 돈 가장 최근 결과
    const reuse = (task: string, platforms: string[]): ReplayEvent | undefined =>
      opts.reuseBase && !noise
        ? before
            .filter(
              (e): e is ReplayEvent =>
                e.type === "replay" && e.harness_commit === versions.base.sha && (e.notes ?? "") === (noteHash.base ?? "") && !e.learning && e.task === task && e.set === opts.set && [...e.platforms].sort().join() === [...platforms].sort().join(),
            )
            .at(-1)
        : undefined;

    for (const role of ["base", "candidate"] as const) {
      const version = versions[role];
      for (const item of items) {
        const task = item.entry.task;
        const old = role === "base" ? reuse(task, item.platforms) : undefined;
        if (old) {
          const { ts: _ts, schema_version: _v, harness: _h, learning: _l, ...rest } = old;
          appendEvent(root, H, { ...rest, compare, role, from: old.compare });
          log(`${compare} ${role === "base" ? "기준" : "후보"} ${task}: ${old.compare}의 결과를 다시 씀`);
          continue;
        }
        let prepared: { root: string; startEvents: number };
        try {
          prepared = prepareProject(root, item, version, join(work, `${role}-${task}`), { ...(opts.install ? { install: opts.install } : {}), label: `${compare} ${role} ${task}` });
        } catch (e) {
          if (e instanceof ReplayError) return fail(e.code, `${compare}를 다 돌지 못했습니다: ${e.message}`);
          throw e;
        }
        const t0 = Date.now();
        const r = runner({ version, root: prepared.root, task, ...(opts.agent ? { agent: opts.agent } : {}), timeoutMs, env: noteEnv[role] });
        const m = measureRun(prepared.root, prepared.startEvents, nodes, task, r);
        appendEvent(root, H, {
          type: "replay",
          compare,
          set: opts.set,
          role,
          task,
          harness_commit: version.sha,
          platforms: item.platforms,
          result: m.result,
          first_pass: m.first_pass,
          decisions: m.decisions,
          backtracks: m.backtracks,
          tokens: m.tokens,
          ...(m.cost_usd !== undefined ? { cost_usd: m.cost_usd } : {}),
          minutes: m.minutes,
          stopped: m.stopped,
          ...(opts.agent ? { agent: opts.agent } : {}),
          ...(noteHash[role] ? { notes: noteHash[role] } : {}),
          ...(role === "candidate" && opts.learning ? { learning: opts.learning } : {}),
        });
        const wall = round((Date.now() - t0) / 60_000, 1);
        log(`${compare} ${role === "base" ? "기준" : "후보"} ${task}: ${m.result === "done" ? "끝까지 감" : m.result === "stopped" ? `멈춤${r.timedOut ? " (시간 초과)" : ""}` : "오류"} · 첫 통과 ${m.first_pass}/${m.decisions} · 되돌림 ${m.backtracks} · ${fmt("tokens", m.tokens)} 토큰 · ${wall}분${m.result !== "done" && r.output ? `\n  ${r.output.split("\n").slice(-3).join("\n  ")}` : ""}`);
      }
    }

    const events = readEvents(root).events;
    const c = compareRuns(events, compare)!;
    c.notes.push(...notes);
    const text = renderComparison(c);
    mkdirSync(join(root, REPLAY_RUNS_DIR), { recursive: true });
    const file = `${REPLAY_RUNS_DIR}/${compare}.md`;
    writeFileSync(join(root, file), text, "utf8");
    if (opts.keep) log(`꺼낸 폴더를 남겼습니다: ${work}`);
    return { code: c.verdict === "나빠짐" ? 1 : 0, compare, text, file };
  } finally {
    if (!opts.keep) rmSync(work, { recursive: true, force: true });
  }
}
