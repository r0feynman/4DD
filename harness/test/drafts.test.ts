// 조각 6 6단계 (2026-12-04 오너 결정): 시안 3개. 레퍼런스 차례(웹) → 시안 차례(시안마다 한 차례) → 관문 → 시안 리뷰 → 제품 목표 검토 페이지에서
// PO가 고르거나 「새 시안 3개 다시」·「이 시안 다듬기」를 거듭함 → 고른 시안이 브랜드 방향과 레퍼런스가 되고 디자인 노드가 따름 (각본)
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { claudeArgs, codexArgs, type Adapter, type TurnRequest, type TurnResult } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { buildContext } from "../src/context.ts";
import { draftPlan, draftsPending, chosenDraft } from "../src/draftplan.ts";
import { checkDrafts, checkResearch, draftRoundPages, roundDir } from "../src/drafts.ts";
import { DRAFT_MESSAGE_JS } from "../src/review.ts";
import { refFiles } from "../src/designref.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { loadNodes, onceDone } from "../src/nodes.ts";
import { approveReview, buildDraftRoundPage, buildReview, parseButtonText, recordPublished, requestDrafts, tellProduct } from "../src/po.ts";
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
const rgbOf = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
/** 레퍼런스 화면 (세로, 바탕에 주 색 버튼 하나와 글자 띠) */
const screenPng = (bg: string, primary: string) => {
  const p = new PNG({ width: 180, height: 360 });
  const [b, q] = [rgbOf(bg), rgbOf(primary)];
  for (let y = 0; y < 360; y++)
    for (let x = 0; x < 180; x++) {
      const button = y >= 300 && y < 330 && x >= 12 && x < 168;
      const text = (y >= 60 && y < 72 && x >= 12 && x < 120) || (y >= 100 && y < 108 && x >= 12 && x < 150);
      p.data.set([...(button ? q : text ? [30, 30, 30] : b), 255], (y * 180 + x) * 4);
    }
  return PNG.sync.write(p);
};

