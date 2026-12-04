// 조각 6 6단계 (2026-12-04 오너 결정): 시안 3개. 레퍼런스 차례(웹) → 시안 차례(시안마다 한 차례) → 관문 → 시안 리뷰 → 제품 목표 검토 페이지에서
// PO가 고르거나 「새 시안 3개 다시」·「이 시안 다듬기」를 거듭함 → 고른 시안이 브랜드 방향과 레퍼런스가 되고 디자인 노드가 따름 (각본)
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { beforeAll, describe, expect, it } from "vitest";
import { claudeArgs, codexArgs, type Adapter, type TurnRequest, type TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { buildContext } from "../src/context.ts";
import { draftPlan, draftsPending, chosenDraft } from "../src/draftplan.ts";
import { checkDrafts, checkResearch, roundDir } from "../src/drafts.ts";
import { DRAFT_MESSAGE_JS } from "../src/review.ts";
import { refFiles } from "../src/designref.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { loadNodes, onceDone } from "../src/nodes.ts";
import { approveReview, buildReview, parseButtonText, requestDrafts, tellProduct } from "../src/po.ts";
import { readProduct } from "../src/product.ts";
import { runLoop } from "../src/run.ts";
import { loadState } from "../src/state.ts";

const nodes = loadNodes();
const SCRIPT = { by: "script" as const, channel: "terminal" as const };
const ENV = {} as NodeJS.ProcessEnv;
const PRODUCT = `# 제품 목표\n\n## 목표\n사용자가 회원 가입하고 로그인할 수 있다.\n\n## 완성 조건\n- P1 [요구사항] 사용자가 회원 가입하고 로그인할 수 있다\n\n## 이미 있는 요구사항\n- P1: R1, R2, R3, R4, R5, R6, R7, R8, R9\n\n## 브랜드 방향\n- 시안에서 고름\n\n## 범위 밖\n- 없음\n\n## 물을 것\n- 없음\n`;

const solid = (w: number, h: number, rgb: [number, number, number]) => {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) p.data.set([...rgb, 255], i * 4);
  return PNG.sync.write(p);
};
const FRAME = solid(1080, 2400, [240, 244, 240]);
const THUMB = solid(40, 80, [30, 30, 30]);

const DIRS: Record<string, { idea: string; seed: string; feel: string[]; refs: string[] }> = {
  A: { idea: "차분하고 믿음직한", seed: "#2E6B4F", feel: ["차분한", "믿음직한", "단정한"], refs: ["https://m3.material.io/a", "https://play.google.com/a"] },
  B: { idea: "밝고 친근한", seed: "#8A3FFC", feel: ["밝은", "친근한", "가벼운"], refs: ["https://developer.apple.com/b", "https://apps.apple.com/b"] },
  C: { idea: "또렷한 도구", seed: "#C2410C", feel: ["또렷한", "빠른", "실용적인"], refs: ["https://design.example.com/c", "https://play.google.com/c"] },
};

