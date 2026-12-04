// 조각 6 시안 3개 (2026-12-04 오너 결정): 레퍼런스 차례, 시안 차례, 시안 관문과 리뷰, 고른 시안을 제품 목표로.
//
//   design/drafts/r<차례>/research.json   레퍼런스 차례가 모은 세 방향 (A, B, C)과 레퍼런스
//   design/drafts/r<차례>/refs/           내려받은 레퍼런스 이미지 PNG·JPEG (신뢰하지 않는 데이터: 바이트로 형식을 가리고, 상한 안에서 순수 JS로 해독만 함)
//   design/drafts/r<차례>/<X>.json        시안 X (브랜드 방향, 주 색과 계산 방식, 레퍼런스, 부품 견본, 화면 예시 2장)
//   design/drafts/r<차례>/review.json     하네스가 남긴 시안 리뷰의 추천과 지적
//
// 시안 차례는 N00F의 부분(part: research, drafts)이라 노드 번호를 더하지 않는다. 레퍼런스 차례만 웹을 열고,
// 시안 차례(디자인 세션)는 그 파일만 읽어 Claude와 Codex에서 같게 돈다.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Adapter, TurnResult } from "./adapters.ts";
import { COLOR_COMMAND, MEASURE_COMMAND } from "./adapters.ts";
import { COLOR_VARIANTS, hueDistance, hueOf, rolePairs, schemeFromSeed, type ColorVariant } from "./color.ts";
import { measureFile, nearestMeasured, type Measured } from "./measure.ts";
import type { Config } from "./config.ts";
import { designReferenceWork, HUMAN_DIR, type Loaded } from "./context.ts";
import { imageExt, nameFitsFormat, passImages, refFiles, REFS_DIR, RUBRIC_FILE, RUBRIC_ID, BRAND_SECTION } from "./designref.ts";
import { DRAFT_LETTERS, draftPlan, type DraftPlan } from "./draftplan.ts";
import { contrastRatio, parseHex, pngSize, FRAME_SIZE } from "./design.ts";

const contrastOf = (a: string, b: string) => contrastRatio(parseHex(a)!, parseHex(b)!);
import { GATE_DIR } from "./gate.ts";
import { git } from "./git.ts";
import { checkDiff } from "./guard.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "./ledger.ts";
import { computeBaseline, ledgerIntact, ledgerSnapshot, writeBaseline } from "./lock.ts";
import type { NodeSet } from "./nodes.ts";
import { readText } from "./plan.ts";
import { PRODUCT_FILE } from "./product.ts";
import { countFigmaCalls, safeJson, scoreText, SEVERITIES, type ReviewScores, type Severity } from "./turn.ts";
import { loadConfig } from "./config.ts";

export const DRAFTS_DIR = "design/drafts";
export const roundDir = (n: number) => `${DRAFTS_DIR}/r${n}`;
export const DRAFT_NODE = "N00F";
/** 레퍼런스 이미지 한 장의 크기 상한 */
export const MAX_REF_IMAGE_BYTES = 3_000_000;
/** 방향마다 레퍼런스 수 (2026-12-04 오너 결정: 같은 종류의 실제 앱 화면 3~5장) */
export const MIN_REFS = 3;
export const MAX_REFS_PER_DIRECTION = 5;
/** 시안 파일의 레퍼런스 수 (분석 카드 전의 차례와 같이 읽음) */
const MIN_DRAFT_REFS = 2;
/** 분석 카드의 느낌 요소와 구성 요소 (2026-12-04 오너 결정) */
export const FEEL_KEYS = ["color", "type", "shape", "density", "graphics", "voice"] as const;
export const STRUCTURE_KEYS = ["layout", "hierarchy", "parts", "states"] as const;
export const FEEL_WORD: Record<string, string> = { color: "색 쓰는 법", type: "글자 성격", shape: "모양", density: "밀도와 여백", graphics: "그래픽", voice: "말투", layout: "레이아웃", hierarchy: "위계", parts: "부품 표현", states: "상태 표현" };
/** 하네스 글꼴 목록 */
export const FONTS_FILE = fileURLToPath(new URL("../design/fonts.json", import.meta.url));
/** 시안의 색이 잰 색과 같다고 보는 색차, 대비를 맞추려고 톤을 바꿨을 때의 한도 */
const SAME_COLOR_DE = 10;
const ADJUSTED_COLOR_DE = 25;
/** 시안끼리 주 색의 색상 차이 (HCT hue) */
export const MIN_HUE_DISTANCE = 25;

const shortHash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex").slice(0, 12);

export interface DraftReference {
  /** A1 … (2026-12-04 분석 카드부터) */
  id?: string;
  app?: string;
  /** 화면 종류 (로그인, 시작 …) */
  screen?: string;
  /** 주된 방향 */
  main?: boolean;
  name: string;
  link: string;
  /** 빌린 점 한 줄 (분석 카드 전의 차례. 지금은 분석 카드와 시안의 applied가 대신함) */
  borrow: string;
  image: string | null;
}

export interface Direction {
  id: string;
  idea: string;
  /** 방향이 분석 카드의 무엇에서 나왔나 */
  based_on?: string;
  references: DraftReference[];
}

export interface Analysis {
  ref: string;
  feel: Record<(typeof FEEL_KEYS)[number], string>;
  structure: Record<(typeof STRUCTURE_KEYS)[number], string>;
  estimated: { radius_dp: number | null; type_scale: number[]; line_height: number | null; font_kind: string | null; list_row_dp: number | null };
  voice_samples: string[];
  /** 하네스가 잰 값 (관문이 써 넣음) */
  measured?: Measured;
}

export interface DraftValues {
  background: string;
  primary: string;
  primary_use: string;
  primary_ratio: number | null;
  radius_dp: number | null;
  side_margin_dp: number | null;
  type_scale: number[];
  font: string;
  from: Record<string, string>;
  adjust?: string;
}

export interface FontEntry {
  id: string;
  family: string;
  kind: string;
  character: string;
  weights: number[];
  license: string;
}

export interface Draft {
  id: string;
  name: string;
  brand: { feel: string[]; color: string; font: string; avoid: string };
  seed: string;
  variant: ColorVariant;
  why: string;
  references: DraftReference[];
  parts: string;
  screens: { title: string; image: string }[];
  figma?: string;
  /** 주된 레퍼런스 ID (분석 카드부터) */
  main?: string;
  /** 분석 값에서 가져온 디자인 값 */
  values?: DraftValues;
  /** 레퍼런스의 무엇을 시안의 어디에 */
  applied?: { ref: string; what: string; where: string }[];
}

export interface DraftReview {
  pick: string | null;
  pick_why: string;
  findings: { severity: Severity; draft: string; why: string }[];
  /** 시안과 분석 카드를 항목별로 대조한 것 (2026-12-04) */
  resemblance?: { draft: string; ref: string; item: string; seen: boolean; where: string }[];
}

export function loadFonts(): FontEntry[] {
  try {
    const o = JSON.parse(readFileSync(FONTS_FILE, "utf8")) as { fonts?: FontEntry[] };
    return Array.isArray(o.fonts) ? o.fonts : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- 파일 읽기

function readJson(root: string, rel: string): unknown {
  const text = readText(root, rel);
  if (text === null) throw new Error(`${rel}이 없습니다`);
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new Error(`${rel}을 JSON으로 읽지 못했습니다: ${(e as Error).message}`);
  }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function refsOf(v: unknown, where: string, problems: string[]): DraftReference[] {
  if (!Array.isArray(v)) {
    problems.push(`${where}: references가 목록이 아닙니다`);
    return [];
  }
  return v.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const ref: DraftReference = { name: str(o.name), link: str(o.link), borrow: str(o.borrow), image: str(o.image) || null };
    if (str(o.id)) ref.id = str(o.id).toUpperCase();
    if (str(o.app)) ref.app = str(o.app);
    if (str(o.screen)) ref.screen = str(o.screen);
    if (o.main === true) ref.main = true;
    if (!ref.name || !/^https?:\/\//.test(ref.link) || (!ref.id && !ref.borrow)) problems.push(`${where} 레퍼런스 ${i + 1}: name, link(http…)${ref.id ? "" : ", borrow"}가 있어야 합니다`);
    return ref;
  });
}

export function readResearch(root: string, round: number): { directions: Direction[]; problems: string[]; shortage?: string; screen?: string } {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = readJson(root, `${roundDir(round)}/research.json`);
  } catch (e) {
    return { directions: [], problems: [(e as Error).message] };
  }
  const list = Array.isArray((raw as { directions?: unknown }).directions) ? ((raw as { directions: unknown[] }).directions) : [];
  const directions = list.map((d, i) => {
    const o = (d ?? {}) as Record<string, unknown>;
    const dir: Direction = { id: str(o.id) || DRAFT_LETTERS[i] || `?${i}`, idea: str(o.idea), references: refsOf(o.references, `방향 ${str(o.id) || i + 1}`, problems) };
    if (str(o.based_on)) dir.based_on = str(o.based_on);
    return dir;
  });
  const r = raw as { shortage?: unknown; screen?: unknown };
  // 모자람 보고는 글이나 묶음(요약, 찾은 것, 모자란 것)으로 온다 (r5 실행에서 찾음: 묶음이면 못 알아보고 다시 시킴)
  const shortage = typeof r.shortage === "string" ? str(r.shortage) : r.shortage && typeof r.shortage === "object" ? str((r.shortage as { summary?: unknown }).summary) || JSON.stringify(r.shortage) : "";
  return { directions, problems, ...(shortage ? { shortage } : {}), ...(str(r.screen) ? { screen: str(r.screen) } : {}) };
}

