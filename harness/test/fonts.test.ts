// 조각 6 글꼴과 고른 시안의 색 (2026-12-05): 글꼴 목록의 파일을 해시로 확인해 앱에 넣고, 디자인 시스템의 색은 고른 시안의 분석 값으로 덮어쓸 수 있다
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeArgs, FONT_COMMAND } from "../src/adapters.ts";
import { checkSeedColors, colorReport, overridesOf, paletteWithOverrides, rolePairs } from "../src/color.ts";
import { fetchFont, fontCatalog, type FontCatalog } from "../src/fonts.ts";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe("글꼴 넣기 (4dd font fetch)", () => {
  const regular = Buffer.from("가짜 글꼴 400");
  const bold = Buffer.from("가짜 글꼴 700");
  const catalog: FontCatalog = {
    source: { raw: "https://raw.example/" },
    fonts: [{ id: "test-sans", family: "Test Sans", kind: "중립", license: "OFL-1.1", license_file: "ofl/test/OFL.txt", app: [
      { weight: 400, file: "TestSans-400.ttf", font_name: "TestSans-400", url: "https://fonts.example/400.ttf", sha256: sha(regular), bytes: regular.length },
      { weight: 700, file: "TestSans-700.ttf", font_name: "TestSans-700", url: "https://fonts.example/700.ttf", sha256: sha(bold), bytes: bold.length },
    ] }],
  };
  const files: Record<string, Buffer> = { "https://fonts.example/400.ttf": regular, "https://fonts.example/700.ttf": bold, "https://raw.example/ofl/test/OFL.txt": Buffer.from("SIL Open Font License") };

  it("굵기별 파일을 받아 해시를 확인하고 앱 폴더에 두며, 이미 같은 파일이 있으면 받지 않는다", () => {
    const root = mkdtempSync(join(tmpdir(), "4dd-font-"));
    const got: string[] = [];
    const get = (u: string) => (got.push(u), files[u]);
    const r = fetchFont(root, "test-sans", undefined, get, catalog);
    expect(r.files.map((f) => [f.file, f.font_name, f.fetched])).toEqual([["mobile/assets/fonts/TestSans-400.ttf", "TestSans-400", true], ["mobile/assets/fonts/TestSans-700.ttf", "TestSans-700", true]]);
    expect(readFileSync(join(root, "mobile/assets/fonts/TestSans-700.ttf"))).toEqual(bold);
    expect(readFileSync(join(root, r.license), "utf8")).toContain("Open Font License");
    got.length = 0;
    expect(fetchFont(root, "test-sans", undefined, get, catalog).files.every((f) => !f.fetched)).toBe(true);
    expect(got).toEqual([]);
  });

  it("해시가 다르면 쓰지 않고 멈추며, 목록에 없는 글꼴은 받지 않는다", () => {
    const root = mkdtempSync(join(tmpdir(), "4dd-font-"));
    expect(() => fetchFont(root, "test-sans", undefined, () => Buffer.from("바뀐 파일"), catalog)).toThrow(/해시가 목록과 다릅니다/);
    expect(existsSync(join(root, "mobile/assets/fonts/TestSans-400.ttf"))).toBe(false);
    expect(() => fetchFont(root, "pretendard", undefined, () => Buffer.from(""), catalog)).toThrow(/목록에 없는 글꼴/);
  });

  it("하네스 글꼴 목록의 앱 파일은 모두 Google Fonts 주소와 sha256으로 고정되어 있고, 디자인 세션(Claude)이 명령을 쓸 수 있다", () => {
    for (const f of fontCatalog().fonts) {
      expect(f.app.length).toBeGreaterThan(0);
      for (const a of f.app) {
        expect(a.url).toMatch(/^https:\/\/fonts\.gstatic\.com\/s\//);
        expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
      }
    }
    const args = claudeArgs({ root: "/p", prompt: "", sessionId: null, env: {}, timeoutMs: 1, figma: { level: "write", server: "figma-4dd", url: "https://mcp.figma.com/mcp" } }, "s", false);
    expect(args).toContain(`Bash(${FONT_COMMAND} *)`);
  });
});

describe("고른 시안의 분석 값으로 덮어쓴 색 (design_contrast)", () => {
  const put = (root: string, rel: string, text: string) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  const chosen = { ref: "r5/A", seed: "#FEE500", variant: "fidelity", primary: "#FEE500", background: "#FEFEFE" };
  const line = "- color: seed #FEE500 fidelity · 덮어씀 primary #FEE500, surface #FEFEFE (고른 시안 r5/A)";

  it("덮어쓴 값은 고른 시안의 값과 같아야 하고, 나머지 역할은 계산값 그대로다", () => {
    expect(overridesOf(line)).toEqual({ primary: "#FEE500", surface: "#FEFEFE" });
    const palette = paletteWithOverrides("#FEE500", "fidelity", { primary: "#FEE500", surface: "#FEFEFE" });
    expect(palette.onPrimary).not.toBe("#FFFFFF");
    expect(rolePairs(palette).filter((p) => p.ratio < 4.5)).toEqual([]);
    expect(colorReport("#FEE500", "fidelity", { primary: "#FEE500", surface: "#FEFEFE" })).toContain("덮어씀 primary #FEE500, surface #FEFEFE");
    const root = mkdtempSync(join(tmpdir(), "4dd-seed-"));
    put(root, "design/rationale.md", `# 디자인 근거 기록\n## 토큰 근거\n${line}\n`);
    put(root, "design/tokens.json", JSON.stringify({ color: palette }));
    const read = (rel: string) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null);
    expect(checkSeedColors(root, read, chosen)).toMatchObject({ ok: true });
    expect(checkSeedColors(root, read, { ...chosen, primary: "#FFD400" }).detail).toMatch(/덮어쓴 primary #FEE500가 고른 시안 r5\/A의 주 색 #FFD400과 다릅니다/);
    expect(checkSeedColors(root, read, null).detail).toMatch(/고른 시안이 없습니다/);
    put(root, "design/tokens.json", JSON.stringify({ color: { ...palette, secondaryContainer: "#123456" } }));
    expect(checkSeedColors(root, read, chosen).detail).toMatch(/secondaryContainer #123456/);
  });
});
