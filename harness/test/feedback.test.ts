// 조각 4 5단계: 스프린트 리뷰(N33) 페이지, 4dd feedback, 분류 세션, 다음 스프린트의 스토리
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { applyClassification, checkFeedback, reopening } from "../src/feedback.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { loadNodes } from "../src/nodes.ts";
import { hashFiles } from "../src/plan.ts";
import { approveReview, buildReview, recordFeedback, rejectReview } from "../src/po.ts";
import { PRODUCT_FILE } from "../src/product.ts";
import { decideNext } from "../src/route.ts";
import { runLoop, waitingMessage } from "../src/run.ts";
import { openBugs, poFills } from "../src/sprintreview.ts";
import { loadState } from "../src/state.ts";
import { classifyAll, verifyAll, type ScriptItem } from "./verify-helper.ts";
import { writeRetroTurn } from "./retro-helper.ts";

const nodes = loadNodes();
const H = nodes.version;
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;
let root = "";

const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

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

const LOGIN_SPEC = (keepR2: boolean) => `# 요구사항 스펙: 로그인 (N02)

## 목적
가입한 사용자가 아이디와 비밀번호로 안전하게 로그인할 수 있게 한다.

## 요구사항
- R1 아이디와 비밀번호가 맞으면 로그인에 성공하고, 틀리면 실패한다. (P1)
${keepR2 ? "- R2 같은 아이디로 비밀번호를 5번 연속 틀리면 그 아이디를 10분 동안 잠근다. 로그인에 성공하면 연속 실패 수는 0으로 돌아간다. (P1)\n" : ""}- R3 잠긴 아이디로 로그인하면, 비밀번호가 맞더라도 거절하고 잠금이 풀리기까지 남은 시간을 초 단위로 정확히 알려 준다. (P2)

## 범위 밖
- 회원 가입

## 제약
- 잠금 시간은 서버 시계로 계산한다.

## 물을 것
- 없음
`;

const HISTORY_SPEC = `# 요구사항 스펙: 로그인 기록 (N02)

## 목적
사용자가 자기 계정의 로그인 기록을 본다.

## 요구사항
- R4 로그인한 사용자는 최근 로그인 시각 10개를 본다. (P-)

## 범위 밖
- 다른 사람의 기록

## 제약
- 없음

## 물을 것
- 없음
`;

const HISTORY_FEATURE = "# language: ko\n기능: 로그인 기록\n\n  @S5 @R4\n  시나리오: 최근 로그인 시각 보기\n    만일 로그인 기록을 요청하면\n    그러면 응답 상태는 200이다\n";
const BUG_SCENARIO = "\n  @S4 @R3\n  시나리오: 잠긴 뒤 남은 시간을 1초도 틀리지 않게 알려 줌\n    조건 아이디 \"kim\"이 잠긴 뒤 3분이 지났다\n    만일 아이디 \"kim\", 비밀번호 \"correct-pw\"로 로그인을 요청하면\n    그러면 응답 본문의 retryAfterSec는 정확히 420이다\n";

type Call = { node: string; feature?: string; readOnly: boolean; prompt: string };