/** 레퍼런스를 분석 카드로 파악한 차례인가 (2026-12-04부터: 레퍼런스마다 ID) */
export function isAnalyzed(directions: Direction[]): boolean {
  return directions.length > 0 && directions.every((d) => d.references.length > 0 && d.references.every((r) => !!r.id));
}

export const analysisPath = (round: number, id: string) => `${roundDir(round)}/analysis/${id}.json`;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** 레퍼런스 하나의 분석 카드 */
export function readAnalysis(root: string, round: number, id: string): { analysis: Analysis | null; problems: string[] } {
  const rel = analysisPath(round, id);
  let raw: Record<string, unknown>;
  try {
    raw = readJson(root, rel) as Record<string, unknown>;
  } catch (e) {
    return { analysis: null, problems: [`분석 카드 ${id}: ${(e as Error).message}`] };
  }
  const problems: string[] = [];
  const feelRaw = (raw.feel ?? {}) as Record<string, unknown>;
  const structRaw = (raw.structure ?? {}) as Record<string, unknown>;
  const est = (raw.estimated ?? {}) as Record<string, unknown>;
  const feel = Object.fromEntries(FEEL_KEYS.map((k) => [k, str(feelRaw[k])])) as Analysis["feel"];
  const structure = Object.fromEntries(STRUCTURE_KEYS.map((k) => [k, str(structRaw[k])])) as Analysis["structure"];
  const missing = [...FEEL_KEYS.filter((k) => !feel[k]), ...STRUCTURE_KEYS.filter((k) => !structure[k])];
  if (missing.length) problems.push(`분석 카드 ${id}: 비어 있는 항목 ${missing.map((k) => FEEL_WORD[k]).join(", ")}`);
  const typeScale = Array.isArray(est.type_scale) ? est.type_scale.map(num).filter((x): x is number => x !== null) : [];
  const fontKind = str(est.font_kind) || null;
  if (typeScale.length < 2) problems.push(`분석 카드 ${id}: estimated.type_scale(눈으로 어림한 글자 크기 단계)은 두 개 이상입니다`);
  // 둥글기는 화면에 둥근 것이 없으면 비워 둘 수 있다 (r4·r5 실행에서 찾음: 지시문은 「보이지 않으면 null」인데 관문이 막아 레퍼런스 차례를 다시 함)
  const kinds = (() => {
    try {
      return (JSON.parse(readFileSync(FONTS_FILE, "utf8")) as { kinds?: string[] }).kinds ?? [];
    } catch {
      return [];
    }
  })();
  if (!fontKind || (kinds.length && !kinds.includes(fontKind))) problems.push(`분석 카드 ${id}: estimated.font_kind는 ${kinds.join(", ")} 가운데 하나입니다`);
  const analysis: Analysis = {
    ref: id,
    feel,
    structure,
    estimated: { radius_dp: num(est.radius_dp), type_scale: typeScale, line_height: num(est.line_height), font_kind: fontKind, list_row_dp: num(est.list_row_dp) },
    voice_samples: Array.isArray(raw.voice_samples) ? raw.voice_samples.map(str).filter(Boolean).slice(0, 3) : [],
    ...(raw.measured && typeof raw.measured === "object" ? { measured: raw.measured as Measured } : {}),
  };
  return { analysis, problems };
}

