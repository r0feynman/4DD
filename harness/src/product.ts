// 제품 목표와 완성 조건 specs/product.md (조각 4 명세 「파일 형식」, 「완성 조건과 진행도」)
//
//   ## 목표                한 문장
//   ## 완성 조건           - P1 [요구사항] 회원 가입하고 로그인할 수 있다   (ID, 확인 방법, 문장)
//   ## 이미 있는 요구사항  - P1: R1, R2, R5                              (N00 전에 끝난 기능의 잇기. 어느 조건에도 들지 않으면 - P-: R9)
//   ## 브랜드 방향         - 느낌: … · 주 색 · 글꼴 성격 · 좋은 화면 예 · 피할 것 (조각 6. 화면이 없는 서비스면 - 없음)
//   ## 범위 밖
//   ## 물을 것
//
// 새 요구사항은 N02가 spec.md의 요구사항 줄 끝에 (P2)를 달아 잇는다. 어느 조건에도 들지 않으면 (P-).
// 확인 방법이 요구사항인 조건은 이어진 요구사항이 모두 검증되면 채운 것이고(N32), PO인 조건은 PO가 N33에서 확인한다.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { BRAND_SECTION, missingRefFiles, parseBrand, type Brand } from "./designref.ts";
import { listItems, readText, sections } from "./plan.ts";
import { featureNames, parseSpec, type Requirement } from "./trace.ts";

export const PRODUCT_FILE = "specs/product.md";
export const PRODUCT_SECTIONS = ["목표", "완성 조건", "이미 있는 요구사항", BRAND_SECTION, "범위 밖", "물을 것"] as const;
/** 어느 완성 조건에도 들지 않는 요구사항의 표시 */
export const NO_CONDITION = "P-";
export const CHECK_METHODS = ["요구사항", "PO"] as const;
export type CheckMethod = (typeof CHECK_METHODS)[number];

export interface Condition {
  id: string;
  method: CheckMethod;
  text: string;
  line: number;
}

export interface Link {
  /** P1, 또는 어느 조건에도 들지 않음(P-) */
  p: string;
  reqs: string[];
  line: number;
}

export interface Product {
  goal: string;
  conditions: Condition[];
  links: Link[];
  outOfScope: string[];
  questions: string[];
  /** 브랜드 방향 (조각 6). 칸이 없으면 null (조각 6 전에 승인된 제품 목표) */
  brand: Brand | null;
  /** 칸이 빠졌거나 줄 형식이 틀린 곳 */
  problems: string[];
}

const COND_LINE = /^\s*[-*]\s+(P\d+)\s+\[(요구사항|PO)\]\s+(.+?)\s*$/;
const LINK_LINE = /^\s*[-*]\s+(P\d+|P-)\s*:\s*(.*?)\s*$/;
/** 요구사항 줄 끝의 완성 조건 표시: (P2), (P1, P3), (P-) */
const TAG = /\s*\((P(?:\d+|-)(?:\s*,\s*P(?:\d+|-))*)\)\s*$/;

/** 요구사항 문장 끝의 완성 조건 ID. 표시가 없으면 null */
export function requirementTags(text: string): string[] | null {
  const m = TAG.exec(text);
  return m ? m[1].split(",").map((x) => x.trim()) : null;
}

/** 요구사항 문장에서 완성 조건 표시를 뺀 것 (검토 페이지가 칩으로 따로 그림) */
export const stripTags = (text: string) => text.replace(TAG, "");

const lineOf = (text: string, needle: string) => text.split(/\r?\n/).findIndex((l) => l === needle) + 1;
const NONE = /^(없음|없습니다)\.?$/;