/** 각본 에이전트: N32는 모두 검증됨, N33은 plans를 차례로, N02·N03은 기능마다 정해 둔 글 (처음 차례는 일부러 틀리게) */
function scriptedAgent(plans: Record<string, Partial<ScriptItem>[]>[]): Adapter & { calls: Call[] } {
  const calls: Call[] = [];
  let n33 = 0;
  const tries: Record<string, number> = {};
  return {
    agent: "claude",
    calls,
    runTurn(req: TurnRequest): TurnResult {
      const node = req.env.FOURDD_NODE;
      const f = req.env.FOURDD_FEATURE;
      calls.push({ node, ...(f ? { feature: f } : {}), readOnly: !!req.readOnly, prompt: req.prompt });
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, H, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const done = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `sess-${calls.length}`, text: "끝", tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false, ...extra });
      if (req.readOnly) {
        if (node === "N32") return done({ sessionId: `review-${calls.length}`, structured: verifyAll(req.prompt) });
        if (node === "N33") return done({ sessionId: `classify-${calls.length}`, structured: classifyAll(req.prompt, plans[n33++] ?? {}) });
        return done({ sessionId: `review-${calls.length}`, structured: { pass: true, cause: null, fix_in: null, findings: [] } });
      }
      if (writeRetroTurn(req)) return done();
      const k = `${node}/${f}`;
      const n = (tries[k] = (tries[k] ?? 0) + 1);
      if (f === "login-history" && node === "N02") put("specs/login-history/spec.md", HISTORY_SPEC);
      if (f === "login-history" && node === "N03") put("specs/login-history/login-history.feature", HISTORY_FEATURE);
      // 다시 연 로그인: 처음 N02는 R2를 빼 버리고(관문이 막음), 처음 N03은 버그를 잡는 시나리오를 더하지 않는다(관문이 막음)
      if (f === "login" && node === "N02") put("specs/login/spec.md", LOGIN_SPEC(n > 1));
      if (f === "login" && node === "N03" && n > 1) put("specs/login/login.feature", read("specs/login/login.feature").trimEnd() + "\n" + BUG_SCENARIO);
      return done();
    },
  };
}

const stage3 = () =>
  readEvents(root)
    .events.filter((e) => e.type === "node_end" && e.sprint === "SP1" && nodes.nodes[e.node]?.stage === 3)
    .map((e) => (e.type === "node_end" ? `${e.node}:${e.result}` : ""));

