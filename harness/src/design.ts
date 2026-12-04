// 조각 3: 디자인 산출물의 형식과 관문 검사 (N00F 디자인 시스템, N03W 화면 상태, N03F 완성 화면).
//
//   design/tokens.json         Figma 변수를 옮긴 값 (color, space, font, radius). 앱 테마(mobile/theme.ts)는 이 파일을 그대로 가져다 씀
//                              조각 6: color는 Material 3 역할 이름, font는 글자 단계마다 {size, lineHeight, weight}
//   design/rationale.md        디자인 근거 기록 (조각 6, N00F가 그리기 전에 씀)
//   design/sample.png          디자인 시스템 페이지의 견본 프레임 이미지 (조각 6, N04 검토 페이지에 보임)
//   design/code-connect.json   기본 컴포넌트마다 Figma 노드와 코드 파일의 짝
//   specs/<기능>/states.md     화면 시나리오마다 다섯 상태(성공, 실패, 빈 상태, 로딩, 오류)의 와이어프레임, 또는 「화면 없음: 이유」
//   .feature의 「# figma: <node-id>」 시나리오의 끝 화면 프레임 (N03F가 시나리오 위에 붙임)
//
// Figma와 파일이 같은지는 리뷰 세션(L1)이 본다. 여기서는 파일끼리와 파일의 형식만 본다
// (Figma 변수를 읽는 REST API는 Enterprise 요금제에서만 되므로, 조각 3 명세 「구현하며 확인할 것」).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git.ts";
import { loadConfig } from "./config.ts";
import { RATIONALE_FILE } from "./designref.ts";
import type { LedgerEvent } from "./ledger.ts";
import type { WorkType } from "./nodes.ts";
import { featureFiles, featureWorkType, readText } from "./plan.ts";
import { parseFeature } from "./trace.ts";

export const TOKENS_FILE = "design/tokens.json";
export const CODE_CONNECT_FILE = "design/code-connect.json";
export const THEME_FILE = "mobile/theme.ts";
export const TOKEN_GROUPS = ["color", "space", "font", "radius"] as const;
/** 디자인 시스템의 부품 여덟 (조각 3은 넷으로 시작, 조각 6이 앱 바·카드·목록 줄·아이콘 버튼을 더함) */
export const BASE_COMPONENTS = ["Button", "TextField", "Text", "Banner", "AppBar", "Card", "ListItem", "IconButton"] as const;
export const SCREEN_STATES = ["성공", "실패", "빈 상태", "로딩", "오류"] as const;
const FIGMA_NODE = /^\d+[:-]\d+$/;
const FIGMA_LINE = /^\s*#\s*figma:\s*(\S+)\s*$/;

export interface CheckResult {
  ok: boolean;
  detail: string;
}

