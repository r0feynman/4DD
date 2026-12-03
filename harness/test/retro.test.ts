// 조각 4 6단계: Stage 4 회고(N41~N44), 회고 패킷, 학습 후보, 서비스 완성
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { loadNodes } from "../src/nodes.ts";
import { hashFiles } from "../src/plan.ts";
import { buildReview, recordFeedback, tellProduct, tellStory } from "../src/po.ts";
import { PRODUCT_FILE } from "../src/product.ts";
import { decideNext } from "../src/route.ts";
import { appendLearnings, checkLearnings, checkRetro, completionLeft, metricValue, parseImprovements, sprintMetrics, sprintScope } from "../src/retro.ts";
import { runLoop, waitingMessage } from "../src/run.ts";
import { openBugs } from "../src/sprintreview.ts";
import { loadState, rebuildState } from "../src/state.ts";
import { approveService } from "./review-helper.ts";
import { writeRetroTurn } from "./retro-helper.ts";
import { classifyAll, verifyAll } from "./verify-helper.ts";

const nodes = loadNodes();
const H = nodes.version;
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;

const PRODUCT = `# 제품 목표

## 목표
사용자가 로그인하고 계정을 스스로 관리할 수 있다.

## 완성 조건
- P1 [요구사항] 사용자가 로그인할 수 있다
- P2 [요구사항] 잠긴 계정이 언제 풀리는지 알 수 있다
- P3 [PO] 써 보니 로그인이 편하다

## 이미 있는 요구사항
- P1: R1, R2
- P2: R3

## 범위 밖
- 없음

## 물을 것
- 없음
`;

function setup(prefix: string): string {
  const root = join(mkdtempSync(join(tmpdir(), prefix)), "proj");
  initProject(root, { from: fixtureDir("login-reset") });
  writeFileSync(join(root, PRODUCT_FILE), PRODUCT);
  appendEvent(root, H, { type: "packet", id: "PK1", boundary: "product", files: hashFiles(root, [PRODUCT_FILE]), refs: ["P1", "P2", "P3"], review: "RV0" });
  writeBaseline(root, computeBaseline(root, loadConfig(root)));
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "N00: 제품 목표 (시험)\n\n4DD-Node: N00"], { FOURDD_NODE: "N00" });
  return root;
}

/** 백로그를 모두 끝낸(Stage 1 승인까지 마친) 스프린트를 연다 */
function openSprint(root: string, id: string, features: string[]): void {
  appendEvent(root, H, { type: "sprint", id, action: "start", features });
  for (const f of features) appendEvent(root, H, { type: "packet", id: nextId(readEvents(root).events, "PK"), boundary: "1-2", feature: f, sprint: id, files: hashFiles(root, [`specs/${f}/spec.md`]), refs: [], review: "RV0" });
}

type Call = { node: string; session: string | null; prompt: string };

/** 각본: N32는 모두 검증됨, N33은 의견, 회고는 노드가 맡은 칸. 첫 N41은 근거 없이 써서 관문이 막음, SP1의 N44는 개선 항목 하나 */
function scripted(): Adapter & { calls: Call[] } {
  const calls: Call[] = [];
  let n41 = 0;
  return {
    agent: "claude",
    calls,
    runTurn(req: TurnRequest): TurnResult {
      const node = req.env.FOURDD_NODE;
      calls.push({ node, session: req.sessionId, prompt: req.prompt });
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, H, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const done = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `sess-${calls.length}`, text: "끝", tokens: { input: 100, output: 20 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false, ...extra });
      if (node === "N32") return done({ sessionId: `review-${calls.length}`, structured: verifyAll(req.prompt) });
      if (node === "N33") return done({ sessionId: `classify-${calls.length}`, structured: classifyAll(req.prompt) });
      const sp1 = req.prompt.includes("· 스프린트 SP1");
      writeRetroTurn(req, {
        bad: node === "N41" && n41++ === 0,
        ...(sp1 ? { improvements: (ev: string) => [`[instruction] N32 지시문: 시연 결과를 요구사항마다 먼저 표로 정리한다 · 지표: first_pass_rate · 근거: ${ev}`] } : {}),
      });
      return done();
    },
  };
}

