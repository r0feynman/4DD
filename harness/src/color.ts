// 조각 6: 색은 계산으로 (오너 결정 2026-12-04). 주 색 하나(seed)에서 Material 색 계산 도구(@material/material-color-utilities,
// Apache-2.0, 하네스에 잠금 파일과 함께 들어 있어 네트워크 없이 돎)로 Material 3 색 역할과 대비를 낸다. 디자인 세션은
// `4dd color --seed <#RRGGBB>`로 값을 받아 그대로 tokens.json에 쓰고, 관문 design_contrast가 근거 기록의 seed로 다시 계산해 견준다.

import { argbFromHex, hexFromArgb, Hct, MaterialDynamicColors, SchemeContent, SchemeExpressive, SchemeFidelity, SchemeNeutral, SchemeTonalSpot, SchemeVibrant } from "@material/material-color-utilities";
import { COLOR_ROLES, contrastRatio, parseHex } from "./design.ts";

/** 계산 방식 (Material의 스킴). tonal_spot이 기본: 주 색의 느낌을 지키며 차분함 */
export const COLOR_VARIANTS = ["tonal_spot", "content", "fidelity", "vibrant", "expressive", "neutral"] as const;
export type ColorVariant = (typeof COLOR_VARIANTS)[number];

/** tokens.json의 color에 쓰는 역할: 꼭 둘 열여덟과, 있으면 좋은 역할 */
export const EXTRA_ROLES = ["secondary", "onSecondary", "tertiary", "onTertiary", "tertiaryContainer", "onTertiaryContainer", "surfaceContainerLowest", "surfaceContainerHighest", "inverseSurface", "inverseOnSurface", "inversePrimary"] as const;

type SchemeCtor = new (source: Hct, isDark: boolean, contrastLevel: number) => unknown;
const CTORS: Record<ColorVariant, SchemeCtor> = {
  tonal_spot: SchemeTonalSpot as unknown as SchemeCtor,
  content: SchemeContent as unknown as SchemeCtor,
  fidelity: SchemeFidelity as unknown as SchemeCtor,
  vibrant: SchemeVibrant as unknown as SchemeCtor,
  expressive: SchemeExpressive as unknown as SchemeCtor,
  neutral: SchemeNeutral as unknown as SchemeCtor,
};

export class ColorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ColorError";
  }
}

/** 주 색 하나에서 Material 3 색 역할 (#RRGGBB, 대문자). 기본은 라이트 모드, dark면 어두운 바탕용 (시안의 바탕이 어두울 때) */
export function schemeFromSeed(seed: string, variant: ColorVariant = "tonal_spot", dark = false): Record<string, string> {
  if (!parseHex(seed)) throw new ColorError(`주 색은 #RRGGBB입니다: ${seed}`);
  if (!COLOR_VARIANTS.includes(variant)) throw new ColorError(`계산 방식은 ${COLOR_VARIANTS.join(", ")} 가운데 하나입니다: ${variant}`);
  const scheme = new CTORS[variant](Hct.fromInt(argbFromHex(seed)), dark, 0);
  const colors = MaterialDynamicColors as unknown as Record<string, { getArgb(s: unknown): number }>;
  const out: Record<string, string> = {};
  for (const role of [...COLOR_ROLES, ...EXTRA_ROLES]) out[role] = hexFromArgb(colors[role].getArgb(scheme)).toUpperCase();
  return out;
}

/** 글자 색과 바탕의 대비 (design_contrast와 같은 짝) */
export function rolePairs(color: Record<string, string>): { fg: string; bg: string; ratio: number }[] {
  const pairs: [string, string][] = [];
  for (const k of Object.keys(color)) {
    const m = /^on([A-Z]\w*)$/.exec(k);
    if (!m) continue;
    const base = m[1][0].toLowerCase() + m[1].slice(1);
    if (base in color) pairs.push([k, base]);
  }
  for (const fg of ["onSurface", "onSurfaceVariant"]) for (const bg of Object.keys(color).filter((k) => /^surfaceContainer/.test(k))) if (fg in color) pairs.push([fg, bg]);
  return pairs.map(([fg, bg]) => ({ fg, bg, ratio: Math.round(contrastRatio(parseHex(color[fg])!, parseHex(color[bg])!) * 100) / 100 }));
}