/** N00F: 토큰 파일의 네 묶음이 있고, 앱 테마가 그 파일을 그대로 가져다 쓴다 (값이 둘로 갈라지지 않게) */
export function checkTokens(root: string): CheckResult {
  const text = readText(root, TOKENS_FILE);
  if (text === null) return { ok: false, detail: `${TOKENS_FILE}이 없습니다` };
  let tokens: Record<string, unknown>;
  try {
    tokens = JSON.parse(text) as Record<string, unknown>;
  } catch (e) {
    return { ok: false, detail: `${TOKENS_FILE}을 JSON으로 읽지 못했습니다: ${(e as Error).message}` };
  }
  const empty = TOKEN_GROUPS.filter((g) => !tokens[g] || typeof tokens[g] !== "object" || Object.keys(tokens[g] as object).length === 0);
  if (empty.length) return { ok: false, detail: `${TOKENS_FILE}에 비었거나 없는 묶음: ${empty.join(", ")} (${TOKEN_GROUPS.join(", ")}이 있어야 함)` };
  const theme = readText(root, THEME_FILE);
  if (theme === null) return { ok: false, detail: `${THEME_FILE}이 없습니다` };
  if (!/(from\s+|require\()\s*["'](\.\.\/)+design\/tokens\.json["']/.test(theme)) {
    return { ok: false, detail: `${THEME_FILE}이 ${TOKENS_FILE}을 가져다 쓰지 않습니다. 값을 옮겨 적지 말고 import로 씁니다 (Figma·토큰·테마의 값이 갈라지지 않게)` };
  }
  return { ok: true, detail: `토큰 ${TOKEN_GROUPS.length}묶음이 있고 ${THEME_FILE}이 ${TOKENS_FILE}을 씁니다` };
}

interface Mapping {
  component?: unknown;
  figma?: unknown;
  code?: unknown;
}

/** N00F: 기본 컴포넌트 넷이 모두 Figma 노드와 코드 파일에 이어져 있다 */
export function checkCodeConnect(root: string): CheckResult {
  const text = readText(root, CODE_CONNECT_FILE);
  if (text === null) return { ok: false, detail: `${CODE_CONNECT_FILE}이 없습니다` };
  let list: Mapping[];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return { ok: false, detail: `${CODE_CONNECT_FILE}은 [{component, figma, code}] 목록이어야 합니다` };
    list = parsed as Mapping[];
  } catch (e) {
    return { ok: false, detail: `${CODE_CONNECT_FILE}을 JSON으로 읽지 못했습니다: ${(e as Error).message}` };
  }
  const problems: string[] = [];
  for (const c of BASE_COMPONENTS) {
    const m = list.find((x) => x.component === c);
    if (!m) {
      problems.push(`${c}: 연결 없음`);
      continue;
    }
    if (typeof m.figma !== "string" || !FIGMA_NODE.test(m.figma)) problems.push(`${c}: Figma 노드 ID가 없거나 형식이 다름 (예: 12:34)`);
    if (typeof m.code !== "string" || !existsSync(join(root, m.code))) problems.push(`${c}: 코드 파일이 없음 (${String(m.code)})`);
  }
  return problems.length
    ? { ok: false, detail: `Code Connect 연결이 모자랍니다:\n  - ${problems.join("\n  - ")}` }
    : { ok: true, detail: `기본 컴포넌트 ${BASE_COMPONENTS.length}개가 Figma 노드와 코드 파일에 이어져 있습니다` };
}

export interface ScenarioStates {
  /** 화면이 없는 시나리오면 그 이유 */
  noScreen?: string;
  states: Map<string, string>;
}

/** states.md: 「## S15」 아래 「- 성공: …」 다섯 줄, 또는 「- 화면 없음: 이유」 */
export function parseStates(text: string): Map<string, ScenarioStates> {
  const out = new Map<string, ScenarioStates>();
  let cur: ScenarioStates | null = null;
  for (const line of text.split("\n")) {
    const h = /^##\s+(S\d+)\b/.exec(line);
    if (h) {
      cur = { states: new Map() };
      out.set(h[1], cur);
      continue;
    }
    const m = /^\s*-\s+([^:：]+)[:：]\s*(.*)$/.exec(line);
    if (cur && m) {
      const key = m[1].trim();
      if (key === "화면 없음") cur.noScreen = m[2].trim();
      else cur.states.set(key, m[2].trim());
    }
  }
  return out;
}

/** 기능의 시나리오 ID (.feature 전부) */
function scenarioIds(root: string, feature: string): string[] {
  return featureFiles(root, feature).flatMap((f) => parseFeature(readText(root, f) ?? "", f).scenarios.map((s) => s.id));
}

/** 화면이 있는 시나리오 (states.md에서 「화면 없음」이 아닌 것) */
export function screenScenarios(root: string, feature: string): string[] {
  const states = parseStates(readText(root, `specs/${feature}/states.md`) ?? "");
  return scenarioIds(root, feature).filter((id) => !states.get(id)?.noScreen);
}

/** N03W: 모든 시나리오가 다섯 상태를 채웠거나 화면이 없다고 이유를 적었다 */
export function checkStates(root: string, feature: string): CheckResult {
  const file = `specs/${feature}/states.md`;
  const text = readText(root, file);
  if (text === null) return { ok: false, detail: `${file}이 없습니다` };
  const states = parseStates(text);
  const problems: string[] = [];
  for (const id of scenarioIds(root, feature)) {
    const s = states.get(id);
    if (!s) {
      problems.push(`${id}: 칸이 없음 (## ${id})`);
      continue;
    }
    if (s.noScreen !== undefined) {
      if (!s.noScreen) problems.push(`${id}: 화면 없음의 이유가 비었음`);
      continue;
    }
    const missing = SCREEN_STATES.filter((k) => !s.states.get(k));
    if (missing.length) problems.push(`${id}: 비었거나 없는 상태 ${missing.join(", ")} (해당 없으면 「해당 없음: 이유」)`);
  }
  return problems.length
    ? { ok: false, detail: `화면 상태가 모자랍니다:\n  - ${problems.join("\n  - ")}` }
    : { ok: true, detail: `시나리오 ${states.size}개의 화면 상태가 채워져 있습니다` };
}

/** .feature에서 시나리오마다 붙은 프레임 (「# figma: 12:345」 다음의 태그 줄) */
export function figmaFrames(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let pending: string | null = null;
  for (const line of text.split("\n")) {
    const m = FIGMA_LINE.exec(line);
    if (m) {
      pending = m[1];
      continue;
    }
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const tag = /@(S\d+)\b/.exec(line);
    if (pending && tag) out.set(tag[1], pending);
    pending = null;
  }
  return out;
}

/** 프레임 이미지 크기 (조각 3: 360×800 프레임을 3배로 받아 기기 화면 1080×2400과 같게) */
export const FRAME_SIZE = { width: 1080, height: 2400 };
export const FRAMES_DIR = "design/frames";

/** PNG 머리에서 너비와 높이. PNG가 아니면 null */
export function pngSize(file: string): { width: number; height: number } | null {
  if (!existsSync(file)) return null;
  const b = readFileSync(file).subarray(0, 24);
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

const withoutFrames = (text: string) =>
  text
    .split("\n")
    .filter((l) => !FIGMA_LINE.test(l))
    .join("\n")
    .trim();

/** N03F: 화면 시나리오마다 프레임이 붙었고, 프레임 줄 말고는 시나리오를 바꾸지 않았다 */
export function checkFrames(root: string, feature: string): CheckResult {
  const problems: string[] = [];
  const screens = new Set(screenScenarios(root, feature));
  for (const file of featureFiles(root, feature)) {
    const text = readText(root, file) ?? "";
    const frames = figmaFrames(text);
    for (const s of parseFeature(text, file).scenarios) {
      if (!screens.has(s.id)) continue;
      const node = frames.get(s.id);
      if (!node) problems.push(`${s.id}: 프레임 줄이 없음 (시나리오 위에 「# figma: <node-id>」)`);
      else if (!FIGMA_NODE.test(node)) problems.push(`${s.id}: 프레임 노드 ID 형식이 다름 (${node}, 예: 12:345)`);
      const img = `${FRAMES_DIR}/${s.id}.png`;
      const size = pngSize(join(root, img));
      if (!size) problems.push(`${s.id}: 프레임 이미지가 없거나 PNG가 아님 (${img}, download_assets를 3배로)`);
      else if (size.width !== FRAME_SIZE.width || size.height !== FRAME_SIZE.height) problems.push(`${s.id}: 프레임 이미지가 ${size.width}×${size.height}입니다. 기기 화면과 같은 ${FRAME_SIZE.width}×${FRAME_SIZE.height}이어야 함 (360×800 프레임을 3배로)`);
    }
    let before: string | null = null;
    try {
      before = git(root, ["show", `HEAD:${file}`]);
    } catch {
      before = null;
    }
    if (before !== null && withoutFrames(before) !== withoutFrames(text)) problems.push(`${file}: 프레임 줄 말고 시나리오가 바뀌었습니다. 시나리오는 N03에서만 고칩니다`);
  }
  return problems.length
    ? { ok: false, detail: `완성 화면 프레임이 모자랍니다:\n  - ${problems.join("\n  - ")}` }
    : { ok: true, detail: `화면 시나리오 ${screens.size}개에 프레임이 붙어 있습니다` };
}

// ---------------------------------------------------------------- 조각 6: 디자인 시스템의 기계 검사 (리뷰 전)

export { RATIONALE_FILE };

export const SAMPLE_FILE = "design/sample.png";
/** Material 3 색 역할 가운데 디자인 시스템이 꼭 두는 것 (harness/design/principles.md 「색 역할」) */
export const COLOR_ROLES = [
  "primary", "onPrimary", "primaryContainer", "onPrimaryContainer", "secondaryContainer", "onSecondaryContainer",
  "surface", "surfaceContainerLow", "surfaceContainer", "surfaceContainerHigh", "onSurface", "onSurfaceVariant",
  "outline", "outlineVariant", "error", "onError", "errorContainer", "onErrorContainer",
] as const;
/** 글자와 바탕의 대비 (원칙 7: 4.5:1 이상) */
export const MIN_CONTRAST = 4.5;
export const MIN_TYPE_STEPS = 5;
export const MIN_BODY_SIZE = 14;
export const RATIONALE_SECTIONS = ["주된 방향", "흔한 기본값 점검", "빌린 특징", "토큰 근거", "하지 않을 것"] as const;
export const RATIONALE_MAX_LINES = 40;

function readTokens(root: string): { tokens: Record<string, unknown> } | { error: string } {
  const text = readText(root, TOKENS_FILE);
  if (text === null) return { error: `${TOKENS_FILE}이 없습니다` };
  try {
    const t = JSON.parse(text) as unknown;
    return t && typeof t === "object" && !Array.isArray(t) ? { tokens: t as Record<string, unknown> } : { error: `${TOKENS_FILE}은 객체여야 합니다` };
  } catch (e) {
    return { error: `${TOKENS_FILE}을 JSON으로 읽지 못했습니다: ${(e as Error).message}` };
  }
}

/** #RGB, #RRGGBB, #RRGGBBFF → [r, g, b] (0~255). 투명도가 있거나 다른 꼴이면 null */
export function parseHex(v: unknown): [number, number, number] | null {
  if (typeof v !== "string") return null;
  let h = v.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.split("").map((c) => c + c).join("");
  if (/^[0-9a-f]{8}$/i.test(h) && /ff$/i.test(h)) h = h.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

/** WCAG 2 대비 (1~21) */
export function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const lum = (c: [number, number, number]) => {
    const [r, g, bl] = c.map((x) => {
      const s = x / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * N00F design_contrast: color 묶음에 Material 3 역할이 있고, 글자 색(on…)과 그 바탕의 대비가 4.5:1 이상.
 * 짝: onX ↔ X, 그리고 onSurface·onSurfaceVariant ↔ surfaceContainer… (면 위의 글자). 누를 수 없는 상태(disabled)는 뺀다
 */
export function checkContrast(root: string): CheckResult {
  const r = readTokens(root);
  if ("error" in r) return { ok: false, detail: r.error };
  const color = (r.tokens.color ?? {}) as Record<string, unknown>;
  const problems: string[] = [];
  const missing = COLOR_ROLES.filter((k) => !(k in color));
  if (missing.length) problems.push(`Material 3 색 역할이 없습니다: ${missing.join(", ")} (color의 이름은 역할 이름 그대로)`);
  const pairs: [string, string][] = [];
  for (const k of Object.keys(color)) {
    if (/disabled/i.test(k)) continue;
    const m = /^on([A-Z]\w*)$/.exec(k);
    if (!m) continue;
    const base = m[1][0].toLowerCase() + m[1].slice(1);
    if (base in color) pairs.push([k, base]);
  }
  for (const fg of ["onSurface", "onSurfaceVariant"]) for (const bg of Object.keys(color).filter((k) => /^surfaceContainer/.test(k))) if (fg in color) pairs.push([fg, bg]);
  const low: string[] = [];
  for (const [fg, bg] of pairs) {
    const a = parseHex(color[fg]);
    const b = parseHex(color[bg]);
    if (!a || !b) {
      problems.push(`${!a ? fg : bg}의 값이 #RRGGBB가 아닙니다 (${String(!a ? color[fg] : color[bg])}). 글자와 바탕 색은 투명도 없이 씁니다`);
      continue;
    }
    const c = contrastRatio(a, b);
    if (c < MIN_CONTRAST) low.push(`${fg} ${String(color[fg])} / ${bg} ${String(color[bg])} = ${c.toFixed(2)}:1`);
  }
  if (low.length) problems.push(`글자와 바탕의 대비가 ${MIN_CONTRAST}:1보다 낮습니다: ${low.join(" · ")}`);
  return problems.length
    ? { ok: false, detail: `색 대비 (design_contrast):\n  - ${problems.join("\n  - ")}` }
    : { ok: true, detail: `Material 3 색 역할 ${COLOR_ROLES.length}개가 있고 글자·바탕 짝 ${pairs.length}개가 모두 ${MIN_CONTRAST}:1 이상입니다` };
}

/** N00F design_scale: 글자 단계가 다섯 이상(크기·굵기가 다른 것), 본문(body…)은 14 이상, 줄 높이가 있음, 간격은 4의 배수 */
export function checkScale(root: string): CheckResult {
  const r = readTokens(root);
  if ("error" in r) return { ok: false, detail: r.error };
  const font = (r.tokens.font ?? {}) as Record<string, unknown>;
  const space = (r.tokens.space ?? {}) as Record<string, unknown>;
  const problems: string[] = [];
  const steps = Object.entries(font).filter(([, v]) => v && typeof v === "object" && typeof (v as { size?: unknown }).size === "number") as [string, { size: number; lineHeight?: unknown; weight?: unknown }][];
  const kinds = new Set(steps.map(([, v]) => `${v.size}/${String(v.weight ?? "")}`));
  if (kinds.size < MIN_TYPE_STEPS) problems.push(`글자 단계가 ${kinds.size}개입니다. 크기나 굵기가 다른 단계를 ${MIN_TYPE_STEPS}개 이상 둡니다 (font.<이름>: {size, lineHeight, weight}, 예: headlineMedium, titleLarge, bodyLarge, bodyMedium, labelLarge)`);
  for (const [k, v] of steps) {
    if (/^body/i.test(k) && v.size < MIN_BODY_SIZE) problems.push(`본문 글자 ${k}가 ${v.size}입니다 (${MIN_BODY_SIZE} 이상)`);
    if (typeof v.lineHeight !== "number" || v.lineHeight < v.size) problems.push(`${k}에 줄 높이(lineHeight, 글자 크기 이상)가 없습니다`);
  }
  const bad = Object.entries(space).filter(([k, v]) => typeof v === "number" && v % 4 !== 0 && !(/^(hairline|border|stroke)/i.test(k) && v <= 2));
  if (bad.length) problems.push(`간격이 4의 배수가 아닙니다: ${bad.map(([k, v]) => `${k} ${String(v)}`).join(", ")} (선 두께는 hairline·border로 시작하는 이름, 2 이하)`);
  if (!Object.values(space).some((v) => typeof v === "number")) problems.push("간격(space) 값이 없습니다");
  return problems.length
    ? { ok: false, detail: `글자 단계와 간격 (design_scale):\n  - ${problems.join("\n  - ")}` }
    : { ok: true, detail: `글자 단계 ${kinds.size}개 (${steps.map(([k, v]) => `${k} ${v.size}`).join(", ")}), 간격이 모두 4의 배수입니다` };
}

/**
 * N00F rationale_complete: 디자인 근거 기록에 다섯 칸이 있고 비지 않았으며, 토큰 근거에 묶음 넷(color, space, font, radius)과
 * 부품 여덟마다 「- 이름: 근거」 줄이 있고, 40줄 안이다
 */
export function checkRationale(root: string): CheckResult {
  const text = readText(root, RATIONALE_FILE);
  if (text === null) return { ok: false, detail: `${RATIONALE_FILE}이 없습니다. 디자인 시스템을 그리기 전에 근거 기록을 먼저 씁니다` };
  const problems: string[] = [];
  const sec = new Map<string, string[]>();
  let cur: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      cur = h[1];
      sec.set(cur, []);
    } else if (cur && /^\s*[-*]\s+\S/.test(line)) sec.get(cur)!.push(line.replace(/^\s*[-*]\s+/, "").trim());
  }
  const missing = RATIONALE_SECTIONS.filter((s) => !sec.has(s));
  if (missing.length) problems.push(`칸이 없습니다: ${missing.map((s) => `## ${s}`).join(", ")}`);
  const empty = RATIONALE_SECTIONS.filter((s) => sec.has(s) && !sec.get(s)!.length);
  if (empty.length) problems.push(`빈 칸: ${empty.map((s) => `## ${s}`).join(", ")} (없으면 「- 없음: 까닭」)`);
  const lines = sec.get("토큰 근거") ?? [];
  const has = (name: string) => lines.some((l) => new RegExp(`^\`?${name}\`?\\s*[:：]\\s*\\S`).test(l));
  const noReason = [...TOKEN_GROUPS, ...BASE_COMPONENTS].filter((n) => !has(n));
  if (sec.has("토큰 근거") && noReason.length) problems.push(`토큰 근거에 근거 줄이 없는 묶음·부품: ${noReason.join(", ")} (「- color: …」처럼 한 줄씩)`);
  const n = text.split(/\r?\n/).filter((l) => l.trim()).length;
  if (n > RATIONALE_MAX_LINES) problems.push(`${n}줄입니다 (${RATIONALE_MAX_LINES}줄 안)`);
  return problems.length
    ? { ok: false, detail: `디자인 근거 기록 (rationale_complete):\n  - ${problems.join("\n  - ")}` }
    : { ok: true, detail: `디자인 근거 기록에 다섯 칸과 묶음 ${TOKEN_GROUPS.length}개·부품 ${BASE_COMPONENTS.length}개의 근거가 있습니다 (${n}줄)` };
}

/**
 * N04를 통과한(패킷 0-1이 있는) 화면 기능 (조각 6). 하나라도 있으면 디자인 시스템을 다시 그리지 않는다:
 * 승인된 프레임과 구현을 모두 다시 해야 하기 때문이다 (명세 「나쁠 때 되돌리는 길」)
 */
export function approvedScreenFeatures(root: string, events: LedgerEvent[]): string[] {
  let projectType: WorkType = "backend";
  try {
    projectType = loadConfig(root).work_type;
  } catch {
    return [];
  }
  const approved = [...new Set(events.flatMap((e) => (e.type === "packet" && e.boundary === "0-1" ? [...(e.features ?? []), ...(e.feature ? [e.feature] : [])] : [])))];
  return approved.filter((f) => featureWorkType(root, f, projectType) !== "backend");
}
