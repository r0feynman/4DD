// 조각 4 4단계: 스프린트 리뷰 Stage 3 (N31 시연, N31F 나란히 비교, N32 검증과 완성 조건 진행도)
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { loadNodes } from "../src/nodes.ts";
import { hashFiles } from "../src/plan.ts";
import { decideNext, firstReviewNode, sprintReviewing, sprintTag } from "../src/route.ts";
import { runLoop } from "../src/run.ts";
import { countProgress, demoScope, latestVerdicts, readDemo, readVerify, verifyScope } from "../src/sprintreview.ts";
import { lastRegression, parseVerdicts, runSideNode } from "../src/stage3.ts";
import { loadState } from "../src/state.ts";
import { seedProduct } from "./product-seed.ts";
import { classifyAll, verifyAll } from "./verify-helper.ts";
import { answerSprintReview, approveService } from "./review-helper.ts";
import { writeRetroTurn } from "./retro-helper.ts";

const nodes = loadNodes();
const H = nodes.version;

/** N32만 하는 각본 리뷰: 차례마다 fails[i]에 든 요구사항을 「안 됨」으로 (없으면 모두 검증됨이라고 우김) */
function reviewer(fails: (string[] | null)[]): Adapter & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    agent: "claude",
    prompts,
    runTurn(req: TurnRequest): TurnResult {
      prompts.push(req.prompt);
      const { events } = readEvents(req.root);
      appendEvent(req.root, H, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      if (writeRetroTurn(req)) return { ok: true, sessionId: req.sessionId ?? `retro-${prompts.length}`, text: "끝", tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false };
      if (req.env.FOURDD_NODE === "N33") return { ok: true, sessionId: `classify-${prompts.length}`, text: "끝", structured: classifyAll(req.prompt), tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false };
      const f = fails[prompts.filter((p) => p.includes("· N32 ")).length - 1] ?? [];
      return { ok: true, sessionId: `review-${prompts.length}`, text: "끝", structured: verifyAll(req.prompt, f), tokens: { input: 10, output: 5 }, costUsd: 0.02, minutes: 0.1, turns: 1, timedOut: false };
    },
  };
}

const commitAll = (root: string, msg: string) => {
  writeBaseline(root, computeBaseline(root, loadConfig(root)));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", msg], { FOURDD_ALLOW_LOCKED: "1" });
};

/** 스프린트를 열고 Stage 1을 마친 것으로 둔다 (N15 승인 패킷) */
function openPlannedSprint(root: string, id: string, features: string[]): void {
  appendEvent(root, H, { type: "sprint", id, action: "start", features });
  for (const f of features) {
    appendEvent(root, H, { type: "packet", id: nextId(readEvents(root).events, "PK"), boundary: "1-2", feature: f, sprint: id, files: hashFiles(root, [`specs/${f}/spec.md`]), refs: [], review: "RV0" });
  }
}

const stage3Ends = (root: string, sprint: string) =>
  readEvents(root)
    .events.filter((e) => e.type === "node_end" && e.sprint === sprint && ["N31", "N31F", "N32", "N33"].includes(e.node))
    .map((e) => (e.type === "node_end" ? `${e.node}:${e.result}` : ""));

