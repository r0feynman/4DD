// 조각 6 (2026-12-04 오너 결정 「JPEG만 허용」): 디자인 레퍼런스로 JPEG도 읽는다. jpeg-js 0.4.4(BSD-3-Clause, 순수 JS)로
// 4dd measure, 세션에 넘길 때 줄이기(긴 변 720), 레퍼런스 차례 관문, Codex --image 경로가 JPEG를 PNG와 같게 다룬다.
// 열지 못하거나 너무 큰 이미지는 건너뛰고 원장 loaded에 까닭(skipped)을 남긴다.
// 픽스처는 직접 그린 단색·도형뿐이다: test/images/screen-progressive.jpg(libjpeg 진행형 4:2:0, 흰 바탕·글자 띠 둘·파란 버튼)와 테스트가 jpeg-js로 만든 그림
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "jpeg-js";
import { PNG } from "pngjs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { codexArgs, type Adapter, type TurnRequest, type TurnResult } from "../src/adapters.ts";
import type { Loaded } from "../src/context.ts";
import { decodeImage, imageSize, MAX_IMAGE_BYTES, nameFitsFormat, passImages, REDUCED_DIR, sessionImage } from "../src/designref.ts";
import { analysisPath, checkResearch, readAnalysis, roundDir } from "../src/drafts.ts";
import { fixtureDir, initProject } from "../src/init.ts";
import { appendEvent, nextId, readEvents } from "../src/ledger.ts";
import { deltaE, hexLab, measureFile, measurePng } from "../src/measure.ts";
import { loadNodes } from "../src/nodes.ts";
import { tellProduct } from "../src/po.ts";
import { runLoop } from "../src/run.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "src", "cli.ts");
const FIXTURE = join(HERE, "images", "screen-progressive.jpg");
const nodes = loadNodes();

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
/** 바탕에 글자 띠 둘과 주 색 버튼 하나 (가로 여백 = 폭의 1/15 = 360dp 폭에서 24dp). RGBA */
function drawScreen(bg: string, primary: string, w = 180, h = 360): Buffer {
  const data = Buffer.alloc(w * h * 4);
  const [b, q] = [rgb(bg), rgb(primary)];
  const m = Math.round(w / 15);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const button = y >= h * 0.83 && y < h * 0.92 && x >= m && x < w - m;
      const text = (y >= h * 0.17 && y < h * 0.2 && x >= m && x < w * 0.66) || (y >= h * 0.28 && y < h * 0.3 && x >= m && x < w * 0.83);
      data.set([...(button ? q : text ? [30, 30, 30] : b), 255], (y * w + x) * 4);
    }
  return data;
}
const jpegOf = (rgba: Buffer, w: number, h: number, quality = 90) => encode({ width: w, height: h, data: rgba }, quality).data;
const pngOf = (rgba: Buffer, w: number, h: number) => {
  const p = new PNG({ width: w, height: h });
  rgba.copy(p.data);
  return PNG.sync.write(p);
};
const screenJpeg = (bg: string, primary: string, w = 180, h = 360) => jpegOf(drawScreen(bg, primary, w, h), w, h);
const screenPng = (bg: string, primary: string, w = 180, h = 360) => pngOf(drawScreen(bg, primary, w, h), w, h);
const de = (a: string, b: string) => deltaE(hexLab(a)!, hexLab(b)!);

/** 깨진 JPEG들: 머리만, 잘림, 데이터 자리에 쓰레기 */
const HEADER_ONLY = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0, 0, 0, 0]);
const truncated = () => readFileSync(FIXTURE).subarray(0, 1200);
const garbage = () => {
  const ok = screenJpeg("#FFFFFF", "#1B64DA", 16, 32);
  return Buffer.concat([ok.subarray(0, ok.length - 40), Buffer.alloc(40, 0x55)]);
};
/** 머리(SOF)의 크기만 8000×8000으로 고친 작은 JPEG: 해독하기 전에 막아야 함 */
const hugeHeader = () => {
  const b = Buffer.from(screenJpeg("#FFFFFF", "#1B64DA", 16, 32));
  const sof = b.indexOf(Buffer.from([0xff, 0xc0]));
  b.writeUInt16BE(8000, sof + 5);
  b.writeUInt16BE(8000, sof + 7);
  return b;
};

