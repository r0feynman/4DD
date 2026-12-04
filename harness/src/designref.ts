// 조각 6: 디자인 레퍼런스 (명세 「레퍼런스 세 가지」, 「파일 형식」).
//
//   harness/design/principles.md        디자인 원칙 (하네스 공통, 바꾸면 하네스 버전을 올림)
//   specs/product.md의 ## 브랜드 방향    느낌·주 색·글꼴 성격·좋은 화면 예·피할 것 (N00이 PO의 말로 쓰고 PO가 승인)
//   design/references/                  좋은 화면 예 이미지 (PO 창구만 씀, 5장까지)
//   design/rationale.md                 디자인 근거 기록 (N00F가 그리기 전에 씀)
//
// 디자인 세션에 넘길 때 하네스가 이미지를 줄인다(긴 변 720, PNG와 JPEG). 원장 loaded에는 경로와 원본 해시를 남긴다.
// 열지 못하거나 너무 큰 이미지는 넘기지 않고 loaded에 까닭(skipped)을 남긴다 (내려받은 이미지는 믿지 않는 데이터).

import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode as decodeJpeg } from "jpeg-js";
import { PNG } from "pngjs";
import type { Loaded } from "./context.ts";

/** 하네스 공통 디자인 파일이 있는 곳 (harness/design/) */
export const HARNESS_DESIGN_DIR = fileURLToPath(new URL("../design/", import.meta.url));
export const PRINCIPLES_FILE = join(HARNESS_DESIGN_DIR, "principles.md");
/** 원장 loaded에 남기는 공통 파일의 이름 (프로젝트 파일과 헷갈리지 않게 harness/를 붙임) */
export const PRINCIPLES_ID = "harness/design/principles.md";
/** 디자인 리뷰 루브릭 (조각 6, Impeccable 옮김): 디자인 노드의 리뷰 세션이 받는다 */
export const RUBRIC_FILE = join(HARNESS_DESIGN_DIR, "critique-rubric.md");
export const RUBRIC_ID = "harness/design/critique-rubric.md";
export const REFS_DIR = "design/references";
export const RATIONALE_FILE = "design/rationale.md";
export const BRAND_SECTION = "브랜드 방향";
export const BRAND_ID = `specs/product.md#${BRAND_SECTION}`;
/** 좋은 화면 예는 프로젝트마다 0~5장 (조각 6 정한 것: 세션마다 토큰을 쓰고 오너가 고르기 쉬운 수) */
export const MAX_REFS = 5;
/** 세션에 넘기는 이미지의 긴 변 (명세 「구현하며 확인할 것」: 720 안팎) */
export const SESSION_IMAGE_EDGE = 720;
/** 줄인 이미지를 두는 곳 (.4dd/shots/는 하네스만 쓰고 git이 보지 않음) */
export const REDUCED_DIR = ".4dd/shots/refs";
export const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;

const short = (data: string | Buffer) => createHash("sha256").update(data).digest("hex").slice(0, 12);

// ---------------------------------------------------------------- 브랜드 방향 칸

export interface BrandRef {
  /** design/references/<파일> 또는 링크 (http…) */
  target: string;
  /** 따라 할 점 한 줄 */
  note: string;
  /** 주된 방향 */
  main: boolean;
  link: boolean;
}

export interface Brand {
  /** 화면이 없는 서비스: `- 없음` */
  none: boolean;
  /** 화면이 있는 프로젝트에서 아직 시안을 고르지 않음: `- 시안에서 고름` (조각 6, 2026-12-04) */
  pending?: boolean;
  /** 고른 시안 (`- 시안: r2/B 이름`) */
  draft?: string;
  feel: string[];
  color: string | null;
  font: string | null;
  avoid: string | null;
  refs: BrandRef[];
  /** 줄 형식이 틀린 곳 (파일이 있는지는 관문이 root로 따로 봄) */
  problems: string[];
}

const ITEM = /^\s*[-*]\s+(.+?)\s*$/;
const KEY_VALUE = /^([^:：]+?)\s*[:：]\s*(.*)$/;
const REF_KEY = /^좋은 화면 예\s*(\(\s*주된 방향\s*\))?$/;
const NOTE = /^따라 할 점\s*[:：]\s*(.+)$/;
const NONE = /^(없음|없습니다)\.?$/;
const unquote = (s: string) => s.trim().replace(/^`(.*)`$/, "$1").trim();

