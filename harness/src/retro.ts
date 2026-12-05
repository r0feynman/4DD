// 회고 (조각 4 6단계, Stage 4 N41~N44)
//
//   회고 패킷 .4dd/sprint/<SP>/retro-packet.md   하네스가 스프린트의 원장으로 뽑는 한 파일 (토큰을 쓰지 않음).
//     다섯 지표와 짝 지표(리뷰에서 나온 버그 수), 설계 ③의 질의 결과, 피드백 분류, 완성 조건 진행도,
//     지난 스프린트의 개선 후보가 재기로 한 지표의 이번 값. 회고 세션은 원장 대신 이 파일을 읽는다.
//   회고 retro/<SP>.md   회고 세션 하나가 N41~N44를 차례로 쓴다 (잘된 점, 아쉬운 점, 스펙과 화면 품질, 테스트 지표, 개선 항목).
//     줄마다 근거 ID(노드 실행 NR, 관문 GR, 훅 HR, 사람 개입 HU, 피드백 FB, 검토 RV, 패킷 PK)를 붙이고, 관문이 그 ID가 원장에 있는지 본다.
//   학습 후보 .4dd/learnings.yaml   N44의 개선 항목을 하네스가 후보(status: candidate)로만 더한다. 세션은 .4dd/를 쓰지 못하고,
//     이미 있는 항목은 고치지 않는다. 개발 세션의 맥락에는 넣지 않는다 (설계 ⑥: 승격은 조각 5).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";
import { BY_WORD, KIND_WORD, readQuote } from "./feedback.ts";
import { git } from "./git.ts";
import { DIR, type FeedbackKind, type LedgerEvent } from "./ledger.ts";
import { featureProfile } from "./profile.ts";
import { CAUSES, type NodeSet } from "./nodes.ts";
import { listItems, readText, sections } from "./plan.ts";
import { conditionLinks, readProduct } from "./product.ts";
import { buildReport, ownCosts, type Report } from "./report.ts";
import { openBugs, sprintDir, sprintProgress } from "./sprintreview.ts";

export const RETRO_DIR = "retro";
export const retroFile = (sprint: string) => `${RETRO_DIR}/${sprint}.md`;
export const retroPacketFile = (sprint: string) => `${sprintDir(sprint)}/retro-packet.md`;
/** 학습 항목 (human.ts의 LEARNINGS_FILE과 같음, 순환 import를 피해 따로 둠) */
export const LEARNINGS = `${DIR}/learnings.yaml`;
/** 회고의 칸 (조각 4 명세 「파일 형식」). 개선 항목은 N44가 씀 */
export const RETRO_SECTIONS = ["잘된 점", "아쉬운 점", "스펙과 화면 품질", "테스트 지표", "개선 항목"] as const;
export const IMPROVEMENTS = "개선 항목";
/** 학습 항목이 바꾸는 것의 종류 (설계 ⑥) */
export const LEARNING_KINDS = ["instruction", "skill", "gate", "hook", "node"] as const;
/** 지시문 개선 항목의 꼴: 「N24 지시문: <한 줄>」 (조각 5) */
export const INSTRUCTION_CHANGE = /^(N\d[\dD][FW]?)\s*지시문\s*[:：]\s*(.+)$/;
/** 근거로 쓰는 원장 ID: 노드 실행, 관문 실행, 훅 실행, 사람 개입, 피드백, 검토 페이지, 패킷 */
const EVIDENCE = /\b(?:NR|GR|HR|HU|FB|RV|PK)\d+\b/g;

type NodeEnd = Extract<LedgerEvent, { type: "node_end" }>;
type Human = Extract<LedgerEvent, { type: "human" }>;
type SprintEv = Extract<LedgerEvent, { type: "sprint" }>;
type Feedback = Extract<LedgerEvent, { type: "feedback" }>;
type Classify = Extract<LedgerEvent, { type: "classify" }>;
type GateRun = Extract<LedgerEvent, { type: "gate_run" }>;

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const byNum = (a: string, b: string) => Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, ""));

/** 원장에 있는 근거 ID 모두 */
export function ledgerIds(events: LedgerEvent[]): Set<string> {
  const out = new Set<string>();
  for (const e of events) {
    if (e.type === "node_start" || e.type === "gate_run" || e.type === "hook_run" || e.type === "human" || e.type === "feedback" || e.type === "packet") out.add(e.id);
    if (e.type === "review") out.add(e.id);
  }
  return out;
}

// ---------------------------------------------------------------- 스프린트의 기록

export interface SprintScope {
  sprint: string;
  features: string[];
  tasks: string[];
  /** 이 스프린트의 기록 (기능의 Stage 0부터 스프린트 리뷰까지. beforeRetro면 회고 노드 전까지) */
  events: LedgerEvent[];
  /** 기록의 첫 시각과 끝 시각 */
  from: string | null;
  to: string | null;
}

/** 스프린트를 연 순서 */
export function sprintOrder(events: LedgerEvent[]): string[] {
  return events.filter((e): e is SprintEv => e.type === "sprint" && e.action === "start").map((e) => e.id);
}

/**
 * 스프린트의 기록. 기능의 Stage 0은 그 기능이 이번에 줄에 선 곳(마지막 스토리나 피드백 분류)부터 스프린트를 열기 전까지,
 * Stage 1·3·4는 스프린트 ID로, Stage 2는 스프린트 백로그의 작업으로 묶는다. 관문·훅 실행과 실패 원인 분류는 그 노드 실행에 따라간다.
 * beforeRetro: 회고 노드(Stage 4)가 처음 시작한 곳에서 끊는다 (회고 패킷이 언제 만들어져도 같게)
 */