let dir = "";
const put = (rel: string, data: string | Buffer) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), data);
  return rel;
};
beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "4dd-jpeg-")), "proj");
  mkdirSync(dir, { recursive: true });
});

describe("JPEG 해독 (jpeg-js 0.4.4)", () => {
  it("libjpeg 진행형 4:2:0 픽스처와 jpeg-js 기본형 JPEG를 RGBA로 푼다. 크기는 해독 전에 머리에서 읽는다", () => {
    const fx = readFileSync(FIXTURE);
    expect(imageSize(fx)).toEqual({ width: 180, height: 360 });
    const img = decodeImage(fx);
    expect([img.width, img.height, img.data.length]).toEqual([180, 360, 180 * 360 * 4]);
    const at = (x: number, y: number) => [...img.data.subarray((y * 180 + x) * 4, (y * 180 + x) * 4 + 4)];
    // 바탕은 흰색, 버튼 한가운데는 파랑 (#1B64DA), 알파는 255
    expect(at(5, 5)).toEqual([255, 255, 255, 255]);
    const [r, g, b, a] = at(90, 315);
    expect(de(`#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`, "#1B64DA")).toBeLessThan(3);
    expect(a).toBe(255);
    const base = screenJpeg("#FFF8F0", "#B4530B", 90, 200);
    expect(imageSize(base)).toEqual({ width: 90, height: 200 });
    expect(decodeImage(base)).toMatchObject({ width: 90, height: 200 });
    // PNG도 같은 길로
    expect(imageSize(screenPng("#FFFFFF", "#1B64DA", 30, 60))).toEqual({ width: 30, height: 60 });
    expect(decodeImage(screenPng("#FFFFFF", "#1B64DA", 30, 60))).toMatchObject({ width: 30, height: 60 });
  });
});

describe("4dd measure: JPEG를 PNG와 같게 잰다", () => {
  it("같은 그림의 PNG와 JPEG(진행형 픽스처, jpeg-js 기본형)에서 바탕, 주 색과 쓰임, 여백, 띠, 세로 화면이 같다", () => {
    const png = measurePng(screenPng("#FFFFFF", "#1B64DA"));
    for (const file of [FIXTURE, join(dir, put("a.jpg", screenJpeg("#FFFFFF", "#1B64DA")))]) {
      const m = measureFile(file);
      expect(de(m.background, png.background)).toBeLessThan(2);
      expect(m.primary?.use).toBe(png.primary?.use);
      expect(de(m.primary!.hex, png.primary!.hex)).toBeLessThan(3);
      expect(Math.abs(m.primary!.ratio - png.primary!.ratio)).toBeLessThan(0.01);
      expect(m.chromatic).toBe(png.chromatic);
      expect(m.side_margin_dp).toEqual(png.side_margin_dp);
      expect(m.content.bands).toBe(png.content.bands);
      expect(m.portrait).toBe(true);
    }
    // 주 색이 넓게 깔린 JPEG는 「면」
    const w = 100;
    const h = 200;
    const flat = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) flat.set([...(i < w * 90 ? rgb("#E8730C") : [255, 255, 255]), 255], i * 4);
    expect(measureFile(join(dir, put("flat.jpg", jpegOf(flat, w, h)))).primary).toMatchObject({ use: "면" });
  });

  it("명령: JPEG를 재고, 이름이 형식과 다르면(JPEG를 .png로) 1로 끝낸다. WebP, 깨진 JPEG, 너무 큰 머리는 까닭과 함께 1", () => {
    const run = (rel: string) => spawnSync("node", [CLI, "measure", "--image", join(dir, rel)], { encoding: "utf8", env: { ...process.env, FOURDD_NODE: "" } });
    const ok = run(put("A1.jpg", screenJpeg("#FFFFFF", "#1B64DA")));
    expect(ok.status, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ background: "#FFFFFF", primary: { use: "강조점" }, portrait: true });
    const misnamed = run(put("A2.png", screenJpeg("#FFFFFF", "#1B64DA")));
    expect(misnamed.status).toBe(1);
    expect(misnamed.stderr).toMatch(/파일 이름이 형식과 다릅니다 \(.*A2\.png는 JPEG\)\. 끝을 \.jpg로 다시 받습니다/);
    const webp = run(put("A3.webp", Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "latin1")));
    expect([webp.status, webp.stderr]).toEqual([1, expect.stringMatching(/WebP는 열지 않습니다/)]);
    expect(run(put("A4.jpg", truncated())).stderr).toMatch(/JPEG을 해독하지 못했습니다/);
    expect(run(put("A5.jpg", hugeHeader())).stderr).toMatch(/크기 8000×8000: 너무 커서 열지 않습니다 \(25MP까지\)/);
    expect(nameFitsFormat("x/A1.JPEG", "jpg")).toBe(true);
    expect(nameFitsFormat("x/A1.png", "jpg")).toBe(false);
  });
});