/** `## 브랜드 방향` 칸의 글을 읽는다 (명세 「파일 형식」의 예와 같은 줄 꼴) */
export function parseBrand(body: string): Brand {
  const items = body
    .split(/\r?\n/)
    .map((l) => ITEM.exec(l)?.[1])
    .filter((x): x is string => !!x);
  const brand: Brand = { none: false, feel: [], color: null, font: null, avoid: null, refs: [], problems: [] };
  if (items.length === 1 && NONE.test(items[0])) return { ...brand, none: true };
  if (items.length === 1 && /^시안에서 고름/.test(items[0])) return { ...brand, pending: true };
  for (const item of items) {
    const kv = KEY_VALUE.exec(item);
    if (!kv) {
      brand.problems.push(`브랜드 방향 줄 형식이 틀립니다 (- 느낌: … 꼴): ${item}`);
      continue;
    }
    const key = kv[1].trim();
    const value = kv[2].trim();
    const ref = REF_KEY.exec(key);
    if (ref) {
      const [first, ...rest] = value.split(/\s+·\s+/);
      const note = rest.map((p) => NOTE.exec(p.trim())?.[1]?.trim()).find(Boolean) ?? "";
      const target = unquote(first ?? "");
      const link = /^https?:\/\//.test(target);
      if (!link && !target.startsWith(`${REFS_DIR}/`)) brand.problems.push(`좋은 화면 예는 ${REFS_DIR}/의 파일이나 링크(http…)입니다: ${target || "(빔)"}`);
      if (!note) brand.problems.push(`좋은 화면 예마다 따라 할 점 한 줄을 붙입니다 (… · 따라 할 점: …): ${target || item}`);
      brand.refs.push({ target, note, main: !!ref[1], link });
      continue;
    }
    if (key === "시안") brand.draft = value;
    else if (key === "느낌") brand.feel = value.split(/[,，、]/).map((w) => w.trim()).filter(Boolean);
    else if (key === "주 색") brand.color = value;
    else if (key === "글꼴 성격") brand.font = value;
    else if (key === "피할 것") brand.avoid = value;
    else brand.problems.push(`브랜드 방향에 없는 줄입니다 (시안, 느낌, 주 색, 글꼴 성격, 좋은 화면 예, 피할 것): ${key}`);
  }
  if (!brand.feel.length) brand.problems.push("느낌이 없습니다 (- 느낌: 차분한, 믿음직한, 군더더기 없는)");
  else if (brand.feel.length > 3) brand.problems.push(`느낌은 세 단어까지입니다 (${brand.feel.length}개)`);
  if (!brand.color) brand.problems.push("주 색이 없습니다 (- 주 색: 초록 계열, 정하지 않았으면 「알아서」)");
  if (!brand.font) brand.problems.push("글꼴 성격이 없습니다 (- 글꼴 성격: 둥글고 부드러운 고딕, 정하지 않았으면 「알아서」)");
  if (!brand.avoid) brand.problems.push("피할 것이 없습니다 (- 피할 것: 화려한 그라데이션, 없으면 「없음」)");
  if (brand.refs.length > MAX_REFS) brand.problems.push(`좋은 화면 예는 ${MAX_REFS}장까지입니다 (${brand.refs.length}장)`);
  const mains = brand.refs.filter((r) => r.main).length;
  if (brand.refs.length && mains !== 1) brand.problems.push(`좋은 화면 예 가운데 하나만 「주된 방향」으로 둡니다 (- 좋은 화면 예 (주된 방향): …, 지금 ${mains}개)`);
  return brand;
}

/** 브랜드 방향의 좋은 화면 예 가운데 프로젝트에 없는 파일 */
export function missingRefFiles(root: string, brand: Brand): string[] {
  return brand.refs.filter((r) => !r.link && r.target && !existsSync(join(root, r.target))).map((r) => r.target);
}

/** design/references/의 이미지 파일 (이름 순) */
export function refFiles(root: string): string[] {
  const dir = join(root, REFS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => IMAGE_EXT.test(f) && statSync(join(dir, f)).isFile())
    .sort()
    .map((f) => `${REFS_DIR}/${f}`);
}

// ---------------------------------------------------------------- 세션에 넘길 이미지

export interface SessionImage {
  /** 프로젝트 기준 원본 경로 */
  file: string;
  /** 원본 해시 (원장 loaded) */
  hash: string;
  /** 세션이 열 파일 (줄였으면 .4dd/shots/refs/의 사본, 아니면 원본). 절대 경로 */
  path: string;
  reduced: boolean;
  /** 세션에 넘기지 않은 까닭 (이미지가 아님, 해독하지 못함, 너무 큼). 있으면 path를 넘기지 않고 원장 loaded에 남긴다 */
  skipped?: string;
}

