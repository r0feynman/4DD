// 조각 6 3단계: 디자인 노드의 기계 검사(관문 셋), 리뷰의 등급과 점수, 원장 review_scores와 보고서, N04 「디자인 시스템부터」
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { beforeAll, describe, expect, it } from "vitest";
import { buildBlind, decodeBlind, parsePairs } from "../src/blind.ts";
import { renderReviewPage } from "../src/review.ts";
import { claudeArgs, COLOR_COMMAND, type Adapter, type TurnRequest } from "../src/adapters.ts";
import { loadConfig } from "../src/config.ts";
import { buildContext } from "../src/context.ts";
import { checkSeedColors, colorReport, schemeFromSeed, seedOf } from "../src/color.ts";
import { checkContrast, checkRationale, checkScale, contrastRatio, parseHex } from "../src/design.ts";
import { matchPatterns, RUBRIC_ID, screenPatterns } from "../src/designref.ts";
import { runGate } from "../src/gate.ts";
import { git } from "../src/git.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "../src/ledger.ts";
import { computeBaseline, writeBaseline } from "../src/lock.ts";
import { altRoute, loadNodes } from "../src/nodes.ts";
import { approvedScreenFeatures } from "../src/po.ts";
import { renderDesignReport } from "../src/report.ts";
import { decideNext } from "../src/route.ts";
import { rebuildState } from "../src/state.ts";
import { designScores, parseDesignVerdict, runCritique, runSessionNode } from "../src/turn.ts";
import { seedProduct } from "./product-seed.ts";

const nodes = loadNodes();
let root = "";
const put = (rel: string, data: string | Buffer) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), data);
};

/** Material 3 꼴의 좋은 토큰: 초록 주 색에서 계산한 색 역할 (오너 결정 2026-12-04: 색은 계산으로) */
const GOOD_COLOR = schemeFromSeed("#2E6B4F", "tonal_spot");
const GOOD_FONT = {
  family: "Noto Sans KR",
  headlineMedium: { size: 28, lineHeight: 36, weight: 500 },
  titleLarge: { size: 22, lineHeight: 28, weight: 500 },
  titleMedium: { size: 16, lineHeight: 24, weight: 500 },
  bodyLarge: { size: 16, lineHeight: 24, weight: 400 },
  bodyMedium: { size: 14, lineHeight: 20, weight: 400 },
  labelLarge: { size: 14, lineHeight: 20, weight: 500 },
};
const GOOD = { color: GOOD_COLOR, space: { hairline: 1, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 }, font: GOOD_FONT, radius: { extraSmall: 4, medium: 12, full: 999 } };
/** 조각 3·5 시험 프로젝트의 토큰 꼴 (흔한 기본값, 역할 이름 없음, 세 단계) */
const OLD = {
  color: { background: "#FFFFFF", text: "#111827", textMuted: "#6B7280", accent: "#2563EB", onAccent: "#FFFFFF", border: "#D1D5DB" },
  space: { hairline: 1, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, odd: 6 },
  font: { family: "Noto Sans KR", sizeSm: 14, sizeMd: 16, sizeLg: 20 },
  radius: { sm: 4, md: 8 },
};
const PARTS = ["Button", "TextField", "Text", "Banner", "AppBar", "Card", "ListItem", "IconButton"];
const RATIONALE = [
  "# 디자인 근거 기록",
  "## 주된 방향",
  "- 큰 제목 하나와 아래 고정 주요 버튼 (ref1)",
  "## 흔한 기본값 점검",
  "- 강조색: 처음 떠올린 파랑(#2563EB)은 흔한 기본값 → 브랜드 방향의 초록 계열로",
  "## 빌린 특징",
  "- 카드로 묶은 목록 ← design/references/ref2.png",
  "## 토큰 근거",
  "- color: seed #2E6B4F tonal_spot, 주 색은 브랜드 방향 「초록」, 면은 톤 세 단계 (원칙 8)",
  "- space: 4의 배수, 묶음 사이 24 (원칙 3)",
  "- font: 다섯 단계 이상, 본문 14 이상 (원칙 2, 7)",
  "- radius: 차분한 느낌이라 카드 12, 버튼은 완전히 둥긂",
  ...PARTS.map((p) => `- ${p}: 48 이상, 톤으로 층 (원칙 7, 8)`),
  "## 하지 않을 것",
  "- 그림자와 그라데이션",
].join("\n");

