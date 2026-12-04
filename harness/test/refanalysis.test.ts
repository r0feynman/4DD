// 조각 6 (2026-12-04 오너 결정): 레퍼런스를 제대로 파악하기. 레퍼런스 먼저(같은 종류의 실제 앱 화면 3~5장, 주된 방향 하나),
// 레퍼런스마다 분석 카드(잴 수 있는 값은 코드), 분석 값을 시안의 디자인 값으로, 글꼴 목록, 닮음 리뷰, 좁힌 모방 규칙, 시안 페이지의 연결 표시
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeArgs, MEASURE_COMMAND } from "../src/adapters.ts";
import { analysisPath, checkDrafts, checkResearch, DRAFT_REVIEW_SCHEMA, draftPalette, FONTS_FILE, loadFonts, parseDraftReview, readAnalysis, type Draft } from "../src/drafts.ts";
import { rolePairs } from "../src/color.ts";
import { measureFile, measurePng } from "../src/measure.ts";

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
/** 바탕에 글자 띠 둘과 주 색 버튼 하나 (가로 여백 12px = 360dp 폭에서 24dp) */
function screen(bg: string, primary: string, w = 180, h = 360): Buffer {
  const p = new PNG({ width: w, height: h });
  const [b, q] = [rgb(bg), rgb(primary)];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const button = y >= h * 0.83 && y < h * 0.92 && x >= 12 && x < w - 12;
      const text = (y >= h * 0.17 && y < h * 0.2 && x >= 12 && x < w * 0.66) || (y >= h * 0.28 && y < h * 0.3 && x >= 12 && x < w * 0.83);
      p.data.set([...(button ? q : text ? [30, 30, 30] : b), 255], (y * w + x) * 4);
    }
  return PNG.sync.write(p);
}

const card = (id: string, over: Record<string, unknown> = {}) => ({
  ref: id,
  feel: { color: "흰 바탕에 파란 강조점 하나", type: "굵은 제목", shape: "모서리 12, 그림자 없음", density: "여백이 넓음", graphics: "그림 없음", voice: "해요체" },
  structure: { layout: "아래 고정 버튼", hierarchy: "제목 → 버튼", parts: "꽉 찬 버튼", states: "화면에 없음" },
  estimated: { radius_dp: 12, type_scale: [26, 16, 14], line_height: 1.5, font_kind: "기하학", list_row_dp: null },
  voice_samples: ["반가워요"],
  ...over,
});

const DIRS = { A: { bg: "#FFFFFF", primary: "#1B64DA", app: "파랑은행" }, B: { bg: "#FFF8F0", primary: "#B4530B", app: "봄볕" }, C: { bg: "#F2F4F6", primary: "#0B7A55", app: "작업대" } } as const;