/**
 * 좋은 화면 예를 세션에 넘길 꼴로: PNG와 JPEG는 긴 변을 720으로 줄인 PNG 사본(해시가 같으면 다시 만들지 않음, 작으면 원본),
 * WebP는 해독기가 없어 줄이지 않고 원본을 넘긴다. 이미지가 아니거나, 해독하지 못하거나, 너무 크면 skipped에 까닭을 적는다
 */
export function sessionImage(root: string, file: string, edge = SESSION_IMAGE_EDGE): SessionImage {
  const abs = join(root, file);
  const bytes = statSync(abs).size;
  if (bytes > MAX_IMAGE_BYTES) return { file, hash: fileHash(abs), path: abs, reduced: false, skipped: tooManyBytes(bytes) };
  const buf = readFileSync(abs);
  const hash = short(buf);
  const original: SessionImage = { file, hash, path: abs, reduced: false };
  const ext = imageExt(buf);
  if (!ext) return { ...original, skipped: "이미지가 아닙니다 (PNG, JPEG, WebP만 넘김)" };
  if (ext === "webp") return original;
  const out = join(root, REDUCED_DIR, `${hash}-${edge}.png`);
  if (existsSync(out)) return { file, hash, path: out, reduced: true };
  let img: Pixels;
  try {
    img = decodeImage(buf);
  } catch (e) {
    return { ...original, skipped: (e as Error).message };
  }
  if (Math.max(img.width, img.height) <= edge) return original;
  const small = downscale(img, edge);
  mkdirSync(join(root, REDUCED_DIR), { recursive: true });
  writeFileSync(out, PNG.sync.write(small));
  return { file, hash, path: out, reduced: true };
}

/** 원장 loaded의 한 줄 (넘기지 않았으면 까닭과 함께) */
export function imageLoaded(img: SessionImage): Loaded {
  return { kind: "file", id: img.file, hash: img.hash, ...(img.skipped ? { skipped: img.skipped } : {}) };
}

/**
 * 세션에 넘길 이미지 경로들 (sessionImage를 거친 것). 넘기지 못한 이미지는 빼고 원장 loaded에 까닭을 남긴다
 */
export function passImages(root: string, files: string[], loaded: Loaded[], edge = SESSION_IMAGE_EDGE): string[] {
  const paths: string[] = [];
  for (const f of files) {
    const img = sessionImage(root, f, edge);
    if (img.skipped) loaded.push(imageLoaded(img));
    else paths.push(img.path);
  }
  return paths;
}

// ---------------------------------------------------------------- 이미지 해독 (PNG, JPEG)
//
// 내려받은 레퍼런스 이미지는 믿지 않는 데이터다: 바이트로 형식을 가리고(확장자를 믿지 않음), 해독 전에 머리의 크기를 보고
// 바이트·화소 상한을 넘으면 열지 않으며, 해독은 순수 JS(pngjs, jpeg-js 0.4.4)로 메모리 상한을 두고 엄격하게(깨진 데이터를 메우지 않음) 한다.

/** 해독하는 이미지의 바이트 상한 (레퍼런스 차례 관문은 따로 3MB) */
export const MAX_IMAGE_BYTES = 10_000_000;
/** 해독하는 이미지의 화소 상한 (25MP: 휴대폰 화면 스크린샷의 몇 배) */
export const MAX_IMAGE_PIXELS = 25_000_000;
/** JPEG 해독이 쓰는 메모리 상한 (MB) */
const JPEG_MEMORY_MB = 512;

/** 해독한 화소 (RGBA, 한 점에 4바이트) */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

