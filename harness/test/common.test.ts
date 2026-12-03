// 조각 5 5단계: 공통 층. 한 프로젝트에서 승격되어 쓰인 줄을 사람이 공통 층(시험 중)으로 올리면, 다른 프로젝트가 처음부터 쓰고
// 그 프로젝트의 시험으로 다시 견준 뒤 사람이 「공통」으로 확정하거나 공통 층에서 뺀다. 공통 층 파일은 시험용 파일로 바꿔 끼운다(FOURDD_COMMON).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { describeCommon, syncCommonMirrors } from "../src/common.ts";
import { buildContext } from "../src/context.ts";
import { initProject } from "../src/init.ts";
import { describeLearnings, trialQueue } from "../src/learn.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";
import { activeNotes, COMMON_ENV, instructionHash, projectIdentity, readCommonLayer, type CommonLearning } from "../src/notes.ts";
import { approveReview, buildLearnReview, decideLearnings } from "../src/po.ts";
import { planPromotions, proposeUsedCommon } from "../src/promote.ts";
import { readLearnings, type Learning } from "../src/retro.ts";
import { bumpForCommonLayer } from "../src/version.ts";

const nodes = loadNodes();
const H = nodes.version;
const LINE = "구현하기 전에 실패한 테스트의 단언을 먼저 읽는다";

const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** 새 시험 프로젝트 하나 (원장에 근거가 될 노드 실행 하나와 열린 스프린트) */
function project(name: string): { root: string; ev: string } {
  const root = join(mkdtempSync(join(tmpdir(), "4dd-common-")), name);
  initProject(root, { install: false });
  const ev = nextId(readEvents(root).events, "NR");
  appendEvent(root, H, { type: "node_start", id: ev, node: "N24", task: "T1", session: null });
  appendEvent(root, H, { type: "node_end", id: ev, node: "N24", task: "T1", result: "fail", cause: "code_bug", loaded: [], minutes: 1 });
  return { root, ev };
}

const promoted = (id: string, ev: string, extra: Partial<Learning> = {}): Learning => ({
  id,
  scope: "project",
  kind: "instruction",
  change: `N24 지시문: ${LINE}`,
  evidence: [ev],
  metric: "backtracks_per_task",
  status: "promoted",
  harness: H,
  verified_at: "2026-12-03",
  triage: "rule",
  node: "N24",
  line: LINE,
  approved: { by: "L1", at: "2026-12-03T00:00:00Z", sprint: "SP1" },
  instruction_hash: instructionHash(nodes, "N24")!,
  ...extra,
});

let commonPath = "";
let prev: string | undefined;
beforeEach(() => {
  prev = process.env[COMMON_ENV];
  commonPath = join(mkdtempSync(join(tmpdir(), "4dd-common-layer-")), "learnings.yaml");
  writeFileSync(commonPath, "[]\n");
  process.env[COMMON_ENV] = commonPath;
});
afterEach(() => {
  if (prev === undefined) delete process.env[COMMON_ENV];
  else process.env[COMMON_ENV] = prev;
});

