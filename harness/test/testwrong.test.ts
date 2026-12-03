// 조각 5 1단계: N24가 「N23의 테스트가 틀림」(test_wrong)을 남기면 리뷰 세션이 확인하고, 맞으면 N23으로 간다
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { humanAction } from "../src/human.ts";
import { initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";
import { runLoop } from "../src/run.ts";
import { loadState } from "../src/state.ts";
import { claimedCause, CLAIM_SCHEMA } from "../src/turn.ts";

const harnessModules = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules");
const nodes = loadNodes();
let root = "";

const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

const CLAIM = "test_wrong: tests/unit/t1_1.test.ts:3 — 테스트는 v1을 기대하지만 설계는 그런 값을 정하지 않음 (design.md)";

/** N24가 처음 claims번은 구현하지 않고 test_wrong을 남긴다. 확인 리뷰는 verdicts를 차례로 답한다 */
function claimingAgent(claims: number, verdicts: boolean[]): Adapter & { calls: { node: string; task: string; claimReview: boolean; prompt: string }[] } {
  const calls: { node: string; task: string; claimReview: boolean; prompt: string }[] = [];
  const units: Record<string, number> = {};
  let left = claims;
  const answers = [...verdicts];
  return {
    agent: "claude",
    calls,
    runTurn(req: TurnRequest): TurnResult {
      const node = req.env.FOURDD_NODE;
      const task = /작업 (T\d+)/.exec(req.prompt)?.[1] ?? "T?";
      const claimReview = !!req.readOnly && req.prompt.includes("## 작업 세션의 주장");
      calls.push({ node, task, claimReview, prompt: req.prompt });
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const done = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `sess-${task}`, text: "끝", tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 2, timedOut: false, ...extra });
      if (claimReview) {
        expect(req.jsonSchema).toBe(CLAIM_SCHEMA);
        const confirm = answers.shift() ?? false;
        return done({
          sessionId: `claim-${calls.length}`,
          structured: confirm
            ? { confirm: true, why: "테스트가 설계에 없는 v1을 기대합니다", tests: [{ file: "tests/unit/t1_1.test.ts", line: 3, why: "v1 대신 설계의 값을 기대해야 함" }] }
            : { confirm: false, why: "테스트는 설계대로이고 구현이 덜 됐습니다", tests: [] },
        });
      }
      if (req.readOnly) return done({ sessionId: `review-${calls.length}`, structured: { pass: true, cause: null, fix_in: null, findings: [] } });
      const k = task.slice(1);
      if (node === "N22") put(`tests/acceptance/S${k}.test.ts`, `import { test, expect } from "vitest";\nimport { ok } from "../../src/t${k}.ts";\ntest("S${k}", () => { expect(ok).toBe(true); });\n`);
      if (node === "N23") {
        const i = (units[task] = (units[task] ?? 0) + 1);
        put(`tests/unit/t${k}_${i}.test.ts`, `import { test, expect } from "vitest";\nimport * as m from "../../src/t${k}.ts";\ntest("t${k} ${i}", () => { expect((m as Record<string, unknown>).v${i}).toBe(true); });\n`);
      }
      if (node === "N24") {
        if (task === "T1" && left > 0) {
          left--;
          return done({ text: `구현하지 않았습니다.\n${CLAIM}` });
        }
        put(`src/t${k}.ts`, ["export const ok = true;", ...Array.from({ length: units[task] ?? 0 }, (_, j) => `export const v${j + 1} = true;`)].join("\n") + "\n");
      }
      return done();
    },
  };
}

const nodeSeq = (task: string) => readEvents(root).events.filter((e) => e.type === "node_end" && e.task === task).map((e) => (e.type === "node_end" ? `${e.node}:${e.result}${e.cause ? `(${e.cause})` : ""}` : ""));

const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "4dd-testwrong-"));
  temps.push(dir);
  root = join(dir, "proj");
  initProject(root, { install: false });
  symlinkSync(harnessModules, join(root, "node_modules"), "dir");
});

describe("세션의 마지막 말에서 test_wrong 찾기", () => {
  it("줄 머리의 test_wrong: 만 받고, 그 노드가 남길 수 없는 원인은 무시한다", () => {
    expect(claimedCause(nodes, "N24", `바꾼 것 없음\n${CLAIM}`)).toMatchObject({ cause: "test_wrong", review: "instructions/N24.review.md" });
    expect(claimedCause(nodes, "N24", "- `test_wrong: tests/unit/a.test.ts:1 — 기존 API와 다름`")?.claim).toBe("tests/unit/a.test.ts:1 — 기존 API와 다름");
    expect(claimedCause(nodes, "N24", "test_wrong이 아닙니다. 구현했습니다")).toBeNull();
    expect(claimedCause(nodes, "N23", CLAIM)).toBeNull();
  });
});