describe("잴 수 있는 값 (4dd measure)", () => {
  it("바탕색, 주 색과 면적(강조점), 좌우 여백(dp), 내용 띠, 세로 화면을 잰다. 깨진 이미지는 까닭과 함께 받지 않는다 (JPEG는 jpeg.test.ts)", () => {
    const m = measurePng(screen("#FFFFFF", "#1B64DA"));
    expect(m.background).toBe("#FFFFFF");
    expect(m.primary).toMatchObject({ hex: "#1B64DA", use: "강조점" });
    expect(m.primary!.ratio).toBeGreaterThan(0.05);
    expect(m.chromatic).toBe(1);
    expect(m.side_margin_dp!.left).toBe(24);
    expect(m.content.bands).toBe(3);
    expect(m.portrait).toBe(true);
    expect(measurePng(screen("#FFFFFF", "#1B64DA", 360, 180)).portrait).toBe(false);
    // 주 색이 넓게 깔리면 「면」
    const p = new PNG({ width: 100, height: 200 });
    for (let i = 0; i < 100 * 200; i++) p.data.set([...(i < 100 * 90 ? rgb("#E8730C") : [255, 255, 255]), 255], i * 4);
    expect(measurePng(PNG.sync.write(p)).primary).toMatchObject({ use: "면" });
    const dir = mkdtempSync(join(tmpdir(), "4dd-measure-"));
    writeFileSync(join(dir, "x.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
    expect(() => measureFile(join(dir, "x.jpg"))).toThrow(/JPEG 머리에서 크기를 읽지 못했습니다/);
  });

  it("사진처럼 색이 많은 화면에서도 면적이 작은 진한 강조색(버튼)을 팔레트에 남긴다 (5차 실행에서 찾음)", () => {
    const w = 180;
    const h = 360;
    const p = new PNG({ width: w, height: h });
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        // 위쪽 2/3은 잿빛 사진처럼 여러 색 (통이 많아짐), 아래는 흰 바탕에 주황 버튼
        const photo = y < h * 0.66;
        const n = (x * 7 + y * 13) % 97;
        const px: [number, number, number] = photo ? [90 + n, 95 + ((n * 3) % 60), 80 + ((n * 5) % 70)] : y >= h * 0.8 && y < h * 0.86 && x >= 60 && x < 120 ? rgb("#FF6803") : [250, 250, 250];
        p.data.set([...px, 255], (y * w + x) * 4);
      }
    const m = measurePng(PNG.sync.write(p));
    expect(m.palette.map((c) => c.hex)).toContain("#FF6803");
  });

  it("레퍼런스 차례(Claude)는 잴 명령을 허용 명령으로 받는다", () => {
    const args = claudeArgs({ root: "/p", prompt: "", sessionId: null, env: {}, timeoutMs: 1, web: true }, "s", false);
    expect(args).toContain(`Bash(${MEASURE_COMMAND} *)`);
  });
});

describe("레퍼런스 먼저 (레퍼런스 차례의 관문)", () => {
  let root = "";
  const put = (rel: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  };
  const research = (round: number, over: (d: Record<string, unknown>) => Record<string, unknown> = (d) => d, extra: Record<string, unknown> = {}) => {
    const directions = Object.entries(DIRS).map(([id, d]) => over({
      id,
      idea: `${d.app}처럼`,
      based_on: `${id}1의 색 쓰는 법에서`,
      references: [1, 2, 3].map((i) => ({ id: `${id}${i}`, app: i === 1 ? d.app : `${d.app} ${i}`, name: `${d.app} ${i} — 로그인`, screen: "로그인", link: `https://example.com/r${round}/${id}${i}`, image: `design/drafts/r${round}/refs/${id}${i}.png`, ...(i === 1 ? { main: true } : {}) })),
    }));
    for (const [id, d] of Object.entries(DIRS))
      for (const i of [1, 2, 3]) {
        put(`design/drafts/r${round}/refs/${id}${i}.png`, screen(d.bg, d.primary));
        put(analysisPath(round, `${id}${i}`), JSON.stringify(card(`${id}${i}`)));
      }
    put(`design/drafts/r${round}/research.json`, JSON.stringify({ screen: "로그인", directions, ...extra }));
  };
  beforeEach(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-refs-")), "proj");
    mkdirSync(root, { recursive: true });
  });

  it("통과하면 잰 값을 분석 카드의 measured에 써 넣는다", () => {
    research(1);
    const r = checkResearch(root, 1);
    expect(r.detail).toMatch(/세 방향의 레퍼런스 9장, 분석 카드 9장/);
    expect(r.ok).toBe(true);
    const a = readAnalysis(root, 1, "A1").analysis!;
    expect(a.measured).toMatchObject({ background: "#FFFFFF", primary: { hex: "#1B64DA" } });
  });

  it("같은 종류의 화면 3~5장, 주된 방향 하나, 주된 앱은 시안마다 다름, 세로 화면, 이름과 형식, 분석 카드의 빈 항목, 앞 차례와 같은 레퍼런스를 막는다", () => {
    research(1);
    expect(checkResearch(root, 1).ok).toBe(true);
    research(2, (d) => {
      const refs = d.references as Record<string, unknown>[];
      if (d.id === "A") return { ...d, references: refs.slice(0, 2) };
      if (d.id === "B") return { ...d, references: refs.map((r) => ({ ...r, main: false })) };
      if (d.id === "C") return { ...d, references: refs.map((r, i) => (i === 0 ? { ...r, app: "파랑은행", main: true } : r)) };
      return d;
    });
    put("design/drafts/r2/refs/A2.png", screen("#FFFFFF", "#1B64DA", 360, 180));
    put("design/drafts/r2/refs/B2.png", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    put(analysisPath(2, "C2"), JSON.stringify(card("C2", { feel: { color: "", type: "", shape: "x", density: "x", graphics: "x", voice: "x" } })));
    put(analysisPath(2, "C3"), JSON.stringify(card("C3", { estimated: { radius_dp: 4, type_scale: [20, 14], font_kind: "멋진" } })));
    const raw = JSON.parse(readFileSync(join(root, "design/drafts/r2/research.json"), "utf8"));
    raw.directions[2].references[2].link = "https://example.com/r1/C3";
    put("design/drafts/r2/research.json", JSON.stringify(raw));
    const r = checkResearch(root, 2);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/방향 A: 레퍼런스는 같은 종류의 실제 앱 화면 3~5장입니다 \(2장\)/);
    expect(r.detail).toMatch(/방향 B: 주된 방향\(main: true\) 레퍼런스가 하나여야 합니다 \(0개\)/);
    expect(r.detail).toMatch(/방향 C와 A의 주된 방향 앱이 같습니다 \(파랑은행\)/);
    expect(r.detail).toMatch(/방향 A A2: 세로 휴대폰 화면이 아닙니다/);
    expect(r.detail).toMatch(/방향 B B2: 파일 이름이 형식과 다릅니다 \(design\/drafts\/r2\/refs\/B2\.png는 JPEG\)/);
    expect(r.detail).toMatch(/분석 카드 C2: 비어 있는 항목 색 쓰는 법, 글자 성격/);
    expect(r.detail).toMatch(/분석 카드 C3: estimated\.font_kind는 중립, 각진, 기하학, 둥근, 명조 가운데 하나입니다/);
    expect(r.detail).toMatch(/방향 C C3: 앞 차례에서 쓴 레퍼런스입니다/);
  });

  it("무료 출처로 모자라면 다시 시키지 않고 멈출 까닭(shortage)을 낸다", () => {
    research(1, (d) => d, { shortage: "로그인 화면 PNG를 시안마다 3장 찾지 못함 (B 방향 1장)" });
    const r = checkResearch(root, 1);
    expect(r).toMatchObject({ ok: false, shortage: expect.stringContaining("B 방향 1장") });
    // 묶음으로 쓴 보고도 알아본다 (요약이 있으면 요약)
    research(1, (d) => d, { shortage: { summary: "무료 출처에서 같은 종류 화면이 모자람", missing: ["A 토스: 로그인 1장"] } });
    expect(checkResearch(root, 1)).toMatchObject({ ok: false, shortage: "무료 출처에서 같은 종류 화면이 모자람" });
    research(1, (d) => d, { shortage: { missing: ["C 당근: 홈 1장"] } });
    expect(checkResearch(root, 1).shortage).toContain("C 당근: 홈 1장");
  });

  describe("시안의 디자인 값은 분석 값에서", () => {
    const FRAME = (() => {
      const p = new PNG({ width: 1080, height: 2400 });
      p.data.fill(240);
      return PNG.sync.write(p);
    })();
    const draft = (id: keyof typeof DIRS, over: Record<string, unknown> = {}, values: Record<string, unknown> = {}) => {
      const d = DIRS[id];
      for (const f of ["parts", "start", "main"]) put(`design/drafts/r1/${id}-${f}.png`, FRAME);
      const research = JSON.parse(readFileSync(join(root, "design/drafts/r1/research.json"), "utf8")) as { directions: { id: string; references: unknown[] }[] };
      put(`design/drafts/r1/${id}.json`, JSON.stringify({
        id, name: `시안 ${id}`, brand: { feel: { A: ["차분한", "믿음직한", "단정한"], B: ["밝은", "친근한", "가벼운"], C: ["또렷한", "빠른", "실용적인"] }[id], color: "색", font: "고딕", avoid: "없음" },
        seed: (values.primary as string | undefined) ?? d.primary, variant: "fidelity", why: "맞음", main: `${id}1`,
        values: { background: d.bg, primary: d.primary, primary_use: "강조점", primary_ratio: 0.07, radius_dp: 12, side_margin_dp: 24, type_scale: [26, 16, 14], font: "gothic-a1", from: { background: `${id}1`, primary: `${id}1` }, ...values },
        applied: [{ ref: `${id}1`, what: "파란 강조점", where: "로그인 버튼" }, { ref: `${id}2`, what: "굵은 제목", where: "위" }, { ref: `${id}3`, what: "넓은 여백", where: "주 화면" }],
        references: research.directions.find((x) => x.id === id)!.references,
        parts: `design/drafts/r1/${id}-parts.png`, screens: [{ title: "시작", image: `design/drafts/r1/${id}-start.png` }, { title: "주", image: `design/drafts/r1/${id}-main.png` }],
        ...over,
      }));
    };
    beforeEach(() => {
      research(1);
      expect(checkResearch(root, 1).ok).toBe(true);
    });

    it("잰 색과 같은 바탕·주 색, 목록의 글꼴, 적용한 곳 셋이면 지난다", () => {
      for (const id of ["A", "B", "C"] as const) draft(id);
      const r = checkDrafts(root, 1, ["A", "B", "C"]);
      expect(r.detail).not.toMatch(/values|applied|main/);
      expect(r.ok).toBe(true);
    });

    it("시안의 값은 지금 하네스로 다시 잰 레퍼런스와 견준다 (카드에 남은 옛 measured가 아니라)", () => {
      for (const id of ["A", "B", "C"] as const) draft(id);
      const rel = analysisPath(1, "A1");
      const card = JSON.parse(readFileSync(join(root, rel), "utf8"));
      card.measured = { ...card.measured, background: "#000000", palette: [{ hex: "#000000", ratio: 1, chroma: 0 }], primary: null };
      writeFileSync(join(root, rel), JSON.stringify(card));
      expect(checkDrafts(root, 1, ["A", "B", "C"]).ok).toBe(true);
    });

    it("주 색의 색상이 가까워도 한쪽이 어두운 바탕이면 다른 시안으로 본다", () => {
      put("design/drafts/r1/refs/C1.png", screen("#041F43", "#1B4FA0"));
      expect(checkResearch(root, 1).ok).toBe(true);
      for (const id of ["A", "B"] as const) draft(id);
      draft("C", {}, { background: "#041F43", primary: "#1B4FA0" });
      expect(checkDrafts(root, 1, ["A", "B", "C"]).detail).not.toMatch(/주 색이 비슷합니다/);
      draft("C", {}, { background: "#FFFFFF", primary: "#1B4FA0" });
      put("design/drafts/r1/refs/C1.png", screen("#FFFFFF", "#1B4FA0"));
      expect(checkResearch(root, 1).ok).toBe(true);
      expect(checkDrafts(root, 1, ["A", "B", "C"]).detail).toMatch(/시안 A\(#1B64DA\)와 C\(#1B4FA0\)의 주 색이 비슷합니다/);
    });

    it("잰 색에서 먼 색, adjust 없는 톤 바꿈, 목록에 없는 글꼴, 적용한 곳 모자람, 주된 레퍼런스가 다름, seed가 주 색과 다름을 막는다", () => {
      draft("A", { main: "A2", seed: "#123456", applied: [{ ref: "A2", what: "x", where: "y" }] }, { primary: "#E8730C", font: "pretendard" });
      draft("B", {}, { primary: "#8F3F05" });
      draft("C", {}, { primary: "#086345", adjust: "흰 글자 대비 4.5:1을 맞추려고 톤을 낮춤" });
      const r = checkDrafts(root, 1, ["A", "B", "C"]);
      expect(r.ok).toBe(false);
      expect(r.detail).toMatch(/시안 A: main은 이 방향의 주된 레퍼런스 A1입니다 \(A2\)/);
      expect(r.detail).toMatch(/시안 A: seed는 values\.primary\(#E8730C\)와 같게 둡니다/);
      expect(r.detail).toMatch(/시안 A: values\.primary #E8730C가 레퍼런스 A1에서 잰 색과 멉니다/);
      expect(r.detail).toMatch(/시안 A: values\.font는 하네스 글꼴 목록의 id 가운데 하나입니다/);
      expect(r.detail).toMatch(/시안 A: applied\(레퍼런스의 무엇을 시안의 어디에\)는 세 개 이상입니다 \(1개\)/);
      expect(r.detail).toMatch(/시안 A: 주된 레퍼런스 A1에서 적용한 곳이 applied에 없습니다/);
      expect(r.detail).toMatch(/시안 B: values\.primary #8F3F05가 레퍼런스 B1에서 잰 색과 멉니다/);
      expect(r.detail).not.toMatch(/시안 C: values\.primary/);
      expect(r.detail.split("\n").filter((l) => l.includes("시안 C"))).toEqual([]);
      expect(r.bad).toEqual(["A", "B"]);
    });
  });
});

describe("어두운 바탕의 레퍼런스 (r2 실행에서 찾음)", () => {
  it("바탕이 어두우면 어두운 바탕용 계산으로 글자 색을 채우고, 덮어쓴 주 색 위 글자는 대비가 큰 쪽을 고른다", () => {
    const d = { seed: "#102F59", variant: "fidelity", values: { background: "#041F43", primary: "#102F59" } } as unknown as Draft;
    const p = draftPalette(d)!;
    expect(p.surface).toBe("#041F43");
    expect(p.onPrimary).toBe("#FFFFFF");
    expect(rolePairs(p).filter((x) => x.ratio < 4.5)).toEqual([]);
    const light = draftPalette({ seed: "#4250AF", variant: "fidelity", values: { background: "#F6F8FD", primary: "#4250AF" } } as unknown as Draft)!;
    expect(rolePairs(light).filter((x) => x.ratio < 4.5)).toEqual([]);
  });
});

describe("글꼴 목록, 원칙, 루브릭, 리뷰 형식", () => {
  it("글꼴 다섯은 모두 OFL이고 성격이 서로 다르며, 원본 파일을 커밋과 git 해시로 고정한다", () => {
    const fonts = loadFonts();
    expect(fonts.map((f) => f.family)).toEqual(["Noto Sans KR", "IBM Plex Sans KR", "Gothic A1", "Gowun Dodum", "Gowun Batang"]);
    expect(new Set(fonts.map((f) => f.kind)).size).toBe(5);
    expect(fonts.every((f) => f.license === "OFL-1.1")).toBe(true);
    const raw = JSON.parse(readFileSync(FONTS_FILE, "utf8"));
    expect(raw.source.commit).toMatch(/^[0-9a-f]{40}$/);
    for (const f of raw.fonts) for (const file of f.files) expect(file.git_sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("원칙은 글꼴을 목록에서 고르고, 루브릭의 모방은 로고·일러스트·문구·아이콘만이며 「레퍼런스와 느낌이 다름」이 P1이다", () => {
    const principles = readFileSync(new URL("../design/principles.md", import.meta.url), "utf8");
    expect(principles).toContain("harness/design/fonts.json");
    expect(principles).not.toContain("지금은 Noto Sans KR(OFL)로 정해져 있습니다");
    const rubric = readFileSync(new URL("../design/critique-rubric.md", import.meta.url), "utf8");
    expect(rubric).toMatch(/\| 모방 \| 레퍼런스의 로고, 일러스트·캐릭터, 문구, 아이콘을 그대로 씀\. 색 조합, 배치, 여백, 둥글기 같은 스타일은 따라 해도 됨/);
    expect(rubric).toContain("| 레퍼런스와 느낌이 다름 |");
  });

  it("시안 리뷰는 항목별 닮음 대조(resemblance)를 낸다", () => {
    expect(DRAFT_REVIEW_SCHEMA.required).toContain("resemblance");
    const v = parseDraftReview({ pass: true, findings: [], pick: "a", pick_why: "맞음", resemblance: [{ draft: "a", ref: "a1", item: "color", seen: true, where: "버튼" }] }, ["A", "B", "C"]);
    expect(v).toMatchObject({ pick: "A", resemblance: [{ draft: "A", ref: "A1", item: "color", seen: true }] });
  });
});