describe("세션에 넘길 이미지: JPEG도 긴 변 720으로 줄인다", () => {
  it("큰 JPEG는 줄인 PNG 사본(.4dd/shots/refs/<원본 해시>-720.png), 같은 원본이면 다시 만들지 않고, 작은 JPEG는 원본 그대로", () => {
    const big = put("design/references/ref1.jpg", screenJpeg("#FFFFFF", "#1B64DA", 900, 2000));
    const img = sessionImage(dir, big);
    expect(img).toMatchObject({ file: big, reduced: true });
    expect(img.skipped).toBeUndefined();
    expect(img.path).toBe(join(dir, REDUCED_DIR, `${img.hash}-720.png`));
    const small = PNG.sync.read(readFileSync(img.path));
    expect([small.width, small.height]).toEqual([324, 720]);
    // 줄여도 색과 배치는 그대로 (버튼의 파랑)
    const i = (Math.round(720 * 0.875) * 324 + 162) * 4;
    expect(de(`#${[...small.data.subarray(i, i + 3)].map((v) => v.toString(16).padStart(2, "0")).join("")}`, "#1B64DA")).toBeLessThan(4);
    // 같은 원본이면 사본을 다시 쓰지 않는다
    writeFileSync(img.path, Buffer.from("cached"));
    expect(sessionImage(dir, big).path).toBe(img.path);
    expect(readFileSync(img.path, "utf8")).toBe("cached");
    const fit = put("design/references/ref2.jpg", readFileSync(FIXTURE));
    expect(sessionImage(dir, fit)).toMatchObject({ path: join(dir, fit), reduced: false });
  });

  it("Codex에는 줄인 사본을 --image로 넘긴다 (PNG와 같은 길)", () => {
    const loaded: Loaded[] = [];
    const paths = passImages(dir, [put("design/drafts/r1/refs/A1.jpg", screenJpeg("#FFFFFF", "#1B64DA", 540, 1080)), put("design/drafts/r1/refs/A2.png", screenPng("#FFFFFF", "#1B64DA", 540, 1080))], loaded);
    expect(paths).toEqual([expect.stringMatching(/\.4dd\/shots\/refs\/[0-9a-f]{12}-720\.png$/), expect.stringMatching(/\.4dd\/shots\/refs\/[0-9a-f]{12}-720\.png$/)]);
    expect(loaded).toEqual([]);
    const args = codexArgs({ root: dir, prompt: "x", sessionId: null, env: {}, timeoutMs: 1000, images: paths }, null);
    expect(args.slice(0, 3)).toEqual(["exec", `--image=${paths[0]}`, `--image=${paths[1]}`]);
  });
});