describe("공통 층 (조각 5 5단계)", () => {
  it("한 프로젝트에서 쓰인 승격된 줄을 사람이 공통 층(시험 중)으로 올리고, 다른 프로젝트가 처음부터 쓴다", () => {
    const a = project("app-a");
    put(a.root, ".4dd/learnings.yaml", stringify([promoted("L1", a.ev)]));
    // 승격된 줄이 다음 스프린트에서 쓰이기 전에는 공통 층으로 묻지 않는다
    expect(planPromotions(a.root, nodes, "SP1").proposed).toEqual([]);
    appendEvent(a.root, H, { type: "sprint", id: "SP2", action: "start", features: ["login"], notes: ["L1"] });
    const plan = planPromotions(a.root, nodes, "SP2");
    expect(plan.proposed).toEqual(["L1"]);
    expect(readLearnings(a.root)[0].proposal).toMatchObject({ action: "common", reason: "used" });
    const rv = buildLearnReview(a.root, {});
    expect(readFileSync(join(a.root, rv.file), "utf8")).toContain("공통 층으로");
    const msg = approveReview(a.root, rv.id, "다른 앱에도 맞아요", { by: "po" }, {});
    expect(msg).toContain("하네스 공통 층(learnings.yaml)이 바뀌었습니다");
    // 공통 층 파일: LC1, 공통(시험 중), 어디서 왔나
    const common = parse(readFileSync(commonPath, "utf8")) as CommonLearning[];
    expect(common).toHaveLength(1);
    expect(common[0]).toMatchObject({ id: "LC1", scope: "common", status: "trial", node: "N24", line: LINE, from: { project: "app-a", id: "L1", root_commit: projectIdentity(a.root).root_commit }, approved: { by: "human", review: rv.id } });
    expect(readLearnings(a.root)[0]).toMatchObject({ common_id: "LC1", status: "promoted" });
    expect(readEvents(a.root).events.filter((e) => e.type === "learning").at(-1)).toMatchObject({ id: "L1", action: "common", layer: "common", grade: "human" });
    // 올린 프로젝트는 프로젝트 층으로 넣고, 공통 층 사본을 두 번 넣지 않는다
    expect(activeNotes(a.root).notes.map((n) => `${n.id} ${n.layer}`)).toEqual(["L1 project"]);
    expect(describeCommon(a.root).join("\n")).toContain("이 프로젝트에서 올림");
    // 다른 프로젝트는 처음부터 공통 층의 줄을 쓴다 (스프린트 밖: 지금 넣는 주의점, 스프린트를 열면 그 목록)
    const b = project("app-b");
    expect(activeNotes(b.root).notes).toEqual([{ id: "LC1", node: "N24", line: LINE, layer: "common" }]);
    const ctx = buildContext({ root: b.root, nodes, nodeId: "N24", task: "T1" });
    expect(ctx.prompt).toContain(`## 승격된 주의점\n지난 스프린트들에서 이 노드에 대해 배운 것입니다. 지시문과 함께 지킵니다.\n- ${LINE}`);
    expect(ctx.loaded.find((l) => l.kind === "learning")).toMatchObject({ id: "LC1" });
    expect(describeLearnings(b.root)).toContain("LC1 · 공통 (시험 중)");
  });

  it("다른 프로젝트에서 다시 견주어 나아지면 사람이 「공통」으로 확정하고, 차이가 없으면 공통 층에서 뺀다", () => {
    writeFileSync(commonPath, stringify([{ ...promoted("LC1", "NR1"), scope: "common", status: "trial", evidence: ["NR1"], from: { project: "app-a", root_commit: "0".repeat(40), id: "L1" } }, { ...promoted("LC2", "NR2"), id: "LC2", scope: "common", status: "trial", line: "테스트 이름을 먼저 읽는다", from: { project: "app-a", root_commit: "0".repeat(40), id: "L2" } }]));
    const b = project("app-b");
    appendEvent(b.root, H, { type: "sprint", id: "SP1", action: "start", features: ["login"], notes: ["LC1", "LC2"] });
    // 시험 차례가 사본을 두고 시험 대기열에 넣는다 (사본은 맥락에 넣지 않음)
    expect(syncCommonMirrors(b.root, H)).toEqual(["LC1", "LC2"]);
    expect(syncCommonMirrors(b.root, H)).toEqual([]);
    expect(trialQueue(readLearnings(b.root), "SP1").map((l) => l.id)).toEqual(["LC1", "LC2"]);
    expect(activeNotes(b.root).notes.map((n) => n.id)).toEqual(["LC1", "LC2"]);
    // 시험 결과 (runTrials가 그 줄을 뺀 비교를 뒤집어 남긴 것): LC1 나아짐, LC2 차이 없음
    const list = readLearnings(b.root);
    list[0].trial = { compare: "RP5", verdict: "better", sprint: "SP1" };
    list[1].trial = { compare: "RP6", verdict: "same", sprint: "SP1" };
    put(b.root, ".4dd/learnings.yaml", stringify(list));
    const plan = planPromotions(b.root, nodes, "SP1");
    expect(plan.l1).toEqual([]);
    expect(plan.proposed).toEqual(["LC1", "LC2"]);
    const rv = buildLearnReview(b.root, {});
    const page = readFileSync(join(b.root, `.4dd/sprint/SP1/learn-review.md`), "utf8");
    expect(page).toContain("- LC1 · 공통으로 확정 · 이 프로젝트에서 다시 견주어 나아짐");
    expect(page).toContain("- LC2 · 공통 층에서 빼기 · 이 프로젝트에서 다시 견주어 차이 없음");
    approveReview(b.root, rv.id, "그렇게 해 주세요", { by: "po" }, {});
    const common = readCommonLayer(b.root);
    expect(common.find((c) => c.id === "LC1")).toMatchObject({ status: "promoted", checks: [{ project: "app-b", compare: "RP5", verdict: "better" }] });
    expect(common.find((c) => c.id === "LC2")).toMatchObject({ status: "retired", retired: { reason: "no_gain" } });
    expect(activeNotes(b.root).notes.map((n) => n.id)).toEqual(["LC1"]);
    const evs = readEvents(b.root).events.filter((e) => e.type === "learning");
    expect(evs.map((e) => (e.type === "learning" ? `${e.id} ${e.action} ${e.layer}` : ""))).toEqual(["LC1 common common", "LC2 retire common"]);
  });

  it("4dd learn common은 프로젝트 층의 승격된 줄만 올리고, 공통 층으로 올리지 않기로 하면 다시 묻지 않는다", () => {
    const a = project("app-a");
    put(a.root, ".4dd/learnings.yaml", stringify([promoted("L1", a.ev), promoted("L2", a.ev, { status: "trial", line: "다른 줄" })]));
    expect(() => decideLearnings(a.root, "common", ["L2"], "올려 주세요", { by: "po" }, {})).toThrow("프로젝트 층의 승격된 주의점이 아닙니다");
    expect(decideLearnings(a.root, "common", ["L1"], "올려 주세요", { by: "po" }, {})).toContain("L1 → LC1을 공통 층(시험 중)으로 올렸습니다");
    // 같은 줄을 다시 올려도 공통 층에 두 번 들어가지 않는다
    decideLearnings(a.root, "common", ["L1"], "다시", { by: "po" }, {});
    expect(readCommonLayer(a.root)).toHaveLength(1);
    // 거절: 다른 줄은 쓰였어도 다시 묻지 않음
    const c = project("app-c");
    put(c.root, ".4dd/learnings.yaml", stringify([promoted("L1", c.ev)]));
    appendEvent(c.root, H, { type: "sprint", id: "SP2", action: "start", features: ["login"], notes: ["L1"] });
    planPromotions(c.root, nodes, "SP2");
    decideLearnings(c.root, "keep", ["L1"], "이 앱에만 맞아요", { by: "po" }, {});
    expect(readLearnings(c.root)[0]).toMatchObject({ common_declined: true });
    expect(planPromotions(c.root, nodes, "SP2").proposed).toEqual([]);
  });
});