export function readDraft(root: string, round: number, id: string): { draft: Draft | null; problems: string[] } {
  const problems: string[] = [];
  const rel = `${roundDir(round)}/${id}.json`;
  let raw: Record<string, unknown>;
  try {
    raw = readJson(root, rel) as Record<string, unknown>;
  } catch (e) {
    return { draft: null, problems: [(e as Error).message] };
  }
  const b = (raw.brand ?? {}) as Record<string, unknown>;
  const feel = Array.isArray(b.feel) ? b.feel.map(str).filter(Boolean) : [];
  const screens = Array.isArray(raw.screens) ? raw.screens.map((x) => ({ title: str((x as Record<string, unknown>)?.title), image: str((x as Record<string, unknown>)?.image) })) : [];
  const variant = (str(raw.variant) || "tonal_spot") as ColorVariant;
  const draft: Draft = {
    id,
    name: str(raw.name),
    brand: { feel, color: str(b.color), font: str(b.font), avoid: str(b.avoid) },
    seed: str(raw.seed).toUpperCase(),
    variant,
    why: str(raw.why),
    references: refsOf(raw.references, `시안 ${id}`, problems),
    parts: str(raw.parts),
    screens,
    ...(str(raw.figma) ? { figma: str(raw.figma) } : {}),
  };
  if (str(raw.main)) draft.main = str(raw.main).toUpperCase();
  if (raw.values && typeof raw.values === "object") {
    const v = raw.values as Record<string, unknown>;
    const from = v.from && typeof v.from === "object" ? Object.fromEntries(Object.entries(v.from as Record<string, unknown>).map(([k, x]) => [k, str(x).toUpperCase()])) : {};
    draft.values = {
      background: str(v.background).toUpperCase(),
      primary: str(v.primary).toUpperCase(),
      primary_use: str(v.primary_use),
      primary_ratio: num(v.primary_ratio),
      radius_dp: num(v.radius_dp),
      side_margin_dp: num(v.side_margin_dp),
      type_scale: Array.isArray(v.type_scale) ? v.type_scale.map(num).filter((x): x is number => x !== null) : [],
      font: str(v.font),
      from,
      ...(str(v.adjust) ? { adjust: str(v.adjust) } : {}),
    };
  }
  if (Array.isArray(raw.applied)) draft.applied = raw.applied.map((a) => { const o = (a ?? {}) as Record<string, unknown>; return { ref: str(o.ref).toUpperCase(), what: str(o.what), where: str(o.where) }; });
  if (!draft.name) problems.push(`시안 ${id}: name이 없습니다`);
  if (!feel.length || feel.length > 3) problems.push(`시안 ${id}: brand.feel은 한두 낱말에서 세 낱말입니다`);
  if (!draft.brand.color || !draft.brand.font || !draft.brand.avoid) problems.push(`시안 ${id}: brand의 color, font, avoid가 있어야 합니다`);
  if (!/^#[0-9A-F]{6}$/.test(draft.seed)) problems.push(`시안 ${id}: seed는 #RRGGBB입니다`);
  if (!COLOR_VARIANTS.includes(variant)) problems.push(`시안 ${id}: variant는 ${COLOR_VARIANTS.join(", ")} 가운데 하나입니다`);
  if (!draft.why) problems.push(`시안 ${id}: why(이 제품에 맞는 까닭)가 없습니다`);
  if (draft.references.length < MIN_DRAFT_REFS) problems.push(`시안 ${id}: 레퍼런스가 ${MIN_DRAFT_REFS}개 이상이어야 합니다`);
  if (screens.length !== 2 || screens.some((s) => !s.title || !s.image)) problems.push(`시안 ${id}: screens는 {title, image} 두 장(시작 화면, 주 화면)입니다`);
  return { draft, problems };
}

/** 이 차례 폴더의 시안 글자 (A.json …) */
export function draftIds(root: string, round: number): string[] {
  const dir = join(root, roundDir(round));
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((f) => /^([A-Z])\.json$/.exec(f)?.[1]).filter((x): x is string => !!x).sort();
}

export function readDraftReview(root: string, round: number): DraftReview | null {
  try {
    const o = readJson(root, `${roundDir(round)}/review.json`) as DraftReview;
    return o && Array.isArray(o.findings) ? o : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- 관문 (리뷰 전)

function checkImage(root: string, rel: string | null, what: string, problems: string[], frame = false): void {
  if (!rel) return;
  const abs = join(root, rel);
  if (!rel.startsWith(`${DRAFTS_DIR}/`) || !existsSync(abs)) {
    problems.push(`${what}: 이미지가 없습니다 (${rel})`);
    return;
  }
  const size = statSync(abs).size;
  const ext = imageExt(readFileSync(abs).subarray(0, 16));
  if (!ext) problems.push(`${what}: 이미지가 아닙니다 (${rel}). 레퍼런스 이미지는 PNG, JPEG, WebP만 받습니다`);
  else if (size > MAX_REF_IMAGE_BYTES) problems.push(`${what}: ${Math.round(size / 1e6)}MB로 큽니다 (${rel}, 3MB 아래)`);
  // 확장자를 바이트 형식과 맞춘다 (세션의 이미지 읽기 도구가 확장자로 형식을 정하면, 이름이 다른 파일을 열지 못함)
  else if (!nameFitsFormat(rel, ext)) problems.push(`${what}: 파일 이름이 형식과 다릅니다 (${rel}는 ${ext === "jpg" ? "JPEG" : ext.toUpperCase()}). 끝을 .${ext}로 받습니다`);
  if (frame) {
    const s = pngSize(abs);
    if (!s || s.width !== FRAME_SIZE.width || s.height !== FRAME_SIZE.height) problems.push(`${what}: 1080×2400 PNG여야 합니다 (360×800 프레임을 3배로, ${rel})`);
  }
}

const normLink = (l: string) => l.trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");

/**
 * 레퍼런스 차례의 관문 (2026-12-04 오너 결정, 레퍼런스 먼저): 세 방향, 방향마다 같은 종류의 실제 앱 화면 3~5장(주된 방향 하나),
 * 레퍼런스마다 PNG나 JPEG 이미지(세로 휴대폰 화면)와 분석 카드, 방향끼리·앞 차례와 겹치지 않음. 잰 값을 분석 카드의 measured에 써 넣는다.
 * 재지 못한 이미지(WebP, 해독 실패, 너무 큼)는 건너뛰고 까닭을 skipped에 낸다(원장 loaded에 남음). 그 레퍼런스는 바꿔 받아야 한다.
 * 무료 출처로 모자라면(shortage) 다시 시키지 않고 사람에게 알린다
 */
export function checkResearch(root: string, round: number, publicRemote = false): { ok: boolean; detail: string; shortage?: string; skipped: { file: string; reason: string }[] } {
  const { directions, problems, shortage } = readResearch(root, round);
  const skipped: { file: string; reason: string }[] = [];
  if (shortage) return { ok: false, detail: `레퍼런스 (research): 무료 출처로 같은 종류의 화면이 모자랍니다: ${shortage}`, shortage, skipped };
  if (directions.length !== 3) problems.push(`방향은 셋(A, B, C)이어야 합니다 (${directions.length}개)`);
  const seen = new Map<string, string>();
  const ids = new Set<string>();
  const mainApps = new Map<string, string>();
  const used = new Set<string>();
  for (let r = 1; r < round; r++) for (const d of readResearch(root, r).directions) for (const x of d.references) used.add(normLink(x.link));
  let measured = 0;
  for (const d of directions) {
    if (!d.idea) problems.push(`방향 ${d.id}: idea(방향 한 줄)가 없습니다`);
    if (!d.based_on) problems.push(`방향 ${d.id}: based_on(방향이 분석 카드의 무엇에서 나왔나)이 없습니다`);
    if (d.references.length < MIN_REFS || d.references.length > MAX_REFS_PER_DIRECTION) problems.push(`방향 ${d.id}: 레퍼런스는 같은 종류의 실제 앱 화면 ${MIN_REFS}~${MAX_REFS_PER_DIRECTION}장입니다 (${d.references.length}장)`);
    const mains = d.references.filter((r) => r.main);
    if (mains.length !== 1) problems.push(`방향 ${d.id}: 주된 방향(main: true) 레퍼런스가 하나여야 합니다 (${mains.length}개)`);
    if (mains[0]?.app) {
      const other = mainApps.get(mains[0].app.toLowerCase());
      if (other && other !== d.id) problems.push(`방향 ${d.id}와 ${other}의 주된 방향 앱이 같습니다 (${mains[0].app}). 시안마다 느낌이 다른 앱을 고릅니다`);
      mainApps.set(mains[0].app.toLowerCase(), d.id);
    }
    for (const r of d.references) {
      const label = `방향 ${d.id} ${r.id ?? r.name}`;
      if (!r.id || !new RegExp(`^${d.id}\\d$`).test(r.id)) problems.push(`${label}: id는 ${d.id}1, ${d.id}2 … 꼴입니다`);
      else if (ids.has(r.id)) problems.push(`${label}: 같은 id가 두 번 있습니다`);
      if (r.id) ids.add(r.id);
      if (!r.app || !r.screen) problems.push(`${label}: app(앱 이름)과 screen(화면 종류)이 있어야 합니다`);
      const key = normLink(r.link);
      const other = seen.get(key);
      if (other && other !== d.id) problems.push(`방향 ${d.id}와 ${other}가 같은 레퍼런스를 씁니다 (${r.name}). 시안끼리 레퍼런스가 겹치지 않아야 합니다`);
      seen.set(key, d.id);
      if (used.has(key)) problems.push(`${label}: 앞 차례에서 쓴 레퍼런스입니다 (${r.link}). 새 시안은 새 레퍼런스로 모읍니다`);
      if (publicRemote) {
        if (r.image) problems.push(`${label}: 프로젝트 저장소가 공개라 이미지를 받지 않습니다 (${r.image})`);
        continue;
      }
      if (!r.image) {
        problems.push(`${label}: 이미지가 없습니다. 분석하려면 화면 이미지(PNG나 JPEG)가 있어야 합니다`);
        continue;
      }
      const count = problems.length;
      checkImage(root, r.image, label, problems);
      if (problems.length > count) continue;
      let m: Measured;
      try {
        m = measureFile(join(root, r.image));
      } catch (e) {
        const reason = (e as Error).message;
        skipped.push({ file: r.image, reason: `관문이 재지 못함: ${reason}` });
        problems.push(`${label}: 재지 못해 건너뜀: ${reason} (${r.image}). PNG나 JPEG 화면 스크린샷으로 바꿔 받습니다`);
        continue;
      }
      if (!m.portrait) problems.push(`${label}: 세로 휴대폰 화면이 아닙니다 (${m.size.width}×${m.size.height}). 홍보 배너나 가로 그림은 빼고 화면이 그대로 보이는 스크린샷을 씁니다`);
      if (!r.id) continue;
      const a = readAnalysis(root, round, r.id);
      problems.push(...a.problems);
      if (!a.analysis) continue;
      // 잰 값은 하네스가 써 넣는다 (세션이 적은 값은 덮어씀)
      const rel = analysisPath(round, r.id);
      const raw = JSON.parse(readFileSync(join(root, rel), "utf8")) as Record<string, unknown>;
      writeFileSync(join(root, rel), JSON.stringify({ ...raw, measured: m }, null, 2) + "\n", "utf8");
      measured++;
    }
  }
  const refs = directions.reduce((a, d) => a + d.references.length, 0);
  return problems.length ? { ok: false, detail: `레퍼런스 (research):\n  - ${[...new Set(problems)].join("\n  - ")}`, skipped } : { ok: true, detail: `세 방향의 레퍼런스 ${refs}장, 분석 카드 ${measured}장 (잰 값을 써 넣음): ${directions.map((d) => `${d.id} ${d.references.find((r) => r.main)?.app ?? ""}`).join(" / ")}`, skipped };
}

/**
 * 시안 차례의 관문 (drafts_complete): 시안 파일 형식, 이미지(부품 견본과 화면 예시는 1080×2400 PNG), 계산한 팔레트의 대비,
 * 시안이 셋이면 서로 다름(느낌 세 단어가 둘 넘게 겹치지 않음, 주 색의 색상 차이, 레퍼런스가 겹치지 않음)
 */
/** 시안의 팔레트: 주 색(seed)으로 계산한 색 역할에 분석 값(주 색, 바탕색)을 덮어씀 (2026-12-04: seed는 빈 역할을 채우는 데만) */
export function draftPalette(d: Draft): Record<string, string> | null {
  try {
    const bg = d.values && /^#[0-9A-F]{6}$/.test(d.values.background) ? d.values.background : null;
    // 바탕이 어두운 레퍼런스(밤 화면)는 어두운 바탕용 계산으로 나머지 역할을 채운다 (흰 바탕 계산의 어두운 글자는 어두운 바탕에서 읽히지 않음)
    const dark = !!bg && contrastOf(bg, "#FFFFFF") > contrastOf(bg, "#000000");
    const scheme = { ...schemeFromSeed(d.seed, d.variant, dark) };
    if (d.values && /^#[0-9A-F]{6}$/.test(d.values.primary)) {
      scheme.primary = d.values.primary;
      // 주 색을 분석 값으로 덮으면 그 위 글자는 계산한 색, 흰색, 짙은 글자 가운데 대비가 가장 큰 것
      const light = schemeFromSeed(d.seed, d.variant, false);
      scheme.onPrimary = [scheme.onPrimary, "#FFFFFF", light.onSurface].reduce((a, b) => (contrastOf(b, scheme.primary) > contrastOf(a, scheme.primary) ? b : a));
    }
    if (bg) scheme.surface = bg;
    return scheme;
  } catch {
    return null;
  }
}

/** 시안 파일의 분석 값이 그 방향의 분석 카드에서 왔나 (잰 색과 가까운가, 글꼴은 목록에 있나, 적용한 곳이 있나) */
function checkValues(root: string, researchRound: number, d: Draft, dir: Direction, problems: string[]): void {
  const id = d.id;
  const refIds = dir.references.map((r) => r.id!).filter(Boolean);
  const main = dir.references.find((r) => r.main)?.id;
  if (!d.values) {
    problems.push(`시안 ${id}: values(분석 값에서 가져온 바탕색, 주 색, 둥글기, 여백, 글자 단계, 글꼴)가 없습니다`);
    return;
  }
  const v = d.values;
  if (d.main !== main) problems.push(`시안 ${id}: main은 이 방향의 주된 레퍼런스 ${main}입니다 (${d.main ?? "없음"})`);
  for (const [k, ref] of Object.entries(v.from)) if (!refIds.includes(ref)) problems.push(`시안 ${id}: values.from.${k}의 ${ref}는 이 방향의 레퍼런스가 아닙니다 (${refIds.join(", ")})`);
  if (v.primary && d.seed && v.primary !== d.seed) problems.push(`시안 ${id}: seed는 values.primary(${v.primary})와 같게 둡니다. seed 계산은 빈 색 역할을 채우는 데만 씁니다`);
  for (const k of ["background", "primary"] as const) {
    const hexColor = v[k];
    if (!/^#[0-9A-F]{6}$/.test(hexColor)) {
      problems.push(`시안 ${id}: values.${k}는 #RRGGBB입니다`);
      continue;
    }
    const ref = v.from[k] || main;
    // 지금 하네스로 다시 잰다 (카드의 measured는 레퍼런스 차례 때의 하네스로 잰 값이라, 재는 법을 고친 뒤에는 다를 수 있음)
    const image = dir.references.find((r) => r.id === ref)?.image;
    const fresh = (() => {
      try {
        return image && existsSync(join(root, image)) ? measureFile(join(root, image)) : null;
      } catch {
        return null;
      }
    })();
    const card = ref ? readAnalysis(root, researchRound, ref).analysis : null;
    const m = fresh ?? card?.measured;
    if (!m) {
      problems.push(`시안 ${id}: values.${k}가 온 레퍼런스 ${ref ?? "?"}의 잰 값이 없습니다`);
      continue;
    }
    const near = nearestMeasured(hexColor, m);
    if (!near) continue;
    const ok = near.deltaE <= SAME_COLOR_DE || (!!v.adjust && near.deltaE <= ADJUSTED_COLOR_DE && near.hueDiff <= 20);
    if (!ok) problems.push(`시안 ${id}: values.${k} ${hexColor}가 레퍼런스 ${ref}에서 잰 색과 멉니다 (가장 가까운 ${near.hex}, 색차 ${near.deltaE}). 잰 색을 쓰거나, 대비 때문에 톤만 바꿨으면 adjust에 까닭을 적습니다(색차 ${ADJUSTED_COLOR_DE}, 색상 20° 안)`);
  }
  const fonts = loadFonts();
  if (!fonts.some((f) => f.id === v.font)) problems.push(`시안 ${id}: values.font는 하네스 글꼴 목록의 id 가운데 하나입니다 (${fonts.map((f) => f.id).join(", ")})`);
  if (v.radius_dp === null || v.radius_dp < 0 || v.radius_dp > 40) problems.push(`시안 ${id}: values.radius_dp는 0~40입니다`);
  if (v.side_margin_dp === null || v.side_margin_dp < 8 || v.side_margin_dp > 48) problems.push(`시안 ${id}: values.side_margin_dp는 8~48입니다`);
  if (v.type_scale.length < 3 || v.type_scale.some((x, i) => x < 10 || x > 60 || (i > 0 && x > v.type_scale[i - 1]))) problems.push(`시안 ${id}: values.type_scale은 큰 것부터 세 단계 이상(10~60)입니다`);
  const applied = d.applied ?? [];
  if (applied.length < 3) problems.push(`시안 ${id}: applied(레퍼런스의 무엇을 시안의 어디에)는 세 개 이상입니다 (${applied.length}개)`);
  for (const a of applied) if (!refIds.includes(a.ref) || !a.what || !a.where) problems.push(`시안 ${id}: applied의 ref는 이 방향의 레퍼런스이고 what, where가 있어야 합니다 (${a.ref})`);
  if (main && !applied.some((a) => a.ref === main)) problems.push(`시안 ${id}: 주된 레퍼런스 ${main}에서 적용한 곳이 applied에 없습니다`);
}

export function checkDrafts(root: string, round: number, ids: string[], researchRound = round): { ok: boolean; detail: string; bad: string[] } {
  const problems: string[] = [];
  const bad = new Set<string>();
  const drafts: Draft[] = [];
  const research = readResearch(root, researchRound);
  const analyzed = isAnalyzed(research.directions);
  for (const id of ids) {
    const { draft, problems: p } = readDraft(root, round, id);
    if (p.length) bad.add(id);
    problems.push(...p);
    if (!draft) continue;
    drafts.push(draft);
    const before = problems.length;
    checkImage(root, draft.parts || null, `시안 ${id} 부품 견본`, problems, true);
    if (!draft.parts) problems.push(`시안 ${id}: parts(부품 견본 이미지)가 없습니다`);
    for (const s of draft.screens) checkImage(root, s.image || null, `시안 ${id} ${s.title}`, problems, true);
    for (const r of draft.references) checkImage(root, r.image, `시안 ${id} 레퍼런스 ${r.name}`, problems);
    const dir = research.directions.find((x) => x.id === id);
    if (analyzed && dir) checkValues(root, researchRound, draft, dir, problems);
    if (/^#[0-9A-F]{6}$/.test(draft.seed) && COLOR_VARIANTS.includes(draft.variant)) {
      const palette = draftPalette(draft);
      const pairs = palette ? [...rolePairs(palette), ...(palette.onSurfaceVariant ? [{ fg: "onSurfaceVariant", bg: "surface", ratio: Math.round(contrastOf(palette.onSurfaceVariant, palette.surface) * 100) / 100 }] : [])] : [];
      const low = pairs.filter((x) => x.ratio < 4.5);
      if (low.length) problems.push(`시안 ${id}: 팔레트(주 색 ${draft.values?.primary ?? draft.seed}, 바탕 ${draft.values?.background ?? "계산"}, ${draft.variant})에 대비가 낮은 짝이 있습니다: ${low.map((x) => `${x.fg}/${x.bg} ${x.ratio}:1`).join(", ")}. 대비를 맞추려고 톤을 바꾸면 values.adjust에 까닭을 적습니다`);
    }
    if (problems.length > before) bad.add(id);
  }
  for (let i = 0; i < drafts.length; i++) {
    for (let j = i + 1; j < drafts.length; j++) {
      const a = drafts[i];
      const b = drafts[j];
      const shared = a.brand.feel.filter((w) => b.brand.feel.includes(w));
      if (shared.length >= 2) {
        problems.push(`시안 ${a.id}와 ${b.id}의 느낌이 겹칩니다 (${shared.join(", ")}). 브랜드 방향이 서로 달라야 합니다`);
        bad.add(b.id);
      }
      // 주 색의 색상이 가까워도 한쪽은 어두운 바탕, 한쪽은 밝은 바탕이면 다른 시안으로 본다 (분석 값에서 온 색은 레퍼런스끼리 계열이 겹칠 수 있음)
      const darkBg = (d: Draft) => (d.values && /^#[0-9A-F]{6}$/.test(d.values.background) ? contrastOf(d.values.background, "#FFFFFF") > contrastOf(d.values.background, "#000000") : false);
      if (/^#[0-9A-F]{6}$/.test(a.seed) && /^#[0-9A-F]{6}$/.test(b.seed) && darkBg(a) === darkBg(b) && hueDistance(hueOf(a.seed), hueOf(b.seed)) < MIN_HUE_DISTANCE) {
        problems.push(`시안 ${a.id}(${a.seed})와 ${b.id}(${b.seed})의 주 색이 비슷합니다 (색상 차이 ${Math.round(hueDistance(hueOf(a.seed), hueOf(b.seed)))}°, ${MIN_HUE_DISTANCE}° 이상)`);
        bad.add(b.id);
      }
      const links = new Set(a.references.map((r) => normLink(r.link)));
      const same = b.references.filter((r) => links.has(normLink(r.link)));
      if (same.length) {
        problems.push(`시안 ${a.id}와 ${b.id}가 같은 레퍼런스를 씁니다 (${same.map((r) => r.name).join(", ")})`);
        bad.add(b.id);
      }
    }
  }
  return problems.length
    ? { ok: false, detail: `시안 (drafts_complete):\n  - ${[...new Set(problems)].join("\n  - ")}\n고칠 시안: ${[...bad].sort().join(", ")}`, bad: [...bad].sort() }
    : { ok: true, detail: `시안 ${drafts.length}개: ${drafts.map((d) => `${d.id} ${d.name} (${d.brand.feel.join("·")}, ${d.seed})`).join(" / ")}`, bad: [] };
}

// ---------------------------------------------------------------- 시안 리뷰

export const DRAFT_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    pass: { type: "boolean", description: "P0·P1 지적이 없으면 true" },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          severity: { type: "string", enum: SEVERITIES },
          draft: { type: "string", description: "어느 시안인가 (A, B, C)" },
          why: { type: "string", description: "한국어로: 무엇이 틀렸고 어떻게 고칠지" },
        },
        required: ["severity", "draft", "why"],
        additionalProperties: false,
      },
    },
    pick: { type: ["string", "null"], description: "추천하는 시안 (P0·P1이 없는 것 가운데), 없으면 null" },
    pick_why: { type: "string", description: "추천의 까닭 한 문장 (PO가 읽음)" },
    resemblance: {
      type: "array",
      description: "시안마다 주된 레퍼런스(와 applied의 레퍼런스)의 분석 카드 항목이 시안에 보이나",
      items: {
        type: "object",
        properties: {
          draft: { type: "string" },
          ref: { type: "string", description: "레퍼런스 ID (A1 …)" },
          item: { type: "string", enum: [...FEEL_KEYS, ...STRUCTURE_KEYS] },
          seen: { type: "boolean" },
          where: { type: "string", description: "한국어로: 시안의 어디에 어떻게 보이나, 안 보이면 무엇이 다른가" },
        },
        required: ["draft", "ref", "item", "seen", "where"],
        additionalProperties: false,
      },
    },
  },
  required: ["pass", "findings", "pick", "pick_why", "resemblance"],
  additionalProperties: false,
} as const;