/** 각본 에이전트: N00은 제품 목표, 레퍼런스 차례는 research.json과 이미지, 시안 차례는 시안 파일과 이미지, 리뷰는 정한 답 */
function agent(opts: { review?: (n: number) => unknown } = {}): Adapter & { calls: TurnRequest[] } {
  const calls: TurnRequest[] = [];
  let reviews = 0;
  const put = (root: string, rel: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  };
  return {
    agent: "claude",
    calls,
    runTurn(req: TurnRequest): TurnResult {
      calls.push(req);
      if (req.sessionId === null) {
        const { events } = readEvents(req.root);
        appendEvent(req.root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      }
      const ok = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `s-${calls.length}`, text: "끝", costUsd: 0.5, minutes: 0.2, turns: 1, timedOut: false, ...extra });
      if (req.env.FOURDD_NODE === "N00") {
        put(req.root, "specs/product.md", PRODUCT);
        return ok();
      }
      const dir = /design\/drafts\/r(\d+)\//.exec(req.prompt)?.[0] ?? "";
      if (req.web) {
        const directions = Object.entries(DIRS).map(([id, d]) => ({ id, idea: d.idea, references: d.refs.map((link, i) => ({ name: `${id} 레퍼런스 ${i + 1}`, link, borrow: `${d.idea} 배치`, image: i === 0 ? `${dir}refs/${id}${i + 1}.png` : null })) }));
        for (const id of Object.keys(DIRS)) put(req.root, `${dir}refs/${id}1.png`, THUMB);
        put(req.root, `${dir}research.json`, JSON.stringify({ directions }));
        return ok();
      }
      if (req.readOnly) return ok({ structured: opts.review ? opts.review(++reviews) : { pass: true, findings: [{ severity: "P3", draft: "A", why: "간격 취향" }], pick: "B", pick_why: "가입 앱에 밝고 친근한 느낌이 맞습니다" } });
      const m = /`(design\/drafts\/r\d+\/)([A-C])\.json`/.exec(req.prompt);
      if (m) {
        const [, folder, id] = m;
        const d = DIRS[id];
        for (const f of ["parts", "start", "main"]) put(req.root, `${folder}${id}-${f}.png`, FRAME);
        // 다듬기 차례는 레퍼런스를 새로 모으지 않으므로 앞 차례의 이미지를 그대로 가리킨다
        const img = [9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `design/drafts/r${n}/refs/${id}1.png`).find((x) => existsRef(req.root, x)) ?? null;
        const refs = d.refs.map((link, i) => ({ name: `${id} 레퍼런스 ${i + 1}`, link, borrow: `${d.idea} 배치`, image: i === 0 ? img : null }));
        put(req.root, `${folder}${id}.json`, JSON.stringify({ id, name: `${d.idea} 시안`, brand: { feel: d.feel, color: `${d.idea} 색`, font: "둥근 고딕", avoid: "그라데이션" }, seed: d.seed, variant: "tonal_spot", why: "제품에 맞음", references: refs, parts: `${folder}${id}-parts.png`, screens: [{ title: "시작 화면 (로그인)", image: `${folder}${id}-start.png` }, { title: "주 화면 (환영)", image: `${folder}${id}-main.png` }] }));
      }
      return ok();
    },
  };
}
const existsRef = (root: string, rel: string) => {
  try {
    readFileSync(join(root, rel));
    return true;
  } catch {
    return false;
  }
};