describe("공통 층을 바꿀 때 하네스 버전 (조각 5 5단계)", () => {
  it("nodes.yaml 버전이 마지막 커밋과 같으면 끝자리를 올리고, 이미 올렸으면 그대로 둔다", () => {
    const dir = mkdtempSync(join(tmpdir(), "4dd-version-"));
    put(dir, "nodes/nodes.yaml", "# 노드\nversion: 0.7.0\n");
    const g = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    g("init", "-q");
    g("add", "-A");
    g("commit", "-q", "-m", "init");
    expect(bumpForCommonLayer(dir)).toBe("0.7.1");
    expect(readFileSync(join(dir, "nodes/nodes.yaml"), "utf8")).toContain("version: 0.7.1");
    expect(bumpForCommonLayer(dir)).toBeNull();
  });
});

describe("쓰이기 시작한 승격된 줄의 공통 층 제안 (조각 5 9단계)", () => {
  it("승격 차례(N44 뒤)를 기다리지 않고, 승격 검토 페이지를 만들 때 쓰인 줄을 공통 층 제안으로 올린다", () => {
    const a = project("app-c");
    put(a.root, ".4dd/learnings.yaml", stringify([promoted("L1", a.ev)]));
    appendEvent(a.root, H, { type: "sprint", id: "SP2", action: "start", features: ["login"], notes: ["L1"] });
    expect(proposeUsedCommon(a.root, nodes, "SP2")).toEqual(["L1"]);
    expect(readLearnings(a.root)[0].proposal).toMatchObject({ action: "common", reason: "used", sprint: "SP2" });
    // 이미 제안한 줄은 다시 올리지 않는다
    expect(proposeUsedCommon(a.root, nodes, "SP2")).toEqual([]);
    const b = project("app-d");
    put(b.root, ".4dd/learnings.yaml", stringify([promoted("L1", b.ev)]));
    appendEvent(b.root, H, { type: "sprint", id: "SP2", action: "start", features: ["login"], notes: ["L1"] });
    const rv = buildLearnReview(b.root, {});
    expect(readFileSync(join(b.root, rv.file), "utf8")).toContain("공통 층으로");
  });
});