const FORMAT_WORD = { png: "PNG", jpg: "JPEG", webp: "WebP" } as const;
/** 목적격 조사까지 (PNG를, JPEG을) */
const FORMAT_OBJ = { png: "PNG를", jpg: "JPEG을", webp: "WebP를" } as const;
const tooManyBytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)}MB로 커서 열지 않습니다 (${MAX_IMAGE_BYTES / 1e6}MB까지)`;

/** 파일 해시 (큰 파일도 메모리에 다 올리지 않고) */
function fileHash(abs: string): string {
  const h = createHash("sha256");
  const fd = openSync(abs, "r");
  try {
    const chunk = Buffer.alloc(1 << 20);
    for (let n = readSync(fd, chunk); n > 0; n = readSync(fd, chunk)) h.update(chunk.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return h.digest("hex").slice(0, 12);
}

/** 머리만 읽은 크기: PNG는 IHDR, JPEG는 첫 SOF 표지. 읽지 못하면 null */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  const ext = imageExt(buf);
  if (ext === "png") return buf.length >= 24 && buf.toString("latin1", 12, 16) === "IHDR" ? { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) } : null;
  if (ext !== "jpg") return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    // 길이가 없는 표지 (TEM, RST0~7, SOI)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i += 2;
      continue;
    }
    // 크기를 적기 전에 그림 데이터(SOS)나 끝(EOI)이 오면 깨진 파일
    if (marker === 0xda || marker === 0xd9) return null;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    // SOF0~SOF15 (DHT C4, JPG C8, DAC CC는 아님)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > buf.length) return null;
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/**
 * PNG나 JPEG 바이트를 RGBA 화소로. 이미지가 아니거나 WebP거나, 바이트·화소 상한을 넘거나, 해독하지 못하면
 * 까닭을 한국어 한 줄로 담은 오류를 던진다 (부르는 쪽이 건너뛰고 그 까닭을 남김)
 */
export function decodeImage(buf: Buffer): Pixels {
  const ext = imageExt(buf);
  if (!ext) throw new Error("이미지가 아닙니다 (PNG, JPEG만 엽니다)");
  if (ext === "webp") throw new Error("WebP는 열지 않습니다 (하네스에 WebP 해독기가 없음). PNG나 JPEG로 받습니다");
  const word = FORMAT_WORD[ext];
  if (buf.length > MAX_IMAGE_BYTES) throw new Error(tooManyBytes(buf.length));
  const size = imageSize(buf);
  if (!size || size.width < 1 || size.height < 1) throw new Error(`${word} 머리에서 크기를 읽지 못했습니다 (깨진 파일)`);
  if (size.width * size.height > MAX_IMAGE_PIXELS) throw new Error(`크기 ${size.width}×${size.height}: 너무 커서 열지 않습니다 (${MAX_IMAGE_PIXELS / 1e6}MP까지)`);
  try {
    if (ext === "png") {
      const png = PNG.sync.read(buf);
      return { width: png.width, height: png.height, data: png.data };
    }
    const jpg = decodeJpeg(buf, { useTArray: true, formatAsRGBA: true, tolerantDecoding: false, maxResolutionInMP: MAX_IMAGE_PIXELS / 1e6, maxMemoryUsageInMB: JPEG_MEMORY_MB });
    if (!jpg.width || !jpg.height || jpg.data.length < jpg.width * jpg.height * 4) throw new Error("화소가 모자랍니다");
    return { width: jpg.width, height: jpg.height, data: jpg.data };
  } catch (e) {
    const why = String((e as Error)?.message ?? e).split("\n")[0].slice(0, 160);
    throw new Error(`${FORMAT_OBJ[ext]} 해독하지 못했습니다: ${why}`);
  }
}

/** 넓이 평균으로 줄인다 (긴 변 = edge). PNG나 해독한 화소를 받아 PNG로 */
export function downscale(src: Pixels, edge: number): PNG {
  const scale = edge / Math.max(src.width, src.height);
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const dst = new PNG({ width: w, height: h });
  const sx = src.width / w;
  const sy = src.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(src.height, Math.floor((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.min(src.width, Math.floor((x + 1) * sx)));
      let r = 0, g = 0, b = 0, a = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * src.width + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          r += src.data[i];
          g += src.data[i + 1];
          b += src.data[i + 2];
          a += src.data[i + 3];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * w + x) * 4;
      dst.data[o] = Math.round(r / n);
      dst.data[o + 1] = Math.round(g / n);
      dst.data[o + 2] = Math.round(b / n);
      dst.data[o + 3] = Math.round(a / n);
    }
  }
  return dst;
}

// ---------------------------------------------------------------- PO 창구가 넣는 좋은 화면 예 (조각 6 2단계)

/** PO 창구가 받은 이미지 한 장: 바이트와 어디서 왔는지 (채팅 사진 몇 번째, 또는 파일 경로) */
export interface IncomingImage {
  data: Buffer;
  from: string;
}

/** 이미지 형식을 바이트로 가린다 (확장자를 믿지 않음). PNG·JPEG·WebP만 받는다 */
export function imageExt(buf: Buffer): "png" | "jpg" | "webp" | null {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

/** 바이트 형식마다 맞는 파일 이름 끝 */
const NAME_OF = { png: /\.png$/i, jpg: /\.jpe?g$/i, webp: /\.webp$/i } as const;

/**
 * 파일 이름 끝이 바이트 형식과 맞나 (PNG는 .png, JPEG는 .jpg·.jpeg, WebP는 .webp).
 * 세션의 이미지 읽기 도구가 이름 끝으로 형식을 정하면, 이름과 형식이 다른 파일은 열지 못한다
 */
export function nameFitsFormat(name: string, ext: "png" | "jpg" | "webp"): boolean {
  return NAME_OF[ext].test(name);
}

/**
 * PO 창구 세션(Claude Code)의 대화 기록 파일. 채팅에 붙인 사진은 이 파일의 사용자 메시지에 이미지 블록으로 남는다
 * (2026-12-04 확인: 데스크톱 앱에서 붙인 사진이 base64 PNG로 남음). 세션 ID는 CLAUDE_CODE_SESSION_ID,
 * 파일은 ~/.claude/projects/<작업 폴더>/<세션 ID>.jsonl (CLAUDE_CONFIG_DIR가 있으면 그 아래). 못 찾으면 null
 */
export function chatTranscript(env: NodeJS.ProcessEnv = process.env): string | null {
  const id = env.CLAUDE_CODE_SESSION_ID;
  if (!id || !/^[\w-]+$/.test(id)) return null;
  const base = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || "", ".claude"), "projects");
  if (!existsSync(base)) return null;
  for (const dir of readdirSync(base)) {
    const file = join(base, dir, `${id}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * 대화 기록에서 사람이 붙인 사진(사용자 메시지 맨 위의 image 블록. 도구 결과 안의 이미지는 빼고), 끝에서 n장을 받은 순서대로.
 * 하위 에이전트의 기록(isSidechain)은 보지 않는다
 */