export function sprintScope(events: LedgerEvent[], nodes: NodeSet, sprint: string, opts: { beforeRetro?: boolean } = {}): SprintScope | null {
  const startIdx = events.findIndex((e) => e.type === "sprint" && e.action === "start" && e.id === sprint);
  if (startIdx < 0) return null;
  const features = [...(events[startIdx] as SprintEv).features];
  const packetTasks = new Set(events.flatMap((e) => (e.type === "packet" && e.boundary === "1-2" && e.sprint === sprint ? e.refs.filter((r) => /^T\d+$/.test(r)) : [])));
  const before = events.slice(0, startIdx);
  const entered = new Map(
    features.map((f) => [
      f,
      Math.max(
        0,
        before.findLastIndex((e) => (e.type === "human" && e.kind === "story" && e.feature === f) || (e.type === "classify" && !!e.feedback && e.kind !== "opinion" && e.feature === f)),
      ),
    ]),
  );
  const retroStart = opts.beforeRetro ? events.findIndex((e) => e.type === "node_start" && e.sprint === sprint && nodes.nodes[e.node]?.stage === 4) : -1;
  // 회고를 다시 하면(4dd retro again) 끝이 둘이라 마지막 끝까지 본다 (조각 5 9단계)
  const endAt = events.findLastIndex((e) => e.type === "sprint" && e.action === "end" && e.id === sprint);
  const end = retroStart >= 0 ? retroStart : endAt >= 0 ? endAt + 1 : events.length;
  // 1→2 패킷의 refs에는 다시 연 기능의 지난 작업(앞 스프린트나 하네스 전에 끝난 것)도 들어 있다. 이 스프린트 동안 노드가 돈 작업만
  // 이 스프린트의 작업으로 센다 (조각 4 9단계: SP2의 작업 4개가 다시 연 세 기능의 작업 17개로 세어져 작업당 지표가 작아졌음)
  const tasks = new Set(
    [...packetTasks].filter((t) => events.some((e, i) => i > startIdx && i < end && (e.type === "node_start" || e.type === "node_end") && e.task === t)),
  );
  const fbIds = new Set(events.filter((e): e is Feedback => e.type === "feedback" && e.sprint === sprint).map((e) => e.id));
  const runs = new Set<string>();
  const early = (i: number, f?: string) => !!f && features.includes(f) && i >= (entered.get(f) ?? 0) && i < startIdx;
  const out: LedgerEvent[] = [];
  events.forEach((e, i) => {
    if (i >= end) return;
    let keep = false;
    switch (e.type) {
      case "run_start":
        keep = true;
        break;
      case "node_start":
      case "node_end":
        keep = (!!e.task && tasks.has(e.task)) || e.sprint === sprint || (e.task === null && !e.sprint && early(i, e.feature));
        if (keep) runs.add(e.id);
        break;
      case "gate_run":
        keep = runs.has(e.run);
        break;
      case "hook_run":
        keep = !!e.run && runs.has(e.run);
        break;
      case "classify":
        keep = e.feedback ? fbIds.has(e.feedback) : runs.has(e.run);
        break;
      case "human":
        keep = (!!e.task && tasks.has(e.task)) || e.sprint === sprint || (!e.task && !e.sprint && early(i, e.feature));
        break;
      case "await_human":
        keep = (!!e.task && tasks.has(e.task)) || e.sprint === sprint || (!e.task && !e.sprint && early(i, e.feature));
        break;
      case "review":
      case "packet":
        keep = e.sprint === sprint || (!e.sprint && early(i, e.feature));
        break;
      case "feedback":
      case "progress":
        keep = e.sprint === sprint;
        break;
      case "sprint":
        keep = e.id === sprint;
        break;
      default:
        keep = false;
    }
    if (keep) out.push(e);
  });
  const stamped = out.filter((e) => e.type !== "run_start");
  return { sprint, features, tasks: [...tasks].sort(byNum), events: out, from: stamped[0]?.ts ?? null, to: stamped.at(-1)?.ts ?? null };
}

// ---------------------------------------------------------------- 스프린트 지표

export interface Hand {
  kind: string;
  /** 사람(각본 PO가 아님) */
  people: number;
  scripted: number;
  channels: Record<string, number>;
  ids: string[];
}

export interface FeedbackRow {
  id: string;
  by: Feedback["by"];
  kinds: { kind: FeedbackKind; feature: string | null; refs: string[] }[];
  on?: string;
  fills: string[];
}

export interface SprintMetrics {
  sprint: string;
  features: string[];
  tasks: string[];
  from: string | null;
  to: string | null;
  report: Report;
  /** 기능마다 지금까지 담긴 스프린트 (이 스프린트까지) */
  sprintsPerFeature: { feature: string; sprints: string[] }[];
  sprintsPerFeatureAvg: number | null;
  /** 짝 지표: 리뷰(N33)에서 버그로 분류된 피드백 */
  reviewBugs: string[];
  /** N32에서 「안 됨」인 요구사항과 그 노드 실행, N31 시연에서 실패한 시나리오 */
  verifyFailed: { reqs: string[]; run: string | null };
  feedback: FeedbackRow[];
  hands: Hand[];
  /** 실패 원인별 되돌림 (노드 실행 ID와 함께) */
  causes: Record<string, string[]>;
  /** 작업마다 마지막 N28의 테스트 수 */
  testCounts: { task: string; total: number; gate: string }[];
  progress: Extract<LedgerEvent, { type: "progress" }> | null;
  costUsd: number;
}

const HAND_KIND = (e: Human | Feedback): string => {
  if (e.type === "feedback") return e.by === "stakeholder" ? "이해관계자의 말" : "스프린트 리뷰 답";
  if (e.kind === "story") return "스토리";
  if (e.kind === "product") return "제품 목표";
  if (e.kind === "opinion") return `${e.node} 의견 (PO가 아닌 사람)`;
  if (e.review && e.kind === "approve") return `${e.node} 승인`;
  if (e.review && e.kind === "reject") return `${e.node} 되돌림`;
  return `${e.node} ${e.kind}`;
};

export function sprintMetrics(events: LedgerEvent[], nodes: NodeSet, sprint: string, opts: { beforeRetro?: boolean } = {}): SprintMetrics | null {
  const scope = sprintScope(events, nodes, sprint, opts);
  if (!scope) return null;
  const ev = scope.events;
  const report = buildReport(ev, nodes);
  const order = sprintOrder(events);
  const upTo = order.slice(0, order.indexOf(sprint) + 1);
  const starts = events.filter((e): e is SprintEv => e.type === "sprint" && e.action === "start" && upTo.includes(e.id));
  const sprintsPerFeature = scope.features.map((f) => ({ feature: f, sprints: starts.filter((s) => s.features.includes(f)).map((s) => s.id) }));
  const fbs = ev.filter((e): e is Feedback => e.type === "feedback");
  const cls = ev.filter((e): e is Classify => e.type === "classify" && !!e.feedback && !!e.kind);
  const ends = ev.filter((e): e is NodeEnd => e.type === "node_end");
  const prog = sprintProgress(ev, sprint) ?? null;
  const n32 = ends.filter((e) => e.node === "N32" && e.result === "pass").at(-1);
  const firstProgress = ev.find((e): e is Extract<LedgerEvent, { type: "progress" }> => e.type === "progress");
  const hands = new Map<string, Hand>();
  for (const e of ev) {
    if (e.type !== "human" && e.type !== "feedback") continue;
    const k = HAND_KIND(e);
    const h = hands.get(k) ?? { kind: k, people: 0, scripted: 0, channels: {}, ids: [] };
    if (e.by === "script") h.scripted++;
    else h.people++;
    const ch = e.channel ?? "chat";
    h.channels[ch] = (h.channels[ch] ?? 0) + 1;
    h.ids.push(e.id);
    hands.set(k, h);
  }
  const causes: Record<string, string[]> = {};
  for (const e of ends) if (e.result === "fail" && e.cause) (causes[e.cause] ??= []).push(e.id);
  for (const e of ev) if (e.type === "human" && e.kind === "reclassify" && e.cause) (causes[e.cause] ??= []).push(e.id);
  const testCounts = scope.tasks
    .map((t) => {
      const g = ev.filter((e): e is GateRun => e.type === "gate_run" && e.node === "N28" && e.task === t && !!e.tests).at(-1);
      return g ? { task: t, total: g.tests!.total, gate: g.id } : null;
    })
    .filter((x): x is { task: string; total: number; gate: string } => !!x);
  const own = ownCosts(events);
  return {
    sprint,
    features: scope.features,
    tasks: scope.tasks,
    from: scope.from,
    to: scope.to,
    report,
    sprintsPerFeature,
    sprintsPerFeatureAvg: sprintsPerFeature.length ? round(sprintsPerFeature.reduce((a, x) => a + x.sprints.length, 0) / sprintsPerFeature.length) : null,
    reviewBugs: [...new Set(cls.filter((c) => c.kind === "bug").map((c) => c.feedback!))],
    verifyFailed: { reqs: firstProgress?.failed ?? [], run: n32?.id ?? null },
    feedback: fbs.map((f) => ({
      id: f.id,
      by: f.by,
      kinds: cls.filter((c) => c.feedback === f.id).map((c) => ({ kind: c.kind!, feature: c.feature ?? null, refs: c.refs ?? [] })),
      ...(f.on ? { on: f.on } : {}),
      fills: f.fills ?? [],
    })),
    hands: [...hands.values()],
    causes,
    testCounts,
    progress: prog,
    costUsd: round(ends.reduce((a, e) => a + (own.get(e.id) ?? 0), 0), 3),
  };
}

