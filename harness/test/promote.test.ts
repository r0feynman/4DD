// 조각 5 4단계: 승격과 적용. 시험 결과가 있는 학습 항목으로 승격 차례를 돌린다(각본 승격 리뷰).
// 나아진 줄은 승격 리뷰(L1)가 승격하고 다음 스프린트를 열 때부터 맥락에 들어간다. 나빠진 줄, 세 스프린트 동안 나아지지 않은 줄,
// 넣지 못하는 승격된 주의점은 사람에게 제안하고, 승격 검토 페이지의 승인으로 따른다.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { buildContext } from "../src/context.ts";
import { git } from "../src/git.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { initProject } from "../src/init.ts";
import { trialQueue } from "../src/learn.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";
import { activeNotes, instructionHash, notesFor } from "../src/notes.ts";
import { approveReview, buildLearnReview, decideLearnings, rejectReview } from "../src/po.ts";
import { learnFile, noGain, planPromotions, runPromotion } from "../src/promote.ts";
import { readLearnings, type Learning } from "../src/retro.ts";

const nodes = loadNodes();
const H = nodes.version;

const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** 각본 승격 리뷰: 정한 판정을 돌려주고, 훅처럼 세션 시작을 원장에 남긴다 */
function reviewer(decisions: { id: string; promote: boolean; why: string }[] | null, seen: string[] = []): Adapter {
  return {
    agent: "claude",
    runTurn(req: TurnRequest): TurnResult {
      seen.push(req.prompt);
      const { events } = readEvents(req.root);
      appendEvent(req.root, H, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      return { ok: true, sessionId: "promote-review", text: "끝", ...(decisions ? { structured: { decisions } } : {}), tokens: { input: 300, output: 40 }, costUsd: 0.02, minutes: 0.2, turns: 1, timedOut: false };
    },
  };
}

const learning = (id: string, extra: Partial<Learning>): Learning => ({
  id,
  scope: "project",
  kind: "instruction",
  change: `N24 지시문: ${extra.line ?? "줄"}`,
  evidence: [],
  metric: "backtracks_per_task",
  status: "trial",
  harness: H,
  verified_at: "2026-12-03",
  triage: "rule",
  node: "N24",
  line: "줄",
  ...extra,
});

let root = "";
let ev = "";
beforeEach(() => {
  root = join(mkdtempSync(join(tmpdir(), "4dd-promote-")), "proj");
  initProject(root, { install: false });
  const { events } = readEvents(root);
  ev = nextId(events, "NR");
  appendEvent(root, H, { type: "node_start", id: ev, node: "N24", task: "T1", session: null });
  appendEvent(root, H, { type: "node_end", id: ev, node: "N24", task: "T1", result: "fail", cause: "code_bug", loaded: [], minutes: 1 });
  appendEvent(root, H, { type: "sprint", id: "SP1", action: "start", features: ["login"], notes: [] });
});

const setLearnings = (list: Learning[]) => put(root, ".4dd/learnings.yaml", stringify(list));

describe("승격 차례 (조각 5 4단계)", () => {
  it("나아진 줄은 승격 리뷰(L1)가 승격하고, 나빠진 줄·세 스프린트 동안 나아지지 않은 줄은 사람에게 퇴역을 제안한다", () => {
    setLearnings([
      learning("L1", { line: "구현하기 전에 실패한 테스트의 단언을 먼저 읽는다", evidence: [ev], trial: { compare: "RP2", verdict: "better", noise: "RP1", sprint: "SP1" } }),
      learning("L2", { line: "구현하지 않는다", evidence: [ev], trial: { compare: "RP3", verdict: "worse", sprint: "SP1" } }),
      learning("L3", {
        line: "테스트 이름을 먼저 읽는다",
        evidence: [ev],
        trial: { compare: "RP7", verdict: "same", sprint: "SP3" },
        trials: [
          { compare: "RP4", verdict: "same", sprint: "SP1" },
          { compare: "RP5", verdict: "incomplete", sprint: "SP2" },
          { compare: "RP7", verdict: "same", sprint: "SP3" },
        ],
      }),
      learning("L4", { line: "같은 말", evidence: [ev], trial: { compare: "RP8", verdict: "same", sprint: "SP1" } }),
    ]);
    expect(noGain(readLearnings(root).find((l) => l.id === "L3")!)).toBe(true);
    expect(noGain(readLearnings(root).find((l) => l.id === "L4")!)).toBe(false);
    const seen: string[] = [];
    const lines: string[] = [];
    const p = runPromotion({ root, adapter: reviewer([{ id: "L1", promote: true, why: "다른 작업에도 맞는 일반적인 말입니다" }], seen), sprint: "SP1", log: (l) => lines.push(l) });
    expect(p.promoted).toEqual(["L1"]);
    expect(p.proposed).toEqual(["L2", "L3"]);
    expect(p.packet).toBe(learnFile("SP1"));
    // 승격 리뷰는 승격 패킷과 판정할 줄을 받는다
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("# N44 승격 리뷰 (리뷰 세션, L1)");
    expect(seen[0]).toContain("## 판정할 줄 (1개)\n- L1");
    expect(seen[0]).toContain("### L1 · N24 · 「구현하기 전에 실패한 테스트의 단언을 먼저 읽는다」");
    const list = readLearnings(root);
    const l1 = list.find((l) => l.id === "L1")!;
    expect(l1).toMatchObject({ status: "promoted", approved: { by: "L1", sprint: "SP1" }, instruction_hash: instructionHash(nodes, "N24") });
    expect(list.find((l) => l.id === "L2")!.proposal).toMatchObject({ action: "retire", reason: "worse" });
    expect(list.find((l) => l.id === "L3")!.proposal).toMatchObject({ action: "retire", reason: "no_gain" });
    expect(list.find((l) => l.id === "L4")!.proposal).toBeUndefined();
    // 원장: 승격 리뷰는 N44의 다른 차례(part: promote, 통과)로, 승격은 learning promote (grade L1)
    const events = readEvents(root).events;
    const end = events.find((e) => e.type === "node_end" && e.part === "promote")!;
    expect(end).toMatchObject({ node: "N44", sprint: "SP1", result: "pass", review_session: "promote-review", loaded: [{ kind: "instruction", id: "N44.promote" }] });
    expect(events.filter((e) => e.type === "learning").map((e) => (e.type === "learning" ? `${e.id} ${e.action} ${e.grade ?? ""}` : ""))).toEqual(["L1 promote L1"]);
    // 승격 패킷
    const packet = readFileSync(join(root, learnFile("SP1")), "utf8");
    expect(packet).toContain("## 사람이 정할 것 (2개, 승격 검토 페이지)");
    expect(packet).toContain("- L2 · 퇴역 · 시험에서 나빠짐");
    expect(packet).toContain("## 승격 리뷰 결과\n- L1 승격 (L1): 다른 작업에도 맞는 일반적인 말입니다");
    expect(p.text).toContain("사람이 정할 것 2개");
    // 다시 돌려도 같은 제안을 두 번 하지 않고, L1이 본 시험을 다시 보내지 않는다
    const again = runPromotion({ root, adapter: reviewer(null), sprint: "SP1" });
    expect(again).toMatchObject({ promoted: [], held: [], proposed: [], runId: null });
  });

  it("승격 리뷰가 승격하지 않으면 시험 중으로 두고, 다시 시험해야 다시 L1에 간다. 답을 못 읽으면 아무것도 바꾸지 않는다", () => {
    setLearnings([learning("L1", { line: "T1의 응답 꼴은 200이다", evidence: [ev], trial: { compare: "RP2", verdict: "better", sprint: "SP1" } })]);
    const broken = runPromotion({ root, adapter: reviewer(null), sprint: "SP1" });
    expect(broken.promoted).toEqual([]);
    expect(broken.held).toEqual([]);
    expect(readLearnings(root)[0].held).toBeUndefined();
    const p = runPromotion({ root, adapter: reviewer([{ id: "L1", promote: false, why: "작업 ID에 묶인 한 번뿐인 말입니다" }]), sprint: "SP1" });
    expect(p.held).toEqual(["L1"]);
    const l1 = readLearnings(root)[0];
    expect(l1).toMatchObject({ status: "trial", held: { compare: "RP2", why: "작업 ID에 묶인 한 번뿐인 말입니다" } });
    expect(readEvents(root).events.at(-1)).toMatchObject({ type: "learning", id: "L1", action: "hold", grade: "L1" });
    // 같은 시험으로는 다시 L1에 보내지 않고, 다음 스프린트의 시험 대기열에 다시 들어간다
    expect(planPromotions(root, nodes, "SP1").l1).toEqual([]);
    expect(trialQueue(readLearnings(root), "SP1")).toEqual([]);
    expect(trialQueue(readLearnings(root), "SP2").map((l) => l.id)).toEqual(["L1"]);
  });

  it("노드의 크기 예산이 차 있으면 L1에 보내지 않는다", () => {
    const full = Array.from({ length: 5 }, (_, i) => learning(`L${i + 1}`, { line: `주의점 ${i + 1}`, evidence: [ev], status: "promoted", approved: { by: "L1", at: `2026-12-0${i + 1}` } }));
    setLearnings([...full, learning("L6", { line: "새 줄", evidence: [ev], trial: { compare: "RP2", verdict: "better", sprint: "SP1" } })]);
    const plan = planPromotions(root, nodes, "SP1");
    expect(plan.l1).toEqual([]);
    expect(plan.blocked).toEqual([{ id: "L6", why: expect.stringContaining("예산(5줄·600자)에 차 있습니다") }]);
  });
});

describe("승격된 주의점이 맥락에 들어가는 길 (조각 5 4단계)", () => {
  it("스프린트 밖에서는 지금 승격된 주의점, 스프린트 안에서는 그 스프린트를 열 때 정한 목록만 넣는다", () => {
    setLearnings([learning("L1", { line: "구현하기 전에 실패한 테스트의 단언을 먼저 읽는다", evidence: [ev], status: "promoted", approved: { by: "L1", at: "2026-12-03" }, instruction_hash: instructionHash(nodes, "N24")! })]);
    // SP1은 L1이 승격되기 전에 열렸다 (목록이 비어 있음): 스프린트 안에서는 넣지 않는다
    expect(notesFor("N24", {}, root)).toEqual([]);
    const ctx1 = buildContext({ root, nodes, nodeId: "N24", task: "T1" });
    expect(ctx1.prompt).not.toContain("## 승격된 주의점");
    // 스프린트를 닫으면 지금 승격된 주의점
    appendEvent(root, H, { type: "sprint", id: "SP1", action: "end", reason: "끝" });
    expect(notesFor("N24", {}, root)).toEqual([{ id: "L1", node: "N24", line: "구현하기 전에 실패한 테스트의 단언을 먼저 읽는다", layer: "project" }]);
    // 다음 스프린트는 열 때 정한 목록으로
    appendEvent(root, H, { type: "sprint", id: "SP2", action: "start", features: ["login"], notes: ["L1"] });
    const ctx2 = buildContext({ root, nodes, nodeId: "N24", task: "T1" });
    expect(ctx2.prompt).toContain("## 승격된 주의점\n지난 스프린트들에서 이 노드에 대해 배운 것입니다. 지시문과 함께 지킵니다.\n- 구현하기 전에 실패한 테스트의 단언을 먼저 읽는다");
    expect(ctx2.loaded.find((l) => l.kind === "learning")).toMatchObject({ id: "L1" });
    expect(notesFor("N23", {}, root)).toEqual([]);
  });

  it("근거가 원장에 없거나, 지시문이 승격 때와 다르거나, 예산을 넘는 주의점은 넣지 않고 정리 대상으로 알린다", () => {
    setLearnings([
      learning("L1", { line: "a".repeat(400), evidence: [ev], status: "promoted", approved: { by: "L1", at: "2026-12-01" } }),
      learning("L2", { line: "b".repeat(300), evidence: [ev], status: "promoted", approved: { by: "L1", at: "2026-12-02" } }),
      learning("L3", { line: "지시문이 바뀐 줄", evidence: [ev], status: "promoted", approved: { by: "L1", at: "2026-12-03" }, instruction_hash: "000000000000" }),
      learning("L4", { line: "근거가 없는 줄", evidence: ["NR999"], status: "promoted", approved: { by: "L1", at: "2026-12-04" } }),
    ]);
    const { notes, issues } = activeNotes(root);
    expect(notes.map((n) => n.id)).toEqual(["L1"]);
    expect(issues.map((i) => `${i.id} ${i.reason}`)).toEqual(["L2 budget", "L3 stale", "L4 no_evidence"]);
    // 승격 차례가 사람에게 제안한다: 예산·근거는 퇴역, 지시문이 바뀐 줄은 다시 시험
    const plan = planPromotions(root, nodes, "SP1");
    expect(plan.proposed).toEqual(["L2", "L3", "L4"]);
    expect(readLearnings(root).find((l) => l.id === "L3")!.proposal).toMatchObject({ action: "retrial", reason: "stale" });
  });
});

describe("승격 검토 페이지 (조각 5 4단계)", () => {
  it("사람이 정할 제안을 한 장에 모으고, PO가 승인하면 따른다 (퇴역, 다시 시험). 실행은 기다리지 않는다", () => {
    setLearnings([
      learning("L2", { line: "구현하지 않는다", evidence: [ev], trial: { compare: "RP3", verdict: "worse", sprint: "SP1" } }),
      learning("L3", { line: "지시문이 바뀐 줄", evidence: [ev], status: "promoted", approved: { by: "L1", at: "2026-12-03" }, instruction_hash: "000000000000", trial: { compare: "RP2", verdict: "better" } }),
    ]);
    planPromotions(root, nodes, "SP1");
    const rv = buildLearnReview(root, {});
    expect(rv).toMatchObject({ node: "N44", feature: null, title: "SP1 승격 검토" });
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html).toContain("Stage 4 · N44 승격 검토");
    expect(html).toContain(`승인 ${rv.id} · ${rv.hash.slice(0, 8)}`);
    expect(html).toContain('data-card="L2"');
    expect(readEvents(root).events.at(-1)).toMatchObject({ type: "review", id: rv.id, page: "learn", node: "N44", sprint: "SP1" });
    // 고칠 점은 의견으로만 남고 제안은 그대로
    expect(rejectReview(root, rv.id, "L3은 남겨 두세요", {}, {})).toContain("제안은 그대로입니다");
    expect(readLearnings(root).find((l) => l.id === "L3")!.proposal).toBeDefined();
    // 승인: 제안을 모두 따른다
    const msg = approveReview(root, rv.id, "좋아요, 그대로 해 주세요", { by: "po" }, {});
    expect(msg).toContain("L2, L3");
    const list = readLearnings(root);
    expect(list.find((l) => l.id === "L2")).toMatchObject({ status: "retired", retired: { reason: "worse" } });
    const l3 = list.find((l) => l.id === "L3")!;
    expect(l3.status).toBe("trial");
    expect(l3.trial).toBeUndefined();
    expect(l3.proposal).toBeUndefined();
    const evs = readEvents(root).events.filter((e) => e.type === "learning");
    expect(evs.map((e) => (e.type === "learning" ? `${e.id} ${e.action} ${e.grade} ${e.review}` : ""))).toEqual([`L2 retire human ${rv.id}`, `L3 trial human ${rv.id}`]);
    expect(existsSync(join(root, ".4dd/human", `${rv.id}.md`))).toBe(true);
    // 다시 시험으로 돌린 줄은 시험 대기열에 들어간다
    expect(trialQueue(readLearnings(root), "SP2").map((l) => l.id)).toEqual(["L3"]);
    expect(() => buildLearnReview(root, {})).toThrow("승격 검토 페이지에 올릴 제안이 없습니다");
  });

  it("PO가 하나씩 정한다: 퇴역 제안을 따르지 않으면 그대로 두고, 제안이 없어도 퇴역시킬 수 있다", () => {
    setLearnings([
      learning("L2", { line: "구현하지 않는다", evidence: [ev], trial: { compare: "RP3", verdict: "worse", sprint: "SP1" } }),
      learning("L5", { line: "승격된 줄", evidence: [ev], status: "promoted", approved: { by: "L1", at: "2026-12-03" } }),
    ]);
    planPromotions(root, nodes, "SP1");
    expect(decideLearnings(root, "keep", ["L2"], "한 번 더 지켜봅시다", { by: "po" }, {})).toContain("L2을 그대로 두었습니다");
    expect(readLearnings(root).find((l) => l.id === "L2")!.proposal).toBeUndefined();
    expect(decideLearnings(root, "retire", ["L5"], "이제 필요 없어요", { by: "po" }, {})).toContain("L5을 퇴역시켰습니다");
    expect(readLearnings(root).find((l) => l.id === "L5")).toMatchObject({ status: "retired", retired: { reason: "human", why: "이제 필요 없어요" } });
    expect(() => decideLearnings(root, "keep", ["L9"], "?", {}, {})).toThrow("L9에는 사람이 정할 제안이 없습니다");
  });

  it("버튼 승인은 설정의 PO만, 페이지의 해시가 같아야 한다", () => {
    setLearnings([learning("L2", { line: "구현하지 않는다", evidence: [ev], trial: { compare: "RP3", verdict: "worse", sprint: "SP1" } })]);
    planPromotions(root, nodes, "SP1");
    // 오너가 설정에 PO 한 사람을 적는다 (잠긴 설정이라 사람이 일부러 커밋)
    const cfg = readFileSync(join(root, "4dd.config.yaml"), "utf8");
    writeFileSync(join(root, "4dd.config.yaml"), `${cfg.trimEnd()}\npo:\n  name: "the user"\n`);
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "PO 설정 (시험)"], { FOURDD_ALLOW_LOCKED: "1" });
    const rv = buildLearnReview(root, {});
    expect(() => approveReview(root, rv.id, `승인 ${rv.id} · 00000000`, { by: "po", channel: "page", who: "the user", comment: "c1" }, {})).toThrow("지금 승격 검토 페이지");
    expect(() => approveReview(root, rv.id, `승인 ${rv.id} · ${rv.hash.slice(0, 8)}`, { channel: "page", who: "누군가", comment: "c2" }, {})).toThrow("설정의 PO가 아니라");
    expect(readLearnings(root)[0].status).toBe("trial");
    expect(approveReview(root, rv.id, `승인 ${rv.id} · ${rv.hash.slice(0, 8)}`, { by: "po", channel: "page", who: "the user", comment: "c3" }, {})).toContain("L2");
    expect(readEvents(root).events.find((e) => e.type === "learning" && e.action === "retire")).toMatchObject({ channel: "page", comment: "c3", who: expect.stringMatching(/^[0-9a-f]{12}$/) });
  });
});
