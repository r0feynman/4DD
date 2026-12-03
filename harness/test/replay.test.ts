// 시험 세트 (조각 4 8단계): N29가 끝낸 작업을 쌓고, 4dd replay가 하네스 두 버전으로 같은 작업을 다시 돌려 비교한다.
// 두 버전은 실제 하네스 코드를 복사한 폴더다. 「일부러 나쁘게 만든 버전」은 N24가 지난 관문 결과를 읽지 않게 nodes.yaml을 바꾼 것이다.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { git } from "../src/git.ts";
import { initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { canSessionWrite } from "../src/lock.ts";
import { getNode, loadNodes } from "../src/nodes.ts";
import { checkEntry, compareRuns, describeReplaySet, materializeVersion, pickSet, readReplayEntries, renderComparison, renderReplayReport, runReplay, type HarnessVersion, type ReplayEntry, type Runner } from "../src/replay.ts";
import { runLoop } from "../src/run.ts";

const HARNESS = join(dirname(fileURLToPath(import.meta.url)), "..");
const harnessModules = join(HARNESS, "node_modules");
const nodes = loadNodes();

const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/**
 * 각본 에이전트. 작업 Tn은 시나리오 Sn, 모듈 src/tn.ts를 쓴다. N24는 첫 차례에 구현하지 않고(관문 실패),
 * 다음 차례부터는 맥락에 「지난 관문 결과」가 있을 때만 고친다. 지난 관문 결과를 주지 않는 하네스에서는 끝까지 고치지 못한다.
 */
function scriptedAgent(): Adapter {
  const tried: Record<string, number> = {};
  const units: Record<string, number> = {};
  return {
    agent: "claude",
    runTurn(req: TurnRequest): TurnResult {
      const root = req.root;
      const node = req.env.FOURDD_NODE;
      const task = /작업 (T\d+)/.exec(req.prompt)?.[1] ?? "T?";
      if (req.sessionId === null) {
        const { events } = readEvents(root);
        appendEvent(root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const done = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `sess-${task}`, text: "끝", tokens: { input: 100, output: 50 }, costUsd: 0.01, minutes: 0.1, turns: 2, timedOut: false, ...extra });
      if (req.readOnly) return done({ sessionId: `review-${task}-${node}`, structured: { pass: true, cause: null, fix_in: null, findings: [] } });
      const k = task.slice(1);
      if (node === "N22") put(root, `tests/acceptance/S${k}.test.ts`, `import { test, expect } from "vitest";\nimport { ok } from "../../src/t${k}.ts";\ntest("S${k}", () => { expect(ok).toBe(true); });\n`);
      if (node === "N23") {
        const i = (units[task] = (units[task] ?? 0) + 1);
        put(root, `tests/unit/t${k}_${i}.test.ts`, `import { test, expect } from "vitest";\nimport * as m from "../../src/t${k}.ts";\ntest("t${k} ${i}", () => { expect((m as Record<string, unknown>).v${i}).toBe(true); });\n`);
      }
      if (node === "N24") {
        const n = (tried[task] = (tried[task] ?? 0) + 1);
        if (n === 1 || !req.prompt.includes("### 지난 관문 결과")) return done();
        put(root, `src/t${k}.ts`, ["export const ok = true;", ...Array.from({ length: units[task] ?? 0 }, (_, j) => `export const v${j + 1} = true;`)].join("\n") + "\n");
      }
      return done();
    },
  };
}

/** 하네스 코드를 복사한 버전 폴더. bad면 N24가 지난 관문 결과를 읽지 않는다 (일부러 나쁘게 만든 버전) */
function copyHarness(dest: string, bad: boolean): string {
  for (const d of ["src", "nodes", "skills"]) cpSync(join(HARNESS, d), join(dest, d), { recursive: true });
  cpSync(join(HARNESS, "package.json"), join(dest, "package.json"));
  symlinkSync(harnessModules, join(dest, "node_modules"), "dir");
  if (bad) {
    const file = join(dest, "nodes", "nodes.yaml");
    const text = readFileSync(file, "utf8");
    const i = text.indexOf("\nN24:");
    const j = text.indexOf("reads: [task, requirements, scenarios, design, screens, last_gate, hint]", i);
    expect(j).toBeGreaterThan(i);
    writeFileSync(file, text.slice(0, j) + "reads: [task, requirements, scenarios, design, screens, hint]" + text.slice(j + "reads: [task, requirements, scenarios, design, screens, last_gate, hint]".length));
  }
  return dest;
}

const linkModules = (root: string) => symlinkSync(harnessModules, join(root, "node_modules"), "dir");

let source = "";

// 시험이 만든 임시 폴더는 시험이 끝나면 지운다 (npm test마다 /tmp에 쌓이지 않게)
const temps: string[] = [];
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

beforeAll(() => {
  source = join(tempDir("4dd-replay-src-"), "proj");
  initProject(source, { install: false });
  linkModules(source);
  const r = runLoop({ root: source, adapter: scriptedAgent() });
  expect(r.reason, r.message).toBe("done");
}, 180_000);

describe("시험 세트 쌓기 (N29)", () => {
  it("끝낸 작업마다 시작 커밋(N21 커밋), 작업 유형, 처음 실행의 지표를 .4dd/replay/에 남기고 N29 커밋에 넣는다", () => {
    const { entries, notes } = readReplayEntries(source);
    expect(notes).toEqual([]);
    expect(entries.map((e) => e.task)).toEqual(["T1", "T2", "T3"]);
    const events = readEvents(source).events;
    const n21 = events.find((e) => e.type === "commit" && e.node === "N21" && e.task === "T2");
    const t2 = entries[1];
    expect(t2).toMatchObject({ task: "T2", feature: "login", type: "backend", platforms: [], start_commit: n21?.type === "commit" ? n21.sha : "?", agent: "claude", harness: nodes.version });
    expect(t2.title).toContain("연속 실패 수 세기");
    // 처음 실행: N24가 한 번 실패하고 끝까지 감 (N21은 다시 돌릴 때 이미 지난 노드라 빼고 잰다)
    expect(t2.first_run).toMatchObject({ result: "done", backtracks: 1, stopped: 0, humans: 0 });
    expect(t2.first_run.decisions).toBeGreaterThan(0);
    expect(t2.first_run.tokens).toBeGreaterThan(0);
    // N29 커밋에 함께 들어가 작업 트리가 깨끗하다
    expect(git(source, ["status", "--porcelain", "--", ".", ":!.4dd/events.jsonl"]).trim()).toBe("");
    const n29 = git(source, ["log", "--format=%H", "--grep", "^N29 T2"]).trim().split("\n")[0];
    expect(git(source, ["show", "--name-only", "--format=", n29])).toContain(".4dd/replay/T2.yaml");
    // 세션은 쌓인 작업을 고칠 수 없다
    expect(canSessionWrite(source, getNode(nodes, "N24"), ".4dd/replay/T2.yaml").allowed).toBe(false);
    expect(parse(readFileSync(join(source, ".4dd/replay/T2.yaml"), "utf8")).start_commit).toBe(t2.start_commit);
  });

  it("다시 돌리기 전에 시작 커밋과 작업을 확인하고, 없으면 세트에서 빼 정리 대상으로 알린다", () => {
    const [t1] = readReplayEntries(source).entries;
    expect(checkEntry(source, t1)).toBeNull();
    expect(checkEntry(source, { ...t1, start_commit: "0123456789abcdef0123456789abcdef01234567" })).toContain("저장소에 없습니다");
    expect(checkEntry(source, { ...t1, task: "T9" })).toContain("끝나지 않은 T9가 없습니다");
    expect(describeReplaySet(source)).toContain("작은 세트: T1(backend), T2(backend)");
  });
});

const entry = (task: string, type: ReplayEntry["type"], platforms: ReplayEntry["platforms"], humans = 0): ReplayEntry => ({
  task,
  title: task,
  feature: "f",
  type,
  platforms,
  start_commit: "abcdef1",
  harness: "0.1.0",
  recorded: "2026-12-02T00:00:00Z",
  first_run: { result: "done", first_pass: 3, decisions: 4, backtracks: 1, tokens: 1000, minutes: 5, stopped: 0, humans },
});

describe("세트 고르기", () => {
  it("작은 세트는 백엔드 둘과 웹 화면 하나(웹에서만), 사람 손 없이 끝난 작업을 먼저. 큰 세트는 모두", () => {
    const all = [entry("T1", "backend", [], 1), entry("T2", "mobile", ["android", "web"]), entry("T3", "backend", []), entry("T4", "backend", []), entry("T5", "mobile", ["android"]), entry("T6", "web", ["web"])];
    const small = pickSet(all, "small");
    expect(small.items.map((i) => `${i.entry.task}:${i.platforms.join("+")}`)).toEqual(["T2:web", "T3:", "T4:"]);
    expect(small.notes).toEqual([]);
    expect(pickSet(all, "large").items.map((i) => `${i.entry.task}:${i.platforms.join("+")}`)).toEqual(["T1:", "T2:android+web", "T3:", "T4:", "T5:android", "T6:web"]);
    expect(pickSet([entry("T1", "backend", [])], "small").notes).toEqual(["작은 세트에 넣을 백엔드 작업이 1개뿐입니다 (둘이어야 함)", "작은 세트에 넣을 웹 화면 작업이 없습니다 (웹에서 돌린 화면 작업이 쌓이면 들어감)"]);
    // 작업을 골라 줄 때도 세트의 플랫폼 규칙은 그대로
    const picked = pickSet(all, "small", ["T5", "T2", "T9"]);
    expect(picked.items.map((i) => `${i.entry.task}:${i.platforms.join("+")}`)).toEqual(["T2:web"]);
    expect(picked.notes).toEqual(["T5는 웹에서 돌리지 않는 화면 작업이라 작은 세트에 넣지 않습니다", "T9는 쌓인 작업에 없습니다"]);
  });
});

describe("4dd replay", () => {
  it("지금 버전과 일부러 나쁘게 만든 버전을 작은 세트로 돌리면 비교표에 차이가 보이고 나빠짐(1)으로 끝난다", async () => {
    const tmp = tempDir("4dd-replay-ver-");
    const good: HarnessVersion = { rev: "good", sha: "1111111111111111111111111111111111111111", dir: copyHarness(join(tmp, "good"), false) };
    const bad: HarnessVersion = { rev: "bad", sha: "2222222222222222222222222222222222222222", dir: copyHarness(join(tmp, "bad"), true) };
    // 그 버전의 실제 지휘 루프를 불러 각본 에이전트로 돌린다 (작업 하나만, 4dd run --max-tasks 1과 같음)
    const mods = new Map<string, typeof import("../src/run.ts")>();
    for (const v of [good, bad]) mods.set(v.dir, (await import(pathToFileURL(join(v.dir, "src", "run.ts")).href)) as typeof import("../src/run.ts"));
    const seen: string[] = [];
    const runner: Runner = ({ version, root, task }) => {
      seen.push(`${version.rev}:${task}:${git(root, ["log", "-1", "--format=%s"]).trim()}`);
      const r = mods.get(version.dir)!.runLoop({ root, adapter: scriptedAgent(), maxTasks: 1 });
      return { code: r.reason === "done" || r.reason === "paused" ? 0 : r.reason === "error" ? 1 : 3, timedOut: false, output: r.message };
    };
    const lines: string[] = [];
    const r = runReplay({ root: source, set: "small", base: "good", candidate: "bad", versions: { base: good, candidate: bad }, runner, install: linkModules, log: (l) => lines.push(l) });
    expect(r.code, r.text).toBe(1);
    expect(r.compare).toBe("RP1");
    // 작은 세트: 백엔드 둘 (이 시험 프로젝트에는 웹 화면 작업이 없음)
    expect(seen.map((s) => s.split(":").slice(0, 2).join(":"))).toEqual(["good:T1", "good:T2", "bad:T1", "bad:T2"]);
    expect(seen[0]).toContain("replay: RP1 base T1");
    const c = compareRuns(readEvents(source).events, "RP1")!;
    expect(c.rows.map((x) => `${x.task} ${x.base?.result} ${x.candidate?.result}`)).toEqual(["T1 done stopped", "T2 done stopped"]);
    expect(c.unfinished).toEqual(["T1", "T2"]);
    expect(c.verdict).toBe("나빠짐");
    expect(c.rows[0].base).toMatchObject({ backtracks: 1, stopped: 0 });
    expect(c.rows[0].candidate!.backtracks).toBeGreaterThanOrEqual(3);
    expect(c.rows[0].candidate!.stopped).toBeGreaterThanOrEqual(1);
    expect(r.text).toContain("| T1 | backend | 예 → 멈춤 |");
    expect(r.text).toContain("판정: **나빠짐** (후보가 끝까지 가지 못한 작업: T1, T2)");
    expect(r.text).toContain("작은 세트에 넣을 웹 화면 작업이 없습니다");
    expect(readFileSync(join(source, ".4dd/replay/runs/RP1.md"), "utf8")).toBe(r.text);
    expect(lines[0]).toContain("RP1: 작은 세트 T1, T2를 하네스 11111111(기준)와 22222222(후보)로 돌립니다");
    // 원래 시험 프로젝트는 건드리지 않는다 (원장에 replay 이벤트만 붙음)
    expect(git(source, ["status", "--porcelain", "--", ".", ":!.4dd/events.jsonl"]).trim()).toBe("");
    expect(readEvents(source).events.filter((e) => e.type === "replay")).toHaveLength(4);
    // 보고서 칸
    expect(renderReplayReport(readEvents(source).events)).toContain("| RP1 | 작은 | 11111111 → 22222222 | 2 | 2 → 0 |");
  }, 300_000);

  it("하네스 커밋을 꺼내 그 버전의 4dd run을 프로세스로 돌린다 (같은 커밋 둘이면 흔들림 재기)", () => {
    // 하네스 저장소 흉내: harness/ 아래 package.json(지금과 같은 의존 패키지)과 4dd run 대역
    const repo = tempDir("4dd-replay-repo-");
    put(repo, "harness/package.json", readFileSync(join(HARNESS, "package.json"), "utf8"));
    put(
      repo,
      "harness/src/cli.ts",
      [
        `import { appendEvent, nextId, readEvents } from ${JSON.stringify(pathToFileURL(join(HARNESS, "src", "ledger.ts")).href)};`,
        "const args = process.argv.slice(2);",
        'const root = args[args.indexOf("--root") + 1];',
        'if (args[0] !== "run" || args[args.indexOf("--max-tasks") + 1] !== "1") process.exit(1);',
        "const { events } = readEvents(root);",
        'const task = events.filter((e) => e.type === "node_end" && e.node === "N21").at(-1).task;',
        'const id = nextId(events, "NR");',
        'appendEvent(root, "0.1.0", { type: "node_start", id, node: "N29", task, session: null });',
        'appendEvent(root, "0.1.0", { type: "node_end", id, node: "N29", task, result: "pass", task_done: true, minutes: 0.5 });',
        'console.log("작업 1개를 끝내고 멈췄습니다");',
      ].join("\n") + "\n",
    );
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "fake harness"]);
    const dest = tempDir("4dd-replay-out-");
    const v = materializeVersion("main", dest, { top: repo, sub: "harness" });
    expect(v.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(join(v.dir, "src", "cli.ts"))).toBe(true);
    expect(existsSync(join(v.dir, "node_modules", "zod"))).toBe(true);
    // 의존 패키지가 다른 커밋은 돌리지 않는다 (하네스 폴더 안에서 설치하지 않음)
    put(repo, "harness/package.json", readFileSync(join(HARNESS, "package.json"), "utf8").replace('"zod"', '"zod-x"'));
    git(repo, ["commit", "-q", "-am", "deps"]);
    expect(() => materializeVersion("main", dest, { top: repo, sub: "harness" })).toThrow("의존 패키지가 지금 하네스와 다릅니다");

    const r = runReplay({ root: source, set: "small", base: "x", candidate: "x", tasks: ["T3"], versions: { base: v, candidate: v }, install: linkModules });
    expect(r.code, r.text).toBe(0);
    const c = compareRuns(readEvents(source).events, r.compare!)!;
    expect(c.noise).toBe(true);
    expect(c.verdict).toBe("흔들림을 잼");
    expect(c.rows.map((x) => `${x.task} ${x.base?.result} ${x.candidate?.result} ${x.base?.minutes}`)).toEqual(["T3 done done 0.5"]);
  });
});

