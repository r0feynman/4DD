// 조각 4 2단계: 제품 목표와 완성 조건 (N00), N02의 완성 조건 ID
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Adapter, TurnRequest, TurnResult } from "../src/adapters.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { loadNodes } from "../src/nodes.ts";
import { approveReview, buildReview, PoError, rejectReview, tellProduct, tellStory } from "../src/po.ts";
import { checkProductLinks, checkProductSections, conditionLinks, parseProduct, requirementTags, stripTags } from "../src/product.ts";
import { decideNext } from "../src/route.ts";
import { runLoop } from "../src/run.ts";
import { loadState } from "../src/state.ts";

const nodes = loadNodes();
const A = "password-change";
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;
const WORDS = "회원 가입하고 로그인해서 비밀번호를 바꿀 수 있는 앱";

const PRODUCT = (opts: { links: string; po?: boolean; question?: boolean }) =>
  [
    "# 제품 목표",
    "",
    "## 목표",
    "사용자가 회원 가입하고 로그인해서 비밀번호를 바꿀 수 있다.",
    "",
    "## 완성 조건",
    "- P1 [요구사항] 사용자가 로그인할 수 있다",
    "- P2 [요구사항] 로그인한 사용자가 비밀번호를 바꿀 수 있다",
    ...(opts.po ? ["- P3 [PO] 처음 쓰는 사람도 설명 없이 비밀번호를 바꾼다"] : []),
    "",
    "## 이미 있는 요구사항",
    opts.links,
    "",
    "## 브랜드 방향",
    "- 없음",
    "",
    "## 범위 밖",
    "- 소셜 로그인",
    "",
    "## 물을 것",
    opts.question ? "- 비밀번호 찾기(메일 링크)도 넣나요?" : "- 없음",
    "",
  ].join("\n");

const SPEC = (tags: boolean) =>
  `# 요구사항 스펙: 비밀번호 바꾸기 (N02)\n\n## 목적\n로그인한 사용자가 비밀번호를 바꾼다.\n\n## 요구사항\n- R4 지금 비밀번호가 맞으면 새 비밀번호로 바꾼다.${tags ? " (P2)" : ""}\n- R5 바꾼 뒤 다른 기기의 로그인을 끊는다.${tags ? " (P-)" : ""}\n\n## 범위 밖\n- 없음\n\n## 제약\n- 없음\n\n## 물을 것\n- 없음\n`;
const FEATURE = `# language: ko\n기능: 비밀번호 바꾸기\n\n  @S4 @R4\n  시나리오: 비밀번호 바꾸기\n    만일 지금 비밀번호와 새 비밀번호를 보내면\n    그러면 응답 상태는 200이다\n\n  @S5 @R5\n  시나리오: 다른 기기 끊기\n    만일 비밀번호를 바꾸면\n    그러면 다른 기기의 세션이 없다\n`;

