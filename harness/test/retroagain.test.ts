// 조각 5 9단계: 회고 다시 하기 (4dd retro again).
// 하네스를 바꾸기 전에 끝난 스프린트의 학습 후보를 지금 하네스의 N44(거르기)로 다시 보게 한다.
// 끝난 마지막 스프린트를 다시 열고(원장 sprint retro), 다음 실행이 N44부터 돌고 다시 스프린트를 닫는다.
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { git } from "../src/git.ts";
import { addLearningCandidate } from "../src/human.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { loadNodes } from "../src/nodes.ts";
import { hashFiles } from "../src/plan.ts";
import { buildReview, recordFeedback } from "../src/po.ts";
import { PRODUCT_FILE } from "../src/product.ts";
import { decideNext } from "../src/route.ts";
import { retroAgain } from "../src/retro.ts";
import { runLoop } from "../src/run.ts";
import { loadState } from "../src/state.ts";
import { writeRetroTurn } from "./retro-helper.ts";
import { classifyAll, verifyAll } from "./verify-helper.ts";

const nodes = loadNodes();
const H = nodes.version;
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;

const PRODUCT = `# 제품 목표

## 목표
사용자가 로그인할 수 있다.

## 완성 조건
- P1 [요구사항] 사용자가 로그인할 수 있다
- P2 [PO] 써 보니 로그인이 편하다

## 이미 있는 요구사항
- P1: R1, R2, R3

## 범위 밖
- 없음

## 물을 것
- 없음
`;

/** 각본: N32 모두 검증됨, N33 의견, 회고는 노드가 맡은 칸. triage가 있으면 N44가 「거르기」 칸에 그 줄을 쓴다 */
function scripted(triage: { lines: string[] }): Adapter & { nodes: string[]; sessions: (string | null)[] } {
  const seen: string[] = [];
  const sessions: (string | null)[] = [];
  return {
    agent: "claude",
    nodes: seen,
    sessions,
    runTurn(req: TurnRequest): TurnResult {
      const node = req.env.FOURDD_NODE;
      seen.push(node);
      sessions.push(req.sessionId);
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, H, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const done = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `sess-${seen.length}`, text: "끝", tokens: { input: 100, output: 20 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false, ...extra });
      if (node === "N32") return done({ sessionId: `review-${seen.length}`, structured: verifyAll(req.prompt) });
      if (node === "N33") return done({ sessionId: `classify-${seen.length}`, structured: classifyAll(req.prompt) });
      writeRetroTurn(req);
      if (node === "N44" && triage.lines.length) appendFileSync(join(req.root, "retro", "SP1.md"), `\n## 거르기\n${triage.lines.map((l) => `- ${l}`).join("\n")}\n`);
      return done();
    },
  };
}