const contrastOf = (a: string, b: string) => contrastRatio(parseHex(a)!, parseHex(b)!);

/**
 * 분석 값으로 덮은 팔레트 (조각 6, 2026-12-04 오너 결정: 바탕·주 색은 레퍼런스 분석 값, seed 계산은 빈 역할을 채우는 데만).
 * 바탕이 어두우면 어두운 바탕용으로 나머지 역할을 채우고, 덮은 주 색 위 글자는 계산한 색·흰색·짙은 글자 가운데 대비가 큰 것
 */
export function paletteWithOverrides(seed: string, variant: ColorVariant, over: { primary?: string; surface?: string } = {}): Record<string, string> {
  const bg = over.surface && parseHex(over.surface) ? over.surface.toUpperCase() : null;
  const dark = !!bg && contrastOf(bg, "#FFFFFF") > contrastOf(bg, "#000000");
  const scheme = { ...schemeFromSeed(seed, variant, dark) };
  if (over.primary && parseHex(over.primary)) {
    scheme.primary = over.primary.toUpperCase();
    const light = schemeFromSeed(seed, variant, false);
    scheme.onPrimary = [scheme.onPrimary, "#FFFFFF", light.onSurface].reduce((a, b) => (contrastOf(b, scheme.primary) > contrastOf(a, scheme.primary) ? b : a));
  }
  if (bg) scheme.surface = bg;
  return scheme;
}

