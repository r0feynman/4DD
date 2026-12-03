// 조각 5 7단계: 프로필 lite·spike. lite는 화면 Figma 노드를 건너뛰고, spike는 임시 폴더에서 N21~N25만 돌고 결과 보고만 남긴다
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { retroSections } from "../src/gate.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";
import { buildReview, PoError, tellStory } from "../src/po.ts";
import { featureProfile, profileSkipsBetween, renderProfileReport, sprintNodeRuns } from "../src/profile.ts";
import { runLoop } from "../src/run.ts";
import { linkInstall } from "../src/spike.ts";
import { loadState } from "../src/state.ts";
import { nextIds } from "../src/trace.ts";
import { seedProduct } from "./product-seed.ts";

const nodes = loadNodes();
const H = nodes.version;
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;

/** 각본 에이전트: Stage 0은 기능마다 정해 둔 글, Stage 2는 작업 번호로 테스트와 코드 */
function agent(docs: Record<string, { spec: string; feature: string }>): Adapter & { nodes: string[] } {
  const seen: string[] = [];
  let n = 0;
  return {
    agent: "claude",
    nodes: seen,
    runTurn(req: TurnRequest): TurnResult {
      const node = req.env.FOURDD_NODE;
      const f = req.env.FOURDD_FEATURE;
      const task = /^# 4DD 하네스 · .* · 작업 (T\d+)$/m.exec(req.prompt)?.[1];
      seen.push(`${node}${task ? `/${task}` : f ? `/${f}` : ""}`);
      n++;
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, H, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const put = (rel: string, text: string) => {
        mkdirSync(dirname(join(req.root, rel)), { recursive: true });
        writeFileSync(join(req.root, rel), text);
      };
      const done = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `sess-${n}`, text: "끝", tokens: { input: 100, output: 50 }, costUsd: 0.01, minutes: 0.1, turns: 1, timedOut: false, ...extra });
      if (req.readOnly) return done({ sessionId: `review-${n}`, structured: { pass: true, cause: null, fix_in: null, findings: [] } });
      if (f && docs[f] && node === "N02") put(`specs/${f}/spec.md`, docs[f].spec);
      if (f && docs[f] && node === "N03") put(`specs/${f}/${f}.feature`, docs[f].feature);
      if (task) {
        const k = task.slice(1);
        const s = /이 작업에서 통과시킬 시나리오: @(S\d+)/.exec(req.prompt)?.[1] ?? `S${k}`;
        if (node === "N22") put(`tests/acceptance/${s}.test.ts`, `import { test, expect } from "vitest";\nimport { ok } from "../../src/spike${k}.ts";\ntest("${s}", () => { expect(ok).toBe(true); });\n`);
        if (node === "N23") put(`tests/unit/spike${k}.test.ts`, `import { test, expect } from "vitest";\nimport { v } from "../../src/spike${k}.ts";\ntest("spike ${k}", () => { expect(v).toBe(true); });\n`);
        if (node === "N24") put(`src/spike${k}.ts`, "export const ok = true;\nexport const v = true;\n");
      }
      return done();
    },
  };
}