describe("스프린트 리뷰 (조각 4 4단계)", () => {
  let root = "";

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-stage3-")), "proj");
    initProject(root, { from: fixtureDir("login-reset") });
    seedProduct(root, "- P1: R1, R2\n- P2: R3");
    // R3을 깨뜨린다: 남은 시간을 1초 더 알려 줌 (S3 인수 테스트가 실패)
    const f = join(root, "src/lockout.ts");
    writeFileSync(f, readFileSync(f, "utf8").replace("return Math.ceil((account.lockedUntil - now) / 1000);", "return Math.ceil((account.lockedUntil - now) / 1000) + 1;"));
    commitAll(root, "R3을 깨뜨림 (시험)");
    openPlannedSprint(root, "SP1", ["login"]);
  }, 180_000);

  it("백로그를 모두 끝낸 스프린트는 Stage 3을 시작한다 (백엔드만이면 N31F를 건너뜀)", () => {
    const { state } = loadState(root);
    const { events } = readEvents(root);
    expect(state).toMatchObject({ sprint: "SP1", sprint_planned: true, task: null });
    expect(sprintReviewing(state, events, nodes)).toBe(false);
    expect(decideNext(events, nodes, "backend", state)).toEqual({ kind: "pick" });
    expect(firstReviewNode(nodes)).toBe("N31");
    expect(sprintTag(state, nodes, "N32")).toBe("SP1");
    expect(sprintTag(state, nodes, "N24")).toBeUndefined();
    // 시연할 것: 스프린트 기능(login)의 시나리오 모두
    expect(demoScope(root, loadConfig(root), ["login"]).map((x) => `${x.scenario.id}:${x.places.join("+")}`)).toEqual(["S1:backend", "S2:backend", "S3:backend"]);
  });

  it("N31은 마지막 N28이 없으면 시나리오마다 돌려 실패도 「실패」로 남기고, N32가 실패한 요구사항을 검증됨이라 하면 관문이 막는다", () => {
    const agent = reviewer([null, ["R3"]]);
    const lines: string[] = [];
    let r = runLoop({ root, adapter: agent, log: (l) => lines.push(l) });
    expect(r.reason, r.message).toBe("wait_human");
    expect(lines).toContain("SP1 스프린트의 작업을 모두 끝냈습니다. 스프린트 리뷰(Stage 3)를 시작합니다");
    expect(stage3Ends(root, "SP1")).toEqual(["N31:pass", "N32:fail", "N32:pass", "N33:wait"]);
    answerSprintReview(root);
    r = runLoop({ root, adapter: agent, log: (l) => lines.push(l) });
    expect(r.reason, r.message).toBe("done");
    expect(stage3Ends(root, "SP1")).toEqual(["N31:pass", "N32:fail", "N32:pass", "N33:wait", "N33:pass"]);

    const demo = readDemo(root, "SP1")!;
    expect(demo.reused).toBeNull();
    expect(demo.items.map((d) => `${d.scenario}:${d.place}:${d.result}:${d.from}`)).toEqual(["S1:backend:pass:N31", "S2:backend:pass:N31", "S3:backend:fail:N31"]);
    expect(readFileSync(join(root, demo.items[2].log!), "utf8")).toContain("npx vitest run tests/acceptance/S3.test.ts");
    // 시나리오마다 돌린 관문 실행 기록
    const runs = readEvents(root).events.filter((e) => e.type === "gate_run" && e.node === "N31");
    expect(runs.map((e) => (e.type === "gate_run" ? `${e.scenario}:${e.result}` : ""))).toEqual(["S1:pass", "S2:pass", "S3:fail"]);

    // N32 맥락: 판정할 요구사항과 시연 결과. 첫 차례는 R3도 검증됨이라 해서 관문이 막고 같은 노드를 다시 함
    expect(agent.prompts[0]).toContain("## 판정할 요구사항 (3개)");
    expect(agent.prompts[0]).toMatch(/### R3 .*\(완성 조건 P2\) · 기능 login\n- 시나리오 S3 「[^」]+」: backend 실패 \(로그 \.4dd\/gates\/GR\d+\.log\)/);
    expect(agent.prompts[0]).toContain("# 4DD 하네스 · N32 요구사항 검증과 완성 조건 진행도 (리뷰) · 스프린트 SP1");
    const fail = readEvents(root).events.find((e) => e.type === "node_end" && e.node === "N32" && e.result === "fail");
    expect(readFileSync(join(root, `.4dd/gates/${fail?.type === "node_end" ? fail.id : ""}.summary.md`), "utf8")).toContain("R3: 「검증됨」인데 시연에서 모두 통과한 시나리오가 없습니다");
    expect(agent.prompts[1]).toMatch(/지난 관문 결과 \(N32\)/);
    expect(agent.prompts[2]).toContain("## 분류할 피드백 (1개)");

    // 판정과 진행도: R3이 안 됨이라 P2는 못 채움
    expect(readVerify(root, "SP1")!.verdicts.map((v) => `${v.req}:${v.verified}:${v.feature}`)).toEqual(["R1:true:login", "R2:true:login", "R3:false:login"]);
    const progress = readEvents(root).events.filter((e) => e.type === "progress");
    expect(progress[0]).toEqual(expect.objectContaining({ sprint: "SP1", filled: ["P1"], total: 2, open_bugs: 0, verified: ["R1", "R2"], failed: ["R3"] }));
    // N33 분류 뒤에 다시 셈 (「의견 없음」이라 바뀐 것 없음)
    expect(progress[1]).toEqual(expect.objectContaining({ sprint: "SP1", filled: ["P1"], total: 2, open_bugs: 0, verified: [], failed: [] }));
    const end = readEvents(root).events.filter((e) => e.type === "sprint").at(-1);
    expect(end).toMatchObject({ id: "SP1", action: "end", reason: expect.stringContaining("회고를 마침") });
    expect(loadState(root).state.sprint).toBeNull();
    // 증거 파일은 git에 올리지 않는다
    expect(git(root, ["status", "--porcelain"]).split("\n").filter((l) => l.trim() && !l.endsWith("events.jsonl"))).toEqual([]);
  }, 180_000);

  it("다음 스프린트: 앞에서 검증된 이어진 요구사항은 판정하지 않고 이어 가며, 고친 R3을 다시 판정해 P2를 채운다. 마지막 N28 뒤로 코드가 그대로면 그 결과를 쓴다", () => {
    // R3을 고치고, 완성 조건에 들지 않는 새 기능(profile, R4 · S4)을 더한다
    const f = join(root, "src/lockout.ts");
    writeFileSync(f, readFileSync(f, "utf8").replace(" / 1000) + 1;", " / 1000);"));
    const put = (rel: string, text: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    put("specs/profile/spec.md", "# 요구사항 스펙: 프로필 (N02)\n\n## 목적\n이름을 본다.\n\n## 요구사항\n- R4 로그인한 사용자는 자기 아이디를 본다. (P-)\n\n## 범위 밖\n- 없음\n\n## 제약\n- 없음\n\n## 물을 것\n- 없음\n");
    put("specs/profile/profile.feature", "# language: ko\n기능: 프로필\n\n  @S4 @R4\n  시나리오: 아이디 보기\n    만일 프로필을 열면\n    그러면 아이디가 보인다\n");
    put("tests/acceptance/S4.test.ts", 'import { test, expect } from "vitest";\ntest("S4", () => { expect(1).toBe(1); });\n');
    commitAll(root, "R3 고침, profile 기능 (시험)");
    // 마지막 N28: 지금 커밋에서 인수 테스트 전체가 통과함
    const nr = nextId(readEvents(root).events, "NR");
    appendEvent(root, H, { type: "node_start", id: nr, node: "N28", task: "T1", session: null });
    appendEvent(root, H, { type: "gate_run", id: nextId(readEvents(root).events, "GR"), node: "N28", task: "T1", run: nr, exit: 0, result: "pass" });
    appendEvent(root, H, { type: "node_end", id: nr, node: "N28", task: "T1", result: "pass", minutes: 1 });
    appendEvent(root, H, { type: "commit", sha: git(root, ["rev-parse", "HEAD"]).trim(), node: "N28", task: "T1" });
    expect(lastRegression(root, readEvents(root).events)?.run).toBe(nr);

    openPlannedSprint(root, "SP2", ["profile"]);
    const { judge, carried } = verifyScope(root, "SP2", ["profile"], readEvents(root).events);
    expect(judge.map((j) => j.req)).toEqual(["R3", "R4"]);
    expect(carried.map((c) => c.req)).toEqual(["R1", "R2"]);

    const agent = reviewer([null]);
    let r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    answerSprintReview(root);
    // 완성 조건을 모두 채웠으니 회고 뒤 서비스 완성 승인을 기다린다 (6단계)
    r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    approveService(root);
    r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("done");
    expect(stage3Ends(root, "SP2")).toEqual(["N31:pass", "N32:pass", "N33:wait", "N33:pass"]);
    const demo = readDemo(root, "SP2")!;
    expect(demo.reused).toEqual({ run: nr, commit: expect.any(String) });
    expect(demo.items.map((d) => `${d.scenario}:${d.result}:${d.from}`)).toEqual(["S1:pass:N28", "S2:pass:N28", "S3:pass:N28", "S4:pass:N28"]);
    expect(agent.prompts[0]).toContain("시연은 마지막 전체 회귀");
    expect(agent.prompts[0]).toContain("앞 스프린트에서 검증되어 이어 갑니다: R1, R2");
    const p = readEvents(root).events.filter((e) => e.type === "progress" && e.verified.length).at(-1);
    expect(p).toMatchObject({ sprint: "SP2", filled: ["P1", "P2"], total: 2, verified: ["R3", "R4", "R1", "R2"], failed: [] });
  }, 180_000);

  it("다시 못 채움: 이어 가는 요구사항의 시나리오가 시연에서 실패하면 「안 됨」이 되어 조건을 다시 못 채운다", () => {
    const events = readEvents(root).events;
    expect(latestVerdicts(events).get("R1")).toBe(true);
    const p = countProgress(root, events, [], [{ req: "R1", feature: "login", demoFailed: ["S1"] }]);
    expect(p.failed).toEqual(["R1"]);
    expect(p.filled).toEqual(["P2"]);
    expect(p.conditions.find((c) => c.id === "P1")).toEqual({ id: "P1", method: "요구사항", reqs: ["R1", "R2"], filled: false });
  });

  it("판정 형식을 읽는다 (형식이 틀리면 null)", () => {
    expect(parseVerdicts({ verdicts: [{ req: "R1", verified: true, evidence: ["S1"], why: "됨" }] })).toEqual([{ req: "R1", verified: true, evidence: ["S1"], why: "됨" }]);
    expect(parseVerdicts({ verdicts: [{ req: "R1", verified: "yes" }] })).toBeNull();
    expect(parseVerdicts({ pass: true })).toBeNull();
  });
});

