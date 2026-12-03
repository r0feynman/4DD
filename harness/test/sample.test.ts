// 조각 5 6단계: 사람 표본 (N12 준비 확인과 작업 완료). 실행을 멈추지 않고 이미 있는 사람 페이지(N15, N33)에 카드로 붙는다
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { loadNodes } from "../src/nodes.ts";
import { answerSample, approveReview, buildReview, PoError, tellStory } from "../src/po.ts";
import { poAnswered } from "../src/feedback.ts";
import { runLoop } from "../src/run.ts";
import { criteriaChanged, drawSample, drawValue, parseSampleButton, renderSampleReport, sampleRateHistory } from "../src/sample.ts";
import { loadState } from "../src/state.ts";
import { seedProduct } from "./product-seed.ts";
import { classifyAll, verifyAll } from "./verify-helper.ts";
import { answerSprintReview } from "./review-helper.ts";
import { writeRetroTurn } from "./retro-helper.ts";

const nodes = loadNodes();
const H = nodes.version;
const F = "logout";
const PO = "김PO";
const DEV = "이개발";
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;
let root = "";

const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const SPEC = "# 요구사항 스펙: 로그아웃 (N02)\n\n## 목적\n로그인한 사용자가 로그아웃한다.\n\n## 요구사항\n- R4 로그아웃하면 세션을 지운다. (P1)\n\n## 범위 밖\n- 모든 기기에서 로그아웃\n\n## 제약\n- 없음\n\n## 물을 것\n- 없음\n";
const FEATURE = "# language: ko\n기능: 로그아웃\n\n  @S4 @R4\n  시나리오: 로그아웃\n    만일 로그아웃하면\n    그러면 응답 상태는 204이다\n";
const BUG_SCENARIO = "\n  @S5 @R4\n  시나리오: 로그아웃하면 쿠키도 지움\n    만일 로그아웃하면\n    그러면 세션 쿠키가 없다\n";
const DESIGN = "# 설계: 로그아웃\n\n## 구조\nsrc/t4.ts (R4)\n\n## API\nPOST /logout (S4)\n\n## 데이터 모델\n세션\n\n## 규칙\n없음\n\n## 기존 기능에 주는 영향\n없음\n";
const TASKS = "# 작업 목록: 로그아웃 (N14)\n\n- [ ] T4 로그아웃 API (R4)\n";
const SPRINT = (backlog: string) => `# 스프린트\n\n## 스프린트\nSP1\n\n## 목표\n사용자가 로그아웃할 수 있다.\n\n## 기능\n- ${F}\n\n## 백로그\n${backlog}`;

function agent(): Adapter {
  let n = 0;
  return {
    agent: "claude",
    runTurn(req: TurnRequest): TurnResult {
      const node = req.env.FOURDD_NODE;
      const task = /^# 4DD 하네스 · .* · 작업 (T\d+)$/m.exec(req.prompt)?.[1];
      const f = req.env.FOURDD_FEATURE;
      n++;
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, H, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const done = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `sess-${n}`, text: "끝", tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false, ...extra });
      if (req.readOnly) return done({ sessionId: `review-${n}`, structured: node === "N32" ? verifyAll(req.prompt) : node === "N33" ? classifyAll(req.prompt) : { pass: true, cause: null, fix_in: null, findings: [] } });
      if (writeRetroTurn(req)) return done();
      if (f && node === "N02") put(`specs/${f}/spec.md`, SPEC);
      // 다시 연 로그아웃(표본의 고칠 점)은 버그를 잡는 시나리오를 더한다
      if (f && node === "N03") put(`specs/${f}/${f}.feature`, read(`specs/${f}/story.md`).includes("다시 연 스토리") ? FEATURE + BUG_SCENARIO : FEATURE);
      if (f && node === "N13") put(`specs/${f}/design.md`, DESIGN);
      if (f && node === "N14") put(`specs/${f}/tasks.md`, TASKS);
      if (node === "N11") put("specs/sprint.md", SPRINT(""));
      if (node === "N15") put("specs/sprint.md", SPRINT("- T4\n"));
      if (task === "T4") {
        if (node === "N22") put("tests/acceptance/S4.test.ts", 'import { test, expect } from "vitest";\nimport { ok } from "../../src/t4.ts";\ntest("S4", () => { expect(ok).toBe(true); });\n');
        if (node === "N23") put("tests/unit/t4.test.ts", 'import { test, expect } from "vitest";\nimport { v } from "../../src/t4.ts";\ntest("t4", () => { expect(v).toBe(true); });\n');
        if (node === "N24") put("src/t4.ts", "export const ok = true;\nexport const v = true;\n");
      }
      return done();
    },
  };
}