describe("열지 못하거나 너무 큰 이미지는 건너뛰고 원장에 까닭을 남긴다", () => {
  it("깨진 JPEG(머리만, 잘림, 쓰레기 데이터), 머리의 크기가 너무 큼, 바이트가 너무 큼, 이미지가 아님은 넘기지 않는다. WebP는 그대로", () => {
    const skip = (rel: string, data: Buffer) => sessionImage(dir, put(rel, data)).skipped;
    expect(skip("r/1.jpg", HEADER_ONLY)).toMatch(/^JPEG 머리에서 크기를 읽지 못했습니다 \(깨진 파일\)$/);
    expect(skip("r/2.jpg", truncated())).toMatch(/^JPEG을 해독하지 못했습니다: /);
    expect(skip("r/3.jpg", garbage())).toMatch(/^JPEG을 해독하지 못했습니다: /);
    expect(skip("r/4.jpg", hugeHeader())).toBe("크기 8000×8000: 너무 커서 열지 않습니다 (25MP까지)");
    const heavy = Buffer.alloc(MAX_IMAGE_BYTES + 1);
    HEADER_ONLY.copy(heavy);
    expect(skip("r/5.jpg", heavy)).toMatch(/^10\.0MB로 커서 열지 않습니다 \(10MB까지\)$/);
    expect(skip("r/6.png", Buffer.from("<html>not an image</html>"))).toMatch(/^이미지가 아닙니다/);
    expect(skip("r/7.png", Buffer.concat([screenPng("#FFFFFF", "#1B64DA").subarray(0, 60)]))).toMatch(/^PNG를 해독하지 못했습니다: /);
    const webp = sessionImage(dir, put("r/8.webp", Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "latin1")));
    expect(webp).toMatchObject({ reduced: false, path: join(dir, "r/8.webp") });
    expect(webp.skipped).toBeUndefined();
    // 줄인 사본을 만들지 않았다
    expect(existsSync(join(dir, REDUCED_DIR))).toBe(false);
    expect(() => measureFile(join(dir, "r/2.jpg"))).toThrow(/JPEG을 해독하지 못했습니다/);
    expect(() => measureFile(join(dir, "r/5.jpg"))).toThrow(/10\.0MB로 커서 열지 않습니다/);
  });

  it("passImages는 넘길 경로만 내고 loaded에 까닭을 남기며, 원장 node_end가 그 줄(skipped)을 받는다", () => {
    const good = put("design/drafts/r1/refs/B1.jpg", readFileSync(FIXTURE));
    const bad = put("design/drafts/r1/refs/B2.jpg", truncated());
    const loaded: Loaded[] = [];
    expect(passImages(dir, [good, bad], loaded)).toEqual([join(dir, good)]);
    expect(loaded).toEqual([{ kind: "file", id: bad, hash: expect.stringMatching(/^[0-9a-f]{12}$/), skipped: expect.stringMatching(/^JPEG을 해독하지 못했습니다/) }]);
    appendEvent(dir, nodes.version, { type: "node_end", id: nextId(readEvents(dir).events, "NR"), node: "N00F", task: null, result: "fail", loaded, minutes: 0, part: "drafts", round: 1 });
    const end = readEvents(dir).events.at(-1);
    expect(end?.type === "node_end" ? end.loaded : []).toEqual(loaded);
  });
});

