// 조각 4 1단계: 스토리 둘을 각본 PO로 받아 한 스프린트로 묶고, Stage 1은 한 번(기능마다 N12~N14), Stage 2는 두 기능의 작업을 차례로
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { seedProduct } from "./product-seed.ts";
import { classifyAll, verifyAll } from "./verify-helper.ts";
import { answerSprintReview, approveService } from "./review-helper.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";
import { approveReview, buildReview, rejectReview, tellStory } from "../src/po.ts";
import { runLoop } from "../src/run.ts";
import { buildReport } from "../src/report.ts";
import { loadState } from "../src/state.ts";
import { writeRetroTurn } from "./retro-helper.ts";

const nodes = loadNodes();
const A = "password-reset";
const B = "logout";
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;
let root = "";

const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** 기능마다 쓸 문서 (프로젝트 전체 ID: A는 R4·R5·S4·S5·T4·T5, B는 R6·S6·T6) */
const DOCS: Record<string, { spec: string; feature: string; design: string; tasks: string }> = {
  [A]: {
    spec: "# 요구사항 스펙: 비밀번호 재설정 (N02)\n\n## 목적\n링크로 새 비밀번호를 정한다.\n\n## 요구사항\n- R4 재설정 링크를 만든다. (P2)\n- R5 링크로 새 비밀번호를 정한다. (P2)\n\n## 범위 밖\n- 메일\n\n## 제약\n- 한 번만 쓴다.\n\n## 물을 것\n- 없음\n",
    feature: "# language: ko\n기능: 비밀번호 재설정\n\n  @S4 @R4\n  시나리오: 링크 만들기\n    만일 재설정을 요청하면\n    그러면 응답 상태는 202이다\n\n  @S5 @R5\n  시나리오: 링크로 바꾸기\n    만일 링크로 새 비밀번호를 정하면\n    그러면 응답 상태는 200이다\n",
    design: "# 설계: 비밀번호 재설정\n\n## 구조\nsrc/t4.ts (R4), src/t5.ts (R5)\n\n## API\nPOST /password-reset (S4), POST /password-reset/confirm (S5)\n\n## 데이터 모델\n토큰\n\n## 규칙\n30분\n\n## 기존 기능에 주는 영향\n없음\n",
    tasks: "# 작업 목록: 비밀번호 재설정 (N14)\n\n- [ ] T4 재설정 링크 API (R4)\n- [ ] T5 링크로 비밀번호 바꾸기 (R5)\n",
  },
  [B]: {
    spec: "# 요구사항 스펙: 로그아웃 (N02)\n\n## 목적\n로그인한 사용자가 로그아웃한다.\n\n## 요구사항\n- R6 로그아웃하면 세션을 지운다. (P1)\n\n## 범위 밖\n- 모든 기기에서 로그아웃\n\n## 제약\n- 없음\n\n## 물을 것\n- 없음\n",
    feature: "# language: ko\n기능: 로그아웃\n\n  @S6 @R6\n  시나리오: 로그아웃\n    만일 로그아웃하면\n    그러면 응답 상태는 204이다\n",
    design: "# 설계: 로그아웃\n\n## 구조\nsrc/t6.ts (R6)\n\n## API\nPOST /logout (S6)\n\n## 데이터 모델\n세션\n\n## 규칙\n없음\n\n## 기존 기능에 주는 영향\n없음\n",
    tasks: "# 작업 목록: 로그아웃 (N14)\n\n- [ ] T6 로그아웃 API (R6)\n",
  },
};
const SPRINT = (backlog: string) => `# 스프린트\n\n## 스프린트\nSP1\n\n## 목표\n사용자가 비밀번호를 되찾고 로그아웃할 수 있다.\n\n## 기능\n- ${A}\n- ${B}\n\n## 백로그\n${backlog}`;

type Call = { node: string; unit: string; session: string | null; readOnly: boolean; prompt: string };