describe("회고와 서비스 완성 (조각 4 6단계)", () => {
  let root = "";
  const agent = scripted();
  const ends = (sprint: string) =>
    readEvents(root)
      .events.filter((e) => e.type === "node_end" && e.sprint === sprint && (nodes.nodes[e.node]?.stage ?? 0) >= 3)
      .map((e) => (e.type === "node_end" ? `${e.node}:${e.result}` : ""));

  beforeAll(() => {
    root = setup("4dd-retro-");
    openSprint(root, "SP1", ["login"]);
  }, 180_000);

  it("완성 조건이 남은 스프린트: 회고 세션 하나가 N41~N44를 쓰고, 개선 항목은 학습 후보로만 더한 뒤 다음 스프린트로 간다", () => {
    let r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    recordFeedback(root, buildReview(root, ENV).id, "좋아요", SCRIPT, ENV);
    const lines: string[] = [];
    // 회고 뒤 학습 후보 시험을 켠다 (조각 5 3단계). 이 시험 프로젝트에는 쌓인 작업이 없어 시험하지 못하고 미룬다
    r = runLoop({ root, adapter: agent, log: (l) => lines.push(l), trials: {} });
    expect(r.reason, r.message).toBe("done");
    expect(ends("SP1")).toEqual(["N31:pass", "N32:pass", "N33:wait", "N33:pass", "N41:fail", "N41:pass", "N42:pass", "N43:pass", "N44:pass"]);
    expect(lines).toContain("N44 학습 후보를 시험합니다: L1 (시험 세트, 다음 스프린트는 기다림)");
    expect(lines.some((l) => l.includes("L1: 미룸 (시험 세트가 비었음)"))).toBe(true);
    expect(git(root, ["log", "-1", "--format=%s", "--grep", "학습 후보 시험"])).toContain("N44: 학습 후보 시험");
    // 첫 N41은 근거 없는 줄이라 관문이 막고, 다시 할 때 지난 관문 결과를 받는다
    const fail = readEvents(root).events.find((e) => e.type === "node_end" && e.node === "N41" && e.result === "fail");
    expect(readFileSync(join(root, `.4dd/gates/${fail?.type === "node_end" ? fail.id : ""}.summary.md`), "utf8")).toContain("근거 ID(NR, GR, HR, HU, FB, RV, PK)가 없습니다");
    // 회고 세션은 하나: N41이 연 세션을 N42~N44가 이어 씀. 원장 대신 회고 패킷을 받음
    const retro = agent.calls.filter((c) => /^N4/.test(c.node));
    expect(retro[0].session).toBeNull();
    expect(new Set(retro.slice(1).map((c) => c.session)).size).toBe(1);
    expect(retro[0].prompt).toContain("### 회고 패킷 (.4dd/sprint/SP1/retro-packet.md)");
    expect(retro[0].prompt).toContain("## 다섯 지표와 짝 지표");
    expect(retro[0].prompt).toContain("2 / 3 채움 (P1, P2)");
    expect(retro[0].prompt).toContain("`spec_ambiguous_per_task`");
    expect(retro[1].prompt).toContain("지난 관문 결과 (N41)");
    expect(retro.at(-1)!.prompt).toContain("### 지금까지 쓴 회고 (retro/SP1.md)");
    // 회고 패킷은 회고 노드 전까지의 기록만 본다 (회고 노드 실행이 들어가지 않음)
    const packet = readFileSync(join(root, ".4dd/sprint/SP1/retro-packet.md"), "utf8");
    expect(packet).not.toMatch(/N41 /);
    expect(packet).toContain("- 첫 스프린트라 지난 후보가 없습니다");
    // 개선 항목은 하네스가 후보로 더하고, 회고가 규칙으로 쓴 지시문 줄이라 시험 중으로 받는다 (조각 5 2단계)
    const learnings = parse(readFileSync(join(root, ".4dd/learnings.yaml"), "utf8"));
    expect(learnings).toEqual([
      expect.objectContaining({ id: "L1", scope: "project", kind: "instruction", metric: "first_pass_rate", status: "trial", triage: "rule", node: "N32", line: "시연 결과를 요구사항마다 먼저 표로 정리한다", sprint: "SP1", change: "N32 지시문: 시연 결과를 요구사항마다 먼저 표로 정리한다" }),
    ]);
    expect(readEvents(root).events.some((e) => e.type === "learning" && e.id === "L1" && e.action === "triage" && e.verdict === "rule" && e.node === "N32")).toBe(true);
    expect(lines).toContain("N44 개선 항목을 학습 후보로 더했습니다: L1 (.4dd/learnings.yaml)");
    // 개발 세션은 학습 후보를 읽지 않는다
    expect(agent.calls.some((c) => c.prompt.includes("시연 결과를 요구사항마다 먼저 표로 정리한다") && !/^N4/.test(c.node))).toBe(false);
    // 완성 조건이 남아 스프린트를 닫고, 다음 스프린트에 할 스토리가 없으니 PO에게 남은 것을 알린다
    expect(readEvents(root).events.filter((e) => e.type === "sprint").at(-1)).toMatchObject({ id: "SP1", action: "end", reason: expect.stringContaining("회고를 마침") });
    expect(r.message).toContain("서비스 완성 전입니다:");
    expect(r.message).toContain("못 채운 완성 조건: P3 「써 보니 로그인이 편하다」");
    expect(r.message).toContain("다음 스프린트에 할 스토리가 없습니다");
    expect(git(root, ["status", "--porcelain"]).split("\n").filter((l) => l.trim() && !l.endsWith("events.jsonl"))).toEqual([]);
  }, 180_000);

  it("완성 조건을 모두 채운 스프린트: N44 뒤 서비스 완성 승인을 기다리고, 승인하면 「서비스 완성」으로 멈춘다", () => {
    // 다음 스프린트 (완성 조건에 들지 않는 새 기능 profile)
    const put = (rel: string, text: string) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    put("specs/profile/spec.md", "# 요구사항 스펙: 프로필 (N02)\n\n## 목적\n이름을 본다.\n\n## 요구사항\n- R4 로그인한 사용자는 자기 아이디를 본다. (P-)\n\n## 범위 밖\n- 없음\n\n## 제약\n- 없음\n\n## 물을 것\n- 없음\n");
    put("specs/profile/profile.feature", "# language: ko\n기능: 프로필\n\n  @S4 @R4\n  시나리오: 아이디 보기\n    만일 프로필을 열면\n    그러면 아이디가 보인다\n");
    put("tests/acceptance/S4.test.ts", 'import { test, expect } from "vitest";\ntest("S4", () => { expect(1).toBe(1); });\n');
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "profile 기능 (시험)"], { FOURDD_ALLOW_LOCKED: "1" });
    openSprint(root, "SP2", ["profile"]);
    let r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    recordFeedback(root, buildReview(root, ENV).id, "써 보니 편해요. P3 채웠어요.", { ...SCRIPT, fills: ["P3"] }, ENV);
    r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    expect(ends("SP2").slice(-4)).toEqual(["N41:pass", "N42:pass", "N43:pass", "N44:pass"]);
    const { state } = loadState(root);
    expect(state.waiting).toMatchObject({ node: "N44", reason: "review" });
    expect(waitingMessage(state)).toContain("서비스 완성 승인을 기다립니다");
    // 지난 스프린트의 후보가 재기로 한 지표의 이번 값
    const packet = readFileSync(join(root, ".4dd/sprint/SP2/retro-packet.md"), "utf8");
    expect(packet).toMatch(/- L1 「N32 지시문: [^」]+」 · `first_pass_rate`: SP1 \S+ → SP2 \S+/);
    expect(packet).toContain("| 기능당 스프린트 수 | `sprints_per_feature` | 1 | 1 |");

    // 서비스 완성 검토 페이지: 완성 조건, 지나온 스프린트, 회고와 개선 후보
    const rv = buildReview(root, ENV);
    expect(rv.title).toBe("서비스 완성 검토");
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html).toContain("<title>서비스 완성 검토</title>");
    expect(html).toContain("Stage 4 · N44 서비스 완성 승인 (SP2 회고 뒤)");
    expect(html).toContain("<b>3 / 3</b><span>완성 조건을 채움</span>");
    expect(html).toContain("서비스를 완성할까요?");
    expect(html).toMatch(/<b>SP1<\/b>.*<b>SP2<\/b>/s);
    approveService(root, "승인합니다");
    const events = readEvents(root).events;
    expect(events.filter((e) => e.type === "project_done")).toEqual([expect.objectContaining({ sprint: "SP2", filled: ["P1", "P2", "P3"] })]);
    expect(events.filter((e) => e.type === "packet").at(-1)).toMatchObject({ boundary: "done", sprint: "SP2", refs: ["P1", "P2", "P3"] });

    r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("done");
    expect(r.message).toMatch(/^서비스 완성: SP2 스프린트에서 완성 조건 P1, P2, P3를 모두 채웠고 PO가 승인했습니다/);
    expect(readEvents(root).events.filter((e) => e.type === "sprint").at(-1)).toMatchObject({ id: "SP2", action: "end", reason: "서비스 완성 (PO 승인)" });
    // 서비스 완성 뒤에는 돌지 않고, 스토리를 받지 않는다. 제품 목표를 다시 말하면 다시 연다
    const before = readEvents(root).events.length;
    expect(runLoop({ root, adapter: agent }).message).toContain("서비스 완성");
    expect(readEvents(root).events.length).toBe(before);
    expect(() => tellStory(root, "settings", "설정 화면이 필요해요", SCRIPT, ENV)).toThrow(/서비스를 완성했습니다/);
    expect(readFileSync(join(root, ".4dd/progress.md"), "utf8")).toContain("서비스를 완성했습니다");
    tellProduct(root, "설정도 바꿀 수 있는 앱으로 넓혀요", SCRIPT, ENV);
    expect(loadState(root).state).toMatchObject({ project_done: false, product: "asked" });
  }, 180_000);

  it("PO가 서비스 완성을 미루면 스프린트를 닫고 다음 스프린트의 스토리를 기다린다", () => {
    const events = readEvents(root).events;
    const at = events.findIndex((e) => e.type === "human" && e.node === "N44" && e.kind === "approve");
    const h = events[at] as Extract<LedgerEvent, { type: "human" }>;
    const rejected: LedgerEvent[] = [...events.slice(0, at), { ...h, kind: "reject" }];
    const step = decideNext(rejected, nodes, "backend", rebuildState(rejected));
    expect(step).toEqual({ kind: "end_sprint", reason: "PO가 서비스 완성을 미룸: 다음 스프린트의 스토리를 기다림" });
  });

  it("보고서: 스프린트별 지표와 짝 지표, 진행도 추이, 기능당 스프린트 수, 피드백 분류, 사람 손, 학습 후보", () => {
    const events = readEvents(root).events;
    const m = sprintMetrics(events, nodes, "SP2")!;
    expect(m.features).toEqual(["profile"]);
    expect(m.reviewBugs).toEqual([]);
    expect(metricValue(m, "review_bugs")).toBe(0);
    expect(metricValue(m, "code_bug_per_task")).toBe(0);
    expect(metricValue(m, "no_such_metric")).toBeNull();
    expect(m.hands.map((x) => x.kind)).toEqual(expect.arrayContaining(["스프린트 리뷰 답", "N44 승인"]));
  });
});