describe("회고 다시 하기 (조각 5 9단계, 4dd retro again)", () => {
  let root = "";
  const triage = { lines: [] as string[] };
  const agent = scripted(triage);
  const ends = () =>
    readEvents(root)
      .events.filter((e) => e.type === "node_end" && e.sprint === "SP1" && (nodes.nodes[e.node]?.stage ?? 0) === 4)
      .map((e) => (e.type === "node_end" ? `${e.node}:${e.result}` : ""));
  const again = (sprint?: string, reason = "지금 하네스로 학습 후보를 다시 거름") => {
    const { state } = loadState(root);
    return retroAgain(root, readEvents(root).events, nodes, state, sprint, (e) => appendEvent(root, H, e), reason);
  };

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-retroagain-")), "proj");
    initProject(root, { from: fixtureDir("login-reset") });
    writeFileSync(join(root, PRODUCT_FILE), PRODUCT);
    appendEvent(root, H, { type: "packet", id: "PK1", boundary: "product", files: hashFiles(root, [PRODUCT_FILE]), refs: ["P1", "P2"], review: "RV0" });
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "N00: 제품 목표 (시험)\n\n4DD-Node: N00"], { FOURDD_NODE: "N00" });
    appendEvent(root, H, { type: "sprint", id: "SP1", action: "start", features: ["login"] });
    appendEvent(root, H, { type: "packet", id: nextId(readEvents(root).events, "PK"), boundary: "1-2", feature: "login", sprint: "SP1", files: hashFiles(root, ["specs/login/spec.md"]), refs: [], review: "RV0" });
    let r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    recordFeedback(root, buildReview(root, ENV).id, "좋아요", SCRIPT, ENV);
    r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("done");
  }, 180_000);

  it("열린 스프린트가 없을 때 마지막 스프린트만 다시 열고, 까닭이 있어야 한다", () => {
    expect(ends()).toEqual(["N41:pass", "N42:pass", "N43:pass", "N44:pass"]);
    expect(() => again("SP9")).toThrow("마지막 스프린트(SP1)의 회고만 다시 합니다");
    expect(() => again(undefined, " ")).toThrow("까닭이 필요합니다");
    expect(loadState(root).state.sprint).toBeNull();
  });

  it("하네스를 바꾸기 전의 학습 후보를 N44가 다시 거르고, 스프린트를 다시 닫는다", () => {
    // 옛 하네스가 남긴 거르기 전 후보 (사람이 준 힌트)
    const lid = addLearningCandidate(root, H, "N24 지시문: 기존 API 응답을 테스트 기대값으로 먼저 확인한다", ["NR1"], "N24");
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "학습 후보 (시험)"], { FOURDD_ALLOW_LOCKED: "1" });
    expect(again()).toContain("SP1 스프린트를 다시 열었습니다. 다음 4dd run이 N44부터");
    const { state } = loadState(root);
    expect(state).toMatchObject({ sprint: "SP1", sprint_features: ["login"], sprint_planned: true, task: null });
    expect(readEvents(root).events.at(-1)).toMatchObject({ type: "sprint", id: "SP1", action: "retro", node: "N44", features: ["login"] });
    expect(decideNext(readEvents(root).events, nodes, "backend", state)).toEqual({ kind: "node", node: "N44" });
    // 다시 만든 회고 패킷에 지금 하네스의 칸(거를 학습 후보)이 들어간다
    expect(readFileSync(join(root, ".4dd/sprint/SP1/retro-packet.md"), "utf8")).toContain(lid);
    triage.lines = [`${lid} · 한 번뿐 · 까닭: 그 작업의 테스트 파일에만 맞는 힌트`];
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("done");
    expect(ends()).toEqual(["N41:pass", "N42:pass", "N43:pass", "N44:pass", "N44:pass"]);
    expect(agent.nodes.filter((n) => n === "N44")).toHaveLength(2);
    // 다시 한 N44는 앞의 회고 세션을 이어 쓰지 않고 새 세션으로 시작한다 (다른 도구가 연 세션일 수 있음)
    const n44 = agent.nodes.flatMap((n, i) => (n === "N44" ? [agent.sessions[i]] : []));
    expect(n44[0]).not.toBeNull();
    expect(n44[1]).toBeNull();
    const sprints = readEvents(root).events.filter((e) => e.type === "sprint");
    expect(sprints.map((e) => (e.type === "sprint" ? e.action : ""))).toEqual(["start", "end", "retro", "end"]);
    expect(loadState(root).state.sprint).toBeNull();
    const item = (parse(readFileSync(join(root, ".4dd/learnings.yaml"), "utf8")) as { id: string; status: string; triage?: string }[]).find((x) => x.id === lid);
    expect(item).toMatchObject({ status: "retired", triage: "once" });
    expect(readEvents(root).events.some((e) => e.type === "learning" && e.id === lid && e.action === "triage" && e.verdict === "once")).toBe(true);
    // 다시 연 스프린트는 끝났으니 또 열 수 있지만, 열린 스프린트가 있으면 막는다
    expect(again()).toContain("다시 열었습니다");
    expect(() => again()).toThrow("열려 있어");
  }, 180_000);
});