function sprintAgent(): Adapter & { calls: Call[] } {
  const calls: Call[] = [];
  const units: Record<string, number> = {};
  return {
    agent: "claude",
    calls,
    runTurn(req: TurnRequest): TurnResult {
      const node = req.env.FOURDD_NODE;
      const task = /^# 4DD 하네스 · .* · 작업 (T\d+)$/m.exec(req.prompt)?.[1];
      const sprint = /^# 4DD 하네스 · .* · 스프린트 (SP\d+)$/m.exec(req.prompt)?.[1];
      const f = req.env.FOURDD_FEATURE;
      const unit = task ?? `${f ?? sprint}@${node[1]}`;
      calls.push({ node, unit, session: req.sessionId, readOnly: !!req.readOnly, prompt: req.prompt });
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const done = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `sess-${unit}`, text: "끝", tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 2, timedOut: false, ...extra });
      if (req.readOnly) return done({ sessionId: `review-${calls.length}`, structured: node === "N32" ? verifyAll(req.prompt) : node === "N33" ? classifyAll(req.prompt) : { pass: true, cause: null, fix_in: null, findings: [] } });
      if (writeRetroTurn(req)) return done();
      if (f && node === "N02") put(`specs/${f}/spec.md`, DOCS[f].spec);
      if (f && node === "N03") put(`specs/${f}/${f}.feature`, DOCS[f].feature);
      if (f && node === "N13") put(`specs/${f}/design.md`, DOCS[f].design);
      if (f && node === "N14") put(`specs/${f}/tasks.md`, DOCS[f].tasks);
      if (node === "N11") put("specs/sprint.md", SPRINT(""));
      if (node === "N15") put("specs/sprint.md", SPRINT("- T4\n- T6\n- T5\n"));
      if (task) {
        const k = task.slice(1);
        if (node === "N22") put(`tests/acceptance/S${k}.test.ts`, `import { test, expect } from "vitest";\nimport { ok } from "../../src/t${k}.ts";\ntest("S${k}", () => { expect(ok).toBe(true); });\n`);
        if (node === "N23") {
          const i = (units[task] = (units[task] ?? 0) + 1);
          put(`tests/unit/t${k}_${i}.test.ts`, `import { test, expect } from "vitest";\nimport * as m from "../../src/t${k}.ts";\ntest("t${k} ${i}", () => { expect((m as Record<string, unknown>).v${i}).toBe(true); });\n`);
        }
        if (node === "N24") put(`src/t${k}.ts`, ["export const ok = true;", ...Array.from({ length: units[task] ?? 0 }, (_, j) => `export const v${j + 1} = true;`)].join("\n") + "\n");
      }
      return done();
    },
  };
}

const ends = () =>
  readEvents(root)
    .events.filter((e) => e.type === "node_end")
    .map((e) => (e.type === "node_end" ? `${e.node}${e.task ? `/${e.task}` : e.feature ? `/${e.feature}` : e.sprint ? `/${e.sprint}` : ""}:${e.result}` : ""));