describe("레퍼런스 차례 관문: JPEG 레퍼런스", () => {
  const DIRS = { A: { bg: "#FFFFFF", primary: "#1B64DA", app: "파랑은행" }, B: { bg: "#FFF8F0", primary: "#B4530B", app: "봄볕" }, C: { bg: "#F2F4F6", primary: "#0B7A55", app: "작업대" } } as const;
  const card = (id: string) => ({
    ref: id,
    feel: { color: "흰 바탕에 파란 강조점 하나", type: "굵은 제목", shape: "모서리 12, 그림자 없음", density: "여백이 넓음", graphics: "그림 없음", voice: "해요체" },
    structure: { layout: "아래 고정 버튼", hierarchy: "제목 → 버튼", parts: "꽉 찬 버튼", states: "화면에 없음" },
    estimated: { radius_dp: 12, type_scale: [26, 16, 14], line_height: 1.5, font_kind: "기하학", list_row_dp: null },
    voice_samples: ["반가워요"],
  });
  /** 방향마다 3장: 1·2번은 앱 마켓 JPEG, 3번은 오픈소스 앱 PNG (섞어도 됨) */
  const research = (name: (id: string, i: number) => string = (id, i) => `${id}${i}.${i < 3 ? "jpg" : "png"}`) => {
    const directions = Object.entries(DIRS).map(([id, d]) => ({
      id,
      idea: `${d.app}처럼`,
      based_on: `${id}1의 색 쓰는 법에서`,
      references: [1, 2, 3].map((i) => ({ id: `${id}${i}`, app: i === 1 ? d.app : `${d.app} ${i}`, name: `${d.app} ${i} — 로그인`, screen: "로그인", link: `https://example.com/${id}${i}`, image: `${roundDir(1)}/refs/${name(id, i)}`, ...(i === 1 ? { main: true } : {}) })),
    }));
    for (const [id, d] of Object.entries(DIRS))
      for (const i of [1, 2, 3]) {
        put(`${roundDir(1)}/refs/${name(id, i)}`, i < 3 ? screenJpeg(d.bg, d.primary, 360, 720) : screenPng(d.bg, d.primary));
        put(analysisPath(1, `${id}${i}`), JSON.stringify(card(`${id}${i}`)));
      }
    put(`${roundDir(1)}/research.json`, JSON.stringify({ screen: "로그인", directions }));
  };

  it("JPEG 레퍼런스를 재어 분석 카드의 measured에 써 넣는다 (오픈소스 앱 PNG와 섞어도 됨)", () => {
    research();
    const r = checkResearch(dir, 1);
    expect(r.detail).toMatch(/세 방향의 레퍼런스 9장, 분석 카드 9장/);
    expect(r).toMatchObject({ ok: true, skipped: [] });
    const a = readAnalysis(dir, 1, "B1").analysis!;
    expect(a.measured).toMatchObject({ size: { width: 360, height: 720 }, primary: { use: "강조점" }, side_margin_dp: { left: 24, right: 24 } });
    expect(de(a.measured!.background, "#FFF8F0")).toBeLessThan(2);
    expect(de(a.measured!.primary!.hex, "#B4530B")).toBeLessThan(3);
  });

  it("이름이 형식과 다르면(JPEG를 .png로) 막고, 재지 못한 JPEG는 건너뛰며 까닭을 낸다 (원장 loaded로 감)", () => {
    research((id, i) => (id === "A" && i === 2 ? "A2.png" : `${id}${i}.${i < 3 ? "jpg" : "png"}`));
    put(`${roundDir(1)}/refs/B2.jpg`, truncated());
    put(`${roundDir(1)}/refs/C2.jpg`, hugeHeader());
    const r = checkResearch(dir, 1);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/방향 A A2: 파일 이름이 형식과 다릅니다 \(design\/drafts\/r1\/refs\/A2\.png는 JPEG\)\. 끝을 \.jpg로 받습니다/);
    expect(r.detail).toMatch(/방향 B B2: 재지 못해 건너뜀: JPEG을 해독하지 못했습니다: .*\(design\/drafts\/r1\/refs\/B2\.jpg\)\. PNG나 JPEG 화면 스크린샷으로 바꿔 받습니다/);
    expect(r.detail).toMatch(/방향 C C2: 재지 못해 건너뜀: 크기 8000×8000: 너무 커서 열지 않습니다/);
    expect(r.skipped).toEqual([
      { file: `${roundDir(1)}/refs/B2.jpg`, reason: expect.stringMatching(/^관문이 재지 못함: JPEG을 해독하지 못했습니다/) },
      { file: `${roundDir(1)}/refs/C2.jpg`, reason: "관문이 재지 못함: 크기 8000×8000: 너무 커서 열지 않습니다 (25MP까지)" },
    ]);
    // 재지 못한 레퍼런스의 분석 카드에는 잰 값을 써 넣지 않는다
    expect(readAnalysis(dir, 1, "B2").analysis!.measured).toBeUndefined();
    expect(readAnalysis(dir, 1, "B1").analysis!.measured).toBeDefined();
  });
});