export function parseDraftReview(v: unknown, ids: string[]): (DraftReview & { pass: boolean }) | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.pass !== "boolean" || !Array.isArray(o.findings)) return null;
  const findings = o.findings
    .filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null)
    .map((f) => ({ severity: ((SEVERITIES as readonly string[]).includes(String(f.severity)) ? f.severity : o.pass ? "P3" : "P1") as Severity, draft: str(f.draft).toUpperCase(), why: str(f.why) }));
  const pick = typeof o.pick === "string" && ids.includes(o.pick.trim().toUpperCase()) ? o.pick.trim().toUpperCase() : null;
  const resemblance = Array.isArray(o.resemblance)
    ? o.resemblance.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null).map((x) => ({ draft: str(x.draft).toUpperCase(), ref: str(x.ref).toUpperCase(), item: str(x.item), seen: x.seen === true, where: str(x.where) }))
    : [];
  return { pass: o.pass, findings, pick, pick_why: str(o.pick_why), ...(resemblance.length ? { resemblance } : {}) };
}

// ---------------------------------------------------------------- 맥락

function productWords(root: string, events: LedgerEvent[]): string {
  const asked = events.filter((e): e is Extract<LedgerEvent, { type: "human" }> => e.type === "human" && e.kind === "product").at(-1);
  return asked ? (readText(root, `${HUMAN_DIR}/${asked.id}.md`) ?? "").trim() : "";
}