describe("기계 검사: 색 대비, 글자 단계·간격, 근거 기록 (조각 6)", () => {
  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-designgate-")), "proj");
    mkdirSync(root, { recursive: true });
  });

  it("WCAG 대비 계산과 #RRGGBB 읽기", () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrastRatio(parseHex("#777")!, parseHex("#FFFFFF")!)).toBeCloseTo(4.48, 2);
    expect(parseHex("#2E6B4FFF")).toEqual([46, 107, 79]);
    expect(parseHex("#2E6B4F80")).toBeNull();
    expect(parseHex("rgb(0,0,0)")).toBeNull();
  });

  it("design_contrast: Material 3 역할이 없거나 글자·바탕 대비가 4.5:1보다 낮으면 막고, 좋은 토큰은 통과", () => {
    put("design/tokens.json", JSON.stringify(OLD));
    expect(checkContrast(root)).toMatchObject({ ok: false, detail: expect.stringMatching(/Material 3 색 역할이 없습니다: primary, onPrimary/) });
    put("design/tokens.json", JSON.stringify({ ...GOOD, color: { ...GOOD_COLOR, onPrimary: "#9FD8B9", onSurfaceVariant: "#8A938C" } }));
    const low = checkContrast(root);
    expect(low.ok).toBe(false);
    expect(low.detail).toMatch(/onPrimary #9FD8B9 \/ primary #236A4C = [0-9.]+:1/);
    expect(low.detail).toMatch(/onSurfaceVariant #8A938C \/ surfaceContainerHigh/);
    put("design/tokens.json", JSON.stringify({ ...GOOD, color: { ...GOOD_COLOR, onDisabled: "#DDDDDD", disabled: "#EEEEEE" } }));
    expect(checkContrast(root)).toMatchObject({ ok: true, detail: expect.stringMatching(/Material 3 색 역할 18개가 있고 글자·바탕 짝 \d+개가 모두 4.5:1 이상/) });
  });

  it("design_scale: 글자 단계 다섯 미만, 본문 14 미만, 줄 높이 없음, 4의 배수가 아닌 간격을 막는다", () => {
    put("design/tokens.json", JSON.stringify(OLD));
    const bad = checkScale(root);
    expect(bad.ok).toBe(false);
    expect(bad.detail).toMatch(/글자 단계가 0개입니다/);
    expect(bad.detail).toMatch(/간격이 4의 배수가 아닙니다: odd 6/);
    put("design/tokens.json", JSON.stringify({ ...GOOD, font: { ...GOOD_FONT, bodySmall: { size: 12, lineHeight: 16 }, labelMedium: { size: 12 } } }));
    const more = checkScale(root).detail;
    expect(more).toMatch(/본문 글자 bodySmall가 12입니다/);
    expect(more).toMatch(/labelMedium에 줄 높이/);
    put("design/tokens.json", JSON.stringify(GOOD));
    expect(checkScale(root)).toMatchObject({ ok: true, detail: expect.stringMatching(/글자 단계 6개/) });
  });

  it("색은 계산으로: 주 색에서 Material 3 역할을 내고, 근거 기록의 seed로 다시 계산해 토큰과 견준다", () => {
    expect(GOOD_COLOR.primary).toBe("#236A4C");
    expect(Object.keys(GOOD_COLOR)).toEqual(expect.arrayContaining(["onPrimaryContainer", "surfaceContainerHigh", "onErrorContainer", "inversePrimary"]));
    expect(seedOf("- color: seed #2e6b4f vibrant, 초록")).toEqual({ seed: "#2E6B4F", variant: "vibrant" });
    expect(seedOf("- color: 초록")).toBeNull();
    expect(colorReport("#2E6B4F")).toMatch(/모든 짝이 4.5:1 이상입니다/);
    const read = (files: Record<string, string>) => (rel: string) => files[rel] ?? null;
    const tokens = JSON.stringify({ color: GOOD_COLOR });
    expect(checkSeedColors(root, read({ "design/tokens.json": tokens, "design/rationale.md": "## 토큰 근거\n- color: 초록" }))).toMatchObject({ ok: false, detail: expect.stringMatching(/주 색과 계산 방식을 적습니다/) });
    expect(checkSeedColors(root, read({ "design/tokens.json": tokens, "design/rationale.md": "- color: seed #2E6B4F tonal_spot" })).ok).toBe(true);
    const hand = JSON.stringify({ color: { ...GOOD_COLOR, primary: "#2563EB" } });
    expect(checkSeedColors(root, read({ "design/tokens.json": hand, "design/rationale.md": "- color: seed #2E6B4F tonal_spot" }))).toMatchObject({ ok: false, detail: expect.stringMatching(/primary #2563EB \(계산 #236A4C\)/) });
  });

  it("rationale_complete: 근거 기록이 없거나 칸이 비거나 묶음·부품의 근거 줄이 없거나 40줄을 넘으면 막는다", () => {
    expect(checkRationale(root)).toMatchObject({ ok: false, detail: expect.stringMatching(/근거 기록을 먼저 씁니다/) });
    put("design/rationale.md", "# 디자인 근거 기록\n## 주된 방향\n## 토큰 근거\n- color: 초록\n");
    const empty = checkRationale(root).detail;
    expect(empty).toMatch(/칸이 없습니다: ## 흔한 기본값 점검, ## 빌린 특징, ## 하지 않을 것/);
    expect(empty).toMatch(/빈 칸: ## 주된 방향/);
    expect(empty).toMatch(/근거 줄이 없는 묶음·부품: space, font, radius, Button/);
    put("design/rationale.md", `${RATIONALE}\n${Array.from({ length: 20 }, (_, i) => `- 더 ${i}`).join("\n")}`);
    expect(checkRationale(root).detail).toMatch(/4\d줄입니다 \(40줄 안\)/);
    put("design/rationale.md", RATIONALE);
    expect(checkRationale(root)).toMatchObject({ ok: true });
  });
});

describe("디자인 리뷰의 등급과 점수 (조각 6)", () => {
  it("등급 없는 예전 지적은 실패면 P1, 통과면 P3. 휴리스틱은 N03F만, 「다른 제품이 그대로 써도 되나」는 N00F·N03F만", () => {
    const old = parseDesignVerdict({ pass: false, findings: [{ file: "a", line: null, why: "x" }] })!;
    expect(old.findings[0].severity).toBe("P1");
    expect(parseDesignVerdict({ pass: true, findings: [{ file: "a", why: "x" }] })!.findings[0].severity).toBe("P3");
    const v = parseDesignVerdict({ pass: true, findings: [{ severity: "P2", file: "f", line: 1, why: "y" }], heuristics: [3, 2, null, 4, 9, 2, null, 3, 3, null], generic: false })!;
    expect(v.heuristics).toEqual([3, 2, null, 4, null, 2, null, 3, 3, null]);
    expect(designScores(v, "N03F")).toEqual({ p0: 0, p1: 0, p2: 1, p3: 0, heuristics: 17, applicable: 6, generic: false });
    expect(designScores(v, "N03W")).toEqual({ p0: 0, p1: 0, p2: 1, p3: 0 });
    expect(designScores({ ...v, generic: true }, "N00F")).toEqual({ p0: 0, p1: 0, p2: 1, p3: 0, generic: true });
  });

  describe("리뷰 세션이 매긴 등급으로 합격을 가르고 원장에 점수를 남긴다 (N03W, 각본)", () => {
    beforeAll(() => {
      root = join(mkdtempSync(join(tmpdir(), "4dd-designreview-")), "proj");
      initProject(root, { from: fixtureDir("login-app"), install: false });
      seedProduct(root);
      put("specs/login-screen/story.md", "# 스토리: login-screen (HU1)\n\n작업 유형: mobile\n\n로그인 화면\n");
      put("specs/login-screen/spec.md", "# 요구사항 스펙: 로그인 화면 (N02)\n\n## 목적\n로그인.\n\n## 요구사항\n- R10 로그인하면 환영 화면이 나온다. (P1)\n\n## 범위 밖\n- 없음\n\n## 제약\n- 없음\n\n## 물을 것\n- 없음\n");
      put("specs/login-screen/login-screen.feature", "# language: ko\n기능: 로그인 화면\n\n  @S15 @R10\n  시나리오: 로그인\n    만일 로그인하면\n    그러면 환영 화면이 보인다\n");
      writeBaseline(root, computeBaseline(root, loadConfig(root)));
      git(root, ["add", "-A"]);
      git(root, ["commit", "-q", "-m", "시험 준비"], { FOURDD_ALLOW_LOCKED: "1" });
    });

    /** 그린 세션은 states.md를 쓰고, 리뷰 세션은 차례마다 정한 답을 준다 */
    function agent(reviews: unknown[]): Adapter & { calls: TurnRequest[] } {
      const calls: TurnRequest[] = [];
      let r = 0;
      return {
        agent: "claude",
        calls,
        runTurn(req) {
          calls.push(req);
          const { events } = readEvents(req.root);
          appendEvent(req.root, nodes.version, { type: "hook_run", id: nextId(events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
          if (req.readOnly) return { ok: true, sessionId: `rev-${calls.length}`, text: "", structured: reviews[r++], minutes: 0.1, timedOut: false };
          writeFileSync(join(req.root, "specs/login-screen/states.md"), "## S15\n- 성공: 환영 화면\n- 실패: 해당 없음: 성공 시나리오\n- 빈 상태: 해당 없음: 입력 전\n- 로딩: 버튼 비활성\n- 오류: 안내 띠\n");
          return { ok: true, sessionId: req.sessionId ?? "draw-1", text: "끝", minutes: 0.1, timedOut: false };
        },
      };
    }

    it("리뷰가 통과라고 해도 P1이 있으면 실패, 지적에 등급이 붙어 다음 차례로, 원장에 등급별 수", () => {
      const a = agent([
        { pass: true, findings: [{ severity: "P1", file: "Figma S15/성공", line: null, why: "주요 버튼이 화면 위에 있어 엄지가 닿지 않습니다. 아래로 옮깁니다" }, { severity: "P3", file: "Figma S15/로딩", line: null, why: "간격 취향" }], heuristics: Array(10).fill(null), generic: null },
      ]);
      const r = runSessionNode({ root, config: loadConfig(root), nodes, nodeId: "N03W", task: null, feature: "login-screen", adapter: a });
      expect(r.passed).toBe(false);
      expect(r.summary).toContain("리뷰는 통과라고 답했지만 P0·P1 지적이 1개라 실패로 봅니다");
      expect(r.summary).toContain("- [P1] Figma S15/성공 주요 버튼이 화면 위에 있어");
      expect(r.summary).toContain("등급과 점수: P0 0 · P1 1 · P2 0 · P3 1");
      // 리뷰 세션은 디자인 출력 형식과 루브릭을 받는다
      const review = a.calls.find((c) => c.readOnly)!;
      expect(JSON.stringify(review.jsonSchema)).toContain('"severity"');
      expect(review.prompt).toContain("# 디자인 리뷰 루브릭 (4DD 하네스 공통)");
      const end = readEvents(root).events.filter((e) => e.type === "node_end").at(-1);
      expect(end?.type === "node_end" ? end.review_scores : null).toEqual({ p0: 0, p1: 1, p2: 0, p3: 1 });
      expect(end?.type === "node_end" ? end.loaded.map((l) => l.id) : []).toContain(RUBRIC_ID);
      git(root, ["checkout", "--", "."]);
    });

    it("화면 패턴: 스토리·스펙의 화면 종류에 맞는 패턴만 디자인 노드와 리뷰에 들어가고, N00F는 색 계산 명령을 받는다", () => {
      expect(screenPatterns().map((p) => p.name)).toEqual(["입력 폼", "로그인"]);
      expect(matchPatterns("앱에서 로그인하고 싶어요").map((p) => p.id)).toEqual(["harness/design/patterns/login.md"]);
      expect(matchPatterns("비밀번호 바꾸기 화면").map((p) => p.id)).toEqual(["harness/design/patterns/form.md"]);
      expect(matchPatterns("회원 목록")).toEqual([]);
      const w = buildContext({ root, nodes, nodeId: "N03W", task: null, feature: "login-screen", instruction: "instructions/N03W.review.md", readOnly: true });
      expect(w.prompt).toContain("### 화면 패턴 (하네스 공통, 이 기능에 맞는 화면 종류 1개)");
      expect(w.prompt).toContain("#### 화면 패턴: 로그인");
      expect(w.loaded.map((l) => l.id)).toContain("harness/design/patterns/login.md");
      const f = buildContext({ root, nodes, nodeId: "N00F", task: null, feature: "login-screen" });
      expect(f.prompt).toContain(`\`${COLOR_COMMAND} --seed <#RRGGBB>`);
      expect(claudeArgs({ root, prompt: "", sessionId: null, env: {}, timeoutMs: 1, figma: { level: "write", server: "figma-4dd", url: "https://x" } }, "s", false)).toContain(`Bash(${COLOR_COMMAND} *)`);
    });

    it("P2·P3만 있으면 통과하고 참고로 남는다", () => {
      const a = agent([{ pass: true, findings: [{ severity: "P2", file: "Figma S15/오류", line: null, why: "안내 띠 문구가 깁니다" }], heuristics: Array(10).fill(null), generic: null }]);
      const r = runSessionNode({ root, config: loadConfig(root), nodes, nodeId: "N03W", task: null, feature: "login-screen", adapter: a });
      expect(r.passed, r.summary).toBe(true);
      expect(r.summary).toContain("- [P2] Figma S15/오류 안내 띠 문구가 깁니다");
      const end = readEvents(root).events.filter((e) => e.type === "node_end").at(-1);
      expect(end?.type === "node_end" ? end.review_scores : null).toEqual({ p0: 0, p1: 0, p2: 1, p3: 0 });
    });

    it("N03F 리뷰는 받아 둔 프레임 이미지를 받는다 (같은 그림은 한 번)", () => {
      // 1×1 PNG (하네스가 해독하지 못하는 이미지는 세션에 넘기지 않으므로 끝까지 온전한 PNG)
      put("design/frames/S15.png", Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154780163f8f0e1c37f00097403d0ae0b435e0000000049454e44ae426082", "hex"));
      const ctx = buildContext({ root, nodes, nodeId: "N03F", task: null, feature: "login-screen", instruction: "instructions/N03F.review.md", readOnly: true });
      expect(ctx.prompt).toContain("### 프레임 이미지 (N03F가 받아 둔 끝 화면)");
      expect(ctx.prompt).toContain(`- S15: \`${join(root, "design/frames/S15.png")}\``);
      expect(ctx.images).toContain(join(root, "design/frames/S15.png"));
      // 비평만 따로 (4dd critique): 원장을 건드리지 않고 결과 파일만
      const before = readFileSync(join(root, ".4dd/events.jsonl"), "utf8");
      const c = runCritique({
        root,
        config: loadConfig(root),
        nodes,
        nodeId: "N03F",
        feature: "login-screen",
        adapter: { agent: "claude", runTurn: (req) => ({ ok: true, sessionId: "c1", text: "", structured: { pass: true, findings: [], heuristics: [2, 3, 2, 3, 2, 2, null, 2, 3, null], generic: true }, costUsd: 0.2, minutes: 0.3, timedOut: false, ...(req.env.FOURDD_NODE ? { ok: false } : {}) }) },
      });
      expect(c.scores).toEqual({ p0: 0, p1: 1, p2: 0, p3: 0, heuristics: 19, applicable: 8, generic: true });
      expect(c.summary).toMatch(/N03F 비평: 실패 · P0 0 · P1 1 · P2 0 · P3 0 · 휴리스틱 19\/32 \(8개 매김\) · 다른 제품이 그대로 써도 됨: 예/);
      expect(readFileSync(join(root, ".4dd/events.jsonl"), "utf8")).toBe(before);
      expect(JSON.parse(readFileSync(c.file, "utf8"))).toMatchObject({ node: "N03F", passed: false, harness: nodes.version });
    });
  });

  it("관문 N00F: 각본의 나쁜 토큰과 빈 근거 기록은 걸리고, 새 디자인 시스템은 세 검사를 통과", () => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-n00fgate-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    put("4dd.config.yaml", readFileSync(join(root, "4dd.config.yaml"), "utf8").replace(/commands:[\s\S]*?device:/, 'commands:\n  unit: "true"\n  acceptance: "true"\n  e2e:\n    web:\n      build: "true"\n      run_files: "true"\ndevice:'));
    const gate = () => runGate({ root, config: loadConfig(root), nodes, nodeId: "N00F", task: null, feature: "login-screen", runId: "NR1" });
    const named = (name: string) => gate().checks.find((c) => c.name === name)!;
    put("design/tokens.json", JSON.stringify(OLD));
    put("design/rationale.md", "# 디자인 근거 기록\n");
    expect(gate().passed).toBe(false);
    expect(named("design_contrast").ok).toBe(false);
    expect(named("design_scale").ok).toBe(false);
    expect(named("rationale_complete").ok).toBe(false);
    put("design/tokens.json", JSON.stringify(GOOD));
    put("design/rationale.md", RATIONALE);
    expect(named("design_contrast").ok).toBe(true);
    expect(named("design_scale").ok).toBe(true);
    expect(named("rationale_complete").ok).toBe(true);
  });
});

describe("보고서의 디자인 점수 추이와 「디자인 시스템부터」 (조각 6)", () => {
  const base = (h: string) => ({ ts: "2026-12-04T00:00:00.000Z", schema_version: 1 as const, harness: h });
  let k = 0;
  type Scores = { p0: number; p1: number; p2: number; p3: number; heuristics?: number; applicable?: number; generic?: boolean };
  const end = (node: string, h: string, result: "pass" | "fail", scores: Scores, feature = "login-screen"): LedgerEvent[] => {
    k++;
    return [
      { ...base(h), type: "node_start", id: `NR${k}`, node, task: null, feature, session: null } as LedgerEvent,
      { ...base(h), type: "node_end", id: `NR${k}`, node, task: null, feature, result, loaded: [], minutes: 0, review_scores: scores } as LedgerEvent,
    ];
  };

  it("하네스 버전별로 N03F 휴리스틱 평균과 흔한 기본값 비율을 보여 준다", () => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-designreport-")), "proj");
    mkdirSync(root, { recursive: true });
    const events = [
      ...end("N03F", "0.15.0", "fail", { p0: 0, p1: 2, p2: 1, p3: 0, heuristics: 14, applicable: 7, generic: true }),
      ...end("N03F", "0.18.0", "fail", { p0: 0, p1: 1, p2: 0, p3: 0, heuristics: 18, applicable: 7, generic: false }),
      ...end("N03F", "0.18.0", "pass", { p0: 0, p1: 0, p2: 2, p3: 1, heuristics: 22, applicable: 8, generic: false }),
      ...end("N00F", "0.18.0", "pass", { p0: 0, p1: 0, p2: 0, p3: 1, generic: false }),
    ];
    const text = renderDesignReport(root, events);
    expect(text).toContain("## 디자인 리뷰 점수 (조각 6)");
    expect(text).toContain("| 0.15.0 | N03F | 1 | 0 | 0·2·1·0 | 2.00 | 1/1 |");
    expect(text).toContain("| 0.18.0 | N03F | 2 | 1 | 0·1·2·1 | 2.67 | 0/2 |");
    expect(text).toContain("| 0.18.0 | N00F | 1 | 1 | 0·0·0·1 | - | 0/1 |");
  });

  it("브랜드 방향이 디자인 시스템이 받은 것보다 새것이면 알린다", () => {
    put("specs/product.md", "# 제품 목표\n\n## 브랜드 방향\n- 느낌: 밝은\n- 주 색: 노랑\n- 글꼴 성격: 「알아서」\n- 피할 것: 없음\n");
    const n00f = { ...base("0.18.0"), type: "node_end", id: "NR99", node: "N00F", task: null, feature: "f", result: "pass", loaded: [{ kind: "file", id: "specs/product.md#브랜드 방향", hash: "aaaaaaaaaaaa" }], minutes: 0 } as LedgerEvent;
    expect(renderDesignReport(root, [n00f])).toMatch(/브랜드 방향이 디자인 시스템보다 새것입니다 \(디자인 시스템 NR99가 받은 브랜드 방향 aaaaaaaaaaaa, 지금 [0-9a-f]{12}\)/);
  });

  it("N04 design_wrong의 다른 출발점은 N00F이고, 고르면 N00F → N03W → N03F → N04로 간다", () => {
    expect(altRoute(nodes, "N04", "design_wrong")).toBe("N00F");
    expect(altRoute(nodes, "N04", "spec_ambiguous")).toBeNull();
    const plan = (node: string, result: "pass" | "wait" = "pass") => {
      k++;
      return [
        { ...base("0.18.0"), type: "node_start", id: `NR${k}`, node, task: null, feature: "f", session: null } as LedgerEvent,
        { ...base("0.18.0"), type: "node_end", id: `NR${k}`, node, task: null, feature: "f", result, loaded: [], minutes: 0 } as LedgerEvent,
      ];
    };
    const reject = (to?: string) => ({ ...base("0.18.0"), type: "human", id: `HU${++k}`, node: "N04", task: null, kind: "reject", feature: "f", review: "RV1", cause: "design_wrong", ...(to ? { to } : {}) }) as LedgerEvent;
    const atN04 = [...plan("N01"), ...plan("N02"), ...plan("N03"), ...plan("N00F"), ...plan("N03W"), ...plan("N03F"), ...plan("N04", "wait")];
    const go = (ev: LedgerEvent[]) => decideNext(ev, nodes, "mobile", rebuildState(ev));
    expect(go([...atN04, reject()])).toEqual({ kind: "node", node: "N03F" });
    const redo = [...atN04, reject("N00F")];
    expect(go(redo)).toEqual({ kind: "node", node: "N00F" });
    expect(go([...redo, ...plan("N00F")])).toEqual({ kind: "node", node: "N03W" });
    expect(go([...redo, ...plan("N00F"), ...plan("N03W")])).toEqual({ kind: "node", node: "N03F" });
    expect(go([...redo, ...plan("N00F"), ...plan("N03W"), ...plan("N03F")])).toEqual({ kind: "node", node: "N04" });
  });

  it("N04를 통과한(패킷 0-1) 화면 기능이 있으면 디자인 시스템부터 다시 그릴 수 없다", () => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-redo-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    put("specs/login-screen/story.md", "# 스토리: login-screen (HU1)\n\n작업 유형: mobile\n\n로그인 화면\n");
    const packet = (feature: string) => ({ ...base("0.18.0"), type: "packet", id: `PK${++k}`, boundary: "0-1", feature, files: [{ path: "x", hash: "y" }], refs: ["R1"], review: "RV1" }) as LedgerEvent;
    expect(approvedScreenFeatures(root, [packet("login")])).toEqual([]); // 백엔드 기능
    expect(approvedScreenFeatures(root, [packet("login"), packet("login-screen")])).toEqual(["login-screen"]);
  });
});

describe("검토 페이지와 가린 비교 (조각 6 4단계)", () => {
  const tinyPng = (rgb: [number, number, number]) => {
    const p = new PNG({ width: 4, height: 8 });
    for (let i = 0; i < 32; i++) p.data.set([...rgb, 255], i * 4);
    return PNG.sync.write(p);
  };
  const base = { ts: "2026-12-04T00:00:00.000Z", schema_version: 1 as const, harness: "0.19.0" };
  const ran = (id: string, node: string, scores: { p0: number; p1: number; p2: number; p3: number; heuristics?: number; applicable?: number; generic?: boolean }): LedgerEvent[] => [
    { ...base, type: "node_start", id, node, task: null, feature: "login-screen", session: null } as LedgerEvent,
    { ...base, type: "node_end", id, node, task: null, feature: "login-screen", result: "pass", loaded: [], minutes: 0, review_scores: scores } as LedgerEvent,
  ];

  it("N04 페이지: 브랜드 방향(접어서), 화면 리뷰의 등급·점수, 프레임마다 등급 칩, 견본과 근거 기록, 「디자인 시스템부터」 안내", () => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-n04page-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    put("specs/product.md", `# 제품 목표\n\n## 목표\n로그인한다.\n\n## 완성 조건\n- P1 [요구사항] 로그인한다\n\n## 이미 있는 요구사항\n- P1: R1\n\n## 브랜드 방향\n- 느낌: 차분한, 믿음직한\n- 주 색: 초록 계열\n- 글꼴 성격: 「알아서」\n- 피할 것: 없음\n\n## 범위 밖\n- 없음\n\n## 물을 것\n- 없음\n`);
    put("specs/login-screen/story.md", "# 스토리: login-screen (HU1)\n\n작업 유형: mobile\n\n로그인 화면\n");
    put("specs/login-screen/spec.md", "# 요구사항 스펙: 로그인 화면 (N02)\n\n## 목적\n로그인.\n\n## 요구사항\n- R10 로그인하면 환영 화면이 나온다. (P1)\n\n## 범위 밖\n- 없음\n\n## 제약\n- 없음\n\n## 물을 것\n- 없음\n");
    put("specs/login-screen/login-screen.feature", "# language: ko\n기능: 로그인 화면\n\n  # figma: 1:2\n  @S15 @R10\n  시나리오: 로그인\n    만일 로그인하면\n    그러면 환영 화면이 보인다\n");
    put("specs/login-screen/states.md", "## S15\n- 성공: 환영\n- 실패: 해당 없음: x\n- 빈 상태: 해당 없음: x\n- 로딩: 비활성\n- 오류: 띠\n");
    put("design/frames/S15.png", tinyPng([20, 120, 90]));
    put("design/sample.png", tinyPng([200, 230, 210]));
    put("design/tokens.json", JSON.stringify(GOOD));
    put("design/rationale.md", RATIONALE);
    put("design/code-connect.json", "[]");
    put(".4dd/gates/NR901.summary.md", "N00F 리뷰 세션 통과\n- [P3] design/tokens.json 이름 취향\n");
    put(".4dd/gates/NR902.summary.md", "N03F 리뷰 세션 통과\n리뷰 세션의 참고 지적:\n- [P2] design/frames/S15.png 환영 문구가 작습니다\n- [P3] design 전체 간격 리듬\n등급과 점수: …\n");
    const events = [...ran("NR901", "N00F", { p0: 0, p1: 0, p2: 0, p3: 1, generic: false }), ...ran("NR902", "N03F", { p0: 0, p1: 0, p2: 1, p3: 1, heuristics: 22, applicable: 8, generic: false })];
    const page = (ev: LedgerEvent[]) => renderReviewPage({ root, node: nodes.nodes.N04, feature: "login-screen", id: "RV1", hash: "abcdef0123456789", files: [], events: ev });
    const html = page(events);
    expect(html).toMatch(/<details class="brand"><summary><span class="k">브랜드 방향 \(제품 목표에서 승인\)<\/span> <span class="feel">차분한<\/span>/);
    expect(html).toContain('<section class="dreview"><h2>화면 리뷰 (리뷰 세션)</h2>');
    expect(html).toContain('사용성 점수 <b>22</b>/32');
    expect(html).toContain('<span class="score good">이 제품만의 디자인</span>');
    // 프레임마다의 지적은 그 시나리오 카드에, 어느 프레임도 아닌 지적은 위에
    expect(html).toMatch(/data-card="S15"[\s\S]*<span class="sev sev-p2" title="작은 문제">P2<\/span> 환영 문구가 작습니다/);
    expect(html).toMatch(/class="dreview"[\s\S]*P3<\/span> 전체 간격 리듬/);
    // 디자인 시스템: 견본, 근거 기록, 리뷰 등급
    expect(html).toContain('<figure class="frame sample"><img src="data:image/png;base64,');
    expect(html).toContain("<b>흔한 기본값 점검</b><span>강조색: 처음 떠올린 파랑(#2563EB)은 흔한 기본값 → 브랜드 방향의 초록 계열로</span>");
    expect(html).toContain("이 프로젝트의 모든 화면이 이 색·간격·글꼴과 부품만 씁니다");
    expect(html).toContain("「디자인 시스템부터 다시」");
    // 이미 N04를 통과한 화면 기능이 있으면 그 안내가 없다
    const approved = { ...base, type: "packet", id: "PK9", boundary: "0-1", feature: "login-screen", files: [{ path: "x", hash: "y" }], refs: ["R10"], review: "RV0" } as LedgerEvent;
    expect(page([...events, approved])).not.toContain("「디자인 시스템부터 다시」");
  });

  it("가린 비교: 화면마다 A·B로 가리고 좌우를 섞으며, 열쇠로 답을 풀어 새 하네스 쪽 비율을 낸다", () => {
    const side = (name: string, rgb: [number, number, number]) => {
      const r = join(mkdtempSync(join(tmpdir(), `4dd-blind-${name}-`)), "proj");
      for (const s of ["S15", "S16", "S17"]) {
        mkdirSync(join(r, "design/frames"), { recursive: true });
        writeFileSync(join(r, "design/frames", `${s}.png`), tinyPng(rgb));
      }
      return { root: r, feature: "login-screen", harness: name === "old" ? "0.15.0" : "0.19.0" };
    };
    expect(() => parsePairs('[{"title": "x", "old": "15"}]')).toThrow(/꼴이어야/);
    const pairs = parsePairs(JSON.stringify([{ title: "처음 화면", old: "S15", new: "S16" }, { title: "비밀번호 틀림", old: "S16", new: "S17" }, { title: "환영", old: "S17", new: "S15" }]));
    const b = buildBlind({ id: "CMP1", old: side("old", [0, 0, 255]), new: side("new", [0, 128, 0]), pairs, seed: "fixed", story: "로그인 화면" });
    expect(b.html).toContain("같은 스토리 「로그인 화면」의 화면을 두 방식으로 그렸습니다");
    expect(b.html.match(/<article class="pair"/g)).toHaveLength(3);
    // 어느 쪽이 새것인지는 페이지에 없다
    expect(b.html).not.toMatch(/0\.15\.0|0\.19\.0|새 하네스|지금 하네스|"old"|"new"/);
    expect(b.key.pairs.map((p) => p.a)).toEqual(buildBlind({ id: "CMP1", old: side("old", [0, 0, 255]), new: side("new", [0, 128, 0]), pairs, seed: "fixed" }).key.pairs.map((p) => p.a));
    // 답: 모두 새 하네스 쪽을 고른 답을 열쇠로 만들어 푼다
    const allNew = b.key.pairs.map((p) => `${p.n}${p.a === "new" ? "A" : "B"}`).join(" ");
    const r = decodeBlind(b.key, `비교 CMP1 · ${allNew} · 전체: 완성 선언해도 됨 · 한마디: 새 쪽이 차분해요`);
    expect(r.newShare).toBe(1);
    expect(r.overall).toBe("ready");
    expect(r.comment).toBe("새 쪽이 차분해요");
    const chat = decodeBlind(b.key, `${b.key.pairs[0].n}${b.key.pairs[0].a === "old" ? "A" : "B"}, 전체 아직`);
    expect(chat.picks.map((p) => p.picked)).toEqual(["old", null, null]);
    expect(chat.newShare).toBe(0);
    expect(chat.overall).toBe("not_yet");
  });
});