// ---------------------------------------------------------------- 잴 지표 (개선 항목의 metric)

const PER_TASK_CAUSES = CAUSES.map((c) => `${c}_per_task`);
/** 개선 항목이 잴 수 있는 지표 이름. 다섯 지표와 짝 지표, 실패 원인별 작업당 되돌림 */
export const METRIC_NAMES = [
  "humans_per_task",
  "first_pass_rate",
  "backtracks_per_task",
  "sprints_per_feature",
  "tokens_per_task",
  "minutes_per_task",
  "cost_per_task",
  "review_bugs",
  ...PER_TASK_CAUSES,
] as const;

export const METRIC_WORD: Record<string, string> = {
  humans_per_task: "작업당 사람 개입 수",
  first_pass_rate: "첫 통과율 (판단 노드)",
  backtracks_per_task: "작업당 되돌림 수",
  sprints_per_feature: "기능당 스프린트 수",
  tokens_per_task: "작업당 토큰",
  minutes_per_task: "작업당 시간(분)",
  cost_per_task: "작업당 표시 가격($)",
  review_bugs: "리뷰에서 나온 버그 수",
};

/** 지표 값 (스프린트 하나). 모르면 null */
export function metricValue(m: SprintMetrics, name: string): number | null {
  const t = m.report.totals;
  const n = m.tasks.length || 1;
  switch (name) {
    case "humans_per_task":
      return t.humansPerTask;
    case "first_pass_rate":
      return t.firstPassRate;
    case "backtracks_per_task":
      return t.backtracksPerTask;
    case "sprints_per_feature":
      return m.sprintsPerFeatureAvg;
    case "tokens_per_task":
      return t.tokensPerTask;
    case "minutes_per_task":
      return t.minutesPerTask;
    case "cost_per_task":
      return round(m.costUsd / n, 3);
    case "review_bugs":
      return m.reviewBugs.length;
  }
  const cause = name.endsWith("_per_task") ? name.slice(0, -"_per_task".length) : "";
  return (CAUSES as readonly string[]).includes(cause) ? round((m.causes[cause]?.length ?? 0) / n) : null;
}

// ---------------------------------------------------------------- 학습 항목

export interface Learning {
  id: string;
  scope: string;
  kind: string;
  change: string;
  evidence: string[];
  metric: string;
  status: string;
  harness: string;
  verified_at: string;
  /** 어느 스프린트의 회고(N44)가 더했나 (조각 4) */
  sprint?: string;
  /** 사람의 고름에서 온 후보 (조각 6 10단계): draft_pick · design_reject */
  source?: string;
  // ---- 조각 5 (학습 승격). 하네스만 쓴다
  /** 거르기 (N44): rule 규칙 · spec 스펙에 둘 것 · once 한 번뿐 */
  triage?: "rule" | "spec" | "once";
  /** 거른 까닭 (회고 세션이 쓴 글) */
  triage_why?: string;
  /** 어느 스프린트의 N44가 걸렀나 */
  triage_sprint?: string;
  /** 그 노드에 같은 뜻의 주의점이 이미 있어 하네스 변경으로 올림 */
  escalate?: boolean;
  /** 주의점을 넣을 노드와 그대로 넣을 한 줄 (규칙인 지시문 후보) */
  node?: string;
  line?: string;
  /** 시험 결과 (3단계). 가장 최근 시험 */
  trial?: Trial;
  /** 시험한 차례 모두 (4단계: 「차이 없음」이 세 스프린트 이어지면 퇴역 제안) */
  trials?: Trial[];
  /** 승인 (4단계): L1이나 사람, 검토 ID, 승격할 때 열린 스프린트 */
  approved?: { by: "L1" | "human"; review?: string; at?: string; sprint?: string };
  /** 승격 리뷰(L1)가 승격하지 않음 (4단계): 그 시험 비교와 까닭. 다시 시험해야 다시 L1에 감 */
  held?: { compare: string; why: string; sprint?: string };
  /** 공통 층으로 올린 항목의 공통 층 ID (5단계, LC1) */
  common_id?: string;
  /** 사람이 공통 층으로 올리지 않기로 함 (5단계, 다시 제안하지 않음) */
  common_declined?: boolean;
  /** 사람이 정할 제안 (4단계: 퇴역, 5단계: 공통 층으로). 승격 검토 페이지에 보임 */
  proposal?: { action: "retire" | "retrial" | "common" | "uncommon"; reason: string; why: string; sprint?: string };
  /** 퇴역 까닭 */
  retired?: { reason: string; why?: string; sprint?: string };
  /** 승격할 때 그 노드 지시문의 해시 (4단계: 지시문이 바뀌면 넣지 않음) */
  instruction_hash?: string;
}

/** 시험 한 차례 (조각 5 3단계) */
export interface Trial {
  compare: string;
  verdict: string;
  noise?: string;
  sprint?: string;
  usd?: number;
}

// ---- 조각 5: 거를 후보와 승격된 주의점 (회고 패킷이 보임, learn.ts가 씀)

/** 아직 거르지 않은 후보: 회고(N44)가 거를 차례 */
export function pendingCandidates(list: Learning[]): Learning[] {
  return list.filter((l) => l.status === "candidate" && !l.triage);
}

/** 후보가 어디서 왔나 (회고 패킷에 보임) */
export function candidateSource(l: Learning): string {
  if (l.sprint) return `${l.sprint} 회고의 개선 항목`;
  if (l.source === "draft_pick") return "PO가 시안 리뷰의 추천과 다른 시안을 고름";
  if (l.source === "design_reject") return "PO가 N04에서 디자인을 「아직」으로 되돌림";
  if (l.evidence.some((x) => /^RV\d+$/.test(x))) return "PO가 검토 페이지에서 되돌린 말";
  return "횟수 초과 때 사람이 준 힌트";
}

/** 지금 승격된 주의점 (노드마다, 프로젝트 층) */
export function promotedNotes(list: Learning[]): Learning[] {
  return list.filter((l) => l.status === "promoted" && l.node && l.line);
}

/** 회고 패킷의 학습 칸 (조각 5): 거를 후보와 지금 승격된 주의점 */
export function retroLearningSection(root: string): string[] {
  const list = readLearnings(root);
  const pending = pendingCandidates(list);
  const L = ["", "## 거를 학습 후보 (N44가 「## 거르기」에 하나씩)"];
  if (!pending.length) L.push("- 없음 (거르기 칸에 「- 없음」)");
  for (const l of pending) L.push(`- ${l.id} [${l.kind}] 「${l.change.replace(/\s+/g, " ").slice(0, 200)}」 · 근거: ${l.evidence.join(", ") || "-"} · 출처: ${candidateSource(l)}`);
  const promoted = promotedNotes(list);
  L.push("", "## 지금 승격된 주의점 (같은 뜻의 후보는 「올림」)");
  if (!promoted.length) L.push("- 없음");
  for (const l of promoted) L.push(`- ${l.node} · ${l.id}: ${l.line}`);
  return L;
}