describe("스프린트 리뷰 페이지와 피드백 (조각 4 5단계)", () => {
  // 1차 분류는 일부러 PO의 말을 바꿔 옮겨(관문이 막음) 다시 하게 하고, 2차에서 바르게 나눈다
  const wrong = { FB1: [{ kind: "new" as const, feature: "login-history", why: "새 기능" }], FB2: [{ kind: "bug" as const, part: "남은 시간이 1초 길게 나옴", feature: "login", refs: ["R3"] }] };
  const right = {
    FB1: [{ kind: "new" as const, feature: "login-history", why: "로그인 기록은 지금 어느 기능에도 없습니다." }],
    FB2: [
      { kind: "opinion" as const, part: "써 보니 편해요, P3은 채웠어요.", why: "완성 조건을 채웠다는 말입니다." },
      { kind: "bug" as const, part: "그런데 잠긴 아이디로 로그인하면 남은 시간이 1초 더 길게 나와요.", feature: "login", refs: ["R3", "S3"], why: "R3이 말한 남은 시간과 다르게 동작합니다." },
    ],
  };
  const agent = scriptedAgent([wrong, right]);

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-feedback-")), "proj");
    initProject(root, { from: fixtureDir("login-reset") });
    put(PRODUCT_FILE, PRODUCT);
    appendEvent(root, H, { type: "packet", id: "PK1", boundary: "product", files: hashFiles(root, [PRODUCT_FILE]), refs: ["P1", "P2", "P3"], review: "RV0" });
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "N00: 제품 목표 (시험)\n\n4DD-Node: N00"], { FOURDD_NODE: "N00" });
    // 백로그를 모두 끝낸 SP1 (로그인 기능)
    appendEvent(root, H, { type: "sprint", id: "SP1", action: "start", features: ["login"] });
    appendEvent(root, H, { type: "packet", id: "PK2", boundary: "1-2", feature: "login", sprint: "SP1", files: hashFiles(root, ["specs/login/spec.md"]), refs: [], review: "RV0" });
  }, 180_000);

  it("시연과 검증 뒤 N33에서 PO의 답을 기다린다. 스프린트 리뷰 페이지는 진행도, 판정, 시연, PO가 확인할 조건을 보인다", () => {
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    expect(stage3()).toEqual(["N31:pass", "N32:pass", "N33:wait"]);
    const { state } = loadState(root);
    expect(state.waiting).toMatchObject({ node: "N33", reason: "review" });
    expect(waitingMessage(state)).toContain("4dd feedback --review");
    expect(read(".4dd/progress.md")).toContain("SP1 스프린트 리뷰 페이지에서 PO의 답");

    const rv = buildReview(root, ENV);
    expect(rv).toMatchObject({ node: "N33", title: "SP1 스프린트 리뷰" });
    const html = read(rv.file);
    expect(html).toContain("<title>SP1 스프린트 리뷰</title>");
    expect(html).toContain("Stage 3 · N33 스프린트 리뷰");
    expect(html).toContain("<b>2 / 3</b><span>완성 조건을 채움</span>");
    expect(html).toContain("PO가 확인할 완성 조건 1개");
    expect(html).toMatch(/data-card="R3"[^>]*>.*검증됨/s);
    expect(html).toContain('data-card="S1"');
    expect(html).toContain("「의견 없음」");
    // 스프린트 리뷰는 승인·되돌림이 아니라 피드백으로 받는다
    expect(() => approveReview(root, rv.id, "승인", SCRIPT, ENV)).toThrow(/스프린트 리뷰 페이지/);
    expect(() => rejectReview(root, rv.id, "고쳐 주세요", { ...SCRIPT, to: "N33" }, ENV)).toThrow(/스프린트 리뷰 페이지/);
  });

  it("이해관계자의 말은 받아 두되 기다림을 풀지 않고, 「채움」은 PO만 PO 확인 조건에 한다", () => {
    const rv = buildReview(root, ENV).id;
    expect(() => recordFeedback(root, rv, "다 됐어요", { by: "stakeholder", fills: ["P3"] }, ENV)).toThrow(/PO만/);
    expect(() => recordFeedback(root, rv, "다 됐어요", { ...SCRIPT, fills: ["P1"] }, ENV)).toThrow(/요구사항으로 확인하는 조건/);
    expect(() => recordFeedback(root, rv, "   ", SCRIPT, ENV)).toThrow(/의견 없음/);
    expect(recordFeedback(root, rv, "로그인 기록을 볼 수 있으면 좋겠어요", { by: "stakeholder", who: "김이해", on: "S1" }, ENV)).toContain("FB1 이해관계자의 말을 남겼습니다");
    expect(loadState(root).state.status).toBe("waiting_human");
    expect(runLoop({ root, adapter: agent }).reason).toBe("wait_human");
    const fb1 = readEvents(root).events.find((e) => e.type === "feedback");
    expect(fb1).toMatchObject({ id: "FB1", node: "N33", sprint: "SP1", review: rv, by: "stakeholder", on: "S1", channel: "chat" });
    // 이름은 원장에 해시로만
    expect(JSON.stringify(fb1)).not.toContain("김이해");

    expect(recordFeedback(root, rv, "써 보니 편해요, P3은 채웠어요. 그런데 잠긴 아이디로 로그인하면 남은 시간이 1초 더 길게 나와요.", { ...SCRIPT, fills: ["P3"] }, ENV)).toContain("FB2 PO의 답을 남겼습니다");
    expect(loadState(root).state).toMatchObject({ status: "idle", waiting: null });
    expect(poFills(readEvents(root).events)).toEqual(["P3"]);
  });

  it("분류 세션이 PO의 말을 바꿔 옮기면 관문이 막고, 바르게 나누면 새 요구와 버그가 다음 스프린트의 스토리가 된다", () => {
    const lines: string[] = [];
    const r = runLoop({ root, adapter: agent, log: (l) => lines.push(l) });
    expect(r.reason, r.message).toBe("wait_human");
    expect(stage3()).toEqual(["N31:pass", "N32:pass", "N33:wait", "N33:fail", "N33:pass"]);
    const fail = readEvents(root).events.find((e) => e.type === "node_end" && e.node === "N33" && e.result === "fail");
    const summary = read(`.4dd/gates/${fail?.type === "node_end" ? fail.id : ""}.summary.md`);
    expect(summary).toContain("FB2: part가 PO의 말 그대로가 아닙니다");
    // 분류 세션의 맥락: 분류할 피드백, 기능 목록, 검증 결과. 두 번째 차례는 지난 관문 결과를 받음
    const n33 = agent.calls.filter((c) => c.node === "N33");
    expect(n33[0].prompt).toContain("## 분류할 피드백 (2개)");
    expect(n33[0].prompt).toContain("### FB1 · 이해관계자 · 카드 S1");
    expect(n33[0].prompt).toContain("### FB2 · PO(각본) · 완성 조건 P3를 「채움」이라고 함");
    expect(n33[0].prompt).toMatch(/### login · backend\n- R1 /);
    expect(n33[1].prompt).toContain("지난 관문 결과 (N33)");
    expect(lines).toContain("N33 피드백이 다음 스프린트의 스토리가 됐습니다: login-history, login");

    const cls = readEvents(root).events.filter((e) => e.type === "classify" && e.feedback);
    expect(cls.map((e) => (e.type === "classify" ? `${e.feedback}:${e.kind}:${e.feature ?? "-"}:${(e.refs ?? []).join(",")}` : ""))).toEqual(["FB1:new:login-history:", "FB2:opinion:-:", "FB2:bug:login:R3,S3"]);
    // 다시 연 로그인과 새 기능의 스토리 (PO가 다시 적지 않음)
    expect(read("specs/login/story.md")).toBe("# 스토리: login\n\n## 다시 연 스토리 (SP1 스프린트 리뷰)\n- FB2 · 버그 (R3, S3) · PO(각본): 「그런데 잠긴 아이디로 로그인하면 남은 시간이 1초 더 길게 나와요.」\n");
    expect(read("specs/login-history/story.md")).toBe("# 스토리: login-history (SP1 스프린트 리뷰의 피드백)\n\n- FB1 · 새 요구 · 이해관계자: 「로그인 기록을 볼 수 있으면 좋겠어요」\n");
    const backlog = read("specs/backlog.md");
    expect(backlog).toContain("- FB1 · 새 요구 · login-history · SP1 스프린트 리뷰 · 이해관계자: 「로그인 기록을 볼 수 있으면 좋겠어요」");
    expect(backlog).toContain("- FB2 · 버그 · login (R3, S3)");
    expect(backlog).not.toContain("의견");

    // 진행도를 다시 셈: PO가 채운 P3, 버그가 남은 R3 때문에 P2를 다시 못 채움, 열린 버그 1개
    const progress = readEvents(root).events.filter((e) => e.type === "progress");
    expect(progress.map((e) => (e.type === "progress" ? `${e.filled.join(",")}|${e.failed.join(",")}|${e.open_bugs}` : ""))).toEqual(["P1,P2||0", "P1,P3|R3|1"]);
    // 스프린트를 닫고, 줄에 선 첫 스토리(새 기능)의 스펙부터 돈다
    const sp = readEvents(root).events.filter((e) => e.type === "sprint");
    expect(sp.at(-1)).toMatchObject({ id: "SP1", action: "end", reason: expect.stringContaining("회고를 마침") });
    const { state } = loadState(root);
    expect(state).toMatchObject({ sprint: null, planning: "login-history", stories: ["login-history", "login"] });
    expect(state.waiting).toMatchObject({ node: "N04", reason: "review" });
    const n02 = agent.calls.find((c) => c.node === "N02" && c.feature === "login-history");
    expect(n02?.prompt).toContain("로그인 기록을 볼 수 있으면 좋겠어요");
    // 늦게 온 피드백은 받지 않는다
    expect(() => recordFeedback(root, "RV1", "하나 더요", SCRIPT, ENV)).toThrow(/이미 끝났습니다/);
    expect(git(root, ["status", "--porcelain"]).split("\n").filter((l) => l.trim() && !l.endsWith("events.jsonl"))).toEqual([]);
  });

  it("다시 연 로그인은 N02부터 다시 돌고, 이미 있는 요구사항을 지키며, 버그를 잡는 시나리오를 더해야 N04로 간다", () => {
    approveReview(root, buildReview(root, ENV).id, "좋아요", SCRIPT, ENV);
    expect(loadState(root).state.planning).toBe("login");
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    const login = readEvents(root)
      .events.filter((e) => e.type === "node_end" && e.feature === "login" && !e.sprint)
      .map((e) => (e.type === "node_end" ? `${e.node}:${e.result}` : ""));
    expect(login).toEqual(["N02:fail", "N02:pass", "N03:fail", "N03:pass", "N04:wait"]);
    const gates = readEvents(root).events.filter((e) => e.type === "node_end" && e.feature === "login" && e.result === "fail").map((e) => read(`.4dd/gates/${e.type === "node_end" ? e.id : ""}.summary.md`));
    expect(gates[0]).toContain("다시 연 기능(FB2)은 이미 있는 요구사항을 지킵니다: 뺌 R2");
    expect(gates[1]).toContain("버그가 남은 요구사항(R3)을 확인하는 새 시나리오");
    const n02 = agent.calls.find((c) => c.node === "N02" && c.feature === "login");
    expect(n02?.prompt).toContain("### 다시 연 기능 (스프린트 리뷰의 버그: FB2)");
    expect(n02?.prompt).toContain("버그가 남은 요구사항: R3");
    // 검토 페이지는 다시 연 이유를 따로 보인다
    const html = read(buildReview(root, ENV).file);
    expect(html).toContain("다시 연 스토리 (SP1 스프린트 리뷰): 이미 만든 기능을 고칩니다");
    expect(html).toContain('<span class="id id-F">FB2</span>');
    expect(reopening(readEvents(root).events, "login")).toMatchObject({ feedback: ["FB2"], kinds: ["bug"] });
  });

  it("두 스토리가 N04 승인을 받으면 다음 스프린트로 묶이고, 그 스프린트의 검증이 버그를 닫는다", () => {
    approveReview(root, buildReview(root, ENV).id, "좋아요", SCRIPT, ENV);
    const events = readEvents(root).events;
    const { state } = loadState(root);
    expect(state).toMatchObject({ approved: ["login-history", "login"], stories: [], planning: null });
    expect(decideNext(events, nodes, "backend", state)).toEqual({ kind: "sprint" });
    expect(reopening(events, "login")).toBeNull();
    expect(openBugs(events).map((b) => `${b.feedback}:${b.feature}`)).toEqual(["FB2:login"]);
    expect(openBugs(events, ["login"])).toEqual([]);
  });
});