describe("회고 관문과 학습 후보", () => {
  let root = "";
  beforeAll(() => {
    root = setup("4dd-retrocheck-");
    openSprint(root, "SP1", ["login"]);
    appendEvent(root, H, { type: "node_start", id: "NR90", node: "N31", task: null, sprint: "SP1", session: null });
  }, 180_000);
  const retro = (text: string) => {
    mkdirSync(join(root, "retro"), { recursive: true });
    writeFileSync(join(root, "retro/SP1.md"), text);
  };

  it("retro_evidence: 칸마다 줄이 있고, 줄마다 원장에 있는 근거 ID가 있어야 한다 (「없음」은 받음)", () => {
    const events = () => readEvents(root).events;
    expect(checkRetro(root, "SP1", ["잘된 점"], events()).detail).toContain("retro/SP1.md이 없습니다");
    retro("# 회고 · SP1\n\n## 잘된 점\n- 빨랐습니다\n- 시연이 모두 통과했습니다 (NR90, NR999)\n");
    const bad = checkRetro(root, "SP1", ["잘된 점", "아쉬운 점"], events());
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain("「빨랐습니다」에 근거 ID");
    expect(bad.detail).toContain("근거 NR999가 원장에 없습니다");
    expect(bad.detail).toContain("## 아쉬운 점 칸이 없습니다");
    retro("# 회고 · SP1\n\n## 잘된 점\n- 시연이 모두 통과했습니다 (NR90)\n\n## 아쉬운 점\n- 없음\n");
    expect(checkRetro(root, "SP1", ["잘된 점", "아쉬운 점"], events())).toEqual({ ok: true, detail: "회고 retro/SP1.md: 칸 2개, 근거가 있는 줄 1개" });
  });

  it("learnings_append_only: 개선 항목은 꼴(종류, 하나, 잴 지표, 근거)을 갖추고, 학습 항목 파일은 마지막 커밋과 같아야 한다", () => {
    const events = () => readEvents(root).events;
    const base = "# 회고 · SP1\n\n## 잘된 점\n- 좋음 (NR90)\n\n## 개선 항목\n";
    retro(`${base}- N24를 고친다\n- [rule] 관문을 더한다 · 지표: speed · 근거: NR999\n`);
    const bad = checkLearnings(root, "SP1", events());
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain("꼴이 틀립니다");
    expect(bad.detail).toContain("종류는 instruction, skill, gate, hook, node 가운데 하나입니다 (rule)");
    expect(bad.detail).toContain("잴 지표 speed는");
    expect(bad.detail).toContain("근거 NR999가 원장에 없습니다");
    retro(`${base}- 없음\n`);
    expect(checkLearnings(root, "SP1", events())).toEqual({ ok: true, detail: "개선 항목: 없음" });
    const good = "- [gate] N26 관문에 빌드 시간 상한을 둔다 · 지표: minutes_per_task · 근거: NR90";
    retro(`${base}${good}\n`);
    expect(checkLearnings(root, "SP1", events()).ok).toBe(true);
    // 하네스가 후보로 더하고 커밋한다. 같은 말은 다시 더하지 않는다
    const items = parseImprovements(`${good}\n`).items;
    expect(appendLearnings(root, H, "SP1", items, "2026-12-02")).toEqual(["L1"]);
    expect(appendLearnings(root, H, "SP1", items, "2026-12-02")).toEqual([]);
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "학습 후보 (시험)"], { FOURDD_ALLOW_LOCKED: "1" });
    expect(checkLearnings(root, "SP1", events()).detail).toContain("이미 있는 학습 항목과 같은 말입니다");
    // 이미 있는 항목을 고치면 막는다
    const file = join(root, ".4dd/learnings.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("candidate", "promoted"));
    retro(`${base}- 없음\n`);
    expect(checkLearnings(root, "SP1", events()).detail).toContain(".4dd/learnings.yaml이 마지막 커밋과 다릅니다");
    git(root, ["checkout", "--", ".4dd/learnings.yaml"]);
  });

  it("스프린트의 기록: 기능이 줄에 선 뒤의 Stage 0과 스프린트 ID의 노드만 묶고, 회고 전에서 끊을 수 있다", () => {
    const events = readEvents(root).events;
    const all = sprintScope(events, nodes, "SP1")!;
    expect(all.features).toEqual(["login"]);
    expect(all.events.some((e) => e.type === "node_start" && e.id === "NR90")).toBe(true);
    appendEvent(root, H, { type: "node_start", id: "NR91", node: "N41", task: null, sprint: "SP1", session: null });
    const cut = sprintScope(readEvents(root).events, nodes, "SP1", { beforeRetro: true })!;
    expect(cut.events.some((e) => e.type === "node_start" && e.id === "NR91")).toBe(false);
    expect(sprintScope(events, nodes, "SP9")).toBeNull();
  });
});