describe("프로필이 노드를 고르는 법 (조각 5 7단계)", () => {
  it("lite는 N03W·N03F·N26F·N31F를 건너뛰고, spike는 N21~N25만 돈다. 회고 N41~N43은 스프린트 기능이 모두 lite일 때만 건너뛴다", () => {
    const sk = (p: "full" | "lite" | "spike") => nodes.order.filter((id) => !(nodes.nodes[id].profiles ?? ["full", "lite"]).includes(p));
    expect(sk("full")).toEqual([]);
    expect(nodes.order.filter((id) => (nodes.nodes[id].profiles ?? ["full", "lite"]).includes("spike"))).toEqual(["N21", "N22", "N23", "N24", "N25"]);
    expect(nodes.order.filter((id) => !(nodes.nodes[id].profiles ?? ["full", "lite"]).includes("lite"))).toEqual(["N03W", "N03F", "N26F", "N31F", "N41", "N42", "N43"]);
    const web = (profile: "full" | "lite") => ({ type: "web", profile });
    expect(sprintNodeRuns(nodes, "N31F", [web("lite")])).toBe(false);
    expect(sprintNodeRuns(nodes, "N31F", [web("lite"), web("full")])).toBe(true);
    expect(sprintNodeRuns(nodes, "N31F", [{ type: "backend", profile: "full" }])).toBe(false);
    expect(sprintNodeRuns(nodes, "N41", [web("lite"), { type: "backend", profile: "lite" }])).toBe(false);
    expect(sprintNodeRuns(nodes, "N41", [web("lite"), { type: "backend", profile: "full" }])).toBe(true);
    expect(sprintNodeRuns(nodes, "N44", [web("lite")])).toBe(true);
    // 앞 노드와 이제 돌 노드 사이에서 건너뛴 것만 (뒤로 갈 때는 없음)
    const lite = (id: string) => ["N03W", "N03F", "N26F"].includes(id);
    expect(profileSkipsBetween(nodes, "N03", "N04", lite)).toEqual(["N03W", "N03F"]);
    expect(profileSkipsBetween(nodes, "N26", "N27", lite)).toEqual(["N26F"]);
    expect(profileSkipsBetween(nodes, "N26", "N23", lite)).toEqual([]);
  });

  it("회고 노드는 앞 회고 노드가 이 스프린트에서 돌지 않았으면 그 칸을 보지 않는다 (모두 lite면 N44는 「개선 항목」만)", () => {
    const base = { ts: "2026-12-03T00:00:00.000Z", schema_version: 1 as const, harness: H };
    const end = (node: string): LedgerEvent => ({ ...base, type: "node_end", id: `NR${node.slice(1)}`, node, task: null, sprint: "SP1", result: "pass", minutes: 0, loaded: [] }) as LedgerEvent;
    expect(retroSections(nodes, "N44", "SP1", [])).toEqual(["개선 항목"]);
    expect(retroSections(nodes, "N44", "SP1", [end("N41"), end("N42"), end("N43")])).toEqual(["잘된 점", "아쉬운 점", "스펙과 화면 품질", "테스트 지표", "개선 항목"]);
    expect(retroSections(nodes, "N41", "SP1", [])).toEqual(["잘된 점", "아쉬운 점"]);
  });
});

describe("lite 화면 기능 (조각 5 7단계)", () => {
  let root = "";
  let F = "";
  let docs: Record<string, { spec: string; feature: string }> = {};

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-lite-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    seedProduct(root, "- P1: R1");
    const ids = nextIds(root);
    F = "profile-page";
    docs = {
      [F]: {
        spec: `# 요구사항 스펙: 내 정보 화면 (N02)\n\n## 목적\n로그인한 사용자가 내 정보를 본다.\n\n## 요구사항\n- R${ids.R} 로그인한 사용자는 내 아이디를 화면에서 본다. (P1)\n\n## 범위 밖\n- 정보 고치기\n\n## 제약\n- 디자인 시스템 부품만 쓴다.\n\n## 물을 것\n- 없음\n`,
        feature: `# language: ko\n기능: 내 정보 화면\n\n  @S${ids.S} @R${ids.R}\n  시나리오: 내 아이디 보기\n    만일 내 정보 화면을 열면\n    그러면 화면에 "kim"이 보인다\n`,
      },
    };
  }, 120_000);

  it("디자인 시스템이 없으면 lite 화면 기능을 받지 않는다", () => {
    expect(() => tellStory(root, F, "내 정보를 보고 싶어요", { ...SCRIPT, type: "web", profile: "lite" }, ENV)).toThrow(/디자인 시스템이 아직 없어/);
  });

  it("lite 화면 기능은 와이어프레임·화면(N03W·N03F) 없이 N04로 가고, 건너뛴 노드가 N04의 시작에 남는다", () => {
    // 디자인 시스템을 이미 만든 프로젝트 (N00F 통과)
    const nr = nextId(readEvents(root).events, "NR");
    appendEvent(root, H, { type: "node_start", id: nr, node: "N00F", task: null, feature: "login", session: null });
    appendEvent(root, H, { type: "node_end", id: nr, node: "N00F", task: null, feature: "login", result: "pass", minutes: 0 });
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "N00F (시험)\n\n4DD-Node: N00F"], { FOURDD_NODE: "N00F" });
    expect(tellStory(root, F, "내 정보를 보고 싶어요", { ...SCRIPT, type: "web", profile: "lite" }, ENV)).toContain("스펙(N02)부터");
    expect(readFileSync(join(root, `specs/${F}/story.md`), "utf8")).toContain("작업 유형: web\n\n프로필: lite\n\n내 정보를 보고 싶어요");
    const ev = readEvents(root).events;
    expect(ev.find((e) => e.type === "human" && e.kind === "story" && e.feature === F)).toMatchObject({ profile: "lite" });
    expect(featureProfile(ev, F)).toBe("lite");
    expect(featureProfile(ev, "login")).toBe("full");

    const a = agent(docs);
    const r = runLoop({ root, adapter: a });
    expect(r.reason, r.message).toBe("wait_human");
    const after = readEvents(root).events;
    const flow = after.filter((e) => e.type === "node_end" && e.feature === F).map((e) => (e.type === "node_end" ? `${e.node}:${e.result}` : ""));
    expect(flow).toEqual(["N01:pass", "N02:pass", "N03:pass", "N04:wait"]);
    expect(a.nodes.some((x) => x.startsWith("N03W") || x.startsWith("N03F"))).toBe(false);
    const n04 = after.find((e) => e.type === "node_start" && e.node === "N04");
    expect(n04).toMatchObject({ skipped: [{ node: "N03W", reason: "profile" }, { node: "N03F", reason: "profile" }] });
    const html = readFileSync(join(root, buildReview(root, ENV).file), "utf8");
    expect(html).toContain("프로필 lite");
  });
});

