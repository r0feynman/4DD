// 스프린트 리뷰의 자료 (조각 4 명세 「노드마다 누가 무엇을」 N31·N31F·N32, 「완성 조건과 진행도」)
//
//   .4dd/sprint/<SP>/demo/demo.json   N31 시연 증거: 시나리오마다 어디서(backend, android, web) 통과했나, 로그, 끝 화면
//   .4dd/sprint/<SP>/side/side.json   N31F 나란히 비교: 화면 시나리오마다 프레임·Android·웹을 붙인 이미지와 차이 비율
//   .4dd/sprint/<SP>/verify.json      N32 판정: 요구사항마다 검증됨·안 됨과 근거
//
// 시연하는 것은 스프린트 기능의 시나리오와, 완성 조건에 이어진 요구사항(P-가 아닌)의 시나리오다.
// 판정하는 것은 스프린트 기능의 요구사항과, 이어진 요구사항 가운데 아직 검증된 적이 없는 것이다.
// 앞 스프린트에서 검증된 이어진 요구사항은 그대로 두되, 이번 시연에서 그 시나리오가 실패하면 「안 됨」이 된다(다시 못 채움).
// 이 파일들은 증거와 근거이고(git에 올리지 않음), 요구사항마다의 판정과 진행도는 원장의 progress 이벤트에 남는다.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { DIR, type LedgerEvent } from "./ledger.ts";
import { featurePlatforms, featureWorkType, readText, type Platform } from "./plan.ts";
import { conditionLinks, NO_CONDITION, readProduct, stripTags } from "./product.ts";
import { checkProject, type Scenario } from "./trace.ts";

export const sprintDir = (sprint: string) => `${DIR}/sprint/${sprint}`;
export const demoFile = (sprint: string) => `${sprintDir(sprint)}/demo/demo.json`;
export const sideFile = (sprint: string) => `${sprintDir(sprint)}/side/side.json`;
export const verifyFile = (sprint: string) => `${sprintDir(sprint)}/verify.json`;

/** 시나리오를 확인하는 곳: 백엔드 인수 테스트, 또는 화면 기능의 플랫폼 */
export type Place = "backend" | Platform;

export interface DemoItem {
  scenario: string;
  title: string;
  reqs: string[];
  feature: string;
  place: Place;
  /** missing: 인수 테스트 파일이 없음 */
  result: "pass" | "fail" | "missing";
  /** 관문 실행 기록의 로그 (.4dd/gates/GR….log) */
  log?: string;
  /** 끝 화면 (화면 시나리오) */
  shot?: string;
  /** 어느 실행의 결과인가: 마지막 N28을 다시 씀(N28) 또는 N31이 돌림 */
  from: "N28" | "N31";
}

export interface Demo {
  sprint: string;
  run: string;
  /** 마지막 N28 전체 회귀를 다시 쓴 경우 그 노드 실행과 커밋 */
  reused: { run: string; commit: string } | null;
  items: DemoItem[];
}

export interface SideItem {
  scenario: string;
  image: string | null;
  frame: string | null;
  diffs: { platform: Platform; percent?: number; ok: boolean; error?: string }[];
}

export interface Verdict {
  req: string;
  verified: boolean;
  evidence: string[];
  why: string;
}

export interface VerifyFile {
  sprint: string;
  run: string;
  verdicts: (Verdict & { feature: string })[];
}

const readJson = <T>(root: string, rel: string): T | null => {
  const text = readText(root, rel);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};
export const readDemo = (root: string, sprint: string) => readJson<Demo>(root, demoFile(sprint));
export const readSide = (root: string, sprint: string) => readJson<{ sprint: string; items: SideItem[] }>(root, sideFile(sprint));
export const readVerify = (root: string, sprint: string) => readJson<VerifyFile>(root, verifyFile(sprint));

export interface ScopeScenario {
  scenario: Scenario;
  feature: string;
  places: Place[];
}

/** 시연할 시나리오: 스프린트 기능의 시나리오 모두와, 완성 조건에 이어진 요구사항의 시나리오 */
export function demoScope(root: string, config: Config, sprintFeatures: string[]): ScopeScenario[] {
  const links = conditionLinks(root);
  const linked = new Set([...links].filter(([, ps]) => ps.some((p) => p !== NO_CONDITION)).map(([r]) => r));
  const out: ScopeScenario[] = [];
  for (const t of checkProject(root)) {
    const feature = t.dir.split("/").pop() ?? t.dir;
    const places = (): Place[] => {
      const ps = featurePlatforms(featureWorkType(root, feature, config.work_type), config.platforms);
      return ps.length ? ps : ["backend"];
    };
    for (const s of t.scenarios) {
      if (sprintFeatures.includes(feature) || s.reqs.some((r) => linked.has(r))) out.push({ scenario: s, feature, places: places() });
    }
  }
  return out;
}