describe("N24의 test_wrong (조각 5)", () => {
  it("리뷰 세션이 맞다고 하면 N23으로 가서 테스트를 다시 쓰고, 그다음 N24가 통과한다", () => {
    const agent = claimingAgent(1, [true]);
    const r = runLoop({ root, adapter: agent, maxTasks: 1 });
    expect(r.reason, r.message).toBe("paused");
    expect(nodeSeq("T1")).toEqual(["N21:pass", "N22:pass", "N23:pass", "N24:fail(test_wrong)", "N23:pass", "N24:pass", "N25:pass", "N26:pass", "N27:pass", "N28:pass", "N29:pass"]);
    const events = readEvents(root).events;
    const fail = events.find((e) => e.type === "node_end" && e.node === "N24" && e.result === "fail");
    expect(events.some((e) => e.type === "classify" && e.node === "N24" && e.cause === "test_wrong" && e.by === "agent" && !e.needs_human)).toBe(true);
    // 확인 리뷰의 지시문이 loaded에 남고, 확인 결과가 다음 N23 차례의 맥락(지난 관문 결과)에 들어간다
    expect(fail?.type === "node_end" && fail.loaded.some((l) => l.kind === "instruction" && l.id === "N24.review")).toBe(true);
    const summary = readFileSync(join(root, ".4dd/gates", `${fail?.type === "node_end" ? fail.id : ""}.summary.md`), "utf8");
    expect(summary).toContain("리뷰 세션이 맞다고 했습니다 → N23에서 테스트를 다시 씁니다");
    const n23 = agent.calls.filter((c) => c.node === "N23" && !c.claimReview);
    expect(n23[1].prompt).toContain("리뷰 세션이 맞다고 했습니다");
    // 확인 리뷰는 주장과 관문 결과를 받는다
    const review = agent.calls.find((c) => c.claimReview)!;
    expect(review.prompt).toContain("## 작업 세션의 주장 (test_wrong)");
    expect(review.prompt).toContain("tests/unit/t1_1.test.ts:3");
    expect(loadState(root).state.done_tasks).toEqual(["T1"]);
  });

  it("리뷰 세션이 아니라고 하면 N24를 다시 하고, 리뷰의 까닭이 다음 N24 차례에 들어간다", () => {
    const agent = claimingAgent(1, [false]);
    const r = runLoop({ root, adapter: agent, maxTasks: 1 });
    expect(r.reason, r.message).toBe("paused");
    expect(nodeSeq("T1").slice(0, 5)).toEqual(["N21:pass", "N22:pass", "N23:pass", "N24:fail", "N24:pass"]);
    expect(readEvents(root).events.some((e) => e.type === "classify" && e.cause === "test_wrong")).toBe(false);
    const n24 = agent.calls.filter((c) => c.node === "N24" && !c.claimReview);
    expect(n24[1].prompt).toContain("리뷰 세션이 아니라고 했습니다 (테스트가 맞음, 구현을 고칩니다)");
  });

  it("세 번째 실패에서 확인된 test_wrong은 N24 횟수로 멈추지 않고 N23으로 간다", () => {
    const agent = claimingAgent(3, [false, false, true]);
    const r = runLoop({ root, adapter: agent, maxTasks: 1 });
    expect(r.reason, r.message).toBe("paused");
    expect(nodeSeq("T1").slice(3, 7)).toEqual(["N24:fail", "N24:fail", "N24:fail(test_wrong)", "N23:pass"]);
  });

  it("횟수를 넘겨 멈춘 N24를 사람이 test_wrong으로 바로잡으면 그것이 확인이라 N23으로 간다", () => {
    const agent = claimingAgent(3, [false, false, false]);
    const first = runLoop({ root, adapter: agent, maxTasks: 1 });
    expect(first.reason).toBe("wait_human");
    expect(loadState(root).state.waiting).toMatchObject({ node: "N24", reason: "budget_exceeded" });
    humanAction(root, "reclassify", "test_wrong");
    const second = runLoop({ root, adapter: agent, maxTasks: 1 });
    expect(second.reason, second.message).toBe("paused");
    expect(nodeSeq("T1").slice(6, 8)).toEqual(["N23:pass", "N24:pass"]);
  });
});