/** 학습 항목 파일을 쓴다 (하네스만) */
export function writeLearnings(root: string, list: Learning[]): void {
  mkdirSync(dirname(join(root, LEARNINGS)), { recursive: true });
  writeFileSync(join(root, LEARNINGS), stringify(list));
}

export function readLearnings(root: string): Learning[] {
  const text = readText(root, LEARNINGS);
  if (!text) return [];
  const list = parse(text) as unknown;
  return Array.isArray(list) ? (list as Learning[]) : [];
}

export interface Improvement {
  kind: string;
  change: string;
  metric: string;
  evidence: string[];
}

/**
 * 회고의 「개선 항목」 줄: `- [instruction] N24 지시문: 잠금 시간은 서버 시계로 계산한다 · 지표: spec_ambiguous_per_task · 근거: GR34, NR12`.
 * 개선 항목이 없으면 `- 없음` 한 줄
 */
export function parseImprovements(body: string | undefined): { items: Improvement[]; problems: string[]; none: boolean } {
  const lines = listItems(body);
  if (lines.length === 1 && /^없음\.?$/.test(lines[0])) return { items: [], problems: [], none: true };
  const items: Improvement[] = [];
  const problems: string[] = [];
  for (const l of lines) {
    const m = /^\[([a-z]+)\]\s+(.+?)\s+·\s+지표:\s*([a-z_]+)\s+·\s+근거:\s*(.+)$/.exec(l);
    if (!m) {
      problems.push(`개선 항목 「${l.slice(0, 50)}」의 꼴이 틀립니다: - [종류] 바꾸는 것 하나 · 지표: <지표 이름> · 근거: <ID, ID>`);
      continue;
    }
    items.push({ kind: m[1], change: m[2].trim(), metric: m[3], evidence: [...m[4].matchAll(EVIDENCE)].map((x) => x[0]) });
  }
  return { items, problems, none: false };
}

/** N44 관문을 통과한 개선 항목을 후보로 더한다 (이미 같은 스프린트에서 같은 말로 더한 것은 건너뜀). 더한 ID */
export function appendLearnings(root: string, harness: string, sprint: string, items: Improvement[], day = new Date().toISOString().slice(0, 10)): string[] {
  const list = readLearnings(root);
  let n = list.reduce((a, l) => Math.max(a, Number(String(l.id).replace(/\D/g, "")) || 0), 0);
  const added: string[] = [];
  for (const i of items) {
    if (list.some((l) => l.sprint === sprint && l.change === i.change)) continue;
    const id = `L${++n}`;
    list.push({ id, scope: "project", kind: i.kind, change: i.change, evidence: i.evidence, metric: i.metric, status: "candidate", harness, verified_at: day, sprint });
    added.push(id);
  }
  if (added.length) writeLearnings(root, list);
  return added;
}

// ---------------------------------------------------------------- 관문

export interface CheckResult {
  ok: boolean;
  detail: string;
}

/** 회고 칸 읽기: 칸마다 줄 */
export function readRetro(root: string, sprint: string): Map<string, string> | null {
  const text = readText(root, retroFile(sprint));
  return text === null ? null : sections(text);
}

/**
 * retro_evidence: 회고 파일에 노드가 맡은 칸이 있고, 칸마다 줄이 하나 이상이며, 줄마다 원장에 있는 근거 ID가 있음.
 * 「없음」 한 줄은 근거 없이 받는다 (그 칸에 쓸 것이 없음)
 */
export function checkRetro(root: string, sprint: string | null, want: string[], events: LedgerEvent[]): CheckResult {
  if (!sprint) return { ok: false, detail: "열린 스프린트가 없습니다 (하네스 오류)" };
  const secs = readRetro(root, sprint);
  if (!secs) return { ok: false, detail: `${retroFile(sprint)}이 없습니다` };
  const ids = ledgerIds(events);
  const problems: string[] = [];
  let lines = 0;
  for (const name of want) {
    const body = secs.get(name);
    if (body === undefined) {
      problems.push(`## ${name} 칸이 없습니다`);
      continue;
    }
    const items = listItems(body);
    if (!items.length) {
      problems.push(`## ${name}에 줄(- …)이 없습니다. 쓸 것이 없으면 「- 없음」`);
      continue;
    }
    for (const l of items) {
      if (/^없음\.?$/.test(l)) continue;
      lines++;
      const cited = [...l.matchAll(EVIDENCE)].map((m) => m[0]);
      if (!cited.length) problems.push(`## ${name} 「${l.slice(0, 40)}」에 근거 ID(NR, GR, HR, HU, FB, RV, PK)가 없습니다`);
      const missing = cited.filter((x) => !ids.has(x));
      if (missing.length) problems.push(`## ${name} 「${l.slice(0, 40)}」의 근거 ${missing.join(", ")}가 원장에 없습니다`);
    }
  }
  return problems.length ? { ok: false, detail: `회고 ${retroFile(sprint)}: ${problems.join(" · ")}` } : { ok: true, detail: `회고 ${retroFile(sprint)}: 칸 ${want.length}개, 근거가 있는 줄 ${lines}개` };
}

/** 커밋된 학습 항목 파일 (없으면 null) */
function committedLearnings(root: string): string | null {
  try {
    return git(root, ["show", `HEAD:${LEARNINGS}`]);
  } catch {
    return null;
  }
}

/**
 * learnings_append_only: 학습 항목 파일이 마지막 커밋과 같고(세션이 고치지 않음), 개선 항목이 후보의 꼴(종류, 바꾸는 것 하나, 잴 지표 하나,
 * 원장에 있는 근거)을 갖췄으며, 이미 있는 항목과 같은 말이 아님. 통과하면 하네스가 후보로만 더한다
 */