/** 요구사항마다 가장 최근 판정 (원장의 progress 이벤트, 앞에서부터 덮어씀) */
export function latestVerdicts(events: LedgerEvent[]): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const e of events) {
    if (e.type !== "progress") continue;
    for (const r of e.verified) out.set(r, true);
    for (const r of e.failed) out.set(r, false);
  }
  return out;
}

export interface JudgeItem {
  req: string;
  feature: string;
  text: string;
  /** 이어진 완성 조건 (P-는 빼고) */
  conditions: string[];
  scenarios: { id: string; title: string; results: { place: Place; result: DemoItem["result"]; log?: string; shot?: string }[] }[];
}

export interface VerifyScope {
  /** 리뷰 세션이 판정할 요구사항 */
  judge: JudgeItem[];
  /** 앞 스프린트에서 검증되어 이어 가는 요구사항 (이번 시연에서 시나리오가 실패했는지와 함께) */
  carried: { req: string; feature: string; demoFailed: string[] }[];
}

/** N32가 판정할 요구사항: 스프린트 기능의 요구사항과, 완성 조건에 이어졌지만 아직 검증된 적이 없는 요구사항 */
export function verifyScope(root: string, sprint: string, sprintFeatures: string[], events: LedgerEvent[]): VerifyScope {
  const links = conditionLinks(root);
  const prior = latestVerdicts(events);
  const demo = readDemo(root, sprint);
  const traces = checkProject(root);
  const judge: JudgeItem[] = [];
  const carried: VerifyScope["carried"] = [];
  for (const t of traces) {
    const feature = t.dir.split("/").pop() ?? t.dir;
    for (const r of t.requirements) {
      const conditions = (links.get(r.id) ?? []).filter((p) => p !== NO_CONDITION);
      const inSprint = sprintFeatures.includes(feature);
      if (!inSprint && !conditions.length) continue;
      const scen = t.scenarios.filter((s) => s.reqs.includes(r.id));
      const results = (id: string) => (demo?.items ?? []).filter((d) => d.scenario === id).map((d) => ({ place: d.place, result: d.result, ...(d.log ? { log: d.log } : {}), ...(d.shot ? { shot: d.shot } : {}) }));
      if (!inSprint && prior.get(r.id) === true) {
        const demoFailed = scen.filter((s) => results(s.id).some((x) => x.result !== "pass")).map((s) => s.id);
        carried.push({ req: r.id, feature, demoFailed });
        continue;
      }
      judge.push({ req: r.id, feature, text: stripTags(r.text), conditions, scenarios: scen.map((s) => ({ id: s.id, title: s.title, results: results(s.id) })) });
    }
  }
  return { judge, carried };
}

export interface CheckResult {
  ok: boolean;
  detail: string;
}

/** N31 관문: 시연할 시나리오가 확인하는 곳마다 결과로 남았나 */
export function checkDemo(root: string, config: Config, sprint: string | null, sprintFeatures: string[]): CheckResult {
  if (!sprint) return { ok: false, detail: "열린 스프린트가 없습니다 (하네스 오류)" };
  const demo = readDemo(root, sprint);
  if (!demo) return { ok: false, detail: `${demoFile(sprint)}이 없습니다` };
  const missing = demoScope(root, config, sprintFeatures).flatMap((x) => x.places.filter((p) => !demo.items.some((d) => d.scenario === x.scenario.id && d.place === p)).map((p) => `${x.scenario.id}(${p})`));
  const count = (r: DemoItem["result"]) => demo.items.filter((d) => d.result === r).length;
  return missing.length
    ? { ok: false, detail: `시연에 빠진 시나리오: ${missing.join(", ")}` }
    : { ok: true, detail: `시연 ${demo.items.length}개: 통과 ${count("pass")}, 실패 ${count("fail")}, 테스트 없음 ${count("missing")}${demo.reused ? ` (마지막 N28 ${demo.reused.run}의 결과를 씀)` : ""}` };
}