describe("N31F 나란히 비교", () => {
  it("화면 시나리오마다 프레임·Android·웹을 한 장으로 붙이고 차이 비율을 남긴다", () => {
    const root = join(mkdtempSync(join(tmpdir(), "4dd-side-")), "proj");
    initProject(root, { from: fixtureDir("login-reset"), install: false });
    const png = (rel: string, w: number, h: number, shade: number) => {
      const p = new PNG({ width: w, height: h });
      p.data.fill(shade);
      for (let i = 3; i < p.data.length; i += 4) p.data[i] = 255;
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), PNG.sync.write(p));
    };
    png("design/frames/S9.png", 1080, 2400, 200);
    png(".4dd/shots/android/S9.png", 1080, 2400, 200);
    png(".4dd/shots/web/S9.png", 1080, 2400, 20);
    openPlannedSprint(root, "SP1", ["login"]);
    const demo = {
      sprint: "SP1",
      run: "NR1",
      reused: null,
      items: [
        { scenario: "S9", title: "화면", reqs: ["R9"], feature: "x", place: "android", result: "pass", shot: ".4dd/shots/android/S9.png", from: "N31" },
        { scenario: "S9", title: "화면", reqs: ["R9"], feature: "x", place: "web", result: "pass", shot: ".4dd/shots/web/S9.png", from: "N31" },
      ],
    };
    mkdirSync(join(root, ".4dd/sprint/SP1/demo"), { recursive: true });
    writeFileSync(join(root, ".4dd/sprint/SP1/demo/demo.json"), JSON.stringify(demo));
    const r = runSideNode(root, loadConfig(root), nodes, "N31F");
    expect(r.passed).toBe(true);
    expect(r.summary).toContain("화면 시나리오 1개 · 허용 비율을 넘거나 비교하지 못한 화면 S9(web 100%)");
    const side = JSON.parse(readFileSync(join(root, ".4dd/sprint/SP1/side/side.json"), "utf8"));
    expect(side.items).toEqual([{ scenario: "S9", image: ".4dd/sprint/SP1/side/S9.png", frame: "design/frames/S9.png", diffs: [{ platform: "android", percent: 0, ok: true }, { platform: "web", percent: 100, ok: false }] }]);
    const img = PNG.sync.read(readFileSync(join(root, side.items[0].image)));
    expect([img.width, img.height]).toEqual([360 * 3 + 16 * 4, 800 + 32]);
    const ends = readEvents(root).events.filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end" && e.node === "N31F");
    expect(ends.map((e) => `${e.sprint}:${e.result}`)).toEqual(["SP1:pass"]);
  });
});