describe("product.md 읽기와 검사", () => {
  it("완성 조건, 확인 방법, 이미 있는 요구사항 잇기를 읽는다", () => {
    const p = parseProduct(PRODUCT({ links: "- P1: R1, R2\n- P-: R3", po: true }));
    expect(p.problems).toEqual([]);
    expect(p.goal).toBe("사용자가 회원 가입하고 로그인해서 비밀번호를 바꿀 수 있다.");
    expect(p.conditions.map((c) => `${c.id}:${c.method}`)).toEqual(["P1:요구사항", "P2:요구사항", "P3:PO"]);
    expect(p.links).toEqual([
      { p: "P1", reqs: ["R1", "R2"], line: expect.any(Number) },
      { p: "P-", reqs: ["R3"], line: expect.any(Number) },
    ]);
    expect(p.outOfScope).toEqual(["소셜 로그인"]);
    expect(p.questions).toEqual([]);
  });

  it("칸이 없거나 줄 형식이 틀리면 문제로 남긴다", () => {
    const p = parseProduct("# 제품 목표\n\n## 목표\n한 줄.\n둘째 줄.\n\n## 완성 조건\n- P1 로그인할 수 있다\n\n## 이미 있는 요구사항\n- P1 R1\n");
    expect(p.problems.join("\n")).toMatch(/칸이 없습니다: ## 브랜드 방향, ## 범위 밖, ## 물을 것/);
    expect(p.problems.join("\n")).toMatch(/목표는 한 문장/);
    expect(p.problems.join("\n")).toMatch(/완성 조건 줄 형식이 틀립니다/);
    expect(p.problems.join("\n")).toMatch(/이미 있는 요구사항 줄 형식이 틀립니다/);
  });

  it("요구사항 줄 끝의 (P2), (P1, P3), (P-)를 읽고 떼어 낸다", () => {
    expect(requirementTags("- 비밀번호를 바꾼다. (P2)")).toEqual(["P2"]);
    expect(requirementTags("바꾼다 (PO가 맡겨 정함) (P1, P3)")).toEqual(["P1", "P3"]);
    expect(requirementTags("끊는다. (P-)")).toEqual(["P-"]);
    expect(requirementTags("끊는다. (PO가 맡겨 정함)")).toBeNull();
    expect(stripTags("바꾼다. (P1, P3)")).toBe("바꾼다.");
  });
});

/** N00은 정해진 차례로 product.md를 쓰고, N02는 처음엔 완성 조건 ID 없이 쓴다 */
function productAgent(): Adapter & { calls: { node: string; session: string | null; prompt: string }[] } {
  const calls: { node: string; session: string | null; prompt: string }[] = [];
  let n00 = 0;
  let n02 = 0;
  return {
    agent: "claude",
    calls,
    runTurn(req: TurnRequest): TurnResult {
      const node = req.env.FOURDD_NODE;
      calls.push({ node, session: req.sessionId, prompt: req.prompt });
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const put = (rel: string, text: string) => {
        mkdirSync(dirname(join(req.root, rel)), { recursive: true });
        writeFileSync(join(req.root, rel), text);
      };
      if (node === "N00") {
        n00++;
        // 1: R3을 잇지 않음 → 관문 실패 · 2: 잇고 물을 것 하나 · 3: PO의 말로 P3을 더하고 물을 것을 지움
        if (n00 === 1) put("specs/product.md", PRODUCT({ links: "- P1: R1, R2" }));
        else if (n00 === 2) put("specs/product.md", PRODUCT({ links: "- P1: R1, R2\n- P-: R3", question: true }));
        else put("specs/product.md", PRODUCT({ links: "- P1: R1, R2\n- P-: R3", po: true }));
      }
      if (node === "N02") put(`specs/${A}/spec.md`, SPEC(++n02 > 1));
      if (node === "N03") put(`specs/${A}/${A}.feature`, FEATURE);
      return { ok: true, sessionId: req.sessionId ?? `sess-${node}-${calls.length}`, text: "끝", tokens: { input: 10, output: 5 }, costUsd: 0.01, minutes: 0.1, turns: 2, timedOut: false };
    },
  };
}

describe("각본 PO로 제품 목표부터 (조각 4 2단계)", () => {
  let root = "";
  const agent = productAgent();
  const ends = (node: string) => readEvents(root).events.filter((e) => e.type === "node_end" && e.node === node).map((e) => (e.type === "node_end" ? e.result : ""));

  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-product-")), "proj");
    initProject(root, { from: fixtureDir("login-reset"), install: false });
  });

  it("제품 목표가 없으면 스토리를 받지 않고, 4dd product 뒤에는 받아서 N00 승인 뒤로 미룬다", () => {
    expect(() => tellStory(root, A, "비밀번호를 바꾸고 싶어요", SCRIPT, ENV)).toThrow(/제품 목표가 아직 없습니다/);
    expect(() => tellProduct(root, WORDS, SCRIPT, { FOURDD_NODE: "N24" } as NodeJS.ProcessEnv)).toThrow(PoError);
    expect(tellProduct(root, WORDS, SCRIPT, ENV)).toMatch(/만들 서비스를 받았습니다. 4dd run으로 바로 제품 목표와 완성 조건\(N00\)/);
    expect(loadState(root).state.product).toBe("asked");
    expect(tellStory(root, A, "비밀번호를 바꾸고 싶어요", SCRIPT, ENV)).toMatch(/제품 목표\(N00\)가 승인된 뒤 스펙\(N02\)부터/);
    const { state } = loadState(root);
    expect(state.stories).toEqual([A]);
    expect(decideNext(readEvents(root).events, nodes, "backend", state)).toEqual({ kind: "node", node: "N00" });
  });

  it("N00은 스토리보다 먼저 돌고, 이미 있는 요구사항을 모두 잇지 않으면 같은 세션으로 다시 쓴 뒤 검토를 기다린다", () => {
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    expect(agent.calls.map((c) => c.node)).toEqual(["N00", "N00"]);
    expect(ends("N00")).toEqual(["fail", "pass"]);
    expect(agent.calls[0].session).toBeNull();
    expect(agent.calls[1].session).toBe("sess-N00-1");
    // 맥락: PO의 말, 이미 있는 기능의 요구사항, 다시 쓸 때는 관문 결과
    expect(agent.calls[0].prompt).toContain("· 제품 목표");
    expect(agent.calls[0].prompt).toContain(WORDS);
    expect(agent.calls[0].prompt).toMatch(/이미 있는 기능의 요구사항[\s\S]*R3 /);
    expect(agent.calls[1].prompt).toMatch(/지난 관문 결과[\s\S]*완성 조건에 잇지 않은 이미 있는 요구사항: R3/);
    // N00 기록에는 기능이 없다 (줄에 선 스토리의 기능을 붙이지 않음)
    expect(readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00").every((e) => e.type === "node_end" && !e.feature)).toBe(true);
    const { state } = loadState(root);
    expect(state.waiting).toMatchObject({ node: "N00", reason: "review" });
    expect(r.message).toContain("제품 목표의 N00에서 review");
    // 진행 요약 (3단계): 멈출 때마다 쓰고, 기다리는 검토를 평범한 말로
    const progress = readFileSync(join(root, ".4dd/progress.md"), "utf8");
    expect(progress).toContain("- 제품 목표와 완성 조건 검토 페이지에서 PO의 승인을 기다립니다.");
    expect(progress).toContain("- 다음: PO가 검토 페이지에 답하면 이어 갑니다.");
    expect(progress).toContain("| 제품 목표 | PO의 말을 받음, 승인 전 · 사용자가 회원 가입하고 로그인해서 비밀번호를 바꿀 수 있다.");
  });

  it("검토 페이지는 목표, 완성 조건 카드, 이미 있는 기능의 잇기를 보여 주고, 물을 것이 남으면 승인하지 않는다", () => {
    const rv = buildReview(root, ENV);
    expect(rv).toMatchObject({ node: "N00", feature: null, title: "제품 목표 검토" });
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html).toContain("Stage 0 · N00 제품 목표와 완성 조건 승인");
    expect(html).toContain(WORDS);
    expect(html).toContain("답이 필요한 것 1개");
    expect(html).toMatch(/class="id id-P">P1<\/span><span class="method">요구사항으로 확인/);
    expect(html).toContain('<span class="feat">login</span>');
    const review = readEvents(root).events.find((e) => e.type === "review" && e.id === rv.id);
    expect(review).toMatchObject({ node: "N00", files: [{ path: "specs/product.md" }] });
    expect(review && "feature" in review ? review.feature : undefined).toBeUndefined();
    expect(() => approveReview(root, rv.id, "승인", SCRIPT, ENV)).toThrow(/제품 목표에 답하지 않은 물을 것이 1개/);
    // 되돌림: 고칠 노드가 N00 하나라 --to 없이
    expect(rejectReview(root, rv.id, "비밀번호 찾기는 빼요. 처음 쓰는 사람도 막힘없이 바꿀 수 있어야 해요", SCRIPT, ENV)).toContain("제품 목표를 다시");
  });

  it("PO의 말로 다시 쓰고 승인하면 패킷 product가 완성 조건 ID를 고정하고, 줄에 선 스토리의 N02로 이어 간다", () => {
    let r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    expect(agent.calls.at(-1)!.prompt).toMatch(/PO의 말 \(HU\d+, N00 되돌림/);
    expect(agent.calls.at(-1)!.prompt).toContain("막힘없이");
    expect(agent.calls.at(-1)!.session).toBe("sess-N00-1");
    const rv = buildReview(root, ENV);
    expect(approveReview(root, rv.id, "승인", SCRIPT, ENV)).toMatch(/패킷 product PK\d+/);
    const packet = readEvents(root).events.find((e) => e.type === "packet" && e.boundary === "product");
    expect(packet).toMatchObject({ refs: ["P1", "P2", "P3"], files: [{ path: "specs/product.md" }] });
    expect(loadState(root).state.product).toBe("approved");
    expect(git(root, ["status", "--porcelain"]).split("\n").filter((l) => l.trim() && !l.endsWith("events.jsonl"))).toEqual([]);

    r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    // N02는 처음에 완성 조건 ID를 달지 않아 관문이 막고, 다시 써서 통과
    expect(ends("N02")).toEqual(["fail", "pass"]);
    const n02 = agent.calls.filter((c) => c.node === "N02");
    expect(n02[0].prompt).toMatch(/제품의 완성 조건 \(specs\/product.md\)[\s\S]*- P3 \[PO\]/);
    expect(n02[1].prompt).toMatch(/R4: 줄 끝에 이 요구사항이 채우는 완성 조건 ID를 답니다/);
    expect(loadState(root).state.waiting).toMatchObject({ node: "N04", reason: "review" });
  });

  it("N04 페이지는 요구사항마다 완성 조건 칩을 달고, 어느 조건에도 들지 않는 요구사항(P-)을 따로 모은다", () => {
    const rv = buildReview(root, ENV);
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html).toMatch(/<span class="id id-R">R4<\/span><span class="id id-P">P2<\/span>/);
    expect(html).toContain("어느 완성 조건에도 들지 않는 요구사항 1개");
    expect(html).toContain("<p>지금 비밀번호가 맞으면 새 비밀번호로 바꾼다.</p>"); // 카드 문장에서는 표시를 떼고 칩으로
    // 요구사항마다 이어진 완성 조건: 이미 있는 것은 product.md, 새것은 요구사항 줄의 표시
    expect(Object.fromEntries(conditionLinks(root))).toEqual({ R1: ["P1"], R2: ["P1"], R3: ["P-"], R4: ["P2"], R5: ["P-"] });
    expect(checkProductSections(root).ok).toBe(true);
    expect(checkProductLinks(root)).toMatchObject({ ok: true });
  });

  it("제품 목표를 바꾸는 말은 지금 기다리는 승인 뒤에, 스프린트를 묶기 전에 N00을 새 세션으로 돈다", () => {
    expect(tellProduct(root, "비밀번호 찾기도 넣어 주세요", SCRIPT, ENV)).toContain("제품 목표를 바꾸는 말로 받았습니다");
    let s = loadState(root).state;
    expect(s.product).toBe("asked");
    expect(s.waiting).toMatchObject({ node: "N04" });
    const rv = readEvents(root).events.filter((e) => e.type === "review" && e.node === "N04").at(-1)!;
    approveReview(root, rv.type === "review" ? rv.id : "", "승인", SCRIPT, ENV);
    s = loadState(root).state;
    expect(s.approved).toEqual([A]);
    expect(decideNext(readEvents(root).events, nodes, "backend", s)).toEqual({ kind: "node", node: "N00" });
    const before = agent.calls.length;
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    expect(agent.calls[before]).toMatchObject({ node: "N00", session: null });
    expect(agent.calls[before].prompt).toMatch(/지금 제품 목표 \(specs\/product.md\)[\s\S]*이미 있는 조건 ID는 그대로/);
    expect(loadState(root).state.waiting).toMatchObject({ node: "N00", reason: "review" });
  });
});

