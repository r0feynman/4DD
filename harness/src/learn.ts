// 학습 승격 (조각 5, 명세 「학습이 규칙이 되는 길」)
//
//   회고 후보 ─▶ 거르기(N44) ─▶ 시험(시험 세트로 지금 규칙과 견줌) ─▶ 승인(등급) ─▶ 승격된 주의점 ─▶ 공통 층 ─▶ 다른 프로젝트
//
// 1단계: 하네스 버전별 지표와 규칙 전후 질의 (보고서). 원장의 learning 이벤트(ledger.ts)를 센다.
// 2단계: 거르기. N44의 회고 세션이 거를 후보(아직 거르지 않은 후보)마다 retro/<SP>.md의 「## 거르기」에 한 줄씩 나누고(triage_complete 관문),
//        통과하면 하네스가 학습 항목에 적는다: 규칙인 지시문 후보는 시험 중(trial), 스펙에 둘 것·한 번뿐은 퇴역(retired).
//        회고의 개선 항목은 회고 세션이 규칙으로 쓴 것이라 하네스가 규칙으로 받는다(지시문이면 「<노드> 지시문: <한 줄>」에서 노드와 줄).
//        관문·훅·노드·스킬을 바꾸자는 규칙과 「올림」 표시는 하네스 변경 칸으로 간다(자동으로 시험·승격하지 않음).
// 3단계: 시험. 시험 중인 줄마다 같은 하네스 커밋으로 「지금 주의점」(기준)과 「지금 주의점 + 그 줄」(후보)을 시험 세트로 견준다.
//        세트는 작은 세트에 그 후보의 근거 작업(되돌림·멈춤·사람 개입이 있었던 작업)을 더한 것이고, Android 대신 웹과 백엔드로만 돈다.
//        같은 세트로 흔들림을 먼저 재고(한 번에 모든 후보의 세트를 담아), 그보다 크게 나아진 것만 「나아짐」이다.
//        N44 뒤 하네스가 사람 없이 부르고(스프린트마다 후보 둘까지, 표시 가격 상한 안), 개발자도 4dd learn trial로 부를 수 있다.