export function checkLearnings(root: string, sprint: string | null, events: LedgerEvent[]): CheckResult {
  if (!sprint) return { ok: false, detail: "열린 스프린트가 없습니다 (하네스 오류)" };
  const now = readText(root, LEARNINGS);
  const committed = committedLearnings(root);
  const problems: string[] = [];
  if ((now?.trimEnd() ?? null) !== (committed?.trimEnd() ?? null)) problems.push(`${LEARNINGS}이 마지막 커밋과 다릅니다 (이미 있는 학습 항목은 고치지 않습니다. 개선 항목은 회고에 쓰면 하네스가 더합니다)`);
  const secs = readRetro(root, sprint);
  if (!secs) return { ok: false, detail: `${retroFile(sprint)}이 없습니다` };
  const { items, problems: shape, none } = parseImprovements(secs.get(IMPROVEMENTS));
  problems.push(...shape);
  const ids = ledgerIds(events);
  const existing = readLearnings(root);
  for (const i of items) {
    const where = `「${i.change.slice(0, 30)}」`;
    if (!(LEARNING_KINDS as readonly string[]).includes(i.kind)) problems.push(`${where}: 종류는 ${LEARNING_KINDS.join(", ")} 가운데 하나입니다 (${i.kind})`);
    if (i.change.length > 200) problems.push(`${where}: 바꾸는 것은 하나만 짧게 씁니다 (200자 넘음)`);
    if (!(METRIC_NAMES as readonly string[]).includes(i.metric)) problems.push(`${where}: 잴 지표 ${i.metric}는 회고 패킷의 「잴 수 있는 지표」에 없습니다`);
    if (i.kind === "instruction" && !INSTRUCTION_CHANGE.test(i.change)) problems.push(`${where}: [instruction]은 「<노드> 지시문: <다음 스프린트부터 그 지시문 뒤에 그대로 넣을 한 줄>」 꼴로 씁니다 (조각 5: 규칙으로 시험함)`);
    if (!i.evidence.length) problems.push(`${where}: 근거 ID가 없습니다`);
    const missing = i.evidence.filter((x) => !ids.has(x));
    if (missing.length) problems.push(`${where}: 근거 ${missing.join(", ")}가 원장에 없습니다`);
    if (existing.some((l) => l.change === i.change)) problems.push(`${where}: 이미 있는 학습 항목과 같은 말입니다`);
  }
  if (!none && !items.length && !shape.length) problems.push(`## ${IMPROVEMENTS}에 줄이 없습니다. 없으면 「- 없음」`);
  return problems.length ? { ok: false, detail: `개선 항목: ${problems.join(" · ")}` } : { ok: true, detail: none ? "개선 항목: 없음" : `개선 항목 ${items.length}개 (후보로 더함)` };
}

// ---------------------------------------------------------------- 회고 패킷

const fmt = (x: number | null, unit = "") => (x === null ? "-" : `${x}${unit}`);
const idList = (ids: string[], max = 6) => (ids.length ? ids.slice(0, max).join(", ") + (ids.length > max ? ` 외 ${ids.length - max}개` : "") : "");

/** 회고 패킷 (하네스가 원장으로 만듦). 회고 노드가 처음 시작하기 전까지의 기록만 본다 */
/**
 * 시안 고르기 (조각 6 10단계): 지난 회고 뒤로 이번 스프린트 끝까지, PO가 고른 시안과 그 차례 시안 리뷰의 추천, 시안을 다시 요청한 횟수.
 * 시안은 제품 목표 차례(스프린트 전)에 돌아, 그 뒤 첫 스프린트의 회고가 본다
 */
export function draftChoiceLines(events: LedgerEvent[], nodes: NodeSet, sprint: string, prevId: string | null): string[] {
  const end = sprintScope(events, nodes, sprint, { beforeRetro: true })?.events.at(-1);
  const prevEnd = prevId ? sprintScope(events, nodes, prevId)?.events.at(-1) : undefined;
  const from = prevEnd ? events.indexOf(prevEnd) + 1 : 0;
  const to = end ? events.indexOf(end) + 1 : events.length;
  const span = events.slice(from, to).filter((e): e is Human => e.type === "human");
  const picks = span.filter((h) => h.kind === "approve" && h.draft);
  const again = span.filter((h) => h.kind === "drafts");
  if (!picks.length && !again.length) return [];
  const L = picks.map((h) => {
    const differs = h.draft_pick && h.draft_pick !== h.draft;
    const who = h.by === "script" ? "각본 PO" : "PO";
    return `- 시안 고르기: ${h.draft_pick ? `리뷰 추천 ${h.draft_pick} → ` : ""}${who}가 ${h.draft}${differs ? " (리뷰의 추천과 다름)" : h.draft_pick ? " (리뷰의 추천과 같음)" : ""} (${[h.review, h.id].filter(Boolean).join(", ")})`;
  });
  if (again.length) L.push(`- 시안을 다시 요청: ${again.length}번 (${idList(again.map((h) => h.id))})`);
  return L;
}