describe("완성 조건 잇기 검사", () => {
  it("N02: 제품 목표가 없는 프로젝트는 보지 않고, 있으면 없는 조건이나 P-와 다른 ID를 함께 쓴 것을 막는다", () => {
    const root = join(mkdtempSync(join(tmpdir(), "4dd-links-")), "proj");
    initProject(root, { from: fixtureDir("login-reset"), install: false });
    mkdirSync(join(root, "specs/x"), { recursive: true });
    writeFileSync(join(root, "specs/x/spec.md"), "# 스펙\n\n## 요구사항\n- R4 하나 (P9)\n- R5 둘 (P1, P-)\n- R6 셋\n");
    expect(checkProductLinks(root, "x")).toMatchObject({ ok: true });
    writeFileSync(join(root, "specs/product.md"), PRODUCT({ links: "- P1: R1, R2, R7\n- P4: R3" }));
    const feature = checkProductLinks(root, "x");
    expect(feature.ok).toBe(false);
    expect(feature.detail).toContain("R4: 없는 완성 조건 P9");
    expect(feature.detail).toContain("R5: P-는 다른 ID와 함께 쓰지 않습니다");
    expect(feature.detail).toContain("R6: 줄 끝에");
    const project = checkProductLinks(root);
    expect(project.ok).toBe(false);
    expect(project.detail).toContain("P1: 없는 요구사항 R7");
    expect(project.detail).toContain("없는 완성 조건 P4");
    expect(project.detail).toMatch(/x\/spec.md의 R4 \(P9\): 없는 완성 조건 P9/);
    expect(project.detail).toContain("완성 조건에 잇지 않은 이미 있는 요구사항: R6");
  });
});