import type { Agent } from "./adapters.ts";
import type { Config } from "./config.ts";
import { appendEvent, readEvents, type LedgerEvent } from "./ledger.ts";
import { loadNodes, type NodeSet } from "./nodes.ts";
import { activeNotes, budgetOf, ISSUE_WORD, notesHash as notesHashImpl, toNote, type Note } from "./notes.ts";
import { proposalWord, trialHistory } from "./promote.ts";
import { describeCommon, syncCommonMirrors } from "./common.ts";
import { checkEntry, compareRuns, comparisonsOf, harnessCommit, pickSet, readReplayEntries, runReplay, type HarnessVersion, type ReplayEntry, type Runner, type SetItem } from "./replay.ts";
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
    // 승격(promote). 공통 층으로 올린 일(common)은 이 프로젝트에서 처음 들어온 공통 층 줄일 때만 (이미 승격한 줄을 공통 층으로 올린 것은 효과의 시작이 아님)
    if (e.type === "learning" && e.node && (e.action === "promote" || (e.action === "common" && !promoted.has(e.id)))) promoted.set(e.id, i);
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
  if (!list.length) return ["학습 항목이 없습니다 (.4dd/learnings.yaml). 회고(N44)와 사람의 힌트, PO의 되돌림 말이 후보를 만듭니다", ...describeCommon(root)].join("\n");
  const lines = [`학습 항목 ${list.length}개 (.4dd/learnings.yaml)`, "", "| ID | 상태 | 거르기 | 노드 · 줄 | 시험 | 근거 |", "|---|---|---|---|---|---|"];
  for (const l of list) {
    const tri = l.triage ? `${TRIAGE_WORD[l.triage]}${l.escalate ? " · 올림" : ""}${l.triage_sprint ? ` (${l.triage_sprint})` : ""}` : "아직";
    const where = l.node && l.line ? `${l.node} · ${l.line}` : `[${l.kind}] ${l.change.replace(/\s+/g, " ").slice(0, 80)}`;
    const state = `${STATUS_WORD[l.status] ?? l.status}${l.retired ? ` (${l.retired.reason})` : ""}${l.approved ? ` · ${l.approved.by}` : ""}${l.held ? " · L1 보류" : ""}${l.proposal ? ` · 제안: ${proposalWord(l.proposal, l.scope)}` : ""}${l.scope === "common" ? " · 공통 층 사본" : ""}${l.common_id ? ` · 공통 층 ${l.common_id}` : ""}`;
    const trials = trialHistory(l);
    lines.push(`| ${l.id} | ${state} | ${tri} | ${where} | ${trials.length ? trials.map((t) => `${t.compare} ${t.verdict}`).join(", ") : "-"} | ${l.evidence.join(", ")} |`);
  }
  // 4단계: 지금 넣는 주의점과 노드마다 예산, 넣지 않는 주의점(정리 대상)
  try {
    const budget = budgetOf(root);
    const { notes, issues } = activeNotes(root, loadNodes(), budget);
    const byNode = new Map<string, Note[]>();
    for (const n of notes) byNode.set(n.node, [...(byNode.get(n.node) ?? []), n]);
    lines.push("", `지금 넣는 승격된 주의점 (노드마다 예산 ${budget.lines}줄·${budget.chars}자, 스프린트를 열 때 정함):`);
    if (!byNode.size) lines.push("- 없음");
    for (const [node, ns] of byNode) lines.push(`- ${node}: ${ns.length}줄·${ns.reduce((a, n) => a + n.line.length, 0)}자 · ${ns.map((n) => `${n.id}${n.layer === "common" ? "(공통)" : ""}`).join(", ")}`);
    if (issues.length) lines.push("", "넣지 않는 주의점 (정리 대상):", ...issues.map((i) => `- ${i.id} ${ISSUE_WORD[i.reason]}: ${i.detail}`));
    const pend = list.filter((l) => l.proposal && l.status !== "retired");
    if (pend.length) lines.push("", `사람이 정할 것 ${pend.length}개: 4dd review --learn으로 승격 검토 페이지를 만듭니다`);
    lines.push(...describeCommon(root));
  } catch {
    // 노드 정의나 설정을 못 읽어도 목록은 보인다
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

// ---------------------------------------------------------------- 시험 (3단계)

const TRIAL_VERDICT: Record<string, "better" | "same" | "worse" | "incomplete"> = { 나아짐: "better", "차이 없음": "same", 나빠짐: "worse" };
export const TRIAL_WORD = { better: "나아짐", same: "차이 없음", worse: "나빠짐", incomplete: "다 돌지 못함" } as const;

export { toNote } from "./notes.ts";

const idNum = (id: string) => Number(id.replace(/\D/g, ""));

/**
 * 시험을 기다리는 줄: 시험 중이고 노드와 줄이 있으며 사람이 정할 제안이 없음. 아직 시험하지 않은 줄이 먼저(오래된 것부터),
 * 그다음 다시 시험할 줄(4단계): 지난 시험이 「차이 없음」·「다 돌지 못함」이었거나 「나아짐」인데 승격 리뷰가 승격하지 않았고, 이번 스프린트에 시험하지 않은 줄
 */
export function trialQueue(list: Learning[], sprint?: string | null): Learning[] {
  const ready = list.filter((l) => l.status === "trial" && l.node && l.line && !l.proposal);
  const fresh = ready.filter((l) => !l.trial).sort((a, b) => idNum(a.id) - idNum(b.id));
  const again = ready
    .filter((l) => l.trial && (!sprint || l.trial.sprint !== sprint) && (["same", "incomplete"].includes(l.trial.verdict) || (l.trial.verdict === "better" && l.held?.compare === l.trial.compare)))
    .sort((a, b) => idNum(a.id) - idNum(b.id));
  return [...fresh, ...again];
}

/** 근거 ID(NR, GR, HU, HR)가 가리키는 작업 */
export function evidenceTasks(events: LedgerEvent[], evidence: string[]): string[] {
  const want = new Set(evidence);
  const runTask = new Map<string, string>();
  for (const e of events) if ((e.type === "node_start" || e.type === "node_end") && e.task) runTask.set(e.id, e.task);
  const out = new Set<string>();
  for (const e of events) {
    if ((e.type === "node_start" || e.type === "node_end") && want.has(e.id) && e.task) out.add(e.task);
    if (e.type === "gate_run" && want.has(e.id) && (e.task ?? runTask.get(e.run))) out.add((e.task ?? runTask.get(e.run))!);
    if (e.type === "human" && want.has(e.id) && e.task) out.add(e.task);
    if (e.type === "hook_run" && want.has(e.id) && e.run && runTask.get(e.run)) out.add(runTask.get(e.run)!);
  }
  return [...out].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

/** 근거 작업 가운데 시험 세트에 넣을 것: 쌓여 있고, 다시 돌릴 수 있고, 처음 실행에 되돌림·멈춤·사람 개입이 있었고, 웹이나 백엔드로 돌 수 있음 */
function evidenceItems(root: string, entries: ReplayEntry[], events: LedgerEvent[], l: Learning, notes: string[]): SetItem[] {
  const out: SetItem[] = [];
  for (const t of evidenceTasks(events, l.evidence)) {
    const e = entries.find((x) => x.task === t);
    if (!e) {
      notes.push(`${l.id}의 근거 작업 ${t}는 시험 세트에 쌓이지 않아 넣지 못했습니다`);
      continue;
    }
    const f = e.first_run;
    if (!f.backtracks && !f.stopped && !(f.humans ?? 0)) continue;
    const bad = checkEntry(root, e);
    if (bad) {
      notes.push(`${l.id}의 근거 작업 ${t}를 넣지 못했습니다: ${bad}`);
      continue;
    }
    if (e.type !== "backend" && !e.platforms.includes("web")) {
      notes.push(`${l.id}의 근거 작업 ${t}는 웹으로 돌릴 수 없는 화면 작업이라 넣지 못했습니다`);
      continue;
    }
    out.push({ entry: e, platforms: e.type === "backend" ? [] : ["web"] });
  }
  return out;
}

export interface TrialOptions {
  root: string;
  config: Config;
  /** 시험할 줄 (4dd learn trial L5). 없으면 기다리는 줄을 오래된 것부터 maxCandidates개 */
  ids?: string[];
  sprint?: string | null;
  agent?: Agent;
  maxCandidates?: number;
  maxUsd?: number;
  timeoutMin?: number;
  /** 시험: 하네스 버전, 러너, 설치를 바꿔 끼움 */
  version?: HarnessVersion;
  runner?: Runner;
  install?: (root: string) => void;
  log?: (line: string) => void;
}

export interface TrialResult {
  id: string;
  compare?: string;
  verdict?: "better" | "same" | "worse" | "incomplete";
  /** 시험하지 못하고 넘김 (비용 상한, 세트 없음) */
  deferred?: string;
}

export interface TrialOutcome {
  /** 0 시험함(또는 할 것이 없음) · 1 나빠진 후보가 있음 · 2 환경 (세트를 못 꺼냄, 하네스 커밋을 모름) */
  code: 0 | 1 | 2;
  results: TrialResult[];
  noise: string | null;
  usd: number;
  text: string;
}

/** 이 비교들의 표시 가격 합 (다시 쓴 결과는 빼고) */
const spentOn = (events: LedgerEvent[], compares: Set<string>) =>
  events.reduce((n, e) => n + (e.type === "replay" && compares.has(e.compare) && !e.from ? (e.cost_usd ?? 0) : 0), 0);

/**
 * 시험 중인 줄을 시험 세트로 견준다 (조각 5 3단계). 기준은 지금 승격된 주의점, 후보는 거기에 그 줄 하나를 더한 것 (같은 하네스 커밋).
 * 흔들림은 모든 후보의 세트를 담은 세트로 한 번 잰다 (같은 하네스 커밋·같은 주의점으로 잰 것이 이미 있으면 다시 씀).
 * 결과는 학습 항목의 trial과 원장의 learning(trial)에 남는다. 승격은 4단계
 */
export function runTrials(opts: TrialOptions): TrialOutcome {
  const { root, config } = opts;
  const log = opts.log ?? (() => {});
  const H = loadNodes().version;
  const agent = opts.agent ?? config.agent;
  // 5단계: 공통 층(시험 중)의 줄을 이 프로젝트에서 다시 견줄 사본을 둔다 (같은 시험 대기열로 돎)
  const mirrored = syncCommonMirrors(root, H);
  if (mirrored.length) log(`공통 층(시험 중)의 줄을 이 프로젝트에서 다시 견줍니다: ${mirrored.join(", ")}`);
  const list = readLearnings(root);
  const learn = config.learn ?? { max_candidates: 2, max_usd: 30, budget_lines: 5, budget_chars: 600 };
  const maxCandidates = opts.maxCandidates ?? learn.max_candidates;
  const maxUsd = opts.maxUsd ?? learn.max_usd;
  const results: TrialResult[] = [];
  const notes: string[] = [];
  const out = (code: TrialOutcome["code"], noise: string | null, usd: number, head: string): TrialOutcome => ({
    code,
    results,
    noise,
    usd,
    text: [head, ...results.map((r) => `- ${r.id}: ${r.verdict ? `${TRIAL_WORD[r.verdict]} (${r.compare})` : `미룸 (${r.deferred})`}`), ...notes.map((n) => `- ${n}`)].join("\n"),
  });

  let queue: Learning[];
  if (opts.ids?.length) {
    queue = [];
    for (const id of opts.ids) {
      const l = list.find((x) => x.id === id);
      if (!l) notes.push(`${id}는 학습 항목에 없습니다`);
      else if (l.status !== "trial" || !l.node || !l.line) notes.push(`${id}는 시험 중인 지시문 줄이 아닙니다 (${l.status}${l.triage ? `, ${TRIAGE_WORD[l.triage]}` : ""})`);
      else queue.push(l);
    }
  } else queue = trialQueue(list, opts.sprint).slice(0, maxCandidates);
  if (!queue.length) return out(0, null, 0, "시험할 줄이 없습니다");

  const sha = opts.version?.sha ?? harnessCommit().sha;
  if (!sha) return out(2, null, 0, "하네스 커밋을 알 수 없어 시험하지 못했습니다 (하네스가 git 저장소 밖에 있음)");
  if (!opts.version && harnessCommit().dirty) notes.push("하네스에 커밋하지 않은 변경이 있습니다. 시험은 마지막 커밋으로 돕니다");
  const versions = opts.version ? { base: opts.version, candidate: opts.version } : undefined;

  const events = readEvents(root).events;
  const { entries, notes: readNotes } = readReplayEntries(root);
  notes.push(...readNotes);
  const ok = entries.filter((e) => !checkEntry(root, e));
  const small = pickSet(ok, "small");
  notes.push(...small.notes);
  const sets = new Map<string, SetItem[]>();
  for (const l of queue) {
    const ev = evidenceItems(root, ok, events, l, notes);
    const items = [...small.items];
    for (const it of ev) if (!items.some((x) => x.entry.task === it.entry.task)) items.push(it);
    sets.set(l.id, items);
  }
  const union: SetItem[] = [];
  for (const items of sets.values()) for (const it of items) if (!union.some((x) => x.entry.task === it.entry.task)) union.push(it);
  if (!union.length) {
    for (const l of queue) results.push({ id: l.id, deferred: "시험 세트가 비었음" });
    return out(2, null, 0, "시험 세트에 다시 돌릴 작업이 없습니다 (작업을 끝낼 때마다 쌓입니다)");
  }
  const tasksOf = (items: SetItem[]) => items.map((i) => i.entry.task).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  // 기준은 지금 넣는 승격된 주의점 (두 층, 정리 대상은 빼고). 후보는 거기에 시험할 줄 하나를 더함
  const base: Note[] = activeNotes(root, loadNodes(), undefined, events).notes;
  const common = { root, set: "small" as const, base: sha, candidate: sha, ...(opts.agent ? { agent: opts.agent } : {}), ...(opts.timeoutMin ? { timeoutMin: opts.timeoutMin } : {}), ...(versions ? { versions } : {}), ...(opts.runner ? { runner: opts.runner } : {}), ...(opts.install ? { install: opts.install } : {}), log };
  const round = new Set<string>();

  // 1. 흔들림: 모든 후보의 세트를 담은 세트를 같은 하네스·같은 주의점으로 두 번
  const baseHashTasks = new Set(union.map((i) => `${i.entry.task}:${i.platforms.join("+")}`));
  const prior = [...comparisonsOf(events).keys()]
    .map((id) => compareRuns(events, id)!)
    .filter((c) => c.noise && c.set === "small" && c.base === sha && c.rows.every((r) => r.base && r.candidate))
    .filter((c) => {
      const keys = new Set(c.rows.map((r) => `${r.task}:${[...r.platforms].sort().join("+")}`));
      const runs = events.filter((e): e is Extract<LedgerEvent, { type: "replay" }> => e.type === "replay" && e.compare === c.id && e.role === "base");
      return [...baseHashTasks].every((k) => keys.has(k)) && runs.every((r) => (r.notes ?? "") === (notesHashOf(base) ?? ""));
    })
    .at(-1);
  let noise = prior?.id ?? null;
  if (noise) log(`흔들림은 ${noise}에서 잰 것을 씁니다 (같은 하네스·같은 주의점)`);
  else {
    const r = runReplay({ ...common, tasks: tasksOf(union), notes: { base, candidate: base } });
    if (!r.compare) return out(r.code === 1 ? 1 : 2, null, 0, `흔들림을 재지 못했습니다: ${r.text.split("\n")[0]}`);
    noise = r.compare;
    round.add(r.compare);
  }

  // 2. 후보마다: 기준은 흔들림 재기의 결과를 다시 쓰고 후보만 돌린다
  let worse = false;
  for (const l of queue) {
    const spent = spentOn(readEvents(root).events, round);
    // Codex는 표시 가격이 없어 후보 수로만 막는다
    if (agent !== "codex" && spent >= maxUsd) {
      results.push({ id: l.id, deferred: `표시 가격 상한 $${maxUsd}에 닿음 ($${Math.round(spent * 100) / 100})` });
      appendEvent(root, H, { type: "learning", id: l.id, action: "trial", node: l.node!, reason: "cost", ...(opts.sprint ? { sprint: opts.sprint } : {}) });
      continue;
    }
    // 공통 층 사본 (5단계): 그 줄은 이미 기준(지금 넣는 주의점)에 있다. 후보는 그 줄을 뺀 것이고, 판정은 뒤집어 「그 줄이 있는 쪽」으로 읽는다
    const removal = l.scope === "common";
    if (removal && !base.some((n) => n.id === l.id)) {
      results.push({ id: l.id, deferred: "이 프로젝트에서 넣지 않는 공통 층 줄이라 견줄 수 없음 (4dd learn list의 정리 대상)" });
      continue;
    }
    const candidate = removal ? base.filter((n) => n.id !== l.id) : [...base, toNote(l)];
    const r = runReplay({ ...common, tasks: tasksOf(sets.get(l.id)!), notes: { base, candidate }, learning: l.id, reuseBase: true });
    if (!r.compare) {
      results.push({ id: l.id, deferred: r.text.split("\n")[0] });
      continue;
    }
    round.add(r.compare);
    const c = compareRuns(readEvents(root).events, r.compare)!;
    const raw = TRIAL_VERDICT[c.verdict] ?? "incomplete";
    const verdict = removal ? (raw === "better" ? "worse" : raw === "worse" ? "better" : raw) : raw;
    if (verdict === "worse") worse = true;
    results.push({ id: l.id, compare: r.compare, verdict });
    const now = readLearnings(root);
    const item = now.find((x) => x.id === l.id)!;
    const usd = Math.round(spentOn(readEvents(root).events, new Set([r.compare])) * 1000) / 1000;
    item.trial = { compare: r.compare, verdict, noise: noise!, ...(opts.sprint ? { sprint: opts.sprint } : {}), usd };
    item.trials = [...(item.trials ?? []), item.trial];
    writeLearnings(root, now);
    appendEvent(root, H, { type: "learning", id: l.id, action: "trial", node: l.node!, ...(removal ? { layer: "common" as const } : {}), compare: r.compare, verdict, ...(opts.sprint ? { sprint: opts.sprint } : {}) });
  }
  const usd = Math.round(spentOn(readEvents(root).events, round) * 100) / 100;
  return out(worse ? 1 : 0, noise, usd, `학습 후보 시험 (흔들림 ${noise}, 표시 가격 $${usd}):`);
}

const notesHashOf = (notes: Note[]) => (notes.length ? notesHashImpl(notes) : undefined);