/** 근거 기록 color 줄의 덮어쓴 값: 「… · 덮어씀 primary #FEE500, surface #FEFEFE」 */
export function overridesOf(line: string): { primary?: string; surface?: string } {
  const out: { primary?: string; surface?: string } = {};
  const tail = /덮어씀\s*[:：]?\s*(.*)$/.exec(line)?.[1] ?? "";
  for (const m of tail.matchAll(/\b(primary|surface)\s*[:=]?\s*(#[0-9a-f]{6})\b/gi)) out[m[1] as "primary" | "surface"] = m[2].toUpperCase();
  return out;
}

/** 근거 기록의 color 줄에서 주 색과 계산 방식: 「- color: seed #2E6B4F tonal_spot …」 */
export function seedOf(line: string): { seed: string; variant: ColorVariant } | null {
  const m = /seed\s*[:=]?\s*(#[0-9a-f]{6})\b/i.exec(line);
  if (!m) return null;
  const v = COLOR_VARIANTS.find((x) => new RegExp(`\\b${x}\\b`).test(line)) ?? "tonal_spot";
  return { seed: m[1].toUpperCase(), variant: v };
}

/** 4dd color의 출력: tokens.json의 color에 그대로 넣을 JSON과 대비 표 */
export function colorReport(seed: string, variant: ColorVariant = "tonal_spot", over: { primary?: string; surface?: string } = {}): string {
  const overridden = Object.entries(over).filter(([, v]) => !!v) as [string, string][];
  const color = overridden.length ? paletteWithOverrides(seed, variant, over) : schemeFromSeed(seed, variant);
  const pairs = rolePairs(color);
  const low = pairs.filter((p) => p.ratio < 4.5);
  const note = overridden.length ? ` · 덮어씀 ${overridden.map(([k, v]) => `${k} ${v.toUpperCase()}`).join(", ")}` : "";
  return [
    `# 주 색 ${seed.toUpperCase()} · ${variant}${note} (Material 3)`,
    "## tokens.json의 color (그대로 씀. 더 필요한 색은 역할 이름 꼴로 더함)",
    JSON.stringify(color, null, 2),
    "## 글자와 바탕의 대비",
    ...pairs.map((p) => `- ${p.fg} / ${p.bg}: ${p.ratio}:1${p.ratio < 4.5 ? " (4.5:1 미만)" : ""}`),
    low.length ? `대비가 낮은 짝이 ${low.length}개입니다. 다른 계산 방식이나 주 색을 고릅니다.` : "모든 짝이 4.5:1 이상입니다.",
    `근거 기록의 color 줄에 「seed ${seed.toUpperCase()} ${variant}${note}」를 적습니다 (관문이 다시 계산해 견줌).`,
  ].join("\n");
}

/**
 * N00F design_contrast의 한 부분: 근거 기록의 color 줄에 적은 주 색과 계산 방식으로 다시 계산한 역할과 tokens.json의 color가 같은가.
 * 색을 손으로 고르지 않고 계산으로 정했는지 보는 검사다 (오너 결정 2026-12-04)
 */
export function checkSeedColors(root: string, read: (rel: string) => string | null, chosen?: { ref: string; seed: string; variant: string; primary?: string; background?: string } | null): { ok: boolean; detail: string } {
  const rationale = read("design/rationale.md") ?? "";
  const line = rationale.split(/\r?\n/).find((l) => /^\s*[-*]\s+`?color`?\s*[:：]/.test(l)) ?? "";
  const s = seedOf(line);
  if (!s) return { ok: false, detail: "근거 기록(design/rationale.md)의 「- color:」 줄에 주 색과 계산 방식을 적습니다 (예: seed #2E6B4F tonal_spot). 색은 4dd color --seed로 계산한 값을 씁니다" };
  let tokens: { color?: Record<string, unknown> };
  try {
    tokens = JSON.parse(read("design/tokens.json") ?? "{}") as typeof tokens;
  } catch {
    return { ok: false, detail: "design/tokens.json을 읽지 못했습니다" };
  }
  // 고른 시안이 있으면 그 시안의 분석 값(주 색, 바탕)으로 덮을 수 있고, 덮은 값은 그 시안의 값과 같아야 한다
  const over = overridesOf(line);
  const problems: string[] = [];
  if (Object.keys(over).length) {
    if (!chosen) problems.push(`근거 기록이 색을 덮어썼는데(${Object.entries(over).map(([k, v]) => `${k} ${v}`).join(", ")}) 고른 시안이 없습니다. 덮어쓰기는 고른 시안의 분석 값만 씁니다`);
    else {
      if (over.primary && over.primary !== (chosen.primary ?? "").toUpperCase()) problems.push(`덮어쓴 primary ${over.primary}가 고른 시안 ${chosen.ref}의 주 색 ${chosen.primary ?? "(없음)"}과 다릅니다`);
      if (over.surface && over.surface !== (chosen.background ?? "").toUpperCase()) problems.push(`덮어쓴 surface ${over.surface}가 고른 시안 ${chosen.ref}의 바탕 ${chosen.background ?? "(없음)"}과 다릅니다`);
    }
  }
  if (chosen && (s.seed !== chosen.seed.toUpperCase() || s.variant !== chosen.variant)) problems.push(`근거 기록의 주 색 ${s.seed} ${s.variant}가 고른 시안 ${chosen.ref}의 seed ${chosen.seed} ${chosen.variant}와 다릅니다`);
  const want = paletteWithOverrides(s.seed, s.variant, over);
  const got = tokens.color ?? {};
  const diff = COLOR_ROLES.filter((r) => typeof got[r] === "string" && String(got[r]).toUpperCase() !== want[r]).map((r) => `${r} ${String(got[r])} (계산 ${want[r]})`);
  if (diff.length) problems.push(`주 색 ${s.seed} ${s.variant}${Object.keys(over).length ? `와 덮어쓴 값(${Object.entries(over).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}로 계산한 값과 다른 색 역할: ${diff.join(", ")}. 4dd color --seed ${s.seed} --variant ${s.variant}의 값을 그대로 쓰고, 덮어쓴 역할만 바꿉니다`);
  return problems.length
    ? { ok: false, detail: problems.join("\n") }
    : { ok: true, detail: `색 역할이 주 색 ${s.seed}(${s.variant})${Object.keys(over).length ? `와 고른 시안의 분석 값(${Object.entries(over).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}로 계산한 값과 같습니다` };
}

/** 주 색의 색상 (HCT hue, 0~360). 시안끼리 주 색이 다른지 본다 */
export function hueOf(hex: string): number {
  return Hct.fromInt(argbFromHex(hex)).hue;
}

/** 두 색상의 차이 (0~180) */
export function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}
