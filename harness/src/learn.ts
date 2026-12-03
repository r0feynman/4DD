// 학습 승격 (조각 5, 명세 「학습이 규칙이 되는 길」)
//
//   회고 후보 ─▶ 거르기(N44) ─▶ 시험(시험 세트로 지금 규칙과 견줌) ─▶ 승인(등급) ─▶ 승격된 주의점 ─▶ 공통 층 ─▶ 다른 프로젝트
//
// 1단계: 하네스 버전별 지표와 규칙 전후 질의 (보고서). 원장의 learning 이벤트(ledger.ts)를 센다.
// 2단계: 거르기. N44의 회고 세션이 거를 후보(아직 거르지 않은 후보)마다 retro/<SP>.md의 「## 거르기」에 한 줄씩 나누고(triage_complete 관문),
//        통과하면 하네스가 학습 항목에 적는다: 규칙인 지시문 후보는 시험 중(trial), 스펙에 둘 것·한 번뿐은 퇴역(retired).
//        회고의 개선 항목은 회고 세션이 규칙으로 쓴 것이라 하네스가 규칙으로 받는다(지시문이면 「<노드> 지시문: <한 줄>」에서 노드와 줄).
//        관문·훅·노드·스킬을 바꾸자는 규칙과 「올림」 표시는 하네스 변경 칸으로 간다(자동으로 시험·승격하지 않음).

import { appendEvent, type LedgerEvent } from "./ledger.ts";
import type { NodeSet } from "./nodes.ts";
import { listItems } from "./plan.ts";
import { compareVersions } from "./version.ts";
import { taskMetrics, ownCosts } from "./report.ts";
import { appendLearnings, IMPROVEMENTS, INSTRUCTION_CHANGE, parseImprovements, pendingCandidates, readLearnings, readRetro, retroFile, writeLearnings, type CheckResult, type Learning } from "./retro.ts";
export { candidateSource, pendingCandidates, promotedNotes, retroLearningSection } from "./retro.ts";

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

// ---------------------------------------------------------------- 거르기 (2단계)

/** 회고 파일의 거르기 칸 */
export const TRIAGE_SECTION = "거르기";
export const TRIAGE_WORD = { rule: "규칙", spec: "스펙에 둘 것", once: "한 번뿐" } as const;
export type Triage = keyof typeof TRIAGE_WORD;
const TRIAGE_OF: Record<string, Triage> = { 규칙: "rule", "스펙에 둘 것": "spec", "한 번뿐": "once" };
/** 주의점 한 줄의 길이 (노드마다 예산 600자, 4단계) */
export const LINE_MAX = 200;

export interface TriageLine {
  id: string;
  triage: Triage;
  node?: string;
  line?: string;
  why: string;
  escalate: boolean;
}

/**
 * 거르기 칸의 줄: `- L4 · 규칙 · N24 · 줄: <한 줄> · 까닭: <글>` · `- L7 · 규칙 · 까닭: <글>`(관문·훅·노드·스킬)
 * · `- L1 · 스펙에 둘 것 · 까닭: <글>` · `- L3 · 한 번뿐 · 까닭: <글>`. 줄 끝 ` · 올림`은 그 노드에 같은 뜻의 주의점이 이미 있음. 후보가 없으면 `- 없음`
 */
export function parseTriage(body: string | undefined): { lines: TriageLine[]; problems: string[]; none: boolean } {
  const items = listItems(body);
  if (items.length === 1 && /^없음\.?$/.test(items[0])) return { lines: [], problems: [], none: true };
  const lines: TriageLine[] = [];
  const problems: string[] = [];
  for (const raw of items) {
    const head = /^(L\d+)\s*·\s*(규칙|스펙에 둘 것|한 번뿐)\s*·\s*(.+)$/.exec(raw);
    if (!head) {
      problems.push(`거르기 「${raw.slice(0, 50)}」의 꼴이 틀립니다: - L4 · 규칙|스펙에 둘 것|한 번뿐 · … · 까닭: <글>`);
      continue;
    }
    let rest = head[3].trim();
    const escalate = /\s*·\s*올림$/.test(rest);
    rest = rest.replace(/\s*·\s*올림$/, "");
    const withLine = /^(N\d[\dD][FW]?)\s*·\s*줄\s*[:：]\s*(.+?)\s*·\s*까닭\s*[:：]\s*(.+)$/.exec(rest);
    const plain = /^까닭\s*[:：]\s*(.+)$/.exec(rest);
    if (withLine) lines.push({ id: head[1], triage: TRIAGE_OF[head[2]], node: withLine[1], line: withLine[2].trim(), why: withLine[3].trim(), escalate });
    else if (plain) lines.push({ id: head[1], triage: TRIAGE_OF[head[2]], why: plain[1].trim(), escalate });
    else problems.push(`거르기 ${head[1]}의 꼴이 틀립니다: 규칙인 지시문 후보는 「· N24 · 줄: <한 줄> · 까닭: <글>」, 그 밖에는 「· 까닭: <글>」`);
  }
  return { lines, problems, none: false };
}

