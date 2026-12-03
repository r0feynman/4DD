// 학습 승격 (조각 5, 명세 「학습이 규칙이 되는 길」)
//
//   회고 후보 ─▶ 거르기(N44) ─▶ 시험(시험 세트로 지금 규칙과 견줌) ─▶ 승인(등급) ─▶ 승격된 주의점 ─▶ 공통 층 ─▶ 다른 프로젝트
//
// 1단계: 하네스 버전별 지표와 규칙 전후 질의 (보고서). 원장의 learning 이벤트(ledger.ts)를 센다.

import type { LedgerEvent } from "./ledger.ts";
import type { NodeSet } from "./nodes.ts";
import { compareVersions } from "./version.ts";
import { taskMetrics, ownCosts } from "./report.ts";

type NodeEnd = Extract<LedgerEvent, { type: "node_end" }>;
type LearningEv = Extract<LedgerEvent, { type: "learning" }>;

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`);

// ---------------------------------------------------------------- 하네스 버전별 (설계 ③ 「규칙을 올린 하네스 버전 전후」)

export interface VersionRow {
  version: string;
  tasks: number;
  humansPerTask: number;
  firstPassRate: number | null;
  backtracksPerTask: number;
  tokensPerTask: number;
  minutesPerTask: number;
}

/**
 * 작업을 그 작업을 끝낸(N29) 하네스 버전으로 묶어 다섯 지표를 센다. 끝나지 않은 작업은 마지막 노드 실행의 버전으로.
 * 0.2.0까지는 하네스 파일이 바뀌어도 버전을 올리지 않았으므로(조각 5 전) 한 묶음으로 보인다
 */
export function versionRows(events: LedgerEvent[], nodes: NodeSet): VersionRow[] {
  const ends = events.filter((e): e is NodeEnd => e.type === "node_end" && !!e.task);
  const versionOf = new Map<string, string>();
  for (const e of ends) {
    if (!e.task) continue;
    if (e.task_done || !versionOf.has(e.task) || !ends.some((x) => x.task === e.task && x.task_done)) versionOf.set(e.task, e.harness);
  }
  // 끝낸 작업은 N29의 버전으로 다시 고정
  for (const e of ends) if (e.task && e.task_done) versionOf.set(e.task, e.harness);
  const own = ownCosts(events);
  const groups = new Map<string, string[]>();
  for (const [task, v] of versionOf) groups.set(v, [...(groups.get(v) ?? []), task]);
  return [...groups.entries()]
    .sort((a, b) => compareVersions(a[0], b[0]))
    .map(([version, tasks]) => {
      const ms = tasks.map((t) => taskMetrics(events, nodes, t, own));
      const n = ms.length || 1;
      const decisions = ms.reduce((s, m) => s + m.decisions, 0);
      return {
        version,
        tasks: ms.length,
        humansPerTask: round(ms.reduce((s, m) => s + m.humans, 0) / n),
        firstPassRate: decisions ? round(ms.reduce((s, m) => s + m.firstPass, 0) / decisions) : null,
        backtracksPerTask: round(ms.reduce((s, m) => s + Object.values(m.backtracks).reduce((a, b) => a + b, 0), 0) / n),
        tokensPerTask: Math.round(ms.reduce((s, m) => s + m.tokensIn + m.tokensOut, 0) / n),
        minutesPerTask: round(ms.reduce((s, m) => s + m.minutes, 0) / n),
      };
    });
}

// ---------------------------------------------------------------- 규칙 전후 (설계 ③ 「규칙 효과」)

export interface NodeStats {
  /** 그 노드를 돈 작업 수 */
  tasks: number;
  /** 작업마다 그 노드의 첫 차례가 통과한 수 */
  firstPass: number;
  /** 그 노드의 실패(되돌림) */
  fails: number;
  /** 그 노드에서 사람 개입 (각본 PO 제외) */
  humans: number;
}

/** 노드 하나의 통계 (이 이벤트들 안에서). 작업이 없는 노드(Stage 0·1)는 기능, 스프린트로 묶는다 */
export function nodeStats(events: LedgerEvent[], node: string): NodeStats {
  const unit = (e: NodeEnd) => e.task ?? e.feature ?? e.sprint ?? "-";
  const seen = new Set<string>();
  let firstPass = 0;
  let fails = 0;
  for (const e of events) {
    if (e.type !== "node_end" || e.node !== node || e.result === "wait") continue;
    const u = unit(e);
    if (!seen.has(u)) {
      seen.add(u);
      if (e.result === "pass") firstPass++;
    }
    if (e.result === "fail") fails++;
  }
  const humans = events.filter((e) => e.type === "human" && e.node === node && e.by !== "script" && e.kind !== "opinion").length;
  return { tasks: seen.size, firstPass, fails, humans };
}

export interface RuleEffect {
  learning: string;
  node: string;
  layer: "project" | "common";
  /** 승격한 원장 자리 */
  at: string;
  before: NodeStats;
  after: NodeStats;
  /** 승격 뒤 그 주의점을 실제로 넣은 노드 실행 수 (원장 loaded) */
  loadedRuns: number;
}

/** 승격된 주의점마다 그 노드의 승격 전후 (첫 통과율, 되돌림, 사람 개입). 같은 항목을 다시 승격하면 마지막 승격 기준 */
export function ruleEffects(events: LedgerEvent[]): RuleEffect[] {
  const promoted = new Map<string, number>();
  events.forEach((e, i) => {
    if (e.type === "learning" && (e.action === "promote" || e.action === "common") && e.node) promoted.set(e.id, i);
  });
  return [...promoted.entries()].map(([id, i]) => {
    const e = events[i] as LearningEv;
    const node = e.node!;
    const after = events.slice(i + 1);
    return {
      learning: id,
      node,
      layer: e.layer,
      at: e.ts.slice(0, 10),
      before: nodeStats(events.slice(0, i), node),
      after: nodeStats(after, node),
      loadedRuns: after.filter((x) => x.type === "node_end" && x.loaded.some((l) => l.kind === "learning" && l.id === id)).length,
    };
  });
}

const rate = (s: NodeStats) => (s.tasks ? s.firstPass / s.tasks : null);

/** 보고서 칸 (4dd report): 하네스 버전별 다섯 지표와 규칙 전후 */
export function renderLearningReport(events: LedgerEvent[], nodes: NodeSet): string {
  const lines = ["## 하네스 버전별 (조각 5)", ""];
  const rows = versionRows(events, nodes);
  if (!rows.length) lines.push("- 아직 작업이 없습니다");
  else {
    lines.push("| 하네스 버전 | 작업 | 작업당 사람 개입 | 첫 통과율 | 작업당 되돌림 | 작업당 토큰 | 작업당 시간 |", "|---|---|---|---|---|---|---|");
    for (const r of rows) lines.push(`| ${r.version} | ${r.tasks} | ${r.humansPerTask} | ${pct(r.firstPassRate)} | ${r.backtracksPerTask} | ${r.tokensPerTask.toLocaleString("en-US")} | ${r.minutesPerTask}분 |`);
    lines.push("", "- 작업은 그 작업을 끝낸(N29) 하네스 버전으로 묶습니다. 0.2.0까지는 하네스 파일이 바뀌어도 버전을 올리지 않아(조각 5 전) 한 묶음입니다.");
  }
  lines.push("", "## 규칙 전후 (조각 5)", "");
  const effects = ruleEffects(events);
  if (!effects.length) lines.push("- 아직 승격된 주의점이 없습니다 (회고의 후보가 시험을 거쳐 승격되면 그 노드의 승격 전후를 봅니다)");
  else {
    lines.push("| 학습 | 노드 | 층 | 승격 | 첫 통과율 (전 → 뒤) | 되돌림 (전 → 뒤) | 사람 개입 (전 → 뒤) | 넣은 차례 |", "|---|---|---|---|---|---|---|---|");
    for (const r of effects) {
      lines.push(
        `| ${r.learning} | ${r.node} | ${r.layer === "common" ? "공통" : "프로젝트"} | ${r.at} | ${pct(rate(r.before))} → ${pct(rate(r.after))} (${r.before.tasks} → ${r.after.tasks}개) | ${r.before.fails} → ${r.after.fails} | ${r.before.humans} → ${r.after.humans} | ${r.loadedRuns} |`,
      );
    }
    lines.push("", "- 「넣은 차례」는 승격 뒤 그 주의점을 맥락에 실제로 넣은 노드 실행 수입니다(원장 loaded). 0이면 아직 효과를 셀 수 없습니다.");
  }
  lines.push("");
  return lines.join("\n");
}
