// 조각 5 3단계: 시험 중인 줄을 시험 세트로 견준다. 같은 하네스 커밋에 지금 주의점(기준)과 그 줄을 더한 것(후보)을 각본 에이전트로 다시 돌린다.
// 각본 에이전트는 「승격된 주의점」에 그 줄이 있으면 다르게 움직인다: 「먼저 구현한다」면 N24를 첫 차례에 통과(나아짐), 「구현하지 않는다」면 끝까지 못 감(나빠짐).
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { buildContext } from "../src/context.ts";
import { initProject } from "../src/init.ts";
import { evidenceTasks, runTrials, trialQueue } from "../src/learn.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";
import { COMMON_ENV, NOTES_ENV, notesFor, notesHash, writeNotesFile } from "../src/notes.ts";
import { compareRuns, renderComparison, type HarnessVersion, type Runner } from "../src/replay.ts";
import { readLearnings, type Learning } from "../src/retro.ts";
import { runLoop } from "../src/run.ts";

const HARNESS = join(dirname(fileURLToPath(import.meta.url)), "..");
const harnessModules = join(HARNESS, "node_modules");
const nodes = loadNodes();
const temps: string[] = [];
const tempDir = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  temps.push(d);
  return d;
};
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const linkModules = (root: string) => symlinkSync(harnessModules, join(root, "node_modules"), "dir");

/** 본 주의점 (각본이 맥락에서 「승격된 주의점」을 읽은 횟수) */
const seenNotes: string[] = [];

/** N24는 첫 차례에 구현하지 않고 지난 관문 결과를 받으면 고친다. 주의점이 「먼저 구현한다」면 첫 차례에, 「구현하지 않는다」면 끝까지 하지 않는다 */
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
        const note = /## 승격된 주의점\n.*\n((?:- .*\n?)+)/.exec(req.prompt)?.[1] ?? "";
        if (note) seenNotes.push(note.trim());
        if (note.includes("구현하지 않는다")) return done();
        const n = (tried[task] = (tried[task] ?? 0) + 1);
        const early = note.includes("먼저 구현한다");
        if (!early && (n === 1 || !req.prompt.includes("### 지난 관문 결과"))) return done();
        put(root, `src/t${k}.ts`, ["export const ok = true;", ...Array.from({ length: units[task] ?? 0 }, (_, j) => `export const v${j + 1} = true;`)].join("\n") + "\n");
      }
      return done();
    },
  };
}

/** 지금 하네스를 그 버전으로 보고 지휘 루프를 이 프로세스에서 돌린다. 넘겨받은 주의점 목록은 환경 변수로 */
const version: HarnessVersion = { rev: "cur", sha: "3333333333333333333333333333333333333333", dir: HARNESS };
const runner: Runner = ({ root, env }) => {
  const prev = process.env[NOTES_ENV];
  if (env?.[NOTES_ENV]) process.env[NOTES_ENV] = env[NOTES_ENV];
  else delete process.env[NOTES_ENV];
  try {
    const r = runLoop({ root, adapter: scriptedAgent(), maxTasks: 1 });
    return { code: r.reason === "done" || r.reason === "paused" ? 0 : r.reason === "error" ? 1 : 3, timedOut: false, output: r.message };
  } finally {
    if (prev === undefined) delete process.env[NOTES_ENV];
    else process.env[NOTES_ENV] = prev;
  }
};

let source = "";
const learning = (id: string, line: string, evidence: string[], extra: Partial<Learning> = {}): Learning => ({
  id,
  scope: "project",
  kind: "instruction",
  change: `N24 지시문: ${line}`,
  evidence,
  metric: "backtracks_per_task",
  status: "trial",
  harness: nodes.version,
  verified_at: "2026-12-03",
  triage: "rule",
  node: "N24",
  line,
  ...extra,
});

beforeAll(() => {
  source = join(tempDir("4dd-trial-src-"), "proj");
  initProject(source, { install: false });
  linkModules(source);
  const r = runLoop({ root: source, adapter: scriptedAgent() });
  expect(r.reason, r.message).toBe("done");
}, 180_000);