describe("스토리 둘을 한 스프린트로 (조각 4 1단계)", () => {
  const agent = sprintAgent();

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-sprint-")), "proj");
    initProject(root, { from: fixtureDir("login-reset") });
    seedProduct(root);
  }, 180_000);

  it("두 번째 스토리는 첫 기능이 N04를 기다리는 동안 줄에 서고, 첫 기능의 승인 뒤 Stage 0을 돈다", () => {
    expect(tellStory(root, A, "비밀번호를 잊으면 링크로 바꾸고 싶어요", SCRIPT, ENV)).toContain("스펙(N02)부터 진행합니다");
    expect(runLoop({ root, adapter: agent }).reason).toBe("wait_human");
    expect(loadState(root).state.waiting).toMatchObject({ node: "N04", reason: "review" });
    // 기다리는 동안 들어온 스토리는 줄에 선다 (대기는 그대로)
    expect(tellStory(root, B, "로그아웃하고 싶어요", SCRIPT, ENV)).toContain("앞의 스토리 1개 다음에");
    expect(loadState(root).state).toMatchObject({ planning: A, stories: [A, B], status: "waiting_human" });
    expect(runLoop({ root, adapter: agent }).reason).toBe("wait_human");

    approveReview(root, buildReview(root, ENV).id, "좋아요", SCRIPT, ENV);
    expect(loadState(root).state).toMatchObject({ planning: B, stories: [B], approved: [A] });
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    expect(ends().filter((x) => x.includes(`/${B}`))).toEqual([`N01/${B}:pass`, `N02/${B}:pass`, `N03/${B}:pass`, `N04/${B}:wait`]);
  });

  it("둘 다 승인되면 SP1로 묶고, Stage 1은 N11 → 기능마다 N12~N14 → N15를 세션 하나로 돈다", () => {
    approveReview(root, buildReview(root, ENV).id, "좋아요", SCRIPT, ENV);
    expect(loadState(root).state).toMatchObject({ planning: null, approved: [A, B], sprint: null });
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    const sp = readEvents(root).events.filter((e) => e.type === "sprint");
    expect(sp).toMatchObject([{ id: "SP1", action: "start", features: [A, B] }]);
    expect(ends().filter((x) => /^N1\d/.test(x))).toEqual([
      "N11/SP1:pass",
      `N12/${A}:pass`,
      `N13/${A}:pass`,
      `N14/${A}:pass`,
      `N12/${B}:pass`,
      `N13/${B}:pass`,
      `N14/${B}:pass`,
      "N15/SP1:pass",
    ]);
    const stage1 = agent.calls.filter((c) => !c.readOnly && /^N1/.test(c.node));
    expect(stage1[0]).toMatchObject({ node: "N11", session: null });
    expect(stage1.slice(1).every((c) => c.session === "sess-SP1@1")).toBe(true);
    // N11의 맥락에는 스프린트 ID와 두 기능의 스토리·스펙이 들어간다
    expect(stage1[0].prompt).toContain("- 스프린트 ID: SP1");
    expect(stage1[0].prompt).toContain(`### 기능 ${A}`);
    expect(stage1[0].prompt).toContain(`### 기능 ${B}`);
    expect(loadState(root).state.waiting).toMatchObject({ node: "N15", reason: "review" });
  });

  it("N15 검토 페이지는 스프린트 한 장에 두 기능을 담고, 기능이 여럿이면 N13으로 되돌릴 기능을 골라야 한다", () => {
    const rv = buildReview(root, ENV);
    expect(rv.title).toBe("SP1 스프린트 검토");
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html).toContain(`<span class="feat">${A}</span>`);
    expect(html).toContain(`<span class="feat">${B}</span>`);
    expect(html).toContain("T6");
    expect(() => rejectReview(root, rv.id, "로그아웃 설계를 다시", { ...SCRIPT, to: "N13" }, ENV)).toThrow(/--feature/);
    rejectReview(root, rv.id, "로그아웃은 쿠키도 지워 주세요", { ...SCRIPT, to: "N13", feature: B }, ENV);
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    // 고친 기능만 N13 → N14를 다시 하고 N15로
    expect(ends().filter((x) => /^N1\d/.test(x)).slice(-3)).toEqual([`N13/${B}:pass`, `N14/${B}:pass`, "N15/SP1:pass"]);
    const n13 = agent.calls.filter((c) => c.node === "N13" && !c.readOnly).at(-1);
    expect(n13?.prompt).toContain("로그아웃은 쿠키도 지워 주세요");
  });

  it("N15 승인 뒤 백로그 순서대로 두 기능의 작업을 끝내고 스프린트를 닫는다", () => {
    approveReview(root, buildReview(root, ENV).id, "시작해요", SCRIPT, ENV);
    expect(loadState(root).state).toMatchObject({ sprint: "SP1", sprint_planned: true });
    const pk = readEvents(root).events.filter((e) => e.type === "packet" && e.boundary === "1-2");
    expect(pk.map((e) => (e.type === "packet" ? `${e.feature}:${e.refs.filter((x) => x.startsWith("T")).join(",")}` : ""))).toEqual([`${A}:T4,T5`, `${B}:T6`]);
    // 진행 요약 (N2D, 3단계): 어제 만든 요약이 있으면 오늘 처음 끝난 작업 뒤에 한 번 다시 쓰고, 실행이 멈출 때 또 쓴다
    put(".4dd/progress.md", "# 진행 요약\n\n> 만든 날: 2000-01-01 09:00 · RUN1 사람을 기다려 멈춤\n");
    const lines: string[] = [];
    let r = runLoop({ root, adapter: agent, log: (l) => lines.push(l) });
    // 스프린트 리뷰(N33): 페이지를 보고 각본 PO가 「의견 없음」으로 답하면 분류하고 스프린트를 닫는다
    expect(r.reason, r.message).toBe("wait_human");
    expect(readFileSync(join(root, ".4dd/progress.md"), "utf8")).toContain("- SP1 스프린트 리뷰 페이지에서 PO의 답(고칠 점, 새로 바라는 것, 「의견 없음」)을 기다립니다.");
    answerSprintReview(root);
    // 회고(N41~N44) 뒤 완성 조건을 모두 채웠으니 서비스 완성 승인을 기다리고, 각본 PO가 승인하면 「서비스 완성」으로 멈춘다 (6단계)
    r = runLoop({ root, adapter: agent, log: (l) => lines.push(l) });
    expect(r.reason, r.message).toBe("wait_human");
    expect(loadState(root).state.waiting).toMatchObject({ node: "N44", reason: "review" });
    approveService(root);
    r = runLoop({ root, adapter: agent, log: (l) => lines.push(l) });
    expect(r.reason, r.message).toBe("done");
    expect(r.message).toContain("서비스 완성: SP1 스프린트에서 완성 조건 P1, P2를 모두 채웠고 PO가 승인했습니다");
    expect(lines.filter((l) => l.startsWith("N2D 진행 요약을 썼습니다 (오늘 처음 끝난 작업 뒤)"))).toHaveLength(1);
    expect(lines.findIndex((l) => l.startsWith("N2D"))).toBe(lines.findIndex((l) => l === "N29 T4 완료") + 1);
    expect(r.message).toContain("진행 요약: .4dd/progress.md");
    const progress = readFileSync(join(root, ".4dd/progress.md"), "utf8");
    expect(progress).toMatch(/> 만든 날: \d{4}-\d{2}-\d{2} \d{2}:\d{2} · RUN\d+ 남은 일이 없어 끝남/);
    expect(progress).toContain("- 오늘 작업 3개를 끝냈습니다: 「재설정 링크 API」, 「로그아웃 API」, 「링크로 비밀번호 바꾸기」. SP1 스프린트 작업 3개 가운데 3개가 끝났습니다. 완성 조건 2개 가운데 2개를 채웠습니다.");
    expect(progress).toContain("| 완성 조건 진행도 | 2 / 2 (채움 P1, P2) · SP1 검증 |");
    // 스프린트 리뷰 (4단계): 백엔드 스프린트라 N31F는 건너뛰고, 시연은 마지막 N28(같은 코드)의 결과를 다시 씀
    const review = readEvents(root).events.filter((e) => e.type === "node_end" && e.sprint === "SP1" && ["N31", "N31F", "N32", "N33"].includes(e.node));
    expect(review.map((e) => (e.type === "node_end" ? `${e.node}:${e.result}` : ""))).toEqual(["N31:pass", "N32:pass", "N33:wait", "N33:pass"]);
    const demo = JSON.parse(readFileSync(join(root, ".4dd/sprint/SP1/demo/demo.json"), "utf8"));
    expect(demo.reused).not.toBeNull();
    expect(demo.items.map((d: { scenario: string; from: string; result: string }) => `${d.scenario}:${d.from}:${d.result}`)).toEqual(["S1:N28:pass", "S2:N28:pass", "S3:N28:pass", "S6:N28:pass", "S4:N28:pass", "S5:N28:pass"]); // 기능 폴더 순서 (login, logout, password-reset)
    // 진행도는 N32에서 세고, N33 분류 뒤에 다시 센다 (PO 채움, 버그로 다시 못 채움, 열린 버그)
    expect(readEvents(root).events.filter((e) => e.type === "progress")).toEqual([
      expect.objectContaining({ sprint: "SP1", filled: ["P1", "P2"], total: 2, failed: [] }),
      expect.objectContaining({ sprint: "SP1", filled: ["P1", "P2"], total: 2, failed: [], open_bugs: 0 }),
    ]);
    expect(progress).toContain("- 막힌 곳은 없습니다.");
    expect(progress).toContain("- 다음: 서비스를 완성했습니다. 새로 바라는 것은 제품 목표부터 다시 정합니다.");
    expect(progress).toMatch(/\| 통과한 시나리오 \| \d+개 \(S\d+/);
    expect(loadState(root).state).toMatchObject({ done_tasks: ["T4", "T6", "T5"], sprint: null });
    expect(readEvents(root).events.filter((e) => e.type === "sprint").map((e) => (e.type === "sprint" ? e.action : ""))).toEqual(["start", "end"]);
    expect(git(root, ["status", "--porcelain"]).split("\n").filter((l) => l.trim() && !l.endsWith("events.jsonl"))).toEqual([]);
  }, 180_000);

  it("보고서: 스프린트에 한 번 한 개입(N15 승인)은 그 스프린트의 기능에 잇는다", () => {
    const r = buildReport(readEvents(root).events, nodes);
    const a = r.features.find((x) => x.feature === A)!;
    const b = r.features.find((x) => x.feature === B)!;
    // A: 스토리, N04 승인, N15 승인, N44 서비스 완성 승인 · B: 그리고 B를 골라 되돌린 N15 되돌림
    expect(a.scripted).toBe(4);
    expect(b.scripted).toBe(5);
    expect(a.stages.find((x) => x.stage === 1)?.tokens).toBeGreaterThan(0);
  });
});