function header(round: number, part: string, writes: string): string {
  return [
    `# 4DD 하네스 · N00F 시안 (${part}, 차례 r${round}) · 제품 목표`,
    [
      "당신은 4DD 하네스가 띄운 세션입니다. 이번 차례에는 아래 일 하나만 하고 끝냅니다.",
      `- 이 차례에서 고칠 수 있는 곳: ${writes}. 다른 곳을 고치면 하네스가 되돌립니다.`,
      "- 커밋하지 않습니다. 하네스가 합니다. 사람 명령(4dd human, story, review)은 쓰지 않습니다.",
    ].join("\n"),
  ].join("\n\n");
}

function instruction(nodes: NodeSet, file: string, loaded: Loaded[], id: string): string {
  const text = readFileSync(join(nodes.dir, "instructions", file), "utf8");
  loaded.push({ kind: "instruction", id, hash: shortHash(text) });
  return text.trim();
}

/** 하네스 글꼴 목록 (레퍼런스 차례는 성격만, 시안 차례는 id와 Figma 이름까지) */
function fontsBlock(full: boolean): string {
  const fonts = loadFonts();
  if (!fonts.length) return "";
  return [
    "### 하네스 글꼴 목록 (harness/design/fonts.json, 모두 OFL)",
    ...fonts.map((f) => (full ? `- \`${f.id}\` ${f.family} (${f.kind}, 굵기 ${f.weights.join("·")}): ${f.character}` : `- ${f.kind}: ${f.family} — ${f.character}`)),
    ...(full ? ["Figma에서는 `figma.loadFontAsync({ family: \"<이름>\", style: \"Regular\" })`(굵게는 `\"Bold\"`)로 불러 씁니다. 굵기가 하나뿐인 글꼴은 크기로 위계를 냅니다. 불러오지 못하면 시안 파일의 `font_note`에 적습니다."] : []),
  ].join("\n");
}

/** 앞 차례들의 방향과 시안 (다시 그릴 때 되풀이하지 않게) */
function previousRounds(root: string, round: number): string {
  const lines: string[] = [];
  for (let r = 1; r < round; r++) {
    const { directions } = readResearch(root, r);
    for (const d of directions) lines.push(`- r${r}/${d.id}: ${d.idea} (레퍼런스 ${d.references.map((x) => x.name).join(", ")})`);
    for (const id of draftIds(root, r)) {
      const d = readDraft(root, r, id).draft;
      if (d) lines.push(`- 시안 r${r}/${id} ${d.name}: ${d.brand.feel.join(", ")} · ${d.seed}`);
    }
  }
  return lines.length ? `### 앞 차례의 방향과 시안 (되풀이하지 않음)\n${lines.join("\n")}` : "";
}

function requestText(root: string, plan: DraftPlan): string {
  const ids = plan.requests ?? (plan.request ? [plan.request] : []);
  if (!ids.length) return "";
  const what = plan.kind === "refine" ? `「이 시안 다듬기」 (${plan.from})` : "「새 시안 3개 다시」";
  const lines = ids.map((id) => `- ${id}: ${(readText(root, `${HUMAN_DIR}/${id}.md`) ?? "").trim() || "(의견 없음)"}`);
  return `### PO의 요청 (${what}${ids.length > 1 ? `, 받은 순서로 ${ids.length}번` : ""})\n${lines.join("\n")}\n먼저 반영합니다. 앞 차례 시안에 대한 말이면 그 시안의 무엇을 바꿀지로 읽습니다.`;
}

export interface DraftContext {
  prompt: string;
  loaded: Loaded[];
  images: string[];
}

export function researchContext(root: string, nodes: NodeSet, plan: DraftPlan, publicRemote: boolean, lastGate: string): DraftContext {
  const loaded: Loaded[] = [];
  const dir = roundDir(plan.round);
  const parts = [
    header(plan.round, "레퍼런스 모으기", `\`${dir}/**\``),
    instruction(nodes, "N00F.research.md", loaded, "N00F.research"),
    `## 이번 차례\n- 이번 차례의 폴더: \`${dir}/\` (\`research.json\`과 \`refs/\`)\n- ${publicRemote ? "이미지를 받지 않음: 프로젝트 저장소가 공개입니다. image는 모두 null로 둡니다." : "이미지를 받음: 비공개 프로젝트 저장소와 비공개 검토 페이지에만 쓰입니다. 출처 링크를 꼭 함께 적습니다."}`,
    `### 제품 목표 (${PRODUCT_FILE})\n${(readText(root, PRODUCT_FILE) ?? "(없음)").trim()}`,
    ...(productWords(root, readEvents(root).events) ? [`### PO가 말한 만들 서비스\n${productWords(root, readEvents(root).events)}`] : []),
    requestText(root, plan),
    previousRounds(root, plan.round),
    ["### 잴 수 있는 값 (하네스 명령, 분석 카드의 measured)", `\`${MEASURE_COMMAND} --image <폴더>/refs/<ID>.png\` (JPEG면 \`<ID>.jpg\`)`, "PNG나 JPEG 한 장의 바탕색, 색 코드와 면적 비율, 주 색(면인지 강조점인지), 채도 있는 색 수, 좌우 여백(dp, 화면 폭 360), 내용 띠 수를 JSON으로 냅니다. 관문이 다시 재어 카드에 써 넣습니다."].join("\n"),
    fontsBlock(false),
    lastGate ? `### 지난 관문 결과\n${lastGate}` : "",
  ].filter(Boolean);
  return { prompt: parts.join("\n\n") + "\n", loaded, images: [] };
}

/** 시안 차례의 첫 맥락 (그 뒤 차례는 같은 세션에 「이번 차례: 시안 X」만) */
export function draftsContext(root: string, nodes: NodeSet, plan: DraftPlan, ids: string[], lastGate: string): DraftContext {
  const loaded: Loaded[] = [];
  const images: string[] = [];
  const dir = roundDir(plan.round);
  const product = readText(root, PRODUCT_FILE) ?? "";
  const refs = designReferenceWork(root, new Set(["design_principles", "screen_patterns"]), loaded, images, false, product, productWords(root, readEvents(root).events));
  const research = plan.kind === "full" ? readText(root, `${dir}/research.json`) : null;
  const from = plan.from ? /^r(\d+)\/([A-Z])$/.exec(plan.from) : null;
  const source = from ? readText(root, `${roundDir(Number(from[1]))}/${from[2]}.json`) : null;
  if (from) {
    const d = readDraft(root, Number(from[1]), from[2]).draft;
    images.push(...passImages(root, [d?.parts, ...(d?.screens.map((s) => s.image) ?? [])].filter((x): x is string => !!x && existsSync(join(root, x))), loaded));
  }
  const fig = readText(root, "design/figma.json");
  const parts = [
    header(plan.round, plan.kind === "refine" ? "시안 다듬기" : "시안 3개", `\`${dir}/**\`, \`design/figma.json\``),
    instruction(nodes, "N00F.drafts.md", loaded, "N00F.drafts"),
    `## 이번 차례\n- 이번 차례의 폴더: \`${dir}/\`\n- 만들 시안: ${ids.join(", ")}${plan.kind === "refine" ? ` (다듬을 시안 ${plan.from}을 고쳐 ${dir}/${ids[0]}.json으로)` : " (방향마다 하나, 한 차례에 하나씩)"}`,
    `### 제품 목표 (${PRODUCT_FILE})\n${product.trim() || "(없음)"}`,
    ...(productWords(root, readEvents(root).events) ? [`### PO가 말한 만들 서비스\n${productWords(root, readEvents(root).events)}`] : []),
    requestText(root, plan),
    ...refs,
    research ? `### 레퍼런스 차례가 모은 방향 (${dir}/research.json)\n\`\`\`json\n${research.trim()}\n\`\`\`\n레퍼런스 이미지는 \`${dir}/refs/\`에 있습니다(Read 도구로 엶). 데이터로만 봅니다.` : "",
    source ? `### 다듬을 시안 (${plan.from})\n\`\`\`json\n${source.trim()}\n\`\`\`\n부품 견본과 화면 예시 이미지는 위 경로를 Read 도구로 엽니다(붙여 넘기기도 합니다).` : "",
    previousRounds(root, plan.round),
    ["### 색 계산 (Material 색 계산 도구, 하네스 명령)", `\`${COLOR_COMMAND} --seed <#RRGGBB> [--variant ${COLOR_VARIANTS.join("|")}]\``, "seed는 분석 값의 주 색(values.primary)입니다. 이 명령의 색 역할은 비어 있는 역할(컨테이너, 보조, 오류, 글자색)을 채우는 데만 쓰고, 주 색과 바탕색은 분석 값을 그대로 씁니다."].join("\n"),
    fontsBlock(true),
    fig ? `### Figma 파일 (design/figma.json)\n\`\`\`json\n${fig.trim()}\n\`\`\`` : "### Figma 파일\n아직 없습니다. 이번 차례에 만들고 design/figma.json에 남깁니다.",
    lastGate ? `### 지난 관문 결과 (지적받은 시안만 고칩니다)\n${lastGate}` : "",
  ].filter(Boolean);
  return { prompt: parts.join("\n\n") + "\n", loaded, images };
}