/** N32 관문: 판정할 요구사항마다 판정과 근거가 있고, 「검증됨」이면 통과한 시나리오가 있음 */
export function checkVerify(root: string, sprint: string | null, sprintFeatures: string[], events: LedgerEvent[]): CheckResult {
  if (!sprint) return { ok: false, detail: "열린 스프린트가 없습니다 (하네스 오류)" };
  const v = readVerify(root, sprint);
  if (!v) return { ok: false, detail: `${verifyFile(sprint)}이 없습니다 (리뷰 결과를 정해진 형식으로 받지 못함)` };
  const { judge } = verifyScope(root, sprint, sprintFeatures, events);
  const problems: string[] = [];
  for (const j of judge) {
    const got = v.verdicts.filter((x) => x.req === j.req);
    if (!got.length) {
      problems.push(`${j.req}: 판정이 없습니다`);
      continue;
    }
    if (got.length > 1) problems.push(`${j.req}: 판정이 ${got.length}개입니다`);
    const x = got[0];
    if (!x.evidence.length) problems.push(`${j.req}: 근거(시나리오 ID나 화면·로그 파일)가 없습니다`);
    const own = new Set(j.scenarios.map((s) => s.id));
    const strange = x.evidence.filter((e) => /^S\d+$/.test(e) && !own.has(e));
    if (strange.length) problems.push(`${j.req}: 이 요구사항의 시나리오가 아닌 근거 ${strange.join(", ")}`);
    const passed = j.scenarios.filter((s) => s.results.length && s.results.every((r) => r.result === "pass")).map((s) => s.id);
    if (x.verified && !passed.length) problems.push(`${j.req}: 「검증됨」인데 시연에서 모두 통과한 시나리오가 없습니다`);
  }
  const extra = v.verdicts.filter((x) => !judge.some((j) => j.req === x.req)).map((x) => x.req);
  if (extra.length) problems.push(`판정할 요구사항이 아닌 판정: ${extra.join(", ")}`);
  const ok = v.verdicts.filter((x) => x.verified).length;
  return problems.length ? { ok: false, detail: `N32 판정: ${problems.join(" · ")}` } : { ok: true, detail: `N32 판정: 요구사항 ${judge.length}개 가운데 검증됨 ${ok}, 안 됨 ${judge.length - ok}` };
}

export interface ProgressCount {
  filled: string[];
  total: number;
  verified: string[];
  failed: string[];
  /** 조건마다 이어진 요구사항과 채움 (보고서·페이지용) */
  conditions: { id: string; method: string; reqs: string[]; filled: boolean }[];
}

/** PO가 스프린트 리뷰(N33)에서 「채움」이라고 한 완성 조건 (이해관계자의 말은 채우지 않음) */
export function poFills(events: LedgerEvent[]): string[] {
  return [...new Set(events.flatMap((e) => (e.type === "feedback" && e.by !== "stakeholder" ? (e.fills ?? []) : [])))];
}

export interface OpenBug {
  feedback: string;
  feature: string;
  refs: string[];
}

/**
 * 열린 버그: 분류가 버그인 피드백 가운데, 그 기능을 담고 분류 뒤에 시작한 스프린트가 아직 진행도(N32)까지 가지 않은 것.
 * closing: 지금 진행도를 세는 스프린트의 기능 (그 스프린트의 N32가 이 버그를 닫는다)
 */
export function openBugs(events: LedgerEvent[], closing: string[] = []): OpenBug[] {
  const out: OpenBug[] = [];
  events.forEach((e, i) => {
    if (e.type !== "classify" || e.kind !== "bug" || !e.feature || !e.feedback) return;
    const f = e.feature;
    const later = events.slice(i + 1);
    const sprints = later.filter((x): x is Extract<LedgerEvent, { type: "sprint" }> => x.type === "sprint" && x.action === "start" && x.features.includes(f)).map((x) => x.id);
    const closed = closing.includes(f) || later.some((x) => x.type === "progress" && sprints.includes(x.sprint));
    if (!closed) out.push({ feedback: e.feedback, feature: f, refs: e.refs ?? [] });
  });
  return out;
}

/**
 * 완성 조건 진행도. 확인 방법이 요구사항인 조건은 이어진 요구사항이 하나 이상이고 모두 가장 최근 판정이 「검증됨」이면 채운 것.
 * PO가 확인하는 조건은 PO가 스프린트 리뷰(N33)에서 「채움」이라고 한 것이다. 이 판정(verdicts)과 이어 가는 요구사항(carried)을 앞 판정 위에 덮고,
 * unverified(N33에서 버그가 남은 요구사항)는 「안 됨」으로 둔다 (다시 못 채움)
 */