export function chatImages(file: string, n: number): IncomingImage[] {
  const found: IncomingImage[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"image"')) continue;
    let o: { type?: string; isSidechain?: boolean; message?: { role?: string; content?: unknown } };
    try {
      o = JSON.parse(line) as typeof o;
    } catch {
      continue;
    }
    if (o.type !== "user" || o.isSidechain || !Array.isArray(o.message?.content)) continue;
    for (const b of o.message.content as { type?: string; source?: { type?: string; data?: string } }[]) {
      if (b?.type !== "image" || b.source?.type !== "base64" || typeof b.source.data !== "string") continue;
      found.push({ data: Buffer.from(b.source.data, "base64"), from: `채팅 사진 ${found.length + 1}` });
    }
  }
  return n > 0 ? found.slice(-n) : [];
}

/** 파일이면 그 파일, 폴더면 그 안의 이미지 파일 전부(이름 순): 채팅 사진이 파일로 남지 않을 때 쓰는 공유 폴더 */
export function pathImages(path: string): IncomingImage[] {
  if (!existsSync(path)) return [];
  const files = statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((f) => IMAGE_EXT.test(f) && statSync(join(path, f)).isFile())
        .sort()
        .map((f) => join(path, f))
    : [path];
  return files.map((f) => ({ data: readFileSync(f), from: f }));
}

// ---------------------------------------------------------------- 화면 패턴 (조각 6, 오너 결정 2026-12-04)
//
// 화면 종류마다 잘 만든 앱들이 공통으로 하는 것과 피할 흔한 기본값을 글로만 적은 하네스 공통 파일 (harness/design/patterns/*.md).
// 공개 가이드(Material 3, Apple HIG)를 읽고 정리했고 이미지는 없다. 기능의 스토리·스펙 글에 파일의 키워드가 있으면 그 패턴을 넣는다.

export const PATTERNS_DIR = join(HARNESS_DESIGN_DIR, "patterns");

export interface ScreenPattern {
  /** 원장 loaded의 이름: harness/design/patterns/login.md */
  id: string;
  name: string;
  keywords: string[];
  text: string;
}

export function screenPatterns(dir = PATTERNS_DIR): ScreenPattern[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const text = readFileSync(join(dir, f), "utf8");
      const name = /^#\s*화면 패턴\s*[:：]\s*(.+)$/m.exec(text)?.[1]?.trim() ?? f.replace(/\.md$/, "");
      const keywords = (/^키워드\s*[:：]\s*(.+)$/m.exec(text)?.[1] ?? "").split(/[,，]/).map((k) => k.trim().toLowerCase()).filter(Boolean);
      return { id: `harness/design/patterns/${f}`, name, keywords, text };
    });
}

/** 글(스토리, 스펙)에 키워드가 하나라도 있는 패턴 */
export function matchPatterns(text: string, all = screenPatterns()): ScreenPattern[] {
  const t = text.toLowerCase();
  return all.filter((p) => p.keywords.some((k) => t.includes(k)));
}