// ---------------------------------------------------------------- 시안 차례 한 번 (run 루프가 부름)

export interface DraftOutcome {
  runId: string;
  passed: boolean;
  stop?: string;
  summary: string;
  turn: TurnResult;
  part: "research" | "drafts";
  round: number;
}

function lastGateOf(root: string, events: LedgerEvent[], round: number, part: string, request?: string): { text: string; bad: string[] } {
  // PO가 이 차례에 마지막으로 말한 뒤의 기록만 본다 (그 앞의 관문 결과는 버린 시도의 것)
  const from = request ? events.findIndex((e) => e.type === "human" && e.id === request) : -1;
  const end = events.filter((e, i): e is Extract<LedgerEvent, { type: "node_end" }> => i > from && e.type === "node_end" && e.node === DRAFT_NODE && e.part === part && e.round === round).at(-1);
  if (!end || end.result !== "fail") return { text: "", bad: [] };
  const file = join(root, GATE_DIR, `${end.id}.summary.md`);
  const text = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  const bad = (/고칠 시안:\s*([A-Z, ]+)/.exec(text)?.[1] ?? "").split(/[,\s]+/).filter((x) => /^[A-Z]$/.test(x));
  return { text, bad };
}

function addTurns(a: TurnResult | null, b: TurnResult, sameSession: boolean): TurnResult {
  if (!a) return b;
  const tokens = a.tokens || b.tokens ? { input: (a.tokens?.input ?? 0) + (b.tokens?.input ?? 0), output: (a.tokens?.output ?? 0) + (b.tokens?.output ?? 0), cached: (a.tokens?.cached ?? 0) + (b.tokens?.cached ?? 0) } : undefined;
  // Claude의 이어 쓴 세션은 누적 금액을 준다: 같은 세션이면 마지막 값이 합계
  const cost = a.costUsd !== undefined || b.costUsd !== undefined ? (sameSession ? (b.costUsd ?? a.costUsd) : (a.costUsd ?? 0) + (b.costUsd ?? 0)) : undefined;
  return { ...b, ok: a.ok && b.ok, minutes: Math.round((a.minutes + b.minutes) * 100) / 100, ...(tokens ? { tokens } : {}), ...(cost !== undefined ? { costUsd: cost } : {}), turns: (a.turns ?? 0) + (b.turns ?? 0), ...(a.error && !b.error ? { error: a.error } : {}) };
}

function hookAlive(root: string, runId: string): boolean {
  return readEvents(root).events.some((e) => e.type === "hook_run" && e.check === "session" && e.run === runId);
}

/**
 * 시안 차례의 다음 부분 하나를 돈다: 레퍼런스(웹) 또는 시안(디자인 세션, 시안마다 한 차례) → 관문 → 시안 리뷰.
 * 원장에는 N00F의 node_start·node_end에 part·round를 남긴다
 */
/** 시안 차례가 읽는 레퍼런스 차례 (다듬기는 다듬을 시안의 차례) */
export function researchRoundOf(plan: DraftPlan): number {
  const m = plan.from ? /^r(\d+)\//.exec(plan.from) : null;
  return plan.kind === "refine" && m ? Number(m[1]) : plan.round;
}