describe("spike (조각 5 7단계)", () => {
  let root = "";
  const S = "hash-compare";

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-spike-test-")), "proj");
    initProject(root, { from: fixtureDir("login-reset") });
    seedProduct(root);
  }, 180_000);

  it("spike는 스토리 줄에 서지 않고 story.md도 만들지 않는다. 같은 이름은 다시 받지 않는다", () => {
    const msg = tellStory(root, S, "비밀번호 해시를 bcrypt와 scrypt로 견주어 보고 싶어요", { ...SCRIPT, profile: "spike" }, ENV);
    expect(msg).toContain("스파이크로 받았습니다");
    expect(msg).toContain("specs/spikes/hash-compare.md");
    expect(existsSync(join(root, "specs", S))).toBe(false);
    expect(loadState(root).state).toMatchObject({ spikes: [S], stories: [], planning: null });
    expect(() => tellStory(root, S, "또", { ...SCRIPT, profile: "spike" }, ENV)).toThrow(PoError);
    expect(() => tellStory(root, "login", "또", { ...SCRIPT, profile: "spike" }, ENV)).toThrow(/이미 있는 기능 이름/);
  });

  it("다음 4dd run이 임시 폴더에서 N21~N25만 돌리고, 코드는 버리고 결과 보고와 원장만 남긴다", () => {
    const a = agent({});
    const lines: string[] = [];
    const before = git(root, ["rev-parse", "HEAD"]).trim();
    const r = runLoop({ root, adapter: a, log: (l) => lines.push(l), spike: { install: linkInstall(root) } });
    expect(r.message).toContain("스파이크 hash-compare: N25까지 끝까지 갔습니다");
    expect(a.nodes.filter((x) => /^N2\d/.test(x)).map((x) => x.split("/")[0])).toEqual(["N22", "N23", "N24", "N25"]);
    const spike = readEvents(root).events.find((e) => e.type === "spike");
    expect(spike).toMatchObject({ feature: S, task: "T4", result: "done", report: "specs/spikes/hash-compare.md" });
    const report = readFileSync(join(root, "specs/spikes/hash-compare.md"), "utf8");
    expect(report).toContain("# 스파이크 결과: hash-compare");
    expect(report).toContain("결과: 끝까지 감 (N25까지 통과)");
    expect(report).toContain("비밀번호 해시를 bcrypt와 scrypt로 견주어 보고 싶어요");
    expect(report).toMatch(/\| N24 \| 통과 \|/);
    // 코드는 남지 않는다: 프로젝트에 바뀐 것은 결과 보고와 원장뿐
    const changed = git(root, ["diff", "--name-only", before, "HEAD"]).split("\n").filter(Boolean);
    expect(changed.sort()).toEqual([".4dd/baseline.json", ".4dd/events.jsonl", "specs/spikes/hash-compare.md"]);
    expect(existsSync(join(root, "src", "spike4.ts"))).toBe(false);
    expect(loadState(root).state.spikes).toEqual([]);
    // 스파이크 노드 기록은 임시 폴더의 원장에만 있다
    expect(readEvents(root).events.some((e) => e.type === "node_end" && e.task === "T4")).toBe(false);
    expect(git(root, ["status", "--porcelain"]).split("\n").filter((l) => l.trim() && !l.endsWith("events.jsonl"))).toEqual([]);
  });

  it("보고서에 프로필별 스토리와 스파이크 결과, 통로별 스토리 수가 남는다", () => {
    const text = renderProfileReport(readEvents(root).events, () => null);
    expect(text).toContain("## 프로필과 입력 통로 (조각 5)");
    expect(text).toContain("| spike | 1 | - | $0.01 | hash-compare 끝까지 |");
    expect(text).toContain("| 터미널 | 1 | 100% |");
  });
});