/** 주의점을 넣을 수 있는 노드: 세션이 받는 지시문이 있는 노드 */
const takesNotes = (nodes: NodeSet, node: string) => !!nodes.nodes[node]?.instruction;

/**
 * triage_complete (N44 관문, 조각 5): 거를 후보마다 거르기 줄이 하나씩 있고, 규칙인 지시문 후보는 넣을 노드(지시문이 있는 노드)와
 * 한 줄(200자 안)이 있으며, 줄마다 까닭이 있다. 없는 후보·이미 거른 후보·두 번 적은 후보는 막는다. 거를 후보가 없으면 칸이 없어도 된다
 */
export function checkTriage(root: string, sprint: string | null, nodes: NodeSet): CheckResult {
  if (!sprint) return { ok: false, detail: "열린 스프린트가 없습니다 (하네스 오류)" };
  const all = readLearnings(root);
  const pending = pendingCandidates(all);
  const secs = readRetro(root, sprint);
  if (!secs) return { ok: false, detail: `${retroFile(sprint)}이 없습니다` };
  const body = secs.get(TRIAGE_SECTION);
  if (body === undefined) {
    if (!pending.length) return { ok: true, detail: "거르기: 거를 후보가 없습니다" };
    return { ok: false, detail: `거르기: ## ${TRIAGE_SECTION} 칸이 없습니다. 거를 후보 ${pending.length}개(${pending.map((l) => l.id).join(", ")})마다 한 줄씩 씁니다` };
  }
  const { lines, problems, none } = parseTriage(body);
  if (none && pending.length) problems.push(`거를 후보가 ${pending.length}개 있습니다 (「- 없음」이 아님)`);
  const seen = new Set<string>();
  for (const t of lines) {
    const item = all.find((l) => l.id === t.id);
    if (seen.has(t.id)) problems.push(`${t.id}를 두 번 적었습니다`);
    seen.add(t.id);
    if (!item) {
      problems.push(`${t.id}는 학습 항목에 없습니다`);
      continue;
    }
    if (!pending.includes(item)) {
      problems.push(`${t.id}는 이미 거른 항목입니다 (${item.triage ? TRIAGE_WORD[item.triage] : item.status})`);
      continue;
    }
    if (!t.why) problems.push(`${t.id}: 까닭이 없습니다`);
    if (t.triage === "rule" && item.kind === "instruction") {
      if (!t.node || !t.line) problems.push(`${t.id}: 규칙인 지시문 후보는 넣을 노드와 줄을 적습니다 (· N24 · 줄: <한 줄>)`);
      else {
        if (!takesNotes(nodes, t.node)) problems.push(`${t.id}: ${t.node}는 지시문을 받는 노드가 아닙니다 (작업·리뷰 세션 노드만)`);
        if (t.line.length > LINE_MAX) problems.push(`${t.id}: 줄이 ${LINE_MAX}자를 넘습니다 (${t.line.length}자)`);
      }
    }
    if (t.triage !== "rule" && (t.node || t.line)) problems.push(`${t.id}: ${TRIAGE_WORD[t.triage]}에는 노드와 줄을 적지 않습니다`);
  }
  const missing = pending.filter((l) => !seen.has(l.id));
  if (missing.length) problems.push(`거르지 않은 후보: ${missing.map((l) => `${l.id} 「${l.change.slice(0, 60)}」`).join(", ")}`);
  if (problems.length) return { ok: false, detail: `거르기: ${problems.join(" · ")}` };
  const count = (k: Triage) => lines.filter((l) => l.triage === k).length;
  return { ok: true, detail: `거르기: 후보 ${lines.length}개 (규칙 ${count("rule")}, 스펙에 둘 것 ${count("spec")}, 한 번뿐 ${count("once")})` };
}

export interface RetroLearnings {
  /** 개선 항목으로 새로 더한 후보 */
  added: string[];
  /** 시험 중이 된 규칙 (지시문 한 줄) */
  trial: string[];
  /** 하네스 변경으로 간 규칙 (관문·훅·노드·스킬, 올림) */
  harness: string[];
  /** 퇴역 (스펙에 둘 것, 한 번뿐) */
  retired: string[];
}

/**
 * N44를 통과한 뒤 (조각 5): 거르기를 학습 항목에 적고, 개선 항목을 후보로 더해 규칙으로 받는다. 원장에 learning 이벤트를 남긴다.
 * 파일은 노드 커밋에 함께 들어간다
 */