describe("주의점이 맥락에 들어가는 길 (조각 5)", () => {
  it("넘겨받은 주의점 목록에서 그 노드의 줄만 지시문 뒤 「승격된 주의점」 칸에 넣고 loaded에 학습 ID를 남긴다", () => {
    const file = join(tempDir("4dd-trial-notes-"), "notes.yaml");
    writeNotesFile(file, [
      { id: "L5", node: "N24", line: "설계의 응답 꼴을 먼저 읽는다" },
      { id: "L6", node: "N27", line: "직전 실패 사례를 먼저 다시 돌린다" },
    ]);
    expect(notesFor("N24", { [NOTES_ENV]: file })).toEqual([{ id: "L5", node: "N24", line: "설계의 응답 꼴을 먼저 읽는다" }]);
    expect(notesFor("N24", {})).toEqual([]);
    process.env[NOTES_ENV] = file;
    try {
      const ctx = buildContext({ root: source, nodes, nodeId: "N24", task: "T1" });
      expect(ctx.prompt).toContain("## 승격된 주의점\n지난 스프린트들에서 이 노드에 대해 배운 것입니다. 지시문과 함께 지킵니다.\n- 설계의 응답 꼴을 먼저 읽는다");
      expect(ctx.prompt).not.toContain("직전 실패 사례");
      expect(ctx.loaded.find((l) => l.kind === "learning")).toMatchObject({ id: "L5" });
      // 확인 리뷰(다른 지시문)에는 넣지 않는다
      expect(buildContext({ root: source, nodes, nodeId: "N24", task: "T1", instruction: "instructions/N24.review.md", readOnly: true }).prompt).not.toContain("승격된 주의점");
    } finally {
      delete process.env[NOTES_ENV];
    }
    expect(notesHash([])).toBeUndefined();
    expect(notesHash([{ id: "L1", node: "N24", line: "a" }])).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("학습 후보 시험 (조각 5 3단계)", () => {
  it("근거 ID로 근거 작업을 찾고, 시험을 기다리는 줄을 오래된 것부터 고른다", () => {
    const events = readEvents(source).events;
    const fail = events.find((e) => e.type === "node_end" && e.node === "N24" && e.task === "T3" && e.result === "fail")!;
    const gate = events.find((e) => e.type === "gate_run" && e.run === (fail.type === "node_end" ? fail.id : ""))!;
    expect(evidenceTasks(events, [fail.type === "node_end" ? fail.id : ""])).toEqual(["T3"]);
    expect(evidenceTasks(events, [gate.type === "gate_run" ? gate.id : "", "RV9"])).toEqual(["T3"]);
    const list = [learning("L7", "b", []), learning("L2", "a", []), learning("L3", "c", [], { trial: { compare: "RP1", verdict: "same" } }), learning("L4", "d", [], { status: "candidate" })];
    expect(trialQueue(list).map((l) => l.id)).toEqual(["L2", "L7", "L3"]);
    // 4단계: 「차이 없음」은 다음 스프린트에 다시 시험한다 (새 줄 뒤에). 이번 스프린트에 시험한 줄은 빼고
    expect(trialQueue([...list.slice(0, 2), learning("L3", "c", [], { trial: { compare: "RP1", verdict: "same", sprint: "SP2" } })], "SP2").map((l) => l.id)).toEqual(["L2", "L7"]);
  });

  it("흔들림을 한 번 재고, 나아진 줄은 나아짐, 나빠진 줄은 나빠짐 (같은 하네스 커밋, 주의점만 다름)", () => {
    const events = readEvents(source).events;
    const fail = events.find((e) => e.type === "node_end" && e.node === "N24" && e.task === "T3" && e.result === "fail")!;
    const ev = fail.type === "node_end" ? fail.id : "";
    put(source, ".4dd/learnings.yaml", stringify([learning("L1", "구현 노드는 테스트를 읽고 먼저 구현한다", [ev]), learning("L2", "구현 노드는 구현하지 않는다", [ev])]));
    seenNotes.length = 0;
    const lines: string[] = [];
    const t = runTrials({ root: source, config: loadConfig(source), sprint: "SP1", version, runner, install: linkModules, log: (l) => lines.push(l) });
    expect(t.code, t.text).toBe(1);
    expect(t.results).toEqual([
      { id: "L1", compare: "RP2", verdict: "better" },
      { id: "L2", compare: "RP3", verdict: "worse" },
    ]);
    expect(t.noise).toBe("RP1");
    expect(t.text).toContain("- L1: 나아짐 (RP2)");
    // 흔들림 재기: 작은 세트(T1, T2)와 근거 작업 T3을 같은 하네스·같은 주의점(없음)으로 두 번
    const all = readEvents(source).events;
    const rp1 = compareRuns(all, "RP1")!;
    expect(rp1).toMatchObject({ noise: true, verdict: "흔들림을 잼", learning: null });
    expect(rp1.rows.map((r) => r.task)).toEqual(["T1", "T2", "T3"]);
    // 후보 비교: 기준은 흔들림 재기의 결과를 다시 쓰고, 후보만 돌림. 후보는 주의점 목록의 해시와 학습 ID를 남김
    const rp2 = compareRuns(all, "RP2")!;
    expect(rp2).toMatchObject({ noise: false, noiseFrom: "RP1", learning: "L1", verdict: "나아짐" });
    expect(rp2.judged.find((j) => j.key === "backtracks")).toMatchObject({ base: 3, candidate: 0, verdict: "나아짐" });
    const cand = all.filter((e) => e.type === "replay" && e.compare === "RP2" && e.role === "candidate");
    expect(cand.every((e) => e.type === "replay" && e.learning === "L1" && /^[0-9a-f]{12}$/.test(e.notes ?? ""))).toBe(true);
    expect(all.filter((e) => e.type === "replay" && e.compare === "RP2" && e.role === "base").every((e) => e.type === "replay" && e.from === "RP1" && !e.notes)).toBe(true);
    const rp3 = compareRuns(all, "RP3")!;
    expect(rp3).toMatchObject({ verdict: "나빠짐", learning: "L2" });
    expect(rp3.unfinished.length).toBeGreaterThan(0);
    // 다시 돌린 실행의 N24 맥락에 그 줄이 들어갔다
    expect(seenNotes.some((n) => n.includes("먼저 구현한다"))).toBe(true);
    expect(seenNotes.some((n) => n.includes("구현하지 않는다"))).toBe(true);
    // 학습 항목과 원장
    const list = readLearnings(source);
    expect(list.find((l) => l.id === "L1")!.trial).toMatchObject({ compare: "RP2", verdict: "better", noise: "RP1", sprint: "SP1" });
    expect(list.find((l) => l.id === "L2")!.trial).toMatchObject({ compare: "RP3", verdict: "worse" });
    expect(list.every((l) => l.status === "trial")).toBe(true);
    const trialEv = all.filter((e) => e.type === "learning" && e.action === "trial");
    expect(trialEv.map((e) => (e.type === "learning" ? `${e.id} ${e.compare} ${e.verdict}` : ""))).toEqual(["L1 RP2 better", "L2 RP3 worse"]);
    expect(lines[0]).toContain("RP1: 작은 세트 T1, T2, T3를");
    expect(lines.some((l) => l.includes("RP2: 작은 세트 T1, T2, T3를 하네스 33333333에 지금 주의점(기준)과 주의점 L1을 더한 것(후보)으로 돌립니다"))).toBe(true);
  }, 300_000);

  it("표시 가격 상한에 닿으면 미루고, Codex는 후보 수로만 막으며, 같은 흔들림을 다시 쓴다", () => {
    const events = readEvents(source).events;
    const fail = events.find((e) => e.type === "node_end" && e.node === "N24" && e.task === "T3" && e.result === "fail")!;
    const ev = fail.type === "node_end" ? fail.id : "";
    const prev = readLearnings(source);
    put(source, ".4dd/learnings.yaml", stringify([...prev, learning("L3", "구현 노드는 테스트 이름을 먼저 읽는다", [ev])]));
    const capped = runTrials({ root: source, config: loadConfig(source), ids: ["L3"], maxUsd: 0, version, runner, install: linkModules });
    expect(capped.results).toEqual([{ id: "L3", deferred: expect.stringContaining("표시 가격 상한 $0에 닿음") }]);
    expect(readLearnings(source).find((l) => l.id === "L3")!.trial).toBeUndefined();
    expect(readEvents(source).events.at(-1)).toMatchObject({ type: "learning", id: "L3", action: "trial", reason: "cost" });
    // Codex: 표시 가격이 없으니 상한으로 막지 않는다. 흔들림은 RP1을 다시 씀
    const lines: string[] = [];
    const codex = runTrials({ root: source, config: loadConfig(source), ids: ["L3"], maxUsd: 0, agent: "codex", version, runner, install: linkModules, log: (l) => lines.push(l) });
    expect(codex.noise).toBe("RP1");
    expect(lines[0]).toBe("흔들림은 RP1에서 잰 것을 씁니다 (같은 하네스·같은 주의점)");
    // L3은 각본이 기준과 똑같이 움직여 지표가 같다. 다만 하네스가 직접 판정하는 노드(N26, N28)의 시간은 실제 시계라 흔들림보다 크게 갈릴 수 있어 판정은 보지 않는다
    expect(codex.results[0]).toMatchObject({ id: "L3", compare: "RP4" });
    const rp4 = compareRuns(readEvents(source).events, "RP4")!;
    expect(rp4.judged.find((j) => j.key === "backtracks")).toMatchObject({ base: 3, candidate: 3, verdict: "흔들림 안" });
    // 시험할 수 없는 줄
    expect(runTrials({ root: source, config: loadConfig(source), ids: ["L9"], version, runner }).text).toContain("L9는 학습 항목에 없습니다");
  }, 300_000);
  it("공통 층(시험 중)의 줄은 이 프로젝트에서 그 줄을 뺀 것과 견주고, 판정을 뒤집어 그 줄이 있는 쪽으로 남긴다 (5단계)", () => {
    const dir = tempDir("4dd-trial-common-");
    const file = join(dir, "learnings.yaml");
    writeFileSync(file, stringify([{ ...learning("LC1", "구현 노드는 테스트를 읽고 먼저 구현한다", ["NR1"]), scope: "common", from: { project: "다른-앱", root_commit: "0".repeat(40), id: "L4" } }]));
    const prev = process.env[COMMON_ENV];
    process.env[COMMON_ENV] = file;
    try {
      const lines: string[] = [];
      const t = runTrials({ root: source, config: loadConfig(source), ids: ["LC1"], version, runner, install: linkModules, log: (l) => lines.push(l) });
      expect(lines[0]).toBe("공통 층(시험 중)의 줄을 이 프로젝트에서 다시 견줍니다: LC1");
      // 기준은 지금 넣는 주의점(공통 층의 LC1 포함)이라 흔들림을 새로 잰다. 후보는 LC1을 뺀 것: 각본이 먼저 구현하지 않아 나빠짐 → 뒤집어 나아짐
      expect(t.results).toEqual([{ id: "LC1", compare: expect.stringMatching(/^RP\d+$/), verdict: "better" }]);
      const c = compareRuns(readEvents(source).events, t.results[0].compare!)!;
      expect(c.verdict).toBe("나빠짐");
      // 비교표는 후보가 그 줄을 뺀 것이라고 적고, 뒤집어 읽는 법을 함께 적는다 (9단계 실제 실행에서 「더함」으로 잘못 적혔음)
      const md = renderComparison(c);
      expect(md).toContain("후보: 같은 하네스에서 공통 층 줄 LC1을 뺌");
      expect(md).toContain("공통 층 줄 LC1로 읽으면 판정을 뒤집습니다");
      const mirror = readLearnings(source).find((l) => l.id === "LC1")!;
      expect(mirror).toMatchObject({ scope: "common", status: "trial", trial: { verdict: "better" } });
      expect(readEvents(source).events.filter((e) => e.type === "learning").at(-1)).toMatchObject({ id: "LC1", action: "trial", layer: "common", verdict: "better" });
    } finally {
      if (prev === undefined) delete process.env[COMMON_ENV];
      else process.env[COMMON_ENV] = prev;
    }
  }, 300_000);
});