describe("피드백 분류 관문 (feedback_classified)", () => {
  it("새 요구는 새 기능 이름, 화면 수정은 화면 기능, 버그는 요구사항 ID가 있어야 하고, 피드백마다 분류가 있어야 한다", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "4dd-fbcheck-")), "proj");
    initProject(dir, { from: fixtureDir("login-reset"), install: false });
    const config = loadConfig(dir);
    appendEvent(dir, H, { type: "sprint", id: "SP1", action: "start", features: ["login"] });
    mkdirSync(join(dir, ".4dd/human"), { recursive: true });
    for (const [id, text] of [["FB1", "로그인 화면 글씨를 키워 주세요"], ["FB2", "기록도 보고 싶어요"]]) {
      writeFileSync(join(dir, `.4dd/human/${id}.md`), text + "\n");
      appendEvent(dir, H, { type: "feedback", id, node: "N33", sprint: "SP1", review: "RV1", by: "po", quote_hash: "x", channel: "chat" });
    }
    const check = (items: Partial<ScriptItem>[]) => {
      mkdirSync(join(dir, ".4dd/sprint/SP1"), { recursive: true });
      const full = items.map((i) => ({ feedback: "FB1", part: "", kind: "opinion", feature: "", type: "", refs: [], why: "-", ...i }));
      writeFileSync(join(dir, ".4dd/sprint/SP1/feedback.json"), JSON.stringify({ sprint: "SP1", run: "NR1", items: full }));
      return checkFeedback(dir, config, "SP1", readEvents(dir).events);
    };
    const r1 = check([{ feedback: "FB1", kind: "screen", feature: "login" }, { feedback: "FB2", kind: "new", feature: "login" }]);
    expect(r1.ok).toBe(false);
    expect(r1.detail).toContain("FB1: login는 화면이 없는 기능이라 화면 수정이 될 수 없습니다");
    expect(r1.detail).toContain("FB2: login는 이미 있는 기능입니다");
    const r2 = check([{ feedback: "FB1", kind: "bug", feature: "login", refs: ["S1"] }]);
    expect(r2.detail).toContain("FB1: 버그는 스펙과 다르게 동작하는 요구사항 ID를 refs에 하나 이상 적습니다");
    expect(r2.detail).toContain("FB2: 분류가 없습니다");
    const r3 = check([{ feedback: "FB1", kind: "bug", feature: "login", refs: ["R9"] }, { feedback: "FB2", kind: "new", feature: "Login History" }, { feedback: "FB9", kind: "opinion" }]);
    expect(r3.detail).toContain("FB1: login의 ID가 아닌 refs R9");
    expect(r3.detail).toContain("새 요구의 기능 이름은 영문 소문자");
    expect(r3.detail).toContain("분류할 피드백이 아닌 FB9");
    const ok = check([{ feedback: "FB1", kind: "bug", feature: "login", refs: ["R1"] }, { feedback: "FB2", kind: "new", feature: "login-history" }]);
    expect(ok).toEqual({ ok: true, detail: "N33 분류: 피드백 2개를 2개로 나눔 (새 요구 1, 화면 수정 0, 버그 1, 의견 0)" });
  });
});