export function applyRetroLearnings(root: string, harness: string, sprint: string, nodes: NodeSet): RetroLearnings {
  const out: RetroLearnings = { added: [], trial: [], harness: [], retired: [] };
  const secs = readRetro(root, sprint);
  // 1. 거르기 (관문을 통과했으므로 꼴은 맞음)
  const list = readLearnings(root);
  const pending = new Set(pendingCandidates(list).map((l) => l.id));
  for (const t of parseTriage(secs?.get(TRIAGE_SECTION)).lines) {
    const item = list.find((l) => l.id === t.id);
    if (!item || !pending.has(t.id)) continue;
    item.triage = t.triage;
    item.triage_why = t.why;
    item.triage_sprint = sprint;
    if (t.escalate) item.escalate = true;
    if (t.triage === "rule") {
      if (item.kind === "instruction" && t.node && t.line && !t.escalate) {
        item.node = t.node;
        item.line = t.line;
        item.status = "trial";
        out.trial.push(item.id);
      } else {
        if (t.node) item.node = t.node;
        if (t.line) item.line = t.line;
        out.harness.push(item.id);
      }
    } else {
      item.status = "retired";
      item.retired = { reason: t.triage, why: t.why, sprint };
      out.retired.push(item.id);
    }
    appendEvent(root, harness, { type: "learning", id: item.id, action: "triage", verdict: t.triage, ...(item.node ? { node: item.node } : {}), ...(t.escalate ? { escalate: true } : {}), sprint });
    if (t.triage !== "rule") appendEvent(root, harness, { type: "learning", id: item.id, action: "retire", reason: t.triage, sprint });
  }
  writeLearnings(root, list);
  // 2. 개선 항목: 후보로 더하고 규칙으로 받는다
  out.added = appendLearnings(root, harness, sprint, parseImprovements(secs?.get(IMPROVEMENTS)).items);
  if (out.added.length) {
    const after = readLearnings(root);
    for (const id of out.added) {
      const item = after.find((l) => l.id === id)!;
      item.triage = "rule";
      item.triage_why = "회고의 개선 항목";
      item.triage_sprint = sprint;
      const m = item.kind === "instruction" ? INSTRUCTION_CHANGE.exec(item.change) : null;
      if (m && takesNotes(nodes, m[1]) && m[2].trim().length <= LINE_MAX) {
        item.node = m[1];
        item.line = m[2].trim();
        item.status = "trial";
        out.trial.push(id);
      } else out.harness.push(id);
      appendEvent(root, harness, { type: "learning", id, action: "triage", verdict: "rule", ...(item.node ? { node: item.node } : {}), sprint });
    }
    writeLearnings(root, after);
  }
  return out;
}

const STATUS_WORD: Record<string, string> = { candidate: "후보", trial: "시험 중", promoted: "승격", retired: "퇴역" };

/** 4dd learn list: 학습 항목을 상태, 거르기, 노드와 줄, 시험 결과와 함께 */
export function describeLearnings(root: string): string {
  const list = readLearnings(root);
  if (!list.length) return "학습 항목이 없습니다 (.4dd/learnings.yaml). 회고(N44)와 사람의 힌트, PO의 되돌림 말이 후보를 만듭니다";
  const lines = [`학습 항목 ${list.length}개 (.4dd/learnings.yaml)`, "", "| ID | 상태 | 거르기 | 노드 · 줄 | 시험 | 근거 |", "|---|---|---|---|---|---|"];
  for (const l of list) {
    const tri = l.triage ? `${TRIAGE_WORD[l.triage]}${l.escalate ? " · 올림" : ""}${l.triage_sprint ? ` (${l.triage_sprint})` : ""}` : "아직";
    const where = l.node && l.line ? `${l.node} · ${l.line}` : `[${l.kind}] ${l.change.replace(/\s+/g, " ").slice(0, 80)}`;
    lines.push(`| ${l.id} | ${STATUS_WORD[l.status] ?? l.status}${l.retired ? ` (${l.retired.reason})` : ""} | ${tri} | ${where} | ${l.trial ? `${l.trial.compare} ${l.trial.verdict}` : "-"} | ${l.evidence.join(", ")} |`);
  }
  return lines.join("\n");
}

/** 보고서 칸: 학습 항목의 흐름과 하네스 변경 (조각 5) */
export function renderLearningFlow(root: string): string {
  const list = readLearnings(root);
  const by = (f: (l: Learning) => boolean) => list.filter(f).length;
  const L = ["## 학습 항목의 흐름 (조각 5)", ""];
  if (!list.length) return [...L, "- 학습 항목이 없습니다", ""].join("\n");
  L.push(`- 상태: 후보 ${by((l) => l.status === "candidate" && !l.triage)} · 시험 중 ${by((l) => l.status === "trial")} · 승격 ${by((l) => l.status === "promoted")} · 퇴역 ${by((l) => l.status === "retired")}`);
  L.push(`- 거르기: 규칙 ${by((l) => l.triage === "rule")} · 스펙에 둘 것 ${by((l) => l.triage === "spec")} · 한 번뿐 ${by((l) => l.triage === "once")} (스펙에 둘 것이 많으면 Stage 0이 놓친 것)`);
  const change = list.filter((l) => l.triage === "rule" && (l.kind !== "instruction" || l.escalate || !l.line));
  L.push("", "### 하네스 변경 (관문·훅·노드·스킬, 올림: 개발자가 고치고 시험 세트로 견줌)", ...(change.length ? change.map((l) => `- ${l.id} [${l.kind}]${l.escalate ? " 올림" : ""} ${l.change.replace(/\s+/g, " ").slice(0, 160)} · 근거: ${l.evidence.join(", ")}`) : ["- 없음"]), "");
  return L.join("\n");
}