describe("흔들림과 판정", () => {
  const A = "aaaaaaa";
  const B = "bbbbbbb";
  let n = 0;
  const run = (compare: string, role: "base" | "candidate", sha: string, task: string, m: Partial<Extract<LedgerEvent, { type: "replay" }>> = {}): LedgerEvent => ({
    type: "replay",
    ts: new Date(Date.UTC(2026, 11, 2, 0, 0, n++)).toISOString(),
    schema_version: 1,
    harness: "0.1.0",
    compare,
    set: "small",
    role,
    task,
    harness_commit: sha,
    platforms: [],
    result: "done",
    first_pass: 3,
    decisions: 4,
    backtracks: 1,
    tokens: 1000,
    minutes: 10,
    stopped: 0,
    ...m,
  });
  const pair = (id: string, base: string, cand: string, c1: Partial<Extract<LedgerEvent, { type: "replay" }>>, c2 = c1, tasks = ["T1", "T2"]) => [
    ...tasks.map((t) => run(id, "base", base, t)),
    run(id, "candidate", cand, tasks[0], c1),
    ...tasks.slice(1).map((t) => run(id, "candidate", cand, t, c2)),
  ];

  it("같은 버전 두 번의 차이를 흔들림 폭으로 삼고, 그보다 큰 차이만 나아짐·나빠짐으로 친다", () => {
    const events: LedgerEvent[] = [
      // 흔들림을 재기 전: 지표는 판정하지 않음, 다만 후보가 끝까지 못 가면 나빠짐
      ...pair("RP1", A, B, { tokens: 5000 }),
      ...pair("RP2", A, B, { result: "stopped", stopped: 1 }, {}),
      // 흔들림 재기: 토큰 합 2000 → 2200 (폭 200), 시간 20 → 21 (폭 1)
      ...pair("RP3", A, A, { tokens: 1100, minutes: 10.5 }),
      ...pair("RP4", A, B, { tokens: 2000 }, {}), // 토큰 +1000 > 200: 나빠짐
      ...pair("RP5", A, B, { tokens: 1150 }, {}), // 토큰 +150 < 200: 흔들림 안
      ...pair("RP6", A, B, { backtracks: 0 }, { backtracks: 0 }), // 되돌림 2 → 0 > 0: 나아짐
      ...pair("RP7", A, B, {}, {}, ["T1", "T3"]), // 흔들림을 잰 작업과 다름
    ];
    const v = (id: string) => compareRuns(events, id)!;
    expect(v("RP1").verdict).toBe("끝까지 감");
    expect(v("RP1").judged.every((j) => j.verdict === "판정 안 함")).toBe(true);
    expect(v("RP1").notes[0]).toContain("흔들림을 아직 재지 않아");
    expect(v("RP2").verdict).toBe("나빠짐");
    expect(v("RP2").unfinished).toEqual(["T1"]);
    expect(v("RP3")).toMatchObject({ noise: true, verdict: "흔들림을 잼" });
    expect(v("RP4")).toMatchObject({ verdict: "나빠짐", noiseFrom: "RP3" });
    expect(v("RP4").judged.find((j) => j.key === "tokens")).toMatchObject({ base: 2000, candidate: 3000, band: 200, verdict: "나빠짐" });
    expect(v("RP5").verdict).toBe("차이 없음");
    expect(v("RP5").judged.find((j) => j.key === "tokens")!.verdict).toBe("흔들림 안");
    expect(v("RP6").verdict).toBe("나아짐");
    expect(v("RP6").judged.find((j) => j.key === "backtracks")).toMatchObject({ base: 2, candidate: 0, verdict: "나아짐" });
    expect(v("RP7")).toMatchObject({ verdict: "끝까지 감", noiseFrom: null });
    expect(v("RP7").notes[0]).toContain("RP3)는 작업이 달라 쓰지 않았습니다");
    const text = renderComparison(v("RP4"));
    expect(text).toContain("| 토큰 | 2000 | 3000 | 200 | 나빠짐 |");
    expect(text).toContain("흔들림 폭: RP3에서 잰 값");
    expect(renderReplayReport(events)).toContain("| RP6 | 작은 | aaaaaaa → bbbbbbb | 2 | 2 → 2 | 75% | 2 → 0 | 2000 | 20분 | 나아짐 |");
  });
});