describe("레퍼런스 차례 지시문", () => {
  it("앱 마켓 공개 스크린샷(JPEG)도 받되 홍보 배너·큰 문구·기기 테두리는 거르고, 같은 종류의 화면을 먼저, 모자라면 오픈소스 PNG와 섞는다", () => {
    const text = readFileSync(join(HERE, "..", "nodes", "instructions", "N00F.research.md"), "utf8");
    expect(text).toContain("**PNG나 JPEG만** 받습니다");
    expect(text).toContain("JPEG는 `-o <폴더>/refs/<ID>.jpg`");
    expect(text).toMatch(/거르는 것: 홍보 배너, 화면 위나 옆에 큰 홍보 문구가 얹힌 것, 기기 테두리\(휴대폰 틀\)/);
    expect(text).toContain("**실제 앱 화면이 그대로 보이는 것만** 씁니다");
    expect(text).toContain("그리려는 화면 종류(이 제품은 로그인)와 같은 종류의 화면을 먼저 고릅니다");
    expect(text).toContain("F-Droid·GitHub 오픈소스 앱의 PNG 스크린샷 등과 섞어도 됩니다");
    expect(text).not.toContain("PNG만");
  });
});

describe("시안 차례까지 (각본): 앱 마켓 JPEG 레퍼런스가 줄인 사본으로 디자인 세션에 간다", () => {
  const PRODUCT = `# 제품 목표\n\n## 목표\n사용자가 회원 가입하고 로그인할 수 있다.\n\n## 완성 조건\n- P1 [요구사항] 사용자가 회원 가입하고 로그인할 수 있다\n\n## 이미 있는 요구사항\n- P1: R1, R2, R3, R4, R5, R6, R7, R8, R9\n\n## 브랜드 방향\n- 시안에서 고름\n\n## 범위 밖\n- 없음\n\n## 물을 것\n- 없음\n`;
  const FRAME = (() => {
    const p = new PNG({ width: 1080, height: 2400 });
    p.data.fill(240);
    return PNG.sync.write(p);
  })();
  const D: Record<string, { idea: string; seed: string; bg: string; feel: string[]; app: string; font: string }> = {
    A: { idea: "차분하고 믿음직한", seed: "#2E6B4F", bg: "#FFFFFF", feel: ["차분한", "믿음직한", "단정한"], app: "숲은행", font: "noto-sans-kr" },
    B: { idea: "밝고 친근한", seed: "#6A2BD9", bg: "#FFF8F0", feel: ["밝은", "친근한", "가벼운"], app: "봄볕일기", font: "gowun-dodum" },
    C: { idea: "또렷한 도구", seed: "#B23A0A", bg: "#F4F6F8", feel: ["또렷한", "빠른", "실용적인"], app: "작업대", font: "ibm-plex-sans-kr" },
  };
  const card = (id: string) => ({
    ref: id,
    feel: { color: "흰 바탕에 주 색 하나를 버튼에만", type: "굵은 제목과 보통 본문", shape: "모서리 8 정도, 그림자 없음", density: "요소가 적고 여백이 넓음", graphics: "그림 없음", voice: "해요체, 짧은 문장" },
    structure: { layout: "위에 제목, 가운데 입력, 아래 고정 버튼", hierarchy: "제목 → 입력 → 버튼", parts: "선 입력칸, 꽉 찬 버튼", states: "화면에 없음" },
    estimated: { radius_dp: 8, type_scale: [24, 16, 14], line_height: 1.5, font_kind: "중립", list_row_dp: null },
    voice_samples: ["반가워요"],
  });
  const calls: TurnRequest[] = [];
  let root = "";
  let webTurns = 0;
  const write = (rel: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  };
  /** 각본 에이전트: 레퍼런스는 방향마다 앱 마켓 JPEG 둘(긴 변 1600)과 오픈소스 PNG 하나. 첫 차례는 B2를 잘린 JPEG로 받음 */
  const agent: Adapter = {
    agent: "claude",
    runTurn(req: TurnRequest): TurnResult {
      calls.push(req);
      if (req.sessionId === null) appendEvent(req.root, nodes.version, { type: "hook_run", id: nextId(readEvents(req.root).events, "HR"), hook: "claude.session_start", check: "session", run: req.env.FOURDD_NODE_RUN, result: "allowed" });
      const ok = (extra: Partial<TurnResult> = {}): TurnResult => ({ ok: true, sessionId: req.sessionId ?? `s-${calls.length}`, text: "끝", costUsd: 0.1, minutes: 0.1, turns: 1, timedOut: false, ...extra });
      if (req.env.FOURDD_NODE === "N00") {
        write("specs/product.md", PRODUCT);
        return ok();
      }
      if (req.web) {
        const directions = Object.entries(D).map(([id, d]) => ({
          id,
          idea: d.idea,
          based_on: `${id}1의 바탕과 주 색에서`,
          references: [1, 2, 3].map((i) => ({ id: `${id}${i}`, app: i === 1 ? d.app : `${d.app} 친구 ${i}`, name: `${id} 레퍼런스 ${i}`, screen: "로그인", link: `https://example.com/${id}${i}`, image: `${roundDir(1)}/refs/${id}${i}.${i < 3 ? "jpg" : "png"}`, ...(i === 1 ? { main: true } : {}) })),
        }));
        for (const [id, d] of Object.entries(D))
          for (const i of [1, 2, 3]) {
            write(`${roundDir(1)}/refs/${id}${i}.${i < 3 ? "jpg" : "png"}`, i < 3 ? screenJpeg(d.bg, d.seed, 800, 1600) : screenPng(d.bg, d.seed));
            write(analysisPath(1, `${id}${i}`), JSON.stringify(card(`${id}${i}`)));
          }
        if (++webTurns === 1) write(`${roundDir(1)}/refs/B2.jpg`, truncated());
        write(`${roundDir(1)}/research.json`, JSON.stringify({ screen: "로그인", directions }));
        return ok();
      }
      if (req.readOnly) return ok({ structured: { pass: true, findings: [], pick: "A", pick_why: "맞음", resemblance: [] } });
      const m = /`(design\/drafts\/r\d+\/)([A-C])\.json`/.exec(req.prompt);
      if (m) {
        const [, folder, id] = m;
        const d = D[id];
        for (const f of ["parts", "start", "main"]) write(`${folder}${id}-${f}.png`, FRAME);
        const research = JSON.parse(readFileSync(join(root, roundDir(1), "research.json"), "utf8")) as { directions: { id: string; references: unknown[] }[] };
        const values = { background: d.bg, primary: d.seed, primary_use: "강조점", primary_ratio: 0.07, radius_dp: 8, side_margin_dp: 16, type_scale: [24, 16, 14], font: d.font, from: { background: `${id}1`, primary: `${id}1`, radius_dp: `${id}2`, font: `${id}1` } };
        const applied = [{ ref: `${id}1`, what: "바탕과 주 색 버튼", where: "시작 화면 아래" }, { ref: `${id}2`, what: "굵은 제목", where: "시작 화면 위" }, { ref: `${id}3`, what: "넓은 여백", where: "주 화면" }];
        write(`${folder}${id}.json`, JSON.stringify({ id, name: `${d.idea} 시안`, brand: { feel: d.feel, color: `${d.idea} 색`, font: "둥근 고딕", avoid: "그라데이션" }, seed: d.seed, variant: "fidelity", why: "제품에 맞음", main: `${id}1`, values, applied, references: research.directions.find((x) => x.id === id)!.references, parts: `${folder}${id}-parts.png`, screens: [{ title: "시작 화면 (로그인)", image: `${folder}${id}-start.png` }, { title: "주 화면 (환영)", image: `${folder}${id}-main.png` }] }));
      }
      return ok();
    },
  };
  beforeAll(() => {
    root = join(mkdtempSync(join(tmpdir(), "4dd-jpeg-drafts-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    tellProduct(root, "회원 가입하고 로그인하는 앱을 만들고 싶어요", { by: "script", channel: "terminal" }, {} as NodeJS.ProcessEnv);
  });

  it("레퍼런스 관문이 JPEG를 재고(깨진 것은 건너뛰고 원장에 까닭), 시안 차례와 리뷰는 JPEG 대신 줄인 PNG 사본을 받는다 (Codex면 --image)", () => {
    const r = runLoop({ root, adapter: agent });
    expect(r.reason, r.message).toBe("wait_human");
    const ends = readEvents(root).events.filter((e) => e.type === "node_end" && e.node === "N00F");
    expect(ends.map((e) => (e.type === "node_end" ? `${e.part}:${e.result}` : ""))).toEqual(["research:fail", "research:pass", "drafts:pass"]);
    // 첫 레퍼런스 차례: 잘린 B2.jpg는 재지 못해 건너뛰고, 원장 loaded에 까닭을 남기며, 다음 차례가 관문 결과로 받는다
    const skipped = ends.flatMap((e) => (e.type === "node_end" ? e.loaded.filter((l) => l.skipped) : []));
    expect(skipped).toEqual([{ kind: "file", id: `${roundDir(1)}/refs/B2.jpg`, skipped: expect.stringMatching(/^관문이 재지 못함: JPEG을 해독하지 못했습니다/) }]);
    const webs = calls.filter((c) => c.web);
    expect(webs[1].prompt).toMatch(/지난 관문 결과[\s\S]*방향 B B2: 재지 못해 건너뜀: JPEG을 해독하지 못했습니다/);
    expect(readAnalysis(root, 1, "A1").analysis!.measured).toMatchObject({ size: { width: 800, height: 1600 }, primary: { use: "강조점" } });
    const n00f = calls.filter((c) => c.env.FOURDD_NODE === "N00F" && !c.web);
    // 시안 A 차례: 방향 A의 레퍼런스 셋 (JPEG 둘은 줄인 사본, 작은 PNG는 원본)
    const first = n00f[0];
    const refs = (first.images ?? []).filter((p) => /-720\.png$|refs\/A3\.png$/.test(p));
    expect(refs).toEqual([expect.stringMatching(/\.4dd\/shots\/refs\/[0-9a-f]{12}-720\.png$/), expect.stringMatching(/\.4dd\/shots\/refs\/[0-9a-f]{12}-720\.png$/), join(root, roundDir(1), "refs/A3.png")]);
    expect(first.images!.some((p) => p.endsWith(".jpg"))).toBe(false);
    expect(first.prompt).toMatch(/이 방향의 레퍼런스 이미지 \(Read 도구로 엶\): `[^`]+-720\.png`, `[^`]+-720\.png`, `[^`]+refs\/A3\.png`/);
    const small = PNG.sync.read(readFileSync(refs[0]));
    expect([small.width, small.height]).toEqual([360, 720]);
    // 리뷰 세션도 줄인 사본
    const review = n00f.find((c) => c.readOnly)!;
    expect(review.images!.filter((p) => p.endsWith("-720.png")).length).toBeGreaterThanOrEqual(6);
    expect(review.images!.some((p) => p.endsWith(".jpg"))).toBe(false);
    expect(codexArgs({ ...first, sessionId: null }, null).filter((a) => a.startsWith("--image=")).map((a) => a.slice(8))).toEqual(first.images);
  });
});