const DIRS: Record<string, { idea: string; seed: string; bg: string; feel: string[]; refs: string[]; app: string; font: string }> = {
  A: { idea: "차분하고 믿음직한", seed: "#2E6B4F", bg: "#FFFFFF", feel: ["차분한", "믿음직한", "단정한"], refs: ["https://m3.material.io/a", "https://play.google.com/a", "https://example.com/a3"], app: "숲은행", font: "noto-sans-kr" },
  B: { idea: "밝고 친근한", seed: "#6A2BD9", bg: "#FFF8F0", feel: ["밝은", "친근한", "가벼운"], refs: ["https://developer.apple.com/b", "https://apps.apple.com/b", "https://example.com/b3"], app: "봄볕일기", font: "gowun-dodum" },
  C: { idea: "또렷한 도구", seed: "#B23A0A", bg: "#F4F6F8", feel: ["또렷한", "빠른", "실용적인"], refs: ["https://design.example.com/c", "https://play.google.com/c", "https://example.com/c3"], app: "작업대", font: "ibm-plex-sans-kr" },
};
/** 분석 카드 (세션이 쓰는 말과 어림값) */
const card = (id: string) => ({
  ref: id,
  feel: { color: "흰 바탕에 주 색 하나를 버튼에만", type: "굵은 제목과 보통 본문", shape: "모서리 8 정도, 그림자 없음", density: "요소가 적고 여백이 넓음", graphics: "그림 없음", voice: "해요체, 짧은 문장" },
  structure: { layout: "위에 제목, 가운데 입력, 아래 고정 버튼", hierarchy: "제목 → 입력 → 버튼", parts: "선 입력칸, 꽉 찬 버튼", states: "화면에 없음" },
  estimated: { radius_dp: 8, type_scale: [24, 16, 14], line_height: 1.5, font_kind: "중립", list_row_dp: null },
  voice_samples: ["반가워요"],
});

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
        const round = Number(/r(\d+)\//.exec(dir)?.[1] ?? 1);
        const directions = Object.entries(DIRS).map(([id, d]) => ({
          id,
          idea: d.idea,
          based_on: `${id}1의 바탕과 주 색에서`,
          references: d.refs.map((link, i) => ({ id: `${id}${i + 1}`, app: i === 0 ? d.app : `${d.app} 친구 ${i}`, name: `${id} 레퍼런스 ${i + 1}`, screen: "로그인", link: `${link}/r${round}`, image: `${dir}refs/${id}${i + 1}.png`, ...(i === 0 ? { main: true } : {}) })),
        }));
        for (const [id, d] of Object.entries(DIRS))
          for (let i = 1; i <= 3; i++) {
            put(req.root, `${dir}refs/${id}${i}.png`, screenPng(d.bg, d.seed));
            put(req.root, `${dir}analysis/${id}${i}.json`, JSON.stringify(card(`${id}${i}`)));
          }
        put(req.root, `${dir}research.json`, JSON.stringify({ screen: "로그인", directions }));
        return ok();
      }
      if (req.readOnly) return ok({ structured: opts.review ? opts.review(++reviews) : { pass: true, findings: [{ severity: "P3", draft: "A", why: "간격 취향" }], pick: "B", pick_why: "가입 앱에 밝고 친근한 느낌이 맞습니다", resemblance: [{ draft: "B", ref: "B1", item: "color", seen: true, where: "로그인 버튼의 보라" }, { draft: "B", ref: "B1", item: "layout", seen: false, where: "버튼이 아래가 아님" }] } });
      const m = /`(design\/drafts\/r\d+\/)([A-C])\.json`/.exec(req.prompt);
      if (m) {
        const [, folder, id] = m;
        const d = DIRS[id];
        for (const f of ["parts", "start", "main"]) put(req.root, `${folder}${id}-${f}.png`, FRAME);
        // 다듬기 차례는 레퍼런스를 새로 모으지 않으므로 앞 차례의 레퍼런스를 그대로 가리킨다
        const src = [9, 8, 7, 6, 5, 4, 3, 2, 1].find((n) => existsRef(req.root, `design/drafts/r${n}/research.json`)) ?? 1;
        const research = JSON.parse(readFileSync(join(req.root, `design/drafts/r${src}/research.json`), "utf8")) as { directions: { id: string; references: Record<string, unknown>[] }[] };
        const refs = research.directions.find((x) => x.id === id)!.references;
        const values = { background: d.bg, primary: d.seed, primary_use: "강조점", primary_ratio: 0.07, radius_dp: 8, side_margin_dp: 16, type_scale: [24, 16, 14], font: d.font, from: { background: `${id}1`, primary: `${id}1`, radius_dp: `${id}2`, font: `${id}1` } };
        const applied = [{ ref: `${id}1`, what: "바탕과 주 색 버튼", where: "시작 화면 아래" }, { ref: `${id}2`, what: "굵은 제목", where: "시작 화면 위" }, { ref: `${id}3`, what: "넓은 여백", where: "주 화면" }];
        put(req.root, `${folder}${id}.json`, JSON.stringify({ id, name: `${d.idea} 시안`, brand: { feel: d.feel, color: `${d.idea} 색`, font: "둥근 고딕", avoid: "그라데이션" }, seed: d.seed, variant: "fidelity", why: "제품에 맞음", main: `${id}1`, values, applied, references: refs, parts: `${folder}${id}-parts.png`, screens: [{ title: "시작 화면 (로그인)", image: `${folder}${id}-start.png` }, { title: "주 화면 (환영)", image: `${folder}${id}-main.png` }] }));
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
    // 레퍼런스 → 뽑은 값 → 적용한 곳 (2026-12-04 오너 결정), 시안 값 칩, 글꼴 견본(Google Fonts), 리뷰의 닮음 대조
    expect(html.match(/<li class="rlink/g)!.length).toBe(9);
    expect(html).toContain('<span class="rid">B1 · 주된 방향</span>');
    expect(html).toMatch(/<span class="vchip"><i class="chipsw" style="background:#FFF8F0"><\/i>바탕 #FFF8F0<\/span>/);
    expect(html).toContain('<li><span>바탕과 주 색 버튼</span><span class="to">→</span><span>시작 화면 아래</span></li>');
    expect(html).toContain("바탕 #FFF8F0<small>← B1</small>");
    expect(html).toContain('href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;700&family=Gowun+Dodum&family=IBM+Plex+Sans+KR:wght@400;700&display=swap"');
    expect(html).toContain("리뷰의 닮음 대조: B1 항목 1/2개가 시안에 보임");
    expect(html).toContain('<span class="ck yes" title="로그인 버튼의 보라">✓ 색 쓰는 법</span>');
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

  it("차례마다 새 아티팩트: 제목에 차례, 앞뒤 차례 주소를 잇고, 지난 차례 페이지는 버튼을 잠근다 (2026-12-04 오너 지시)", () => {
    const rv = buildReview(root, ENV);
    expect(rv).toMatchObject({ title: "시안 3차 · 제품 목표 검토", round: 3 });
    const pages = draftRoundPages(readEvents(root).events);
    expect([...pages.keys()]).toEqual([1, 2, 3]);
    recordPublished(root, "https://claude.ai/artifact/r1page", pages.get(1)!.id, ENV);
    recordPublished(root, "https://claude.ai/artifact/r2page", pages.get(2)!.id, ENV);
    const now = buildReview(root, ENV);
    const html = readFileSync(join(root, now.file), "utf8");
    expect(html).toContain("<title>시안 3차 · 제품 목표 검토</title>");
    expect(html).toContain('<span>← <a href="https://claude.ai/artifact/r1page">1차 시안 페이지</a></span><span>← <a href="https://claude.ai/artifact/r2page">2차 시안 페이지</a></span><b>3차 (이 페이지)</b>');
    expect(html).toContain('data-draft-send="refine"');
    recordPublished(root, "https://claude.ai/artifact/r3page", now.id, ENV);
    // 지난 차례(2차) 페이지: 버튼과 의견 칸을 잠그고 다음 차례로 잇는다. 원장은 그대로
    const before = readEvents(root).events.length;
    const r2 = buildDraftRoundPage(root, 2, ENV);
    expect(readEvents(root).events.length).toBe(before);
    expect(r2).toMatchObject({ title: "시안 2차 · 제품 목표 검토", url: "https://claude.ai/artifact/r2page" });
    const old = readFileSync(join(root, r2.file), "utf8");
    expect(old).toContain("<title>시안 2차 · 제품 목표 검토</title>");
    expect(old).not.toContain("data-draft-send");
    expect(old).toContain('data-draft-closed="again"');
    expect(old).not.toContain("data-note=");
    expect(old).toContain('<p class="closed">이 차례(2차)는 끝났습니다. 오너의 답을 받아 다음 차례를 그렸습니다. <a href="https://claude.ai/artifact/r3page">3차 시안 페이지</a>에서 고릅니다.</p>');
    expect(old).toContain("이 차례는 끝났습니다. 다음 차례 시안 페이지에서 답해 주세요.");
    expect(old.match(/<article class="card draft/g)).toHaveLength(3);
    expect(() => buildDraftRoundPage(root, 9, ENV)).toThrow(/9차 시안의 검토 페이지가 없습니다/);
  });

  it("고르면 그 시안이 브랜드 방향·레퍼런스가 되고, 디자인 시스템 노드가 고른 시안을 받는다", () => {
    const rv = buildReview(root, ENV);
    expect(approveReview(root, rv.id, "B로 할게요", { ...SCRIPT, draft: "B" }, ENV)).toMatch(/고른 시안 r3\/B을 브랜드 방향과 레퍼런스로/);
    const p = readProduct(root)!;
    expect(p.brand).toMatchObject({ draft: "r3/B 밝고 친근한 시안", feel: ["밝은", "친근한", "가벼운"] });
    expect(p.brand?.pending).toBeFalsy();
    expect(p.brand?.refs[0]).toMatchObject({ target: "design/references/ref1.png", main: true });
    expect(refFiles(root)).toEqual(["design/references/ref1.png", "design/references/ref2.png", "design/references/ref3.png"]);
    expect(loadState(root).state.product).toBe("approved");
    const pk = readEvents(root).events.filter((e) => e.type === "packet" && e.boundary === "product").at(-1);
    expect(pk && pk.type === "packet" ? pk.files.map((f) => f.path) : []).toEqual(["design/references/ref1.png", "design/references/ref2.png", "design/references/ref3.png", "specs/product.md"]);
    // 브랜드 방향에 분석 값(주 색과 쓰임, 바탕, 글꼴, 둥글기·여백·글자 단계)이 들어가고, 따라 할 점은 시안이 적용한 것
    const product = readFileSync(join(root, "specs/product.md"), "utf8");
    expect(product).toMatch(/- 주 색: .* #6A2BD9 강조점 \(면적 7%\) · 바탕 #FFF8F0/);
    expect(product).toMatch(/- 글꼴 성격: .* 글꼴 Gowun Dodum \(gowun-dodum\) · 둥글기 8dp, 좌우 여백 16dp, 글자 단계 24\/16\/14/);
    expect(product).toContain("- 좋은 화면 예 (주된 방향): design/references/ref1.png · 따라 할 점: 바탕과 주 색 버튼");
    expect(git(root, ["status", "--porcelain", "--", "design", "specs"]).trim()).toBe("");
    // 디자인 시스템(N00F)과 화면 노드가 고른 시안을 받는다
    mkdirSync(join(root, "specs/login-screen"), { recursive: true });
    const ctx = buildContext({ root, nodes, nodeId: "N00F", task: null, feature: "login-screen" });
    expect(ctx.prompt).toContain("### 고른 시안 (r3/B, PO가 제품 목표와 함께 승인)");
    expect(ctx.prompt).toContain("PO가 고르며 남긴 말 (먼저 반영): B로 할게요");
    // 고른 차례의 페이지는 「승인됨: 시안 B」로 잠가 다시 게시한다
    const page = readFileSync(join(root, buildDraftRoundPage(root, 3, ENV).file), "utf8");
    expect(page).toContain("승인됨: 시안 B.");
    expect(page).toContain('<span class="pickbadge chosen">오너가 고름</span>');
    expect(page).not.toContain("data-draft-send");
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

describe("하네스를 고친 뒤 다시 돌 때", () => {
  it("지난 관문에 걸린 시안이 지금 하네스로 지나면 다시 그리지 않고 리뷰로 간다", () => {
    const root = join(mkdtempSync(join(tmpdir(), "4dd-drafts-recheck-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
    const a = agent();
    // 처음 그린 시안 A가 관문에 걸리게 (목록에 없는 글꼴), 다시 그리러 오면 실행을 끊음 (하네스를 고치려고 멈춘 것처럼)
    const run = a.runTurn.bind(a);
    let drawsA = 0;
    a.runTurn = (req) => {
      const m = /`(design\/drafts\/r\d+\/)A\.json`/.exec(req.prompt);
      if (m && ++drawsA === 2) throw new Error("실행을 끊음");
      const r = run(req);
      if (m && drawsA === 1) {
        const file = join(req.root, `${m[1]}A.json`);
        const d = JSON.parse(readFileSync(file, "utf8"));
        d.values.font = "pretendard";
        writeFileSync(file, JSON.stringify(d));
      }
      return r;
    };
    expect(() => runLoop({ root, adapter: a })).toThrow("실행을 끊음");
    const ends = () => readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00F").map((e) => (e.type === "node_end" ? `${e.part}:${e.result}` : ""));
    expect(ends()).toEqual(["research:pass", "drafts:fail"]);
    // 하네스를 고친 것처럼 파일을 지금 규칙에 맞게 (실제로는 관문 규칙이 바뀜)
    const file = join(root, roundDir(1), "A.json");
    const d = JSON.parse(readFileSync(file, "utf8"));
    d.values.font = "noto-sans-kr";
    writeFileSync(file, JSON.stringify(d));
    const before = a.calls.length;
    const r2 = runLoop({ root, adapter: a });
    expect(r2.reason, r2.message).toBe("wait_human");
    expect(ends()).toEqual(["research:pass", "drafts:fail", "drafts:pass"]);
    const after = a.calls.slice(before).filter((c) => c.env.FOURDD_NODE === "N00F");
    expect(after.map((c) => (c.readOnly ? "review" : c.figma ? "draw" : "?"))).toEqual(["review"]);
  });
});

describe("PO 창구의 커밋 (2026-12-04 5차 실행에서 찾음)", () => {
  it("PO 창구는 원장·스펙·좋은 화면 예만 커밋하고, 커밋이 막히면 이 명령이 원장에 붙인 것을 되돌린다", () => {
    const root = join(mkdtempSync(join(tmpdir(), "4dd-po-commit-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
    expect(runLoop({ root, adapter: agent() }).reason).toBe("wait_human");
    const rv = buildReview(root, ENV);
    // 사람이 넣어 둔 후보 파일(design/drafts/…/candidates)은 PO 창구 커밋에 들지 않는다
    mkdirSync(join(root, "design/drafts/r2/candidates"), { recursive: true });
    writeFileSync(join(root, "design/drafts/r2/candidates/c1.png"), THUMB);
    expect(requestDrafts(root, rv.id, "더 밝게", SCRIPT, ENV)).toMatch(/HU\d+ 새 시안 3개/);
    expect(git(root, ["status", "--porcelain", "--", "design/drafts/r2/candidates"]).trim()).toBe("?? design/drafts/r2/candidates/");
    expect(git(root, ["status", "--porcelain", "--", ".4dd/human"]).trim()).toBe("");
    // N00이 커밋할 수 없는 스펙 파일이 있으면 커밋이 막히고, 원장과 사람 글은 명령 전 그대로
    mkdirSync(join(root, "specs/other"), { recursive: true });
    writeFileSync(join(root, "specs/other/spec.md"), "# 다른 기능\n");
    const before = readFileSync(join(root, ".4dd/events.jsonl"), "utf8");
    const humans = readdirSync(join(root, ".4dd/human")).sort();
    expect(() => requestDrafts(root, rv.id, "한 번 더", { by: "po", channel: "chat" }, ENV)).toThrow(/커밋이 막혀 이 명령이 남긴 것을 원장에서 되돌렸습니다/);
    expect(readFileSync(join(root, ".4dd/events.jsonl"), "utf8").startsWith(before)).toBe(true);
    expect(readEvents(root).events.filter((e) => e.type === "human" && e.kind === "drafts")).toHaveLength(1);
    expect(readdirSync(join(root, ".4dd/human")).sort()).toEqual(humans);
    expect(git(root, ["diff", "--cached", "--name-only"]).trim()).toBe("");
  });
});

describe("리뷰에서 걸린 시안", () => {
  it("관문을 지나도 리뷰의 P0·P1로 걸린 시안은 다시 그린다 (다시 보기만 하지 않음)", () => {
    const root = join(mkdtempSync(join(tmpdir(), "4dd-drafts-reviewfail-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
    const a = agent({ review: (n) => (n === 1 ? { pass: false, findings: [{ severity: "P1", draft: "B", why: "레퍼런스 일러스트를 그대로 옮김" }], pick: "A", pick_why: "맞음", resemblance: [] } : { pass: true, findings: [], pick: "A", pick_why: "맞음", resemblance: [] }) });
    const r = runLoop({ root, adapter: a });
    expect(r.reason, r.message).toBe("wait_human");
    const ends = readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00F").map((e) => (e.type === "node_end" ? `${e.part}:${e.result}` : ""));
    expect(ends).toEqual(["research:pass", "drafts:fail", "drafts:pass"]);
    const n00f = a.calls.filter((c) => c.env.FOURDD_NODE === "N00F").map((c) => (c.web ? "web" : c.readOnly ? "review" : c.figma ? `draw:${/이번 차례: 시안 ([A-C])/.exec(c.prompt)?.[1] ?? "?"}` : "?"));
    expect(n00f).toEqual(["web", "draw:A", "draw:B", "draw:C", "review", "draw:B", "review"]);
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

describe("Figma 하루 상한 (조각 6 8단계, 오너 결정 2026-12-05)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("상한에 닿았으면 레퍼런스 차례(웹)까지만 돌고 시안 차례(Figma)는 시작하지 않으며, 다음 날 4dd run으로 이어 간다", () => {
    const root = join(mkdtempSync(join(tmpdir(), "4dd-drafts-figma-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
    // 같은 날 다른 실행이 Figma를 200번 씀 (중간에 꺼져 node_end가 없는 실행의 훅 기록)
    for (let i = 0; i < 200; i++) {
      const { events } = readEvents(root);
      appendEvent(root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.pre_tool", check: "figma", run: "NR900", target: "mcp__figma-4dd__get_screenshot", result: "allowed" });
    }
    const a = agent();
    const r = runLoop({ root, adapter: a });
    expect(r.reason, r.message).toBe("paused");
    expect(r.message).toContain("Figma 하루 상한에 닿았습니다. N00F (시안 차례)을 시작하지 않고 멈춥니다");
    const starts = () => readEvents(root).events.filter((e) => e.type === "node_start" && e.node === "N00F").length;
    expect(starts()).toBe(1);
    expect(a.calls.filter((c) => c.env.FOURDD_NODE === "N00F").map((c) => (c.web ? "web" : c.figma ? "draw" : "?"))).toEqual(["web"]);
    // 다시 돌려도 같은 날이면 그대로 멈춤
    expect(runLoop({ root, adapter: a }).reason).toBe("paused");
    expect(starts()).toBe(1);
    // 이틀 뒤(두 날짜 모두 바뀜)에는 시안 차례부터 이어 감
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 2 * 86_400_000));
    const next = runLoop({ root, adapter: a });
    expect(next.reason, next.message).toBe("wait_human");
    const parts = readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00F").map((e) => (e.type === "node_end" ? `${e.part}:${e.round}:${e.result}` : ""));
    expect(parts).toEqual(["research:1:pass", "drafts:1:pass"]);
  });

  it("Codex가 시안마다 센 Figma 호출을 시안 차례의 node_end에 모두 더한다", () => {
    const root = join(mkdtempSync(join(tmpdir(), "4dd-drafts-figma-codex-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
    const base = agent();
    const a: Adapter & { calls: TurnRequest[] } = {
      ...base,
      runTurn(req: TurnRequest): TurnResult {
        const t = base.runTurn(req);
        return req.figma ? { ...t, figmaCalls: { read: 2, write: 3 } } : t;
      },
    };
    expect(runLoop({ root, adapter: a }).reason).toBe("wait_human");
    const drafts = readEvents(root).events.find((e) => e.type === "node_end" && e.node === "N00F" && e.part === "drafts");
    expect(drafts?.type === "node_end" ? drafts.figma_calls : null).toEqual({ read: 6, write: 9 });
  });
});

describe("오너 선택에서 배우기 (조각 6 10단계, 각본)", () => {
  it("PO가 시안 리뷰의 추천과 다른 시안을 고르면 원장에 추천과 고름을 남기고 시안 노드의 학습 후보로 더한다", async () => {
    const { readLearnings, candidateSource, retroLearningSection } = await import("../src/retro.ts");
    const root = join(mkdtempSync(join(tmpdir(), "4dd-drafts-pick-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
    expect(runLoop({ root, adapter: agent() }).reason).toBe("wait_human");
    const rv = buildReview(root, ENV);
    // 각본 리뷰는 B를 추천한다. PO는 A를 고름
    const msg = approveReview(root, rv.id, "A가 우리 서비스에 더 맞아요. 차분한 쪽이 좋아요", { by: "po", channel: "chat", draft: "A" }, ENV);
    expect(msg).toMatch(/시안 리뷰의 추천\(r1\/B\)과 달라 학습 후보 L1로 더했습니다/);
    const hu = readEvents(root).events.filter((e) => e.type === "human" && e.kind === "approve").at(-1);
    expect(hu).toMatchObject({ draft: "r1/A", draft_pick: "r1/B", by: "po" });
    const [l] = readLearnings(root);
    expect(l).toMatchObject({ id: "L1", kind: "instruction", status: "candidate", source: "draft_pick", evidence: [rv.id, hu?.type === "human" ? hu.id : ""] });
    expect(l.change).toMatch(/^N00F 지시문: 시안 리뷰는 B를 추천했지만\(가입 앱에 밝고 친근한 느낌이 맞습니다\) PO는 A를 골랐습니다. PO의 말: 「A가 우리 서비스에 더 맞아요/);
    expect(candidateSource(l)).toBe("PO가 시안 리뷰의 추천과 다른 시안을 고름");
    expect(retroLearningSection(root).join("\n")).toContain("출처: PO가 시안 리뷰의 추천과 다른 시안을 고름");
  });

  it("각본 PO의 고름이나 추천과 같은 고름은 후보로 더하지 않고 추천만 남긴다", async () => {
    const { readLearnings } = await import("../src/retro.ts");
    const root = join(mkdtempSync(join(tmpdir(), "4dd-drafts-pick-same-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", SCRIPT, ENV);
    expect(runLoop({ root, adapter: agent() }).reason).toBe("wait_human");
    const rv = buildReview(root, ENV);
    expect(approveReview(root, rv.id, "C로 할게요", { ...SCRIPT, draft: "C" }, ENV)).not.toMatch(/학습 후보/);
    expect(readEvents(root).events.filter((e) => e.type === "human" && e.kind === "approve").at(-1)).toMatchObject({ draft: "r1/C", draft_pick: "r1/B" });
    expect(readLearnings(root)).toEqual([]);
  });
});