describe("시안 차례 정하기 (원장만 봄)", () => {
  const base = { ts: "2026-12-04T00:00:00.000Z", schema_version: 1 as const, harness: "0.21.0" };
  let k = 0;
  const end = (part: "research" | "drafts", round: number, result: "pass" | "fail" = "pass") => ({ ...base, type: "node_end", id: `NR${++k}`, node: "N00F", task: null, result, loaded: [], minutes: 0, part, round }) as LedgerEvent;
  const req = (draft?: string) => ({ ...base, type: "human", id: `HU${++k}`, node: "N00", task: null, kind: "drafts", review: "RV1", ...(draft ? { draft } : {}) }) as LedgerEvent;

  it("첫 차례 → 레퍼런스 → 시안 → PO 기다림 → 다시(새 3개)·다듬기(하나)는 새 차례, 고르면 끝", () => {
    expect(draftPlan([])).toMatchObject({ round: 1, kind: "full", next: "research" });
    expect(draftPlan([end("research", 1, "fail")])).toMatchObject({ round: 1, next: "research" });
    expect(draftPlan([end("research", 1)])).toMatchObject({ round: 1, next: "drafts" });
    const r1 = [end("research", 1), end("drafts", 1)];
    expect(draftPlan(r1)).toMatchObject({ round: 1, next: null });
    expect(draftsPending(r1)).toBe(false);
    const again = [...r1, req()];
    expect(draftPlan(again)).toMatchObject({ round: 2, kind: "full", next: "research" });
    expect(draftPlan([...again, end("research", 2)])).toMatchObject({ round: 2, kind: "full", next: "drafts", request: expect.stringMatching(/^HU/) });
    const refine = [...again, end("research", 2), end("drafts", 2), req("r2/B")];
    expect(draftPlan(refine)).toMatchObject({ round: 3, kind: "refine", from: "r2/B", next: "drafts" });
    expect(draftPlan([...refine, end("drafts", 3, "fail")])).toMatchObject({ round: 3, kind: "refine", from: "r2/B", next: "drafts" });
    const chosen = [...refine, end("drafts", 3), { ...base, type: "human", id: "HU99", node: "N00", task: null, kind: "approve", review: "RV3", draft: "r3/B" } as LedgerEvent];
    expect(chosenDraft(chosen)).toBe("r3/B");
    expect(draftsPending([...chosen, req()])).toBe(false);
    // 부분 차례는 디자인 시스템(N00F)을 했다고 세지 않는다
    expect(onceDone(nodes, chosen)("N00F")).toBe(false);
  });

  it("차례 중에 PO가 말을 더하면 그 차례를 레퍼런스부터 다시 하고, 받은 말을 모두 넘긴다", () => {
    const r1 = [end("research", 1), end("drafts", 1)];
    const first = req();
    const midway = [...r1, first, end("research", 2)];
    expect(draftPlan(midway)).toMatchObject({ round: 2, next: "drafts", request: first.type === "human" ? first.id : "" });
    const more = req();
    const amended = [...midway, more];
    const p = draftPlan(amended);
    expect(p).toMatchObject({ round: 2, kind: "full", next: "research", restart: true, request: more.type === "human" ? more.id : "" });
    expect(p.requests).toEqual([first, more].map((e) => (e.type === "human" ? e.id : "")));
    // 다시 모은 뒤에는 처음부터 다시 하지 않고 시안으로
    const again = draftPlan([...amended, end("research", 2)]);
    expect(again).toMatchObject({ round: 2, next: "drafts" });
    expect(again.restart).toBeUndefined();
    // 끝난 차례 뒤에 여러 번 보내면 새 차례 하나에 말을 모두 넘긴다
    const two = draftPlan([...r1, req(), req()]);
    expect(two).toMatchObject({ round: 2, next: "research" });
    expect(two.requests).toHaveLength(2);
  });

  it("시안 버튼 글: 어느 버튼이든 카드마다 적은 의견과 전체 의견이 함께 가고, 창구가 그대로 되읽는다", () => {
    const draftMessage = new Function(`${DRAFT_MESSAGE_JS}; return draftMessage;`)() as (kind: string, review: string, ok: string, letter: string, notes: Record<string, string>) => string | null;
    const notes = { A: "글자가 너무 작아요", B: "", C: "색은 좋은데\n버튼이 멀어요", all: "레퍼런스 느낌이 안 나요" };
    const again = draftMessage("again", "RV1", "승인 RV1 · 1a2b3c4d", "", notes)!;
    expect(again).toBe("다시 RV1 · A: 글자가 너무 작아요 / C: 색은 좋은데 버튼이 멀어요 / 전체: 레퍼런스 느낌이 안 나요");
    expect(parseButtonText(again)).toMatchObject({ kind: "again", review: "RV1", body: "A: 글자가 너무 작아요 / C: 색은 좋은데 버튼이 멀어요 / 전체: 레퍼런스 느낌이 안 나요" });
    const refine = draftMessage("refine", "RV1", "승인 RV1 · 1a2b3c4d", "C", notes)!;
    expect(parseButtonText(refine)).toMatchObject({ kind: "refine", draft: "C", body: expect.stringContaining("A: 글자가 너무 작아요") });
    const ok = draftMessage("approve", "RV1", "승인 RV1 · 1a2b3c4d", "B", notes)!;
    expect(parseButtonText(ok)).toMatchObject({ kind: "approve", hash: "1a2b3c4d", draft: "B", body: expect.stringContaining("전체: 레퍼런스 느낌이 안 나요") });
    // 의견이 하나도 없으면: 다시는 빈 의견으로, 다듬기는 보내지 않음, 승인은 그대로
    const none = { A: "", B: " ", C: "", all: "" };
    expect(draftMessage("again", "RV1", "승인 RV1 · 1a2b3c4d", "", none)).toBe("다시 RV1 · ");
    expect(draftMessage("refine", "RV1", "승인 RV1 · 1a2b3c4d", "B", none)).toBeNull();
    expect(draftMessage("approve", "RV1", "승인 RV1 · 1a2b3c4d", "B", none)).toBe("승인 RV1 · 1a2b3c4d · 시안 B");
  });

  it("버튼 글: 시안과 함께 승인, 새 시안 3개 다시, 이 시안 다듬기", () => {
    expect(parseButtonText("승인 RV3 · 1a2b3c4d · 시안 B")).toEqual({ kind: "approve", review: "RV3", hash: "1a2b3c4d", draft: "B", body: "" });
    expect(parseButtonText("다시 RV3 · 더 밝게")).toEqual({ kind: "again", review: "RV3", body: "더 밝게" });
    expect(parseButtonText("다시 RV3 · ")).toEqual({ kind: "again", review: "RV3", body: "" });
    expect(parseButtonText("다듬기 RV3 · 시안 C · 주 색을 조금 밝게")).toEqual({ kind: "refine", review: "RV3", draft: "C", body: "주 색을 조금 밝게" });
  });

  it("레퍼런스 차례는 웹을 연다 (Claude 웹 도구와 내려받기, Codex 웹 검색과 네트워크)", () => {
    const req = { root: "/p", prompt: "", sessionId: null, env: {}, timeoutMs: 1, web: true };
    const c = claudeArgs(req, "s", false);
    expect(c[c.indexOf("--tools") + 1]).toContain("WebSearch,WebFetch");
    expect(c).toContain("Bash(curl *)");
    expect(c).toContain("WebFetch");
    const x = codexArgs(req, null);
    expect(x.slice(0, 2)).toEqual(["--search", "exec"]);
    expect(x).toContain("sandbox_workspace_write.network_access=true");
  });
});