describe("보류한 버그 (열린 버그가 완성을 막는 막힘을 풀기)", () => {
  it("다시 연 기능을 N04에서 보류하면 열린 버그로 남아 할 일이 없을 때 PO에게 알리고, 같은 기능 이름의 스토리로 다시 받는다", () => {
    const root = setup("4dd-heldbug-");
    openSprint(root, "SP1", ["login"]);
    mkdirSync(join(root, ".4dd/human"), { recursive: true });
    writeFileSync(join(root, ".4dd/human/FB1.md"), "잠긴 뒤 남은 시간이 틀려요\n");
    appendEvent(root, H, { type: "feedback", id: "FB1", node: "N33", sprint: "SP1", review: "RV1", by: "po", quote_hash: "x", channel: "chat" });
    appendEvent(root, H, { type: "classify", run: "NR1", node: "N33", feedback: "FB1", kind: "bug", feature: "login", refs: ["R3"], by: "agent", needs_human: false });
    appendEvent(root, H, { type: "progress", sprint: "SP1", run: "NR1", filled: ["P1", "P3"], total: 3, open_bugs: 1, verified: ["R1", "R2"], failed: ["R3"] });
    appendEvent(root, H, { type: "sprint", id: "SP1", action: "end", reason: "회고를 마침" });
    // PO가 다시 연 로그인을 N04에서 보류
    appendEvent(root, H, { type: "human", id: "HU1", node: "N04", task: null, kind: "hold", feature: "login", by: "script", channel: "terminal" });
    const events = readEvents(root).events;
    expect(openBugs(events).map((b) => b.feedback)).toEqual(["FB1"]);
    const left = completionLeft(root, events, []);
    expect(left).toContain("못 채운 완성 조건: P2 「잠긴 계정이 언제 풀리는지 알 수 있다」");
    expect(left.find((x) => x.startsWith("열린 버그 FB1"))).toContain('보류함. 4dd story --feature login "<PO의 말>"로 다시 받으면');
    const r = runLoop({ root, adapter: scripted() });
    expect(r.reason).toBe("done");
    expect(r.message).toContain("열린 버그 FB1 (login, R3): 보류함");
    // 같은 기능 이름의 스토리로 다시 받으면 줄에 서고, 스토리 파일에 덧붙는다
    expect(tellStory(root, "login", "남은 시간 버그는 이번에 고쳐 주세요", SCRIPT, ENV)).toContain("스토리를 받았습니다");
    expect(readFileSync(join(root, "specs/login/story.md"), "utf8")).toContain("## 다시 받은 스토리 (HU2)\n남은 시간 버그는 이번에 고쳐 주세요");
    expect(loadState(root).state.planning).toBe("login");
    expect(existsSync(join(root, "specs/login/spec.md"))).toBe(true);
  }, 180_000);
});

describe("다시 연 기능의 스프린트 작업 수 (9단계 실제 실행에서 찾음)", () => {
  it("1→2 패킷에 든 지난 작업은 빼고, 이 스프린트 동안 노드가 돈 작업만 센다", () => {
    const ts = "2026-12-02T00:00:00.000Z";
    const base = { ts, schema_version: 1, harness: nodes.version };
    const events = [
      { ...base, type: "sprint", id: "SP2", action: "start", features: ["login"] },
      { ...base, type: "packet", id: "PK9", boundary: "1-2", feature: "login", sprint: "SP2", files: [], refs: ["R2", "S40", "T1", "T2", "T3", "T18"], review: "RV14" },
      { ...base, type: "node_start", id: "NR1", node: "N21", task: null, session: null },
      { ...base, type: "node_end", id: "NR1", node: "N21", task: "T18", result: "pass", minutes: 0 },
      { ...base, type: "node_end", id: "NR2", node: "N29", task: "T18", result: "pass", task_done: true, minutes: 0 },
    ] as unknown as LedgerEvent[];
    expect(sprintScope(events, nodes, "SP2")!.tasks).toEqual(["T18"]);
  });
});