/** 원장에 바로 넣을 표본 답 (비율 계산 시험용) */
let seq = 0;
const answer = (point: string, a: "keep" | "fix"): LedgerEvent =>
  ({ type: "sample", ts: "2026-12-03T00:00:00.000Z", schema_version: 1, harness: H, id: `SM${++seq}`, point, target: `T${seq}`, sprint: "SP1", review: "RV1", answer: a }) as LedgerEvent;

describe("표본 비율과 뽑기 (조각 5 6단계)", () => {
  const s = { start: 0.5, min: 0.1 };
  it("최근 표본 10개에서 고친 것이 없으면 반으로(최소 10%), 20%를 넘으면 두 배로, 그 사이면 그대로", () => {
    const ev: LedgerEvent[] = [];
    const add = (a: "keep" | "fix", k: number, point = "N29") => {
      for (let i = 0; i < k; i++) ev.push(answer(point, a));
    };
    expect(sampleRateHistory(ev, "N29", s).rate).toBe(0.5);
    add("keep", 9);
    expect(sampleRateHistory(ev, "N29", s).rate).toBe(0.5);
    add("keep", 1);
    expect(sampleRateHistory(ev, "N29", s).rate).toBe(0.25);
    add("keep", 10);
    add("keep", 10);
    expect(sampleRateHistory(ev, "N29", s).rate).toBe(0.1);
    // 고친 것이 20%(10개 가운데 2개)면 그대로, 넘으면 두 배로
    add("fix", 2);
    add("keep", 8);
    expect(sampleRateHistory(ev, "N29", s).rate).toBe(0.1);
    // 창은 지난번 바꾼 뒤의 답에서 최근 10개 (밀려남): 최근 10개에 고친 것이 셋이면 두 배로
    add("keep", 7);
    add("fix", 3);
    const h = sampleRateHistory(ev, "N29", s);
    expect(h.rate).toBe(0.2);
    expect(h.steps.map((x) => `${x.from}→${x.to}`)).toEqual(["0.5→0.25", "0.25→0.125", "0.125→0.1", "0.1→0.2"]);
    // 표본 자리마다 따로 센다
    expect(sampleRateHistory(ev, "N12", s).rate).toBe(0.5);
  });

  it("뽑기는 표본 자리·스프린트·대상의 해시라 다시 돌려도 같고, 버튼 글을 읽는다", () => {
    expect(drawValue("N29", "SP1", "T4")).toBe(drawValue("N29", "SP1", "T4"));
    expect(drawValue("N29", "SP1", "T4")).not.toBe(drawValue("N29", "SP2", "T4"));
    expect(drawValue("N12", "SP1", "login")).toBeGreaterThanOrEqual(0);
    expect(drawValue("N12", "SP1", "login")).toBeLessThan(1);
    expect(parseSampleButton("표본 SM3 RV7 · 그대로")).toEqual({ sample: "SM3", review: "RV7", answer: "keep", body: "그대로" });
    expect(parseSampleButton("표본 SM3 RV7 · 쿠키가 남아요")).toEqual({ sample: "SM3", review: "RV7", answer: "fix", body: "쿠키가 남아요" });
    expect(parseSampleButton("승인 RV7 · 1a2b3c4d")).toBeNull();
  });

  it("기준 변경이 있었던 작업(작업 중에 스펙·설계를 다시 승인받음)은 비율과 상관없이 늘 뽑는다", () => {
    const base = { ts: "2026-12-03T00:00:00.000Z", schema_version: 1 as const, harness: H };
    const ev = [
      { ...base, type: "packet", id: "PK1", boundary: "0-1", feature: "login", files: [{ path: "a", hash: "b" }], refs: [], review: "RV1" },
      { ...base, type: "node_end", id: "NR1", node: "N21", task: "T4", result: "pass", minutes: 0, loaded: [] },
    ] as LedgerEvent[];
    expect(criteriaChanged(ev, "T4", "login")).toBe(false);
    ev.push({ ...base, type: "packet", id: "PK2", boundary: "0-1", feature: "login", files: [{ path: "a", hash: "c" }], refs: [], review: "RV2" } as LedgerEvent);
    expect(criteriaChanged(ev, "T4", "login")).toBe(true);
    expect(criteriaChanged(ev, "T4", "logout")).toBe(false);
  });
});