export function buildRetroPacket(root: string, events: LedgerEvent[], nodes: NodeSet, sprint: string): string {
  const m = sprintMetrics(events, nodes, sprint, { beforeRetro: true });
  if (!m) throw new Error(`${sprint} 스프린트가 원장에 없습니다`);
  const order = sprintOrder(events);
  const prevId = order[order.indexOf(sprint) - 1] ?? null;
  const prev = prevId ? sprintMetrics(events, nodes, prevId, { beforeRetro: true }) : null;
  const scope = sprintScope(events, nodes, sprint, { beforeRetro: true })!;
  const ev = scope.events;
  const ends = ev.filter((e): e is NodeEnd => e.type === "node_end");
  const L: string[] = [
    `# 회고 패킷 · ${sprint}`,
    "",
    "> 하네스가 원장으로 만든 파일입니다 (토큰을 쓰지 않음). 회고 세션은 원장 대신 이 파일을 읽습니다.",
    "> 괄호 안의 ID(NR 노드 실행, GR 관문, HR 훅, HU 사람 개입, FB 피드백, RV 검토 페이지, PK 패킷)는 원장에 있으니 회고의 근거로 그대로 씁니다.",
    "",
    ...(m.features.length && m.features.every((f) => featureProfile(events, f) === "lite")
      ? ["> 이 스프린트의 기능은 모두 lite 프로필이라 회고는 N44만 돕니다(조각 5). 「잘된 점」부터 「테스트 지표」까지는 쓰지 않고 「개선 항목」과 「거르기」만 씁니다.", ""]
      : []),
    "## 이번 스프린트",
    `- 기능: ${m.features.join(", ") || "-"}`,
    `- 작업: ${m.tasks.join(", ") || "-"} (${m.report.tasks.filter((t) => t.done).length}개 끝남)`,
    `- 기록: ${m.from?.slice(0, 16).replace("T", " ") ?? "-"} ~ ${m.to?.slice(0, 16).replace("T", " ") ?? "-"} · 표시 가격 $${m.costUsd}`,
    "",
    "## 다섯 지표와 짝 지표",
    "",
    `| 지표 | 이름 | 이번 (${sprint}) | 지난 (${prevId ?? "-"}) | 좋아지는 쪽 |`,
    "|---|---|---|---|---|",
  ];
  const row = (name: string, better: string) => L.push(`| ${METRIC_WORD[name]} | \`${name}\` | ${fmt(metricValue(m, name))} | ${prev ? fmt(metricValue(prev, name)) : "-"} | ${better} |`);
  row("humans_per_task", "줄어듦 (가장 중요)");
  row("first_pass_rate", "늘어남");
  row("backtracks_per_task", "줄어듦");
  row("sprints_per_feature", "줄어듦");
  row("tokens_per_task", "줄어듦");
  row("minutes_per_task", "줄어듦");
  row("review_bugs", "짝 지표: 늘면 다른 지표가 좋아져도 개선이 아님");
  L.push("", `- 리뷰에서 나온 버그: ${idList(m.reviewBugs) || "없음"}`, `- 기능당 스프린트: ${m.sprintsPerFeature.map((x) => `${x.feature} ${x.sprints.length}번 (${x.sprints.join(", ")})`).join(" · ") || "-"}`);

  L.push("", "## 작업별", "", "| 작업 | 끝남 | 판단 노드 첫 통과 | 되돌림 | 시간 | 근거 |", "|---|---|---|---|---|---|");
  for (const t of m.report.tasks) {
    const mine = ends.filter((e) => e.task === t.task);
    const bt = Object.entries(t.backtracks).map(([k, v]) => `${k} ${v}`).join(", ") || "없음";
    const ev2 = [...mine.filter((e) => e.result === "fail").map((e) => e.id), ...mine.filter((e) => e.task_done).map((e) => e.id)];
    L.push(`| ${t.task} | ${t.done ? "예" : "아니오"} | ${t.firstPass}/${t.decisions} | ${bt} | ${t.minutes}분 | ${idList(ev2) || "-"} |`);
  }

  // 완성 조건 진행도
  const p = m.progress;
  const product = readProduct(root);
  const links = conditionLinks(root);
  const prevFilled = new Set(prevId ? (sprintProgress(events, prevId)?.filled ?? []) : []);
  L.push("", "## 완성 조건 진행도");
  if (!p || !product) L.push("- 이 스프린트의 진행도가 없습니다");
  else {
    const lost = [...prevFilled].filter((x) => !p.filled.includes(x));
    const bugs = openBugs(events.slice(0, events.indexOf(ev.at(-1)!) + 1));
    L.push(`- ${p.filled.length} / ${p.total} 채움${p.filled.length ? ` (${p.filled.join(", ")})` : ""}${lost.length ? ` · 다시 못 채움 ${lost.join(", ")}` : ""} · 열린 버그 ${p.open_bugs}개${bugs.length ? ` (${bugs.map((b) => b.feedback).join(", ")})` : ""}`);
    for (const c of product.conditions) {
      const reqs = [...links].filter(([, ps]) => ps.includes(c.id)).map(([r]) => r).sort(byNum);
      const state = p.filled.includes(c.id) ? "채움" : prevFilled.has(c.id) ? "다시 못 채움" : "못 채움";
      L.push(`- ${c.id} [${c.method}] ${c.text}: ${state}${c.method === "요구사항" ? ` (이어진 요구사항 ${reqs.map((r) => `${r}${p.verified.includes(r) ? " 검증됨" : p.failed.includes(r) ? " 안 됨" : ""}`).join(", ") || "없음"})` : ""}`);
    }
    if (m.verifyFailed.reqs.length) L.push(`- N32에서 「안 됨」: ${m.verifyFailed.reqs.join(", ")}${m.verifyFailed.run ? ` (${m.verifyFailed.run})` : ""}`);
  }

  // 피드백 분류
  L.push("", "## 피드백 분류 (N33)");
  if (!m.feedback.length) L.push("- 피드백이 없습니다");
  for (const f of m.feedback) {
    const k = f.kinds.map((x) => `${KIND_WORD[x.kind]}${x.feature ? ` · ${x.feature}` : ""}${x.refs.length ? ` (${x.refs.join(", ")})` : ""}`).join(" / ") || "분류 전";
    L.push(`- ${f.id} · ${BY_WORD[f.by]}${f.on ? ` · 카드 ${f.on}` : ""}${f.fills.length ? ` · 채움 ${f.fills.join(", ")}` : ""} → ${k}: 「${readQuote(root, f.id).replace(/\s+/g, " ").slice(0, 160)}」`);
  }
  const kinds = new Map<string, number>();
  for (const f of m.feedback) for (const x of f.kinds) kinds.set(x.kind, (kinds.get(x.kind) ?? 0) + 1);
  if (m.feedback.length) L.push(`- 분류별: ${(["new", "screen", "bug", "opinion"] as const).map((k) => `${KIND_WORD[k]} ${kinds.get(k) ?? 0}`).join(", ")}`);

  // 설계 ③ 질의
  const r = m.report;
  L.push("", "## 반복 실수와 비효율 (설계 ③의 질의)");
  const failsBy = new Map<string, string[]>();
  for (const e of ends) if (e.result === "fail") failsBy.set(`${e.node} · ${e.cause ?? "관문 미충족"}`, [...(failsBy.get(`${e.node} · ${e.cause ?? "관문 미충족"}`) ?? []), e.id]);
  const repeated = [...failsBy].filter(([, ids]) => ids.length >= 2);
  L.push("### 같은 노드에서 같은 실패 원인 반복", ...(repeated.length ? repeated.map(([k, ids]) => `- ${k} ${ids.length}번 (${idList(ids)})`) : ["- 없음"]));
  const hooks = new Map<string, string[]>();
  const startNode = new Map(ev.filter((e): e is Extract<LedgerEvent, { type: "node_start" }> => e.type === "node_start").map((e) => [e.id, e.node]));
  for (const e of ev) if (e.type === "hook_run" && e.result === "blocked") hooks.set(`${(e.run && startNode.get(e.run)) || "-"} · ${e.check}`, [...(hooks.get(`${(e.run && startNode.get(e.run)) || "-"} · ${e.check}`) ?? []), e.id]);
  const blocked = [...hooks].filter(([, ids]) => ids.length >= 2).map(([k, ids]) => `- ${k} ${ids.length}번 (${idList(ids)})`);
  L.push("### 같은 노드가 같은 검사에 반복해서 막힘", ...(blocked.length ? blocked : ["- 없음"]));
  const pairs = new Map<string, string[]>();
  for (const t of m.tasks) {
    const mine = ends.filter((e) => e.task === t);
    mine.forEach((e, i) => {
      if (e.result === "fail" && nodes.nodes[e.node]?.kind === "decision" && mine[i + 1]) pairs.set(`${e.node} → ${mine[i + 1].node}`, [...(pairs.get(`${e.node} → ${mine[i + 1].node}`) ?? []), e.id]);
    });
  }
  L.push("### 판단 노드가 실패해 되돌아간 왕복", ...(pairs.size ? [...pairs].map(([k, ids]) => `- ${k} ${ids.length}번 (${idList(ids)})`) : ["- 없음"]));
  const own = ownCosts(events);
  const top = [...ends].sort((a, b) => (b.tokens?.input ?? 0) + (b.tokens?.output ?? 0) - ((a.tokens?.input ?? 0) + (a.tokens?.output ?? 0))).slice(0, 3).filter((e) => e.tokens);
  L.push("### 토큰을 가장 많이 쓴 노드 실행", ...(top.length ? top.map((e) => `- ${e.node}${e.task ? ` ${e.task}` : ""}: ${((e.tokens?.input ?? 0) + (e.tokens?.output ?? 0)).toLocaleString("en-US")} 토큰 · ${e.minutes}분 · $${round(own.get(e.id) ?? 0, 3)} (${e.id})`) : ["- 없음"]));
  L.push("### 지시문 버전별 첫 차례 통과", ...(r.instructionVersions.length ? r.instructionVersions.map((x) => `- ${x.node} 지시문 ${x.hash}: 차례 ${x.runs}번, 첫 차례 통과 ${x.firstTry}번`) : ["- 없음"]));
  const humanIds = new Map<string, string[]>();
  for (const e of ev) if (e.type === "human" && e.by !== "script") humanIds.set(e.node, [...(humanIds.get(e.node) ?? []), e.id]);
  L.push("### 사람 개입이 몰린 노드 (각본 PO 빼고)", ...(humanIds.size ? [...humanIds].map(([n, ids]) => `- ${n} ${ids.length}번 (${idList(ids)})`) : ["- 없음"]));
  L.push("### 도구별", ...(r.byAgent.length ? r.byAgent.map((x) => `- ${x.agent}: 노드 실행 ${x.runs}번 · 통과 ${Math.round(x.passRate * 100)}% · ${x.tokens.toLocaleString("en-US")} 토큰`) : ["- 없음"]));

  // N42: 스펙과 화면 품질
  const back = ["spec_ambiguous", "spec_missing_state", "design_missing_state", "design_wrong", "arch_wrong"];
  const rejects = ev.filter((e): e is Human => e.type === "human" && e.kind === "reject" && !!e.review);
  L.push("", "## 스펙과 화면 품질 (N42가 봄)");
  L.push(`- 스펙·화면·설계로 돌아간 실패: ${back.filter((c) => m.causes[c]?.length).map((c) => `${c} ${m.causes[c].length}번 (${idList(m.causes[c])})`).join(", ") || "없음"}`);
  L.push(`- 검토 페이지에서 PO가 되돌림: ${rejects.length ? rejects.map((h) => `${h.node}${h.cause ? ` ${h.cause}` : h.to ? ` → ${h.to}` : ""} (${h.id})`).join(", ") : "없음"}`);
  L.push(...draftChoiceLines(events, nodes, sprint, prevId));
  const newOrScreen = m.feedback.filter((f) => f.kinds.some((k) => k.kind === "new" || k.kind === "screen"));
  L.push(`- 피드백의 새 요구·화면 수정: ${newOrScreen.length ? newOrScreen.map((f) => `${f.id} (${f.kinds.filter((k) => k.kind === "new" || k.kind === "screen").map((k) => `${KIND_WORD[k.kind]} ${k.feature ?? ""}`.trim()).join(", ")})`).join(", ") : "없음"}`);
  const n03f = ends.filter((e) => (e.node === "N26F" || e.node === "N31F") && e.result === "fail");
  if (n03f.length) L.push(`- 화면 비교 실패: ${idList(n03f.map((e) => e.id))}`);

  // N43: 테스트 지표
  L.push("", "## 테스트 지표 (N43이 봄)");
  L.push(`- 작업마다 마지막 전체 회귀(N28)의 테스트 수: ${m.testCounts.length ? m.testCounts.map((x) => `${x.task} ${x.total}개 (${x.gate})`).join(" → ") : "기록 없음"}`);
  L.push(`- test_flaky: ${m.causes.test_flaky?.length ? `${m.causes.test_flaky.length}번 (${idList(m.causes.test_flaky)})` : "없음"}`);
  L.push(`- 이미 충족 (앞 작업이 몫까지 구현함): ${r.alreadyMet.length ? r.alreadyMet.map((t) => `${t} (${idList(ends.filter((e) => e.task === t && e.already_met).map((e) => e.id))})`).join(", ") : "없음"}`);
  L.push(`- 리뷰에서 나온 버그 수: ${m.reviewBugs.length}${m.reviewBugs.length ? ` (${m.reviewBugs.join(", ")})` : ""}${prev ? ` · 지난 스프린트 ${prev.reviewBugs.length}` : ""}`);
  const demoFails = ev.filter((e): e is GateRun => e.type === "gate_run" && e.node === "N31" && e.result === "fail");
  L.push(`- 시연에서 실패한 시나리오: ${demoFails.length ? demoFails.map((g) => `${g.scenario ?? "?"}${g.platform ? ` ${g.platform}` : ""} (${g.id})`).join(", ") : "없음"}`);

  // 사람 손
  L.push("", "## 사람 손 (스토리, 승인, 피드백, 채팅·터미널·페이지)", "", "| 종류 | 사람 | 각본 PO | 통로 | 근거 |", "|---|---|---|---|---|");
  for (const h of m.hands) L.push(`| ${h.kind} | ${h.people} | ${h.scripted} | ${Object.entries(h.channels).map(([k, v]) => `${k} ${v}`).join(", ")} | ${idList(h.ids)} |`);
  if (!m.hands.length) L.push("| 없음 | 0 | 0 | - | - |");

  // 지난 스프린트 후보
  L.push("", "## 지난 스프린트의 개선 후보가 재기로 한 지표");
  const cands = prevId ? readLearnings(root).filter((l) => l.sprint === prevId) : [];
  if (!cands.length) L.push(prevId ? `- ${prevId} 회고가 더한 개선 후보가 없습니다` : "- 첫 스프린트라 지난 후보가 없습니다");
  for (const c of cands) {
    const now = metricValue(m, c.metric);
    const before = prev ? metricValue(prev, c.metric) : null;
    L.push(`- ${c.id} 「${c.change}」 · \`${c.metric}\`: ${prevId} ${fmt(before)} → ${sprint} ${fmt(now)} (아직 후보: 개발 세션은 이 항목을 읽지 않았습니다)`);
  }

  // 조각 5: N44가 거를 후보와 지금 승격된 주의점
  L.push(...retroLearningSection(root));

  L.push("", "## 개선 항목에 쓸 수 있는 지표 이름", METRIC_NAMES.map((x) => `\`${x}\``).join(", "));
  return L.join("\n") + "\n";
}