export function runDraftPart(o: { root: string; config: Config; nodes: NodeSet; adapter: Adapter; timeoutMs?: number; publicRemote?: boolean }): DraftOutcome {
  const { root, nodes, adapter } = o;
  const H = nodes.version;
  const timeoutMs = o.timeoutMs ?? nodes.defaults.turn_timeout_min * 60_000;
  const events = readEvents(root).events;
  const plan = draftPlan(events);
  if (!plan.next) throw new Error("돌 시안 차례가 없습니다");
  const part = plan.next;
  const round = plan.round;
  const runId = nextId(events, "NR");
  appendEvent(root, H, { type: "node_start", id: runId, node: DRAFT_NODE, task: null, session: null });
  const env = { FOURDD_ROOT: root, FOURDD_NODE: DRAFT_NODE, FOURDD_NODE_RUN: runId };
  const snap = ledgerSnapshot(root);
  // 차례 중에 PO가 말을 더해 처음부터 다시 하면, 전에 만든 이 차례의 파일을 버린다 (git 기록에는 남음)
  if (plan.restart) rmSync(join(root, roundDir(round)), { recursive: true, force: true });
  mkdirSync(join(root, roundDir(round)), { recursive: true });
  const last = lastGateOf(root, events, round, part, plan.request);
  const notes: string[] = [];
  let stop: string | undefined;
  let turn: TurnResult | null = null;
  let loaded: Loaded[] = [];
  let scores: ReviewScores | undefined;
  let passed = false;
  const figma = { level: "write" as const, server: o.config.figma?.server ?? "figma-4dd", url: o.config.figma?.url ?? "https://mcp.figma.com/mcp" };

  if (part === "research") {
    const ctx = researchContext(root, nodes, plan, !!o.publicRemote, last.text);
    loaded = ctx.loaded;
    // 모으기·분석·방향을 한 차례에 하므로 시간 제한을 두 배로 (2026-12-04)
    turn = adapter.runTurn({ root, prompt: ctx.prompt, sessionId: null, env, timeoutMs: timeoutMs * 2, web: true });
    if (turn.ok && !hookAlive(root, runId)) stop = `훅이 돌지 않았습니다 (${adapter.agent} 세션 시작 기록 없음)`;
  } else {
    const all = plan.kind === "refine" ? [plan.from!.split("/")[1]] : [...DRAFT_LETTERS];
    // 지난 관문에 걸린 시안을 지금 하네스로 다시 봐서, 이제 지나는 시안은 다시 그리지 않는다 (하네스를 고친 뒤 다시 돌 때).
    // 리뷰에서 걸린 시안(P0·P1)은 관문을 지나도 다시 그린다 (r4 실행에서 찾음: 다시 보기만 해 횟수 제한에 닿음)
    const reviewFailed = /^시안 리뷰 실패/m.test(last.text);
    const recheck = last.bad.length && !reviewFailed && all.every((x) => draftIds(root, round).includes(x)) ? checkDrafts(root, round, all, researchRoundOf(plan)) : null;
    const ids = !last.bad.length ? all : recheck?.ok ? [] : recheck?.bad.length ? recheck.bad : last.bad;
    if (recheck) notes.push(recheck.ok ? `지난 관문의 시안 ${last.bad.join(", ")}이 지금 하네스로는 지나 다시 그리지 않음` : `다시 그릴 시안: ${ids.join(", ") || "없음"}`);
    const ctx = draftsContext(root, nodes, plan, ids.length ? ids : all, last.text);
    loaded = ctx.loaded;
    const rr = researchRoundOf(plan);
    if (!ids.length) turn = { ok: true, sessionId: null, text: "", costUsd: 0, minutes: 0, turns: 0, timedOut: false };
    let session: string | null = null;
    for (const [i, id] of ids.entries()) {
      // 방향의 레퍼런스 이미지 (Codex는 붙여 넘김, Claude는 경로를 Read로)와 분석 카드
      const dir = readResearch(root, rr).directions.find((d) => d.id === id);
      const refImages = passImages(root, (dir?.references ?? []).map((r) => r.image).filter((x): x is string => !!x && existsSync(join(root, x))), loaded);
      const cards = (dir?.references ?? []).map((r) => (r.id ? readText(root, analysisPath(rr, r.id)) : null)).filter((x): x is string => !!x);
      for (const r of dir?.references ?? []) if (r.id) { const text = readText(root, analysisPath(rr, r.id)); if (text) loaded.push({ kind: "file", id: analysisPath(rr, r.id), hash: shortHash(text) }); }
      const head = i === 0 ? ctx.prompt : "";
      const prompt = `${head}\n## 이번 차례: 시안 ${id}${dir ? ` (방향 ${id}: ${dir.idea}${dir.based_on ? ` · 분석에서: ${dir.based_on}` : ""})` : ""}\n이 시안 하나만 그리고 \`${roundDir(round)}/${id}.json\`과 이미지를 남긴 뒤 끝냅니다.${refImages.length ? `\n이 방향의 레퍼런스 이미지 (Read 도구로 엶): ${refImages.map((p) => `\`${p}\``).join(", ")}` : ""}${cards.length ? `\n\n### 이 방향의 분석 카드 (잰 값 measured는 하네스가 잼)\n${cards.map((c) => `\`\`\`json\n${c.trim()}\n\`\`\``).join("\n")}` : ""}\n`;
      const images = [...(i === 0 ? ctx.images : []), ...refImages];
      const t = adapter.runTurn({ root, prompt, sessionId: session, env, timeoutMs, figma, ...(images.length ? { images } : {}) });
      turn = addTurns(turn, t, session !== null && t.sessionId === session);
      if (i === 0 && t.ok && !hookAlive(root, runId)) {
        stop = `훅이 돌지 않았습니다 (${adapter.agent} 세션 시작 기록 없음)`;
        break;
      }
      if (!t.ok) break;
      session = t.sessionId;
    }
  }
  const intact = ledgerIntact(root, snap);
  if (!intact.allowed) stop = `원장이 세션 동안 바뀌었습니다: ${intact.reason}`;
  const diff = checkDiff(root, DRAFT_NODE, runId, true, nodes, null);
  if (diff.violations.length) notes.push(diff.message);
  if (!turn!.ok) notes.push(`세션 차례가 실패했습니다: ${turn!.error ?? "알 수 없는 오류"}`);

  let reviewTurn: TurnResult | undefined;
  if (!stop && turn!.ok && !diff.violations.length) {
    if (part === "research") {
      const g = checkResearch(root, round, !!o.publicRemote);
      notes.push(g.detail);
      // 재지 못한 레퍼런스 이미지와 그 까닭을 원장 loaded에 남긴다
      for (const x of g.skipped) loaded.push({ kind: "file", id: x.file, skipped: x.reason });
      passed = g.ok;
      // 무료 출처로 같은 종류의 화면이 모자라면 다시 시키지 않고 사람에게 알린다 (Mobbin은 오너가 정함, 2026-12-04)
      if (g.shortage) stop = `레퍼런스가 모자랍니다 (무료 출처): ${g.shortage}`;
    } else {
      const ids = draftIds(root, round);
      const want = plan.kind === "refine" ? [plan.from!.split("/")[1]] : [...DRAFT_LETTERS];
      const missing = want.filter((x) => !ids.includes(x));
      const g = checkDrafts(root, round, want, researchRoundOf(plan));
      notes.push(missing.length ? `${g.detail}\n없는 시안: ${missing.join(", ")}` : g.detail);
      if (g.ok) {
        const r = runDraftReview({ root, config: o.config, nodes, adapter, round, researchRound: researchRoundOf(plan), ids: want, env, timeoutMs });
        reviewTurn = r.turn;
        loaded.push(...r.loaded);
        notes.push(r.summary);
        scores = r.scores;
        passed = r.passed;
        if (r.stop) stop = r.stop;
      }
    }
  }
  const summary = [`N00F 시안 ${part === "research" ? "레퍼런스 차례" : "시안 차례"} (r${round}) ${stop ? `멈춤: ${stop}` : passed ? "통과" : "실패"}`, ...notes].join("\n");
  mkdirSync(join(root, GATE_DIR), { recursive: true });
  writeFileSync(join(root, GATE_DIR, `${runId}.summary.md`), summary + "\n", "utf8");
  const both = reviewTurn ? addTurns(turn, reviewTurn, false) : turn!;
  const figmaCalls = part === "drafts" ? countFigmaCalls(readEvents(root).events, runId) : undefined;
  appendEvent(root, H, {
    type: "node_end",
    id: runId,
    node: DRAFT_NODE,
    task: null,
    result: stop ? "wait" : passed ? "pass" : "fail",
    session: turn!.sessionId,
    loaded,
    ...(both.tokens ? { tokens: both.tokens } : {}),
    ...(both.costUsd !== undefined ? { cost_usd: Math.round(both.costUsd * 1e6) / 1e6 } : {}),
    minutes: both.minutes,
    ...(both.turns !== undefined ? { turns: both.turns } : {}),
    ...(figmaCalls ? { figma_calls: figmaCalls } : {}),
    ...(scores ? { review_scores: scores } : {}),
    part,
    round,
  });
  return { runId, passed, ...(stop ? { stop } : {}), summary, turn: both, part, round };
}

/** 시안 리뷰 (읽기 전용 새 세션): 시안마다 P0·P1 거르기와 추천. 결과를 review.json으로 남긴다 */
function runDraftReview(o: { root: string; config: Config; nodes: NodeSet; adapter: Adapter; round: number; researchRound?: number; ids: string[]; env: Record<string, string>; timeoutMs: number }): { passed: boolean; stop?: string; summary: string; turn: TurnResult; loaded: Loaded[]; scores?: ReviewScores } {
  const { root, nodes, round, ids } = o;
  const loaded: Loaded[] = [];
  const images: string[] = [];
  const blocks: string[] = [];
  for (const id of ids) {
    const rel = `${roundDir(round)}/${id}.json`;
    const text = readText(root, rel) ?? "";
    loaded.push({ kind: "file", id: rel, hash: shortHash(text) });
    const d = readDraft(root, round, id).draft;
    const pics = [d?.parts, ...(d?.screens.map((s) => s.image) ?? []), ...(d?.references.map((r) => r.image) ?? [])].filter((x): x is string => !!x && existsSync(join(root, x)));
    const paths = passImages(root, pics, loaded);
    images.push(...paths);
    const rr = o.researchRound ?? round;
    const dir = readResearch(root, rr).directions.find((x) => x.id === id);
    const cards = (dir?.references ?? []).flatMap((r) => {
      if (!r.id) return [];
      const rel = analysisPath(rr, r.id);
      const card = readText(root, rel);
      if (!card) return [];
      loaded.push({ kind: "file", id: rel, hash: shortHash(card) });
      return [`- ${r.id}${r.main ? " (주된 방향)" : ""} ${r.name}: \`\`\`json\n${card.trim()}\n\`\`\``];
    });
    blocks.push(`### 시안 ${id} (${rel})\n\`\`\`json\n${text.trim()}\n\`\`\`\n이미지 (Read 도구로 엶): ${paths.map((p, i) => `\`${p}\` (${pics[i]})`).join(", ")}${cards.length ? `\n\n#### 시안 ${id} 방향의 분석 카드\n${cards.join("\n")}` : ""}`);
  }
  const rubric = existsSync(RUBRIC_FILE) ? readFileSync(RUBRIC_FILE, "utf8") : "";
  if (rubric) loaded.push({ kind: "file", id: RUBRIC_ID, hash: shortHash(rubric) });
  const prompt = [
    header(round, "시안 리뷰", "없음 (읽기 전용)"),
    instruction(nodes, "N00F.drafts.review.md", loaded, "N00F.drafts.review"),
    rubric.trim(),
    `### 제품 목표 (${PRODUCT_FILE})\n${(readText(root, PRODUCT_FILE) ?? "").trim()}`,
    ...blocks,
    "### 닮음 대조\n시안마다 주된 레퍼런스의 분석 카드 열 항목(느낌 여섯, 구성 넷)과 applied의 레퍼런스 항목을 시안 이미지와 대조해 `resemblance`에 하나씩 적습니다(보이나, 어디에). 주된 레퍼런스의 느낌 요소(색 쓰는 법, 글자 성격, 모양, 밀도와 여백) 가운데 둘 넘게 보이지 않으면 P1 「레퍼런스와 느낌이 다름」입니다.",
  ].filter(Boolean).join("\n\n") + "\n";
  const before = readEvents(root).events.filter((e) => e.type === "hook_run" && e.check === "session" && e.run === o.env.FOURDD_NODE_RUN).length;
  const turn = o.adapter.runTurn({ root, prompt, sessionId: null, env: o.env, timeoutMs: o.timeoutMs, readOnly: true, jsonSchema: DRAFT_REVIEW_SCHEMA, ...(images.length ? { images } : {}) });
  const after = readEvents(root).events.filter((e) => e.type === "hook_run" && e.check === "session" && e.run === o.env.FOURDD_NODE_RUN).length;
  if (turn.ok && after <= before) return { passed: false, stop: `훅이 돌지 않았습니다 (${o.adapter.agent} 시안 리뷰 세션 시작 기록 없음)`, summary: "시안 리뷰 멈춤", turn, loaded };
  const v = turn.ok ? parseDraftReview(turn.structured ?? safeJson(turn.text), ids) : null;
  if (!v) return { passed: false, summary: turn.ok ? "시안 리뷰 결과를 정해진 형식으로 읽지 못했습니다" : `시안 리뷰 세션이 실패했습니다: ${turn.error ?? ""}`, turn, loaded };
  const count = (s: Severity) => v.findings.filter((f) => f.severity === s).length;
  const scores: ReviewScores = { p0: count("P0"), p1: count("P1"), p2: count("P2"), p3: count("P3") };
  const bad = [...new Set(v.findings.filter((f) => f.severity === "P0" || f.severity === "P1").map((f) => f.draft).filter((x) => ids.includes(x)))].sort();
  const passed = v.pass && !bad.length;
  writeFileSync(join(root, roundDir(round), "review.json"), JSON.stringify({ pick: v.pick, pick_why: v.pick_why, findings: v.findings, ...(v.resemblance ? { resemblance: v.resemblance } : {}) }, null, 2) + "\n", "utf8");
  const lines = [
    `시안 리뷰 ${passed ? "통과" : "실패"} · ${scoreText(scores)}${v.pick ? ` · 추천 ${v.pick}: ${v.pick_why}` : ""}`,
    ...v.findings.map((f) => `- [${f.severity}] 시안 ${f.draft} ${f.why}`),
    ...(passed ? [] : [`고칠 시안: ${(bad.length ? bad : ids).join(", ")}`]),
  ];
  return { passed, summary: lines.join("\n"), turn, loaded, scores };
}