export function countProgress(root: string, events: LedgerEvent[], verdicts: Verdict[], carried: VerifyScope["carried"], poFilled: string[] = poFills(events), unverified: string[] = []): ProgressCount {
  const latest = latestVerdicts(events);
  for (const v of verdicts) latest.set(v.req, v.verified);
  for (const c of carried) latest.set(c.req, c.demoFailed.length === 0);
  for (const r of unverified) latest.set(r, false);
  const now = [...new Set([...verdicts.map((v) => v.req), ...carried.map((c) => c.req), ...unverified])];
  const links = conditionLinks(root);
  const product = readProduct(root);
  const conditions = (product?.conditions ?? []).map((c) => {
    const reqs = [...links].filter(([, ps]) => ps.includes(c.id)).map(([r]) => r).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const filled = c.method === "PO" ? poFilled.includes(c.id) : reqs.length > 0 && reqs.every((r) => latest.get(r) === true);
    return { id: c.id, method: c.method, reqs, filled };
  });
  return {
    filled: conditions.filter((c) => c.filled).map((c) => c.id),
    total: conditions.length,
    verified: now.filter((r) => latest.get(r) === true),
    failed: now.filter((r) => latest.get(r) === false),
    conditions,
  };
}

/** 이 스프린트의 마지막 진행도 (N32 뒤, N33 분류 뒤에 다시 셈) */
export function sprintProgress(events: LedgerEvent[], sprint: string): Extract<LedgerEvent, { type: "progress" }> | undefined {
  return events.filter((e): e is Extract<LedgerEvent, { type: "progress" }> => e.type === "progress" && e.sprint === sprint).at(-1);
}

/**
 * 서비스 완성을 PO에게 물을 수 있나 (조각 4, N44): 이 스프린트의 마지막 진행도가 완성 조건을 모두 채웠고 열린 버그가 없음.
 * 완성 조건이 하나도 없으면(제품 목표 없음) 묻지 않는다
 */
export function serviceComplete(events: LedgerEvent[], sprint: string): boolean {
  const p = sprintProgress(events, sprint);
  return !!p && p.total > 0 && p.filled.length >= p.total && p.open_bugs === 0;
}

/** 마지막 진행도 (원장) */
export function lastProgress(events: LedgerEvent[]): Extract<LedgerEvent, { type: "progress" }> | undefined {
  return events.filter((e): e is Extract<LedgerEvent, { type: "progress" }> => e.type === "progress").at(-1);
}

/** N32 맥락: 판정할 요구사항과 그 시연 증거 (세션이 화면과 로그 파일을 직접 열어 봄) */
export function verifyBrief(root: string, sprint: string, sprintFeatures: string[], events: LedgerEvent[]): string {
  const { judge, carried } = verifyScope(root, sprint, sprintFeatures, events);
  const side = readSide(root, sprint);
  const demo = readDemo(root, sprint);
  const RESULT = { pass: "통과", fail: "실패", missing: "테스트 없음" } as const;
  const lines = [`## 판정할 요구사항 (${judge.length}개)`, demo?.reused ? `시연은 마지막 전체 회귀(${demo.reused.run}, 커밋 ${demo.reused.commit.slice(0, 7)})의 결과를 썼습니다. 그 뒤로 코드는 바뀌지 않았습니다.` : "시연은 N31이 이번에 돌린 결과입니다."];
  for (const j of judge) {
    lines.push("", `### ${j.req} ${j.text}${j.conditions.length ? ` (완성 조건 ${j.conditions.join(", ")})` : ""} · 기능 ${j.feature}`);
    if (!j.scenarios.length) lines.push("- 이 요구사항을 확인하는 시나리오가 없습니다.");
    for (const s of j.scenarios) {
      const res = s.results.length ? s.results.map((r) => `${r.place} ${RESULT[r.result]}${r.log ? ` (로그 ${r.log})` : ""}${r.shot ? ` (끝 화면 ${r.shot})` : ""}`).join(" · ") : "시연에 없음";
      const sd = side?.items.find((x) => x.scenario === s.id);
      const sideText = sd?.image ? ` · 나란히 비교 ${sd.image} (${sd.diffs.map((d) => `${d.platform} 차이 ${d.percent ?? "?"}%`).join(", ")})` : "";
      lines.push(`- 시나리오 ${s.id} 「${s.title}」: ${res}${sideText}`);
    }
  }
  if (carried.length) {
    lines.push("", "## 판정하지 않는 요구사항", `앞 스프린트에서 검증되어 이어 갑니다: ${carried.map((c) => `${c.req}${c.demoFailed.length ? ` (이번 시연에서 ${c.demoFailed.join(", ")} 실패 → 하네스가 「안 됨」으로 바꿈)` : ""}`).join(", ")}`);
  }
  return lines.join("\n");
}

/** 파일이 있는가 (프로젝트 기준 경로) */
export const have = (root: string, rel: string) => existsSync(join(root, rel));
export const readBytes = (root: string, rel: string) => readFileSync(join(root, rel));