/** 회고 패킷을 쓴다 (이미 있으면 그대로 둠: 회고 노드가 다시 돌아도 같은 패킷을 봄) */
export function writeRetroPacket(root: string, events: LedgerEvent[], nodes: NodeSet, sprint: string, force = false): { file: string; text: string } {
  const rel = retroPacketFile(sprint);
  const abs = join(root, rel);
  if (!force && existsSync(abs)) return { file: rel, text: readFileSync(abs, "utf8") };
  const text = buildRetroPacket(root, events, nodes, sprint);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text, "utf8");
  return { file: rel, text };
}

// ---------------------------------------------------------------- 회고 다시 하기 (조각 5 9단계)

/**
 * 끝난 마지막 스프린트의 회고 노드(Stage 4의 마지막, N44)를 지금 하네스로 다시 하게 한다 (개발자의 `4dd retro again`).
 * 하네스를 바꾸기 전에 끝난 프로젝트의 학습 후보를 지금 하네스의 거르기·시험·승격으로 다시 보기 위한 것이다(명세 「시험 프로젝트」).
 * 스프린트를 다시 열고(원장 `sprint` `retro`), 회고 패킷을 지금 하네스로 다시 만든다. 다음 4dd run이 그 노드부터 돈다
 */
export function retroAgain(root: string, events: LedgerEvent[], nodes: NodeSet, open: { sprint: string | null; task: string | null; project_done: boolean; status: string }, sprint: string | undefined, append: (e: { type: "sprint"; id: string; action: "retro"; node: string; features: string[]; reason: string }) => void, reason: string): string {
  if (open.sprint || open.task) throw new Error(`스프린트(${open.sprint ?? "-"})나 작업(${open.task ?? "-"})이 열려 있어 회고를 다시 할 수 없습니다`);
  if (open.project_done) throw new Error("서비스 완성으로 끝난 프로젝트입니다");
  if (open.status === "waiting_human" || open.status === "running") throw new Error(`지금 상태(${open.status})에서는 회고를 다시 할 수 없습니다`);
  const last = sprintOrder(events).at(-1);
  if (!last) throw new Error("끝난 스프린트가 없습니다");
  const id = sprint ?? last;
  if (id !== last) throw new Error(`마지막 스프린트(${last})의 회고만 다시 합니다`);
  const node = nodes.order.filter((n) => nodes.nodes[n].stage === 4 && !nodes.nodes[n].repeat).at(-1);
  if (!node) throw new Error("회고 노드가 없습니다");
  const passed = events.some((e) => e.type === "node_end" && e.node === node && e.task === null && e.sprint === id && e.result === "pass");
  if (!passed) throw new Error(`${id} 스프린트에서 ${node}가 통과한 적이 없습니다`);
  if (!events.some((e) => e.type === "sprint" && e.action === "end" && e.id === id)) throw new Error(`${id} 스프린트가 아직 끝나지 않았습니다`);
  const start = events.find((e): e is SprintEv => e.type === "sprint" && e.action === "start" && e.id === id)!;
  if (!reason.trim()) throw new Error("까닭이 필요합니다: --reason \"<글>\"");
  append({ type: "sprint", id, action: "retro", node, features: [...start.features], reason: reason.trim() });
  const p = writeRetroPacket(root, events, nodes, id, true);
  return `${id} 스프린트를 다시 열었습니다. 다음 4dd run이 ${node}부터 지금 하네스로 다시 합니다(거르기, 시험, 승격). 회고 패킷을 다시 만들었습니다: ${p.file}`;
}