export function parseProduct(text: string): Product {
  const sec = sections(text);
  const problems: string[] = [];
  const missing = PRODUCT_SECTIONS.filter((s) => !sec.has(s));
  if (missing.length) problems.push(`칸이 없습니다: ${missing.map((s) => `## ${s}`).join(", ")}`);
  const goal = (sec.get("목표") ?? "").trim();
  if (!goal) problems.push("## 목표에 한 문장이 있어야 합니다");
  else if (goal.split(/\r?\n/).filter((l) => l.trim()).length > 1) problems.push("## 목표는 한 문장으로 씁니다");

  const conditions: Condition[] = [];
  for (const raw of (sec.get("완성 조건") ?? "").split(/\r?\n/)) {
    if (!/^\s*[-*]\s+/.test(raw)) continue;
    const m = COND_LINE.exec(raw);
    if (!m) {
      problems.push(`완성 조건 줄 형식이 틀립니다 (- P1 [요구사항] … 또는 - P2 [PO] …): ${raw.trim()}`);
      continue;
    }
    if (conditions.some((c) => c.id === m[1])) problems.push(`완성 조건 ID ${m[1]}가 겹칩니다`);
    conditions.push({ id: m[1], method: m[2] as CheckMethod, text: m[3], line: lineOf(text, raw) });
  }
  if (sec.has("완성 조건") && conditions.length === 0) problems.push("완성 조건(- P1 [요구사항] …)이 하나도 없습니다");

  const links: Link[] = [];
  for (const raw of (sec.get("이미 있는 요구사항") ?? "").split(/\r?\n/)) {
    if (!/^\s*[-*]\s+/.test(raw) || NONE.test(raw.replace(/^\s*[-*]\s+/, "").trim())) continue;
    const m = LINK_LINE.exec(raw);
    const reqs = m ? [...m[2].matchAll(/\bR\d+\b/g)].map((x) => x[0]) : [];
    if (!m || reqs.length === 0) {
      problems.push(`이미 있는 요구사항 줄 형식이 틀립니다 (- P1: R1, R2 또는 - P-: R9): ${raw.trim()}`);
      continue;
    }
    links.push({ p: m[1], reqs, line: lineOf(text, raw) });
  }

  const brandText = sec.get(BRAND_SECTION);
  const brand = brandText === undefined ? null : parseBrand(brandText);
  if (brand) problems.push(...brand.problems);

  return {
    goal,
    conditions,
    links,
    brand,
    outOfScope: listItems(sec.get("범위 밖")),
    questions: listItems(sec.get("물을 것")).filter((q) => !NONE.test(q)),
    problems,
  };
}

export function readProduct(root: string): Product | null {
  const text = readText(root, PRODUCT_FILE);
  return text === null ? null : parseProduct(text);
}

export const hasProduct = (root: string) => existsSync(join(root, PRODUCT_FILE));

/** 프로젝트의 모든 요구사항 (기능 폴더 이름과 함께) */
export function allRequirements(root: string): { feature: string; req: Requirement }[] {
  return featureNames(root).flatMap((f) => parseSpec(readText(root, `specs/${f}/spec.md`) ?? "", `specs/${f}/spec.md`).requirements.map((req) => ({ feature: f, req })));
}

/**
 * 요구사항마다 이어진 완성 조건: 요구사항 줄의 표시가 먼저, 없으면 product.md의 「이미 있는 요구사항」.
 * 어느 쪽에도 없으면 넣지 않는다 (N32가 셀 때 이어지지 않은 요구사항).
 */
export function conditionLinks(root: string, product: Product | null = readProduct(root)): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of product?.links ?? []) for (const r of l.reqs) out.set(r, [...new Set([...(out.get(r) ?? []), l.p])]);
  for (const { req } of allRequirements(root)) {
    const tags = requirementTags(req.text);
    if (tags) out.set(req.id, tags);
  }
  return out;
}

export interface CheckResult {
  ok: boolean;
  detail: string;
}

/** 화면이 있는 프로젝트인가 (조각 6: 브랜드 방향을 `- 없음`으로 둘 수 없음). 설정을 못 읽으면 모른다(null) */
export function projectHasScreens(root: string): boolean | null {
  try {
    const c = loadConfig(root);
    return c.work_type === "mobile" || c.work_type === "web" || (c.work_type === "feature" && (c.platforms?.length ?? 0) > 0);
  } catch {
    return null;
  }
}

/** N00 관문: 칸과 줄 형식. 브랜드 방향(조각 6)은 좋은 화면 예 파일이 있는지와, 화면이 있는 프로젝트면 `- 없음`이 아닌지도 본다 */
export function checkProductSections(root: string): CheckResult {
  const p = readProduct(root);
  if (!p) return { ok: false, detail: `${PRODUCT_FILE}이 없습니다` };
  const problems = [...p.problems];
  if (p.brand) {
    const missing = missingRefFiles(root, p.brand);
    if (missing.length) problems.push(`브랜드 방향의 좋은 화면 예 파일이 없습니다: ${missing.join(", ")} (PO가 준 사진은 design/references/에 있습니다)`);
    if (p.brand.none && projectHasScreens(root)) problems.push("화면이 있는 프로젝트라 브랜드 방향을 `- 없음`으로 두지 않고 `- 시안에서 고름`으로 둡니다 (하네스가 시안 3개를 만들어 PO가 고름)");
    if (p.brand.pending && projectHasScreens(root) === false) problems.push("화면이 없는 프로젝트라 브랜드 방향은 `- 없음`입니다");
  }
  const brand = !p.brand ? "" : p.brand.none ? " · 브랜드 방향 없음 (화면 없음)" : p.brand.pending ? " · 브랜드 방향은 시안에서 고름" : ` · 브랜드 방향 ${p.brand.feel.join(", ")} (좋은 화면 예 ${p.brand.refs.length}장)`;
  return problems.length
    ? { ok: false, detail: `product.md 형식: ${problems.join(" · ")}` }
    : { ok: true, detail: `목표: ${p.goal} · 완성 조건 ${p.conditions.length}개 (요구사항 ${p.conditions.filter((c) => c.method === "요구사항").length}, PO ${p.conditions.filter((c) => c.method === "PO").length})${brand} · 물을 것 ${p.questions.length}개` };
}