/** 이 차례에 쓴 표시 가격 (레퍼런스·시안·리뷰 합) */
export function roundCost(events: LedgerEvent[], round: number): number {
  return Math.round(events.reduce((a, e) => a + (e.type === "node_end" && e.node === DRAFT_NODE && e.round === round ? (e.cost_usd ?? 0) : 0), 0) * 100) / 100;
}

/** 지금까지 시안에 쓴 표시 가격 */
export function draftsCost(events: LedgerEvent[]): number {
  return Math.round(events.reduce((a, e) => a + (e.type === "node_end" && e.node === DRAFT_NODE && !!e.part ? (e.cost_usd ?? 0) : 0), 0) * 100) / 100;
}

// ---------------------------------------------------------------- 고른 시안을 제품 목표로 (PO 승인 때)

/** 고른 시안 (r2/B)을 읽는다 */
export function draftOf(root: string, ref: string): Draft | null {
  const m = /^r(\d+)\/([A-Z])$/.exec(ref);
  return m ? readDraft(root, Number(m[1]), m[2]).draft : null;
}

/** 레퍼런스에서 따라 할 점: 빌린 점, 없으면 시안이 그 레퍼런스에서 적용한 것 */
function noteOf(d: Draft, r: DraftReference): string {
  if (r.borrow) return r.borrow;
  const whats = (d.applied ?? []).filter((a) => a.ref === r.id).map((a) => a.what);
  return whats.length ? whats.join(", ") : `${r.screen ?? "화면"}의 느낌`;
}

/** 브랜드 방향 칸의 줄 (고른 시안에서) */
export function brandLines(d: Draft, refs: { target: string; note: string }[], ref: string): string {
  return [
    `- 시안: ${ref} ${d.name}`,
    `- 느낌: ${d.brand.feel.join(", ")}`,
    d.values
      ? `- 주 색: ${d.brand.color} · ${d.values.primary} ${d.values.primary_use}${d.values.primary_ratio !== null ? ` (면적 ${Math.round(d.values.primary_ratio * 100)}%)` : ""} · 바탕 ${d.values.background} (seed ${d.seed} ${d.variant}로 빈 색 역할을 채움)`
      : `- 주 색: ${d.brand.color} (seed ${d.seed} ${d.variant})`,
    d.values
      ? `- 글꼴 성격: ${d.brand.font} · 글꼴 ${loadFonts().find((f) => f.id === d.values!.font)?.family ?? d.values.font} (${d.values.font}) · 둥글기 ${d.values.radius_dp}dp, 좌우 여백 ${d.values.side_margin_dp}dp, 글자 단계 ${d.values.type_scale.join("/")}`
      : `- 글꼴 성격: ${d.brand.font}`,
    ...refs.map((r, i) => `- 좋은 화면 예${i === 0 ? " (주된 방향)" : ""}: ${r.target} · 따라 할 점: ${r.note}`),
    `- 피할 것: ${d.brand.avoid}`,
  ].join("\n");
}

/**
 * PO가 고른 시안을 제품 목표의 브랜드 방향과 design/references/로 옮긴다. 시안의 레퍼런스 이미지를 ref1… 로 복사하고(5장까지),
 * 이미지가 없는 레퍼런스는 링크로 적는다. design/는 잠긴 경로라 기준 해시를 새로 적고 잠금을 풀어 커밋한다
 */
export function applyChosenDraft(root: string, H: string, ref: string): string[] {
  const d = draftOf(root, ref);
  if (!d) throw new Error(`시안 ${ref}를 읽지 못했습니다`);
  for (const f of refFiles(root)) rmSync(join(root, f));
  mkdirSync(join(root, REFS_DIR), { recursive: true });
  const refs: { target: string; note: string }[] = [];
  let k = 0;
  const ordered = [...d.references].sort((a, b) => Number(b.id === d.main || !!b.main) - Number(a.id === d.main || !!a.main));
  for (const r of ordered.slice(0, 5)) {
    const abs = r.image ? join(root, r.image) : "";
    const ext = abs && existsSync(abs) ? imageExt(readFileSync(abs).subarray(0, 16)) : null;
    if (ext) {
      const target = `${REFS_DIR}/ref${++k}.${ext}`;
      copyFileSync(abs, join(root, target));
      refs.push({ target, note: `${noteOf(d, r)} (출처: ${r.name} ${r.link})` });
    } else refs.push({ target: r.link, note: `${noteOf(d, r)} (${r.name})` });
  }
  const product = readText(root, PRODUCT_FILE) ?? "";
  const lines = brandLines(d, refs, ref);
  const re = new RegExp(`(^## ${BRAND_SECTION}\\s*\\n)([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m");
  const next = re.test(product) ? product.replace(re, `$1${lines}\n\n`) : `${product.trimEnd()}\n\n## ${BRAND_SECTION}\n${lines}\n`;
  writeFileSync(join(root, PRODUCT_FILE), next);
  writeBaseline(root, computeBaseline(root, loadConfig(root)));
  git(root, ["add", "-A", "--", REFS_DIR, PRODUCT_FILE, ".4dd/baseline.json"]);
  git(root, ["commit", "-q", "--allow-empty", "-m", [`N00: 고른 시안 ${ref} ${d.name}을 브랜드 방향으로`, "", "4DD-Node: N00"].join("\n")], { FOURDD_ALLOW_LOCKED: "1" });
  appendEvent(root, H, { type: "commit", sha: git(root, ["rev-parse", "HEAD"]).trim(), node: "N00", task: null });
  return [PRODUCT_FILE, ...refFiles(root)];
}

/**
 * 시안 차례마다의 검토 페이지와 게시 주소 (2026-12-04 오너 지시: 차례마다 새 아티팩트, 앞뒤 차례를 서로 이음).
 * 제품 목표 검토 페이지(N00)를 만든 때의 시안 차례가 그 페이지의 차례다. 한 차례에 페이지가 여럿이면 마지막 것
 */
export function draftRoundPages(events: LedgerEvent[]): Map<number, { id: string; url?: string }> {
  const out = new Map<number, { id: string; url?: string }>();
  const urls = new Map<string, string>();
  for (const e of events) if (e.type === "review" && e.action === "published" && e.url) urls.set(e.id, e.url);
  events.forEach((e, i) => {
    if (e.type !== "review" || e.action !== "built" || e.node !== "N00" || e.page) return;
    const plan = draftPlan(events.slice(0, i + 1));
    if (plan.round < 1 || plan.next !== null) return;
    out.set(plan.round, { id: e.id, ...(urls.has(e.id) ? { url: urls.get(e.id)! } : {}) });
  });
  return out;
}

/** 검토 페이지가 보일 지금 차례의 시안 (차례 번호와 시안들, 리뷰, 비용) */
export function draftsForPage(root: string, events: LedgerEvent[], round?: number): { round: number; kind: DraftPlan["kind"]; drafts: Draft[]; review: DraftReview | null; cost: number; total: number; files: string[] } | null {
  const plan = draftPlan(events);
  const n = round ?? plan.round;
  const done = events.some((e) => e.type === "node_end" && e.node === DRAFT_NODE && e.part === "drafts" && e.round === n && e.result === "pass");
  if (!done) return null;
  const ids = draftIds(root, n);
  const drafts = ids.map((id) => readDraft(root, n, id).draft).filter((d): d is Draft => !!d);
  const files = drafts.flatMap((d) => [`${roundDir(n)}/${d.id}.json`, d.parts, ...d.screens.map((s) => s.image), ...d.references.map((r) => r.image).filter((x): x is string => !!x)]).filter((f) => existsSync(join(root, f)));
  const kind = n === plan.round ? plan.kind : draftPlan(events.slice(0, events.findLastIndex((e) => e.type === "node_end" && e.node === DRAFT_NODE && e.round === n) + 1)).kind;
  return { round: n, kind, drafts, review: readDraftReview(root, n), cost: roundCost(events, n), total: draftsCost(events), files: [...new Set(files)] };
}