describe("검증이 「안 됨」으로 본 요구사항의 버그 스토리 (9단계 실제 실행에서 찾음)", () => {
  it("다시 연 스토리에 그 스프린트 검증의 까닭을 함께 적어, 다시 연 기능이 빠진 확인을 채우게 한다", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "4dd-feedback-why-")), "proj");
    initProject(dir, { from: fixtureDir("login-app"), install: false });
    const why = "가입한 아이디로 곧바로 로그인하면 성공하는 것은 확인했습니다. 하지만 '가입에 성공해도 저절로 로그인되지 않는다'는 부분은 어떤 시나리오도 확인하지 않습니다.";
    mkdirSync(join(dir, ".4dd/sprint/SP1"), { recursive: true });
    writeFileSync(join(dir, ".4dd/sprint/SP1/verify.json"), JSON.stringify({ sprint: "SP1", run: "NR9", verdicts: [
      { req: "R7", verified: false, evidence: ["S7"], why, feature: "signup" },
      { req: "R4", verified: true, evidence: ["S4"], why: "됨", feature: "signup" },
    ] }));
    const got = applyClassification(dir, nodes, "N33", "NR10", "SP1", [
      { feedback: "FB2", part: "가입한 뒤 바로 로그인하기(R7)", kind: "bug", feature: "signup", type: "", refs: ["R7", "R4"], why: "" },
    ], loadConfig(dir));
    expect(got).toEqual(["signup"]);
    const story = readFileSync(join(dir, "specs/signup/story.md"), "utf8");
    expect(story).toContain("## 다시 연 스토리 (SP1 스프린트 리뷰)\n- FB2 · 버그 (R7, R4) · PO: 「가입한 뒤 바로 로그인하기(R7)」\n");
    expect(story).toContain(`  - SP1 검증에서 R7은 「안 됨」: ${why}`);
    expect(story).not.toContain("R4은 「안 됨」");
  });
});