/** 표시 하나가 맞는 꼴인가: 있는 조건 ID들, 또는 P- 하나 */
function tagProblems(tags: string[], ids: Set<string>): string[] {
  if (tags.includes(NO_CONDITION) && tags.length > 1) return ["P-는 다른 ID와 함께 쓰지 않습니다"];
  return tags.filter((t) => t !== NO_CONDITION && !ids.has(t)).map((t) => `없는 완성 조건 ${t}`);
}

/**
 * 완성 조건 잇기.
 * - 기능이 주어지면 (N02): 그 기능의 요구사항마다 줄 끝에 (P1)이나 (P-)가 있고, 있는 조건을 가리킴. 제품 목표가 없는 프로젝트는 건너뜀
 * - 아니면 (N00): 「이미 있는 요구사항」이 있는 조건과 있는 요구사항을 가리키고, 이미 있는 요구사항이 모두 어딘가에 이어짐.
 *   요구사항 줄에 이미 단 표시(앞서 N02가 단 것)도 지금 조건을 가리켜야 한다 (조건 ID를 지우거나 바꾸지 않음)
 */
export function checkProductLinks(root: string, feature?: string | null): CheckResult {
  const p = readProduct(root);
  if (!p) return feature ? { ok: true, detail: "제품 목표(specs/product.md)가 없는 프로젝트라 완성 조건 잇기를 보지 않습니다" } : { ok: false, detail: `${PRODUCT_FILE}이 없습니다` };
  const ids = new Set(p.conditions.map((c) => c.id));
  const problems: string[] = [];
  if (feature) {
    const reqs = parseSpec(readText(root, `specs/${feature}/spec.md`) ?? "", "spec.md").requirements;
    for (const r of reqs) {
      const tags = requirementTags(r.text);
      if (!tags) problems.push(`${r.id}: 줄 끝에 이 요구사항이 채우는 완성 조건 ID를 답니다 (예: (P1), 어느 조건에도 들지 않으면 (P-))`);
      else problems.push(...tagProblems(tags, ids).map((m) => `${r.id}: ${m}`));
    }
    const counts = reqs.map((r) => requirementTags(r.text) ?? []).flat();
    return problems.length
      ? { ok: false, detail: `완성 조건 잇기: ${problems.join(" · ")} (완성 조건: ${[...ids].join(", ")})` }
      : { ok: true, detail: `완성 조건 잇기: 요구사항 ${reqs.length}개 (${[...new Set(counts)].join(", ") || "-"})` };
  }
  const all = allRequirements(root);
  const known = new Set(all.map((x) => x.req.id));
  const linked = new Set<string>();
  for (const l of p.links) {
    if (l.p !== NO_CONDITION && !ids.has(l.p)) problems.push(`이미 있는 요구사항이 없는 완성 조건 ${l.p}를 가리킵니다`);
    for (const r of l.reqs) {
      if (!known.has(r)) problems.push(`${l.p}: 없는 요구사항 ${r}`);
      linked.add(r);
    }
  }
  const unlinked: string[] = [];
  for (const { feature: f, req } of all) {
    const tags = requirementTags(req.text);
    if (tags) problems.push(...tagProblems(tags, ids).map((m) => `${f}/spec.md의 ${req.id} (${tags.join(", ")}): ${m}. 이미 단 조건 ID는 지우거나 바꾸지 않습니다`));
    else if (!linked.has(req.id)) unlinked.push(req.id);
  }
  if (unlinked.length) problems.push(`완성 조건에 잇지 않은 이미 있는 요구사항: ${unlinked.join(", ")} (## 이미 있는 요구사항에 - P1: R1처럼, 어느 조건에도 들지 않으면 - P-: R9)`);
  const used = p.conditions.map((c) => `${c.id} ${all.filter((x) => (requirementTags(x.req.text) ?? p.links.filter((l) => l.reqs.includes(x.req.id)).map((l) => l.p)).includes(c.id)).length}개`);
  return problems.length
    ? { ok: false, detail: `완성 조건 잇기: ${problems.join(" · ")}` }
    : { ok: true, detail: `완성 조건 잇기: 이미 있는 요구사항 ${all.length}개가 모두 이어짐 (${used.join(", ") || "-"})` };
}