describe("시안 3개: 각본 PO로 만들고 다시·다듬기 뒤 고름", () => {
  let root = "";
  const a = agent();
  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-drafts-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
  });

  it("화면이 있는 프로젝트는 N00 뒤 레퍼런스 차례와 시안 차례(시안마다 한 차례)를 돌고 검토를 기다린다", () => {
    const r = runLoop({ root, adapter: a });
    expect(r.reason, r.message).toBe("wait_human");
    expect(loadState(root).state.waiting).toMatchObject({ node: "N00", reason: "review" });
    const parts = readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00F").map((e) => (e.type === "node_end" ? `${e.part}:${e.round}:${e.result}` : ""));
    expect(parts).toEqual(["research:1:pass", "drafts:1:pass"]);
    // 레퍼런스 차례는 웹, 시안 차례는 Figma(쓰기)로 시안마다 한 차례 (같은 세션), 리뷰는 읽기 전용
    const n00f = a.calls.filter((c) => c.env.FOURDD_NODE === "N00F");
    expect(n00f.map((c) => (c.web ? "web" : c.readOnly ? "review" : c.figma ? "draw" : "?"))).toEqual(["web", "draw", "draw", "draw", "review"]);
    expect(n00f[1].prompt).toContain("# N00F 시안 그리기 (시안 차례)");
    expect(n00f[1].prompt).toContain("### 레퍼런스 차례가 모은 방향 (design/drafts/r1/research.json)");
    expect(n00f[1].sessionId).toBeNull();
    expect(n00f[2].sessionId).not.toBeNull();
    expect(n00f[3].sessionId).toBe(n00f[2].sessionId);
    expect(n00f[4].prompt).toContain("# N00F 시안 리뷰 (별도 리뷰 세션)");
    expect(JSON.parse(readFileSync(join(root, roundDir(1), "review.json"), "utf8"))).toMatchObject({ pick: "B" });
    // 시안 파일은 N00F의 커밋에 들어감
    expect(git(root, ["status", "--porcelain", "--", "design"]).trim()).toBe("");
  });

  it("제품 목표 검토 페이지에 시안 3개, 추천, 차례와 비용, 고르기·다시·다듬기 버튼이 보이고 시안 파일도 검토 해시에 든다", () => {
    const rv = buildReview(root, ENV);
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html.match(/<article class="card draft/g)).toHaveLength(3);
    expect(html).toContain('<span class="pickbadge">하네스 추천</span>');
    expect(html).toContain("추천 까닭: 가입 앱에 밝고 친근한 느낌이 맞습니다");
    expect(html).toMatch(/<b>1<\/b><span>첫 번째 차례<\/span><\/div><div><b>\$[0-9.]+<\/b><span>이 차례 비용/);
    expect(html).toContain('data-draft-send="approve" data-draft="B"');
    expect(html).toContain('data-draft-send="again"');
    // 카드마다 의견 칸과 전체 의견 칸, 보낸 글 자리, 잠긴 까닭 자리. 적던 글은 이 기기에 잠시 보관 (저장소가 없어도 동작)
    for (const n of ["A", "B", "C", "all"]) expect(html).toContain(`data-note="${n}"`);
    expect(html).toContain('<div class="sent" data-sent hidden>');
    expect(html.match(/data-lockwhy/g)!.length).toBeGreaterThanOrEqual(4);
    expect(html).toMatch(/try \{ const v = localStorage\.getItem/);
    expect(html).toContain("function draftMessage(kind, review, ok, letter, notes)");
    expect(html).toContain(" 버튼으로 이미 보냈습니다");
    expect(html).toContain("출처 https://m3.material.io/a");
    expect(html).not.toContain('data-send="ok"');
    const review = readEvents(root).events.find((e) => e.type === "review" && e.id === rv.id);
    expect(review && review.type === "review" ? review.files.map((f) => f.path) : []).toEqual(expect.arrayContaining(["design/drafts/r1/A.json", "design/drafts/r1/B-start.png", "design/drafts/r1/refs/C1.png", "specs/product.md"]));
    // 시안을 고르지 않고는 승인하지 않는다
    expect(() => approveReview(root, rv.id, "승인", SCRIPT, ENV)).toThrow(/시안 3개 가운데 하나를 골라/);
  });

  it("「새 시안 3개 다시」와 「이 시안 다듬기」를 횟수 제한 없이 받아 새 차례를 돈다", () => {
    let rv = buildReview(root, ENV);
    expect(requestDrafts(root, rv.id, "더 따뜻한 색으로", SCRIPT, ENV)).toMatch(/새 시안 3개를 남겼습니다.*새 차례 r2/);
    let r = runLoop({ root, adapter: a });
    expect(r.reason, r.message).toBe("wait_human");
    rv = buildReview(root, ENV);
    expect(() => requestDrafts(root, rv.id, "", { ...SCRIPT, draft: "B" }, ENV)).toThrow(/다듬을 점/);
    expect(requestDrafts(root, rv.id, "주 색을 조금 밝게", { ...SCRIPT, draft: "B" }, ENV)).toMatch(/시안 r2\/B 다듬기를 남겼습니다.*r3/);
    r = runLoop({ root, adapter: a });
    expect(r.reason, r.message).toBe("wait_human");
    const parts = readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00F").map((e) => (e.type === "node_end" ? `${e.part}:${e.round}` : ""));
    expect(parts).toEqual(["research:1", "drafts:1", "research:2", "drafts:2", "drafts:3"]);
    // 다듬기 차례는 시안 하나, 다듬을 시안과 PO의 말을 받는다
    const refine = a.calls.filter((c) => c.env.FOURDD_NODE === "N00F" && c.figma).at(-1)!;
    expect(refine.prompt).toContain("### 다듬을 시안 (r2/B)");
    expect(refine.prompt).toContain("주 색을 조금 밝게");
    rv = buildReview(root, ENV);
    const html = readFileSync(join(root, rv.file), "utf8");
    expect(html.match(/<article class="card draft/g)).toHaveLength(1);
    expect(html).toContain("세 번째 차례 (다듬기)");
  });

  it("고르면 그 시안이 브랜드 방향·레퍼런스가 되고, 디자인 시스템 노드가 고른 시안을 받는다", () => {
    const rv = buildReview(root, ENV);
    expect(approveReview(root, rv.id, "B로 할게요", { ...SCRIPT, draft: "B" }, ENV)).toMatch(/고른 시안 r3\/B을 브랜드 방향과 레퍼런스로/);
    const p = readProduct(root)!;
    expect(p.brand).toMatchObject({ draft: "r3/B 밝고 친근한 시안", feel: ["밝은", "친근한", "가벼운"] });
    expect(p.brand?.pending).toBeFalsy();
    expect(p.brand?.refs[0]).toMatchObject({ target: "design/references/ref1.png", main: true });
    expect(refFiles(root)).toEqual(["design/references/ref1.png"]);
    expect(loadState(root).state.product).toBe("approved");
    const pk = readEvents(root).events.filter((e) => e.type === "packet" && e.boundary === "product").at(-1);
    expect(pk && pk.type === "packet" ? pk.files.map((f) => f.path) : []).toEqual(["design/references/ref1.png", "specs/product.md"]);
    expect(git(root, ["status", "--porcelain", "--", "design", "specs"]).trim()).toBe("");
    // 디자인 시스템(N00F)과 화면 노드가 고른 시안을 받는다
    mkdirSync(join(root, "specs/login-screen"), { recursive: true });
    const ctx = buildContext({ root, nodes, nodeId: "N00F", task: null, feature: "login-screen" });
    expect(ctx.prompt).toContain("### 고른 시안 (r3/B, PO가 제품 목표와 함께 승인)");
    expect(ctx.prompt).toContain("PO가 고르며 남긴 말 (먼저 반영): B로 할게요");
    expect(ctx.loaded.map((l) => l.id)).toContain("design/drafts/r3/B.json");
    expect(ctx.images.length).toBeGreaterThanOrEqual(3);
  });
});

describe("시안 차례 중에 PO가 말을 더함 (2026-12-04 오너 의견)", () => {
  it("레퍼런스를 모은 뒤 받은 말로 그 차례를 처음부터 다시 하고, 앞 시도의 파일은 버리며, 받은 말을 모두 넘긴다", () => {
    const root = join(mkdtempSync(join(tmpdir(), "4dd-drafts-mid-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
    const a = agent();
    expect(runLoop({ root, adapter: a }).reason).toBe("wait_human");
    const rv = buildReview(root, ENV);
    requestDrafts(root, rv.id, "", SCRIPT, ENV);
    expect(runLoop({ root, adapter: a, maxSteps: 1 }).reason).toBe("error");
    expect(readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00F").at(-1)).toMatchObject({ part: "research", round: 2, result: "pass" });
    expect(requestDrafts(root, rv.id, "레퍼런스와 시안의 느낌이 전부 달랐어", { by: "po", channel: "chat" }, ENV)).toMatch(/HU\d+ 새 시안 3개를 남겼습니다 \(RV\d+, 차례 중에 더한 말\)/);
    writeFileSync(join(root, roundDir(2), "stale.txt"), "앞 시도");
    expect(draftPlan(readEvents(root).events)).toMatchObject({ round: 2, next: "research", restart: true });
    const before = a.calls.length;
    expect(runLoop({ root, adapter: a }).reason).toBe("wait_human");
    const parts = readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00F").map((e) => (e.type === "node_end" ? `${e.part}:${e.round}` : ""));
    expect(parts).toEqual(["research:1", "drafts:1", "research:2", "research:2", "drafts:2"]);
    expect(existsRef(root, `${roundDir(2)}/stale.txt`)).toBe(false);
    const research = a.calls.slice(before).find((c) => c.web)!;
    expect(research.prompt).toContain("받은 순서로 2번");
    expect(research.prompt).toContain("(의견 없이 새 시안 3개)");
    expect(research.prompt).toContain("레퍼런스와 시안의 느낌이 전부 달랐어");
  });
});

describe("시안 관문", () => {
  let root = "";
  const put = (rel: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  };
  const draft = (id: string, over: Record<string, unknown> = {}) => {
    const d = DIRS[id];
    for (const f of ["parts", "start", "main"]) put(`design/drafts/r1/${id}-${f}.png`, FRAME);
    put(`design/drafts/r1/${id}.json`, JSON.stringify({ id, name: `시안 ${id}`, brand: { feel: d.feel, color: "색", font: "고딕", avoid: "없음" }, seed: d.seed, variant: "tonal_spot", why: "맞음", references: d.refs.map((link, i) => ({ name: `${id}${i}`, link, borrow: "배치" })), parts: `design/drafts/r1/${id}-parts.png`, screens: [{ title: "시작", image: `design/drafts/r1/${id}-start.png` }, { title: "주", image: `design/drafts/r1/${id}-main.png` }], ...over }));
  };
  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-draftgate-")), "proj");
    mkdirSync(root, { recursive: true });
  });

  it("레퍼런스: 세 방향, 방향마다 2~3개, 겹치지 않음, 이미지는 이미지, 공개 저장소면 이미지 없음", () => {
    put("design/drafts/r1/refs/A1.png", THUMB);
    put("design/drafts/r1/refs/B1.png", Buffer.from("<html>not an image</html>"));
    put("design/drafts/r1/research.json", JSON.stringify({ directions: [
      { id: "A", idea: "a", references: [{ name: "x", link: "https://same.example/x", borrow: "b", image: "design/drafts/r1/refs/A1.png" }, { name: "y", link: "https://y.example", borrow: "b" }] },
      { id: "B", idea: "b", references: [{ name: "z", link: "https://same.example/x/", borrow: "b", image: "design/drafts/r1/refs/B1.png" }, { name: "w", link: "https://w.example", borrow: "b" }] },
    ] }));
    const r = checkResearch(root, 1);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/방향은 셋/);
    expect(r.detail).toMatch(/같은 레퍼런스/);
    expect(r.detail).toMatch(/이미지가 아닙니다 \(design\/drafts\/r1\/refs\/B1.png\)/);
    expect(checkResearch(root, 1, true).detail).toMatch(/공개라 이미지를 받지 않습니다/);
  });

  it("시안: 형식과 1080×2400 이미지, 서로 다름(느낌, 주 색의 색상, 레퍼런스), 고칠 시안을 알림", () => {
    draft("A");
    draft("B");
    draft("C");
    expect(checkDrafts(root, 1, ["A", "B", "C"])).toMatchObject({ ok: true });
    draft("C", { seed: "#33704F", brand: { feel: ["차분한", "믿음직한"], color: "c", font: "f", avoid: "a" } });
    const r = checkDrafts(root, 1, ["A", "B", "C"]);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/시안 A와 C의 느낌이 겹칩니다/);
    expect(r.detail).toMatch(/주 색이 비슷합니다/);
    expect(r.bad).toEqual(["C"]);
    put("design/drafts/r1/C-main.png", THUMB);
    draft("C", { screens: [{ title: "시작", image: "design/drafts/r1/C-start.png" }] });
    expect(checkDrafts(root, 1, ["C"]).detail).toMatch(/screens는 \{title, image\} 두 장/);
  });
});