describe("표본 카드: N15의 N12 표본, N33의 작업 완료 표본 (조각 5 6단계)", () => {
  const a = agent();

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-sample-")), "proj");
    initProject(root, { from: fixtureDir("login-reset") });
    // 오너가 설정에 PO와 개발자, 표본 비율을 적는다 (시험은 100%로 시작해 늘 뽑힘)
    appendFileSync(join(root, "4dd.config.yaml"), `\npo:\n  name: ${PO}\ndev:\n  name: ${DEV}\nsample:\n  start: 1\n  min: 0.1\n`);
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "PO·개발자·표본 설정 (시험)"], { FOURDD_ALLOW_LOCKED: "1" });
    seedProduct(root, "- P1: R1, R2, R3");
  }, 180_000);

  it("N12를 통과한 기능이 뽑혀 N15 검토 페이지에 표본 카드로 붙고, 실행은 멈추지 않고 N15 승인만 기다린다", () => {
    tellStory(root, F, "로그아웃하고 싶어요", SCRIPT, ENV);
    expect(runLoop({ root, adapter: a }).reason).toBe("wait_human");
    approveReview(root, buildReview(root, ENV).id, "좋아요", SCRIPT, ENV);
    const lines: string[] = [];
    const r = runLoop({ root, adapter: a, log: (l) => lines.push(l) });
    expect(r.reason, r.message).toBe("wait_human");
    expect(loadState(root).state.waiting).toMatchObject({ node: "N15", reason: "review" });
    const draws = readEvents(root).events.filter((e) => e.type === "sample");
    expect(draws).toEqual([expect.objectContaining({ id: "SM1", point: "N12", target: F, sprint: "SP1", rate: 1, picked: true })]);
    expect(lines).toContain("N12 logout 표본으로 뽑혔습니다 (SM1, 비율 100%): N15 페이지에 카드로 붙습니다");
    // 기준 변경(N04 승인)은 표본 자리가 아니라 늘 사람 승인이다
    expect(readEvents(root).events.filter((e) => e.type === "sample").every((e) => e.type === "sample" && ["N12", "N29"].includes(e.point))).toBe(true);

    const rv = buildReview(root, ENV);
    const html = read(rv.file);
    expect(html).toContain("표본 1개 · 준비 확인 (N12)");
    expect(html).toContain('data-card="SM1" id="card-SM1"');
    expect(html).toContain('data-sample="SM1"');
    expect(html).toContain("추적 검사 통과 · N04 승인 때(PK");
    expect(html).toContain("지금 비율은 100%");
  });

  it("표본 답: PO가 아닌 사람의 버튼은 의견으로만, PO의 「그대로」는 답으로 남고 N15의 기다림은 그대로다", () => {
    const rv = buildReview(root, ENV).id;
    expect(() => answerSample(root, rv, null, `표본 SM1 ${rv} · 그대로`, { channel: "page", who: "박이해", comment: "c0" }, ENV)).toThrow(PoError);
    expect(readEvents(root).events.filter((e) => e.type === "human" && e.kind === "opinion")).toHaveLength(1);
    expect(() => answerSample(root, rv, null, `표본 SM9 ${rv} · 그대로`, { channel: "page", who: PO, comment: "c1" }, ENV)).toThrow(/뽑힌 표본 SM9가 없습니다/);
    expect(answerSample(root, rv, null, `표본 SM1 ${rv} · 그대로`, { channel: "page", who: PO, comment: "c1" }, ENV)).toContain("SM1 표본(logout)에 「그대로」를 남겼습니다");
    expect(() => answerSample(root, rv, "SM1", "그대로", SCRIPT, ENV)).toThrow(/이미 답했습니다/);
    expect(loadState(root).state.waiting).toMatchObject({ node: "N15", reason: "review" });
    const ans = readEvents(root).events.filter((e) => e.type === "sample" && e.answer);
    expect(ans).toEqual([expect.objectContaining({ id: "SM1", answer: "keep", review: rv, channel: "page", comment: "c1", by: "po" })]);
    expect(JSON.stringify(ans)).not.toContain(PO);
    expect(read(buildReview(root, ENV).file)).toContain("답: 그대로");
  });

  it("끝낸 작업이 뽑혀 N33 스프린트 리뷰 페이지의 개발자 칸에 카드로 붙는다 (바뀐 코드, 시나리오, N27 판정)", () => {
    approveReview(root, buildReview(root, ENV).id, "시작해요", SCRIPT, ENV);
    const r = runLoop({ root, adapter: a });
    expect(r.reason, r.message).toBe("wait_human");
    expect(loadState(root).state.waiting).toMatchObject({ node: "N33", reason: "review" });
    const draws = readEvents(root).events.filter((e) => e.type === "sample" && e.picked !== undefined);
    expect(draws.at(-1)).toMatchObject({ id: "SM2", point: "N29", target: "T4", sprint: "SP1", picked: true });
    const rv = buildReview(root, ENV);
    const html = read(rv.file);
    expect(html).toContain("개발자 칸 · 표본 1개 · 작업 완료");
    expect(html).toMatch(/data-card="SM2"[^>]*>.*로그아웃 API/s);
    expect(html).toMatch(/바뀐 파일 \d+개 · \+\d+ −\d+줄 · N27 리뷰 통과/);
    expect(html).toContain("바뀐 코드 보기");
    expect(html).toContain("src/t4.ts");
  });

  it("개발자의 고칠 점은 하네스가 바로 버그로 분류하고, 스프린트 리뷰의 기다림은 풀지 않으며, 분류 뒤 다시 연 스토리에 들어간다", () => {
    const rv = buildReview(root, ENV).id;
    const msg = answerSample(root, rv, null, `표본 SM2 ${rv} · 로그아웃해도 쿠키가 남아요`, { channel: "page", who: DEV, comment: "c2" }, ENV);
    expect(msg).toContain("FB1 표본 SM2의 고칠 점을 버그 피드백으로 남겼습니다 (logout, R4)");
    const ev = readEvents(root).events;
    expect(ev.find((e) => e.type === "feedback")).toMatchObject({ id: "FB1", node: "N33", sprint: "SP1", by: "dev", on: "T4", sample: "SM2", channel: "page" });
    expect(ev.find((e) => e.type === "classify" && e.feedback === "FB1")).toMatchObject({ kind: "bug", feature: F, refs: ["R4"], by: "harness" });
    expect(ev.filter((e) => e.type === "sample" && e.answer).at(-1)).toMatchObject({ id: "SM2", answer: "fix", feedback: "FB1", by: "dev" });
    expect(poAnswered(ev, "SP1")).toBe(false);
    expect(loadState(root).state).toMatchObject({ status: "waiting_human", waiting: { node: "N33" } });

    answerSprintReview(root);
    const r = runLoop({ root, adapter: a });
    expect(r.reason, r.message).toBe("wait_human");
    expect(read(`specs/${F}/story.md`)).toContain("- FB1 · 버그 (R4) · 개발자 · 표본 SM2: 「로그아웃해도 쿠키가 남아요」");
    // 진행도를 다시 셀 때 표본의 버그가 가리킨 요구사항도 다시 못 채움
    const progress = readEvents(root).events.filter((e) => e.type === "progress");
    expect(progress.at(-1)).toMatchObject({ failed: ["R4"], open_bugs: 1 });
    // 다음 스프린트: 다시 연 로그아웃의 Stage 0
    expect(loadState(root).state).toMatchObject({ sprint: null, planning: F });
    expect(() => answerSample(root, rv, "SM2", "그대로", SCRIPT, ENV)).toThrow(/이미 답했습니다|스프린트 리뷰가 끝나/);
    expect(git(root, ["status", "--porcelain"]).split("\n").filter((l) => l.trim() && !l.endsWith("events.jsonl"))).toEqual([]);
  });

  it("보고서에 표본 자리마다 뽑기, 답, 고친 비율, 지금 비율이 남는다", () => {
    const text = renderSampleReport(readEvents(root).events, nodes, loadConfig(root));
    expect(text).toContain("## 표본 (조각 5)");
    expect(text).toContain("| N12 준비 확인 | 1 | 1 (0) | 1 | 0 | 0% | 100% | 없음 |");
    expect(text).toContain("| 작업 완료 (머지) | 1 | 1 (0) | 1 | 1 | 100% | 100% | 없음 |");
  });

  it("기준 변경이 있었던 작업은 비율이 0이어도 뽑힌다 (forced: criteria)", () => {
    const events = readEvents(root).events;
    const zero = { sample: { start: 0, min: 0 } };
    expect(drawSample(root, H, zero, events, { point: "N29", target: "T99", sprint: "SP9" })).toMatchObject({ picked: false, rate: 0 });
    const ev2 = readEvents(root).events;
    expect(drawSample(root, H, zero, ev2, { point: "N29", target: "T98", sprint: "SP9", forced: "criteria" })).toMatchObject({ picked: true, forced: "criteria" });
    // 같은 자리·스프린트·대상은 한 번만 뽑는다
    const again = drawSample(root, H, zero, readEvents(root).events, { point: "N29", target: "T99", sprint: "SP9" });
    expect(again.picked).toBe(false);
    expect(readEvents(root).events.filter((e) => e.type === "sample" && e.target === "T99")).toHaveLength(1);
  });
});