// ---------------------------------------------------------------- 서비스 완성까지 남은 것

/**
 * 할 일이 없는데 서비스 완성이 아닐 때 PO에게 알릴 것 (조각 4 6단계): 못 채운 완성 조건과 열린 버그.
 * queued: 다음 스프린트로 줄에 선 기능 (보류한 버그는 같은 기능 이름의 스토리로 다시 받는다)
 */
export function completionLeft(root: string, events: LedgerEvent[], queued: string[]): string[] {
  const product = readProduct(root);
  const order = sprintOrder(events);
  const last = order.at(-1);
  const p = last ? sprintProgress(events, last) : undefined;
  if (!product || !p) return [];
  const out: string[] = [];
  const left = product.conditions.filter((c) => !p.filled.includes(c.id));
  if (left.length) out.push(`못 채운 완성 조건: ${left.map((c) => `${c.id} 「${c.text}」`).join(", ")}`);
  for (const b of openBugs(events)) out.push(`열린 버그 ${b.feedback} (${b.feature}${b.refs.length ? `, ${b.refs.join(", ")}` : ""})${queued.includes(b.feature) ? "" : `: 보류함. 4dd story --feature ${b.feature} "<PO의 말>"로 다시 받으면 다음 스프린트에서 고칩니다`}`);
  return out;
}

// ---------------------------------------------------------------- 보고서 (4dd report)

/**
 * 보고서의 스프린트 칸 (조각 4 명세 「보고서에 더하는 것」): 스프린트별 다섯 지표와 짝 지표, 완성 조건 진행도 추이,
 * 기능당 스프린트 수, 피드백 분류별 수와 출처, 사람 손 세기
 */
export function renderSprintReport(root: string, events: LedgerEvent[], nodes: NodeSet): string {
  const order = sprintOrder(events);
  if (!order.length) return "";
  const ms = order.map((id) => sprintMetrics(events, nodes, id)).filter((m): m is SprintMetrics => !!m);
  const L: string[] = ["## 스프린트별 (조각 4)", "", "| 스프린트 | 기능 | 작업 | 사람 개입/작업 | 첫 통과율 | 되돌림/작업 | 기능당 스프린트 | 토큰/작업 | 시간/작업 | 리뷰에서 나온 버그 (짝 지표) |", "|---|---|---|---|---|---|---|---|---|---|"];
  const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`);
  for (const m of ms) {
    const t = m.report.totals;
    L.push(`| ${m.sprint} | ${m.features.join(", ")} | ${m.tasks.length} | ${t.humansPerTask} | ${pct(t.firstPassRate)} | ${t.backtracksPerTask} | ${fmt(m.sprintsPerFeatureAvg)} | ${t.tokensPerTask.toLocaleString("en-US")} | ${t.minutesPerTask}분 | ${m.reviewBugs.length} |`);
  }
  L.push("", "### 완성 조건 진행도 추이", "", "| 스프린트 | 채움 | 다시 못 채움 | 열린 버그 |", "|---|---|---|---|");
  let prev: string[] = [];
  for (const m of ms) {
    const p = m.progress;
    const lost = prev.filter((x) => !(p?.filled ?? []).includes(x));
    L.push(`| ${m.sprint} | ${p ? `${p.filled.length} / ${p.total}${p.filled.length ? ` (${p.filled.join(", ")})` : ""}` : "-"} | ${lost.join(", ") || "-"} | ${p?.open_bugs ?? "-"} |`);
    prev = p?.filled ?? prev;
  }
  const done = events.find((e): e is Extract<LedgerEvent, { type: "project_done" }> => e.type === "project_done");
  if (done) L.push("", `서비스 완성: ${done.sprint}에서 PO가 승인했습니다 (${done.review}).`);
  const perFeature = new Map<string, string[]>();
  for (const e of events) if (e.type === "sprint" && e.action === "start") for (const f of e.features) perFeature.set(f, [...(perFeature.get(f) ?? []), e.id]);
  L.push("", "### 기능당 스프린트 수", "", ...[...perFeature].map(([f, sps]) => `- ${f}: ${sps.length}번 (${sps.join(", ")})`));
  const fb = new Map<string, Record<string, number>>();
  for (const m of ms) for (const f of m.feedback) for (const k of f.kinds) {
    const row = fb.get(k.kind) ?? {};
    row[f.by] = (row[f.by] ?? 0) + 1;
    fb.set(k.kind, row);
  }
  L.push("", "### 피드백 분류별 수와 출처", "", "| 분류 | PO | 이해관계자 | 각본 PO |", "|---|---|---|---|");
  for (const k of ["new", "screen", "bug", "opinion"] as const) {
    const row = fb.get(k) ?? {};
    L.push(`| ${KIND_WORD[k]} | ${row.po ?? 0} | ${row.stakeholder ?? 0} | ${row.script ?? 0} |`);
  }
  const hands = new Map<string, Hand>();
  for (const m of ms) for (const h of m.hands) {
    const x = hands.get(h.kind) ?? { kind: h.kind, people: 0, scripted: 0, channels: {}, ids: [] };
    x.people += h.people;
    x.scripted += h.scripted;
    for (const [c, n] of Object.entries(h.channels)) x.channels[c] = (x.channels[c] ?? 0) + n;
    hands.set(h.kind, x);
  }
  L.push("", "### 사람 손 (스토리, 승인, 피드백, 버튼과 채팅)", "", "| 종류 | 사람 | 각본 PO | 통로 |", "|---|---|---|---|");
  for (const h of hands.values()) L.push(`| ${h.kind} | ${h.people} | ${h.scripted} | ${Object.entries(h.channels).map(([c, n]) => `${c} ${n}`).join(", ")} |`);
  const cands = readLearnings(root).filter((l) => l.status === "candidate");
  L.push("", `### 학습 후보 ${cands.length}개 (.4dd/learnings.yaml, 개발 세션은 읽지 않음)`, ...(cands.length ? cands.map((l) => `- ${l.id}${l.sprint ? ` (${l.sprint})` : ""} [${l.kind}] ${l.change} · 지표 ${l.metric}`) : ["- 없음"]));
  return L.join("\n") + "\n";
}
