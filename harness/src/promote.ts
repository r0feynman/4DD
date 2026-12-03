// 승격과 적용 (조각 5 4단계, 명세 「학습이 규칙이 되는 길」·「승격 등급」)
//
//   시험(3단계) ─▶ 승격 차례 정하기 ─▶ 승격 리뷰(L1, 리뷰 세션) ─▶ 승격된 주의점 ─▶ 다음 스프린트를 열 때 넣을 목록에 들어감
//                                └─▶ 사람이 정할 제안(퇴역, 다시 시험) ─▶ 승격 검토 페이지 한 장 ─▶ PO 승인
//
// - 주의점을 더하는 것은 리뷰 세션(L1)이 승인한다: 시험이 「나아짐」이고 노드의 크기 예산 안인 줄만 L1에 보낸다.
// - 빼기와 퇴역은 사람이 승인한다: 시험에서 나빠진 줄, 「차이 없음」(또는 다 돌지 못함)이 세 스프린트 이어진 줄, 넣지 못하는 승격된 주의점
//   (근거가 원장에 없음·크기 예산을 넘음 → 퇴역, 지시문이 승격 때와 다름 → 다시 시험). 하네스는 제안만 하고 바꾸지 않는다.
// - 이 차례는 N44 안에서 돈다(노드 번호를 더하지 않음). 승격 리뷰 세션은 원장에 N44의 다른 차례(node_end part: promote)로 남는다.
// - 승격은 다음 스프린트를 열 때 적용된다: 스프린트를 열 때 넣을 주의점 목록을 원장에 남기고(notes.ts), 스프린트 안에서는 그 목록만 넣는다.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Adapter, TurnResult } from "./adapters.ts";
import { git } from "./git.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "./ledger.ts";
import { ledgerIntact, ledgerSnapshot } from "./lock.ts";
import { loadNodes, type NodeSet } from "./nodes.ts";
import { activeNotes, budgetOf, instructionHash, ISSUE_WORD, shortHash, type Budget, type Note, type NoteIssue } from "./notes.ts";
import { compareRuns } from "./replay.ts";
import { candidateSource, readLearnings, writeLearnings, type Learning, type Trial } from "./retro.ts";
import { addToCommon, settleCommon } from "./common.ts";
import { sprintDir } from "./sprintreview.ts";
import { safeJson } from "./turn.ts";

/** 승격 리뷰의 지시문 (nodes.yaml 기준 경로) */
export const PROMOTE_INSTRUCTION = "instructions/N44.promote.md";
/** 승격 패킷: 하네스가 쓰고 승격 리뷰가 읽음 */
export const learnFile = (sprint: string) => `${sprintDir(sprint)}/learn.md`;
/** 승격 검토 페이지가 보이는 제안 목록 (사람이 승인하는 것: 이 파일의 해시) */
export const learnReviewFile = (sprint: string) => `${sprintDir(sprint)}/learn-review.md`;
/** 「차이 없음」(또는 다 돌지 못함)이 이 수만큼의 스프린트에 이어지면 퇴역을 제안한다 */
export const NO_GAIN_SPRINTS = 3;

const idNum = (id: string) => Number(id.replace(/\D/g, ""));
const today = () => new Date().toISOString();

/** 승격 리뷰가 돌려줄 정해진 출력 형식 */
export const PROMOTE_SCHEMA = {
  type: "object",
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, promote: { type: "boolean" }, why: { type: "string", description: "한국어 한두 문장" } },
        required: ["id", "promote", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["decisions"],
  additionalProperties: false,
} as const;

/** 승격 리뷰의 판정을 읽는다. 보낸 줄이 아닌 ID나 두 번 적은 ID는 버린다 */
export function parsePromoteVerdict(v: unknown, ids: readonly string[]): Map<string, { promote: boolean; why: string }> | null {
  if (typeof v !== "object" || v === null || !Array.isArray((v as { decisions?: unknown }).decisions)) return null;
  const out = new Map<string, { promote: boolean; why: string }>();
  for (const d of (v as { decisions: unknown[] }).decisions) {
    if (typeof d !== "object" || d === null) continue;
    const o = d as Record<string, unknown>;
    const id = String(o.id ?? "").trim();
    if (!ids.includes(id) || out.has(id) || typeof o.promote !== "boolean") continue;
    out.set(id, { promote: o.promote, why: String(o.why ?? "").trim() });
  }
  return out;
}

/** 시험한 차례 모두 (3단계에 쌓인 trials, 없으면 마지막 시험 하나) */
export const trialHistory = (l: Learning): Trial[] => l.trials ?? (l.trial ? [l.trial] : []);

/** 「차이 없음」·「다 돌지 못함」이 서로 다른 스프린트 NO_GAIN_SPRINTS개에 이어지고 한 번도 나아지지 않음 */
export function noGain(l: Learning): boolean {
  const hs = trialHistory(l);
  if (!hs.length || hs.some((t) => t.verdict === "better" || t.verdict === "worse")) return false;
  return new Set(hs.map((t) => t.sprint ?? t.compare)).size >= NO_GAIN_SPRINTS;
}

/** 이 노드의 주의점에 이 줄을 더해도 예산 안인가 */
function fits(active: readonly Note[], node: string, line: string, budget: Budget): { ok: boolean; lines: number; chars: number } {
  const mine = active.filter((n) => n.node === node);
  const lines = mine.length;
  const chars = mine.reduce((s, n) => s + n.line.length, 0);
  return { ok: lines + 1 <= budget.lines && chars + line.length <= budget.chars, lines, chars };
}

export interface PromotionPlan {
  /** 승격 리뷰(L1)에 보낼 줄 */
  l1: Learning[];
  /** 「나아짐」인데 예산이 차서 보내지 못한 줄 */
  blocked: { id: string; why: string }[];
  /** 이번에 새로 사람에게 제안한 항목 */
  proposed: string[];
  /** 넣지 못하는 승격된 주의점 (정리 대상) */
  issues: NoteIssue[];
}

const REASON_WORD: Record<string, string> = { gain: "이 프로젝트에서 다시 견주어 나아짐", used: "다음 스프린트에서 쓰임", worse: "시험에서 나빠짐", no_gain: `${NO_GAIN_SPRINTS} 스프린트 동안 나아지지 않음`, stale: "지시문이 승격 때와 다름", no_evidence: "근거가 원장에 없음", budget: "크기 예산을 넘음", human: "사람이 정함" };
const ACTION_WORD: Record<string, string> = { retire: "퇴역", retrial: "다시 시험", common: "공통 층으로", uncommon: "공통 층에서 빼기" };
/** 제안의 말. 공통 층 사본의 「공통 층으로」는 「공통으로 확정」 */
const COMMON_REASON_WORD: Record<string, string> = { gain: "이 프로젝트에서 다시 견주어 나아짐", worse: "이 프로젝트에서 다시 견주어 나빠짐", no_gain: "이 프로젝트에서 다시 견주어 차이 없음" };
const reasonWord = (reason: string, scope?: string) => (scope === "common" ? COMMON_REASON_WORD[reason] : undefined) ?? REASON_WORD[reason] ?? reason;
export const proposalWord = (p: NonNullable<Learning["proposal"]>, scope?: string) =>
  `${p.action === "common" && scope === "common" ? "공통으로 확정" : (ACTION_WORD[p.action] ?? p.action)} · ${reasonWord(p.reason, scope)}`;

const COMMON_USED_WHY = (l: Learning) => `${l.node}의 맥락에 들어간 뒤로 다른 프로젝트에도 맞는지 사람이 정합니다`;

/** 공통 층으로 올릴지 물을 줄: 이 프로젝트에서 승격되어 스프린트를 열 때 넣는 목록에 들어간(쓰인) 줄 (5단계) */
function usedForCommon(root: string, list: Learning[], issues: { id: string }[]): Learning[] {
  const events = readEvents(root).events;
  const used = new Set(events.flatMap((e) => (e.type === "sprint" && e.action === "start" ? (e.notes ?? []) : [])));
  return list.filter((l) => (l.scope ?? "project") === "project" && l.status === "promoted" && !l.proposal && !l.common_id && !l.common_declined && used.has(l.id) && !issues.some((i) => i.id === l.id));
}

/**
 * 스프린트를 열어 승격된 줄이 쓰이기 시작하면 바로 「공통 층으로」를 제안한다 (조각 5 9단계: 승격 차례(N44 뒤)에만 제안하면
 * 그 스프린트가 회고까지 가야 사람이 볼 수 있었음). 승격 검토 페이지를 만들 때도 부른다. 제안한 ID를 돌려준다
 */
export function proposeUsedCommon(root: string, nodes: NodeSet = loadNodes(), sprint: string | null = null): string[] {
  const list = readLearnings(root);
  const { issues } = activeNotes(root, nodes, budgetOf(root));
  const picked = usedForCommon(root, list, issues);
  for (const l of picked) l.proposal = { action: "common", reason: "used", why: COMMON_USED_WHY(l), ...(sprint ? { sprint } : {}) };
  if (picked.length) writeLearnings(root, list);
  return picked.map((l) => l.id);
}

/**
 * 승격 차례를 정한다 (N44 뒤, 시험 다음). 학습 항목에 사람이 정할 제안을 적고(하네스만 씀), L1에 보낼 줄을 돌려준다.
 * - 시험 중인 줄: 「나아짐」이고 아직 L1이 보지 않은 시험이면 예산 안일 때 L1로(예산이 차면 blocked), 「나빠짐」이면 퇴역 제안,
 *   「차이 없음」이 세 스프린트 이어지면 퇴역 제안
 * - 승격된 줄: 넣지 못하는 줄(근거 없음·예산 넘음 → 퇴역, 지시문이 바뀜 → 다시 시험)을 제안
 */
export function planPromotions(root: string, nodes: NodeSet = loadNodes(), sprint: string | null = null): PromotionPlan {
  const list = readLearnings(root);
  const budget = budgetOf(root);
  const { notes: active, issues } = activeNotes(root, nodes, budget);
  const sim = [...active];
  const plan: PromotionPlan = { l1: [], blocked: [], proposed: [], issues };
  let changed = false;
  const propose = (l: Learning, action: "retire" | "retrial" | "common" | "uncommon", reason: string, why: string) => {
    l.proposal = { action, reason, why, ...(sprint ? { sprint } : {}) };
    plan.proposed.push(l.id);
    changed = true;
  };
  for (const l of [...list].sort((a, b) => idNum(a.id) - idNum(b.id))) {
    if (l.proposal || l.status !== "trial" || !l.node || !l.line || !l.trial) continue;
    const v = l.trial.verdict;
    // 공통 층(시험 중)의 사본 (5단계): 이 프로젝트에서 다시 견준 결과로 사람에게 제안한다 (L1에 보내지 않음)
    if (l.scope === "common") {
      if (v === "better") propose(l, "common", "gain", `시험 ${l.trial.compare}에서 그 줄을 뺀 것보다 나았습니다`);
      else if (v === "worse") propose(l, "uncommon", "worse", `시험 ${l.trial.compare}에서 그 줄이 있는 쪽이 나빴습니다`);
      else if (v === "same") propose(l, "uncommon", "no_gain", `시험 ${l.trial.compare}에서 차이가 없었습니다`);
      continue;
    }
    if (v === "better" && l.held?.compare !== l.trial.compare) {
      const f = fits(sim, l.node, l.line, budget);
      if (f.ok) {
        plan.l1.push(l);
        sim.push({ id: l.id, node: l.node, line: l.line });
      } else plan.blocked.push({ id: l.id, why: `${l.node}의 주의점이 예산(${budget.lines}줄·${budget.chars}자)에 차 있습니다 (지금 ${f.lines}줄·${f.chars}자, 이 줄 ${l.line.length}자). 퇴역할 주의점을 고르면 다음 승격 차례에 다시 봅니다` });
    } else if (v === "worse") propose(l, "retire", "worse", `시험 ${l.trial.compare}에서 나빠졌습니다`);
    else if (noGain(l)) propose(l, "retire", "no_gain", `시험 ${trialHistory(l).map((t) => `${t.compare}(${t.sprint ?? "-"})`).join(", ")}에서 나아지지 않았습니다`);
  }
  // 5단계: 이 프로젝트에서 승격된 줄이 다음 스프린트에서 쓰였으면 공통 층으로 올릴지 사람에게 묻는다 (거절하면 다시 묻지 않음)
  for (const l of usedForCommon(root, list, issues)) propose(l, "common", "used", COMMON_USED_WHY(l));
  for (const i of issues) {
    if (i.layer !== "project") continue;
    const l = list.find((x) => x.id === i.id);
    if (!l || l.proposal) continue;
    propose(l, i.reason === "stale" ? "retrial" : "retire", i.reason, i.detail);
  }
  if (changed) writeLearnings(root, list);
  return plan;
}

/** 이 노드의 지금 주의점 (두 층) */
const nodeNotes = (active: readonly Note[], node: string) => active.filter((n) => n.node === node);

/** 승격 패킷 (.4dd/sprint/<SP>/learn.md): 줄마다 근거, 시험 비교표, 그 노드의 다른 주의점, 크기 예산. 승격 리뷰와 승격 검토 페이지가 씀 */
export function renderLearnPacket(root: string, nodes: NodeSet, sprint: string, plan: PromotionPlan, results: string[] = []): string {
  const events = readEvents(root).events;
  const budget = budgetOf(root);
  const { notes: active } = activeNotes(root, nodes, budget, events);
  const list = readLearnings(root);
  const L = [`# ${sprint} 승격 패킷`, "", "> 하네스가 원장과 학습 항목(.4dd/learnings.yaml)으로 만들었습니다. 승격 리뷰(L1)와 승격 검토 페이지가 읽습니다.", ""];
  L.push(`## 승격 리뷰에 보낼 줄 (${plan.l1.length}개)`);
  if (!plan.l1.length) L.push("- 없음");
  for (const l of plan.l1) {
    L.push("", `### ${l.id} · ${l.node} · 「${l.line}」`, `- 바꾸는 것: ${l.change.replace(/\s+/g, " ")}`, `- 잴 지표: ${l.metric}`, `- 근거: ${l.evidence.join(", ") || "-"} (${candidateSource(l)})`);
    const c = l.trial ? compareRuns(events, l.trial.compare) : null;
    L.push(`- 시험: ${l.trial?.compare ?? "-"} 「${c?.verdict ?? l.trial?.verdict ?? "-"}」 (흔들림 ${l.trial?.noise ?? "-"}, 세트 ${c?.rows.map((r) => r.task).join(", ") ?? "-"})`);
    if (c?.judged.length) {
      L.push("", "| 지표 | 기준 | 후보 | 흔들림 폭 | 판정 |", "|---|---|---|---|---|");
      for (const j of c.judged) L.push(`| ${j.label} | ${j.base ?? "-"} | ${j.candidate ?? "-"} | ${j.band ?? "-"} | ${j.verdict} |`);
    }
    const mine = nodeNotes(active, l.node!);
    L.push("", `- ${l.node}의 다른 주의점: ${mine.length ? mine.map((n) => `${n.id}「${n.line}」`).join(" · ") : "없음"}`);
    const f = fits(active, l.node!, l.line!, budget);
    L.push(`- 크기 예산: 지금 ${f.lines}줄·${f.chars}자 → 더하면 ${f.lines + 1}줄·${f.chars + l.line!.length}자 (예산 ${budget.lines}줄·${budget.chars}자)`);
  }
  const proposals = list.filter((l) => l.proposal && l.status !== "retired");
  L.push("", `## 사람이 정할 것 (${proposals.length}개, 승격 검토 페이지)`);
  if (!proposals.length) L.push("- 없음");
  for (const l of proposals) L.push(`- ${l.id} · ${proposalWord(l.proposal!, l.scope)} · ${l.node ?? "-"} 「${l.line ?? l.change.slice(0, 80)}」 · ${l.proposal!.why}`);
  L.push("", `## 예산이 차서 승격 리뷰에 보내지 못한 줄 (${plan.blocked.length}개)`);
  if (!plan.blocked.length) L.push("- 없음");
  for (const b of plan.blocked) L.push(`- ${b.id}: ${b.why}`);
  L.push("", `## 넣지 않는 주의점 (정리 대상, ${plan.issues.length}개)`);
  if (!plan.issues.length) L.push("- 없음");
  for (const i of plan.issues) L.push(`- ${i.id} · ${i.layer === "common" ? "공통 층" : "프로젝트 층"} · ${ISSUE_WORD[i.reason]}: ${i.detail}`);
  L.push("", "## 노드마다 주의점 (지금 넣는 것, 두 층)");
  const byNode = new Map<string, Note[]>();
  for (const n of active) byNode.set(n.node, [...(byNode.get(n.node) ?? []), n]);
  if (!byNode.size) L.push("- 없음");
  for (const [node, ns] of byNode) L.push(`- ${node}: ${ns.length}줄·${ns.reduce((s, n) => s + n.line.length, 0)}자 / 예산 ${budget.lines}줄·${budget.chars}자 · ${ns.map((n) => n.id).join(", ")}`);
  if (results.length) L.push("", "## 승격 리뷰 결과", ...results);
  return L.join("\n") + "\n";
}

function writeFile(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text, "utf8");
}

/** 원장의 마지막 스프린트 (열린 스프린트가 없을 때 승격 패킷을 둘 곳) */
export function lastSprint(events: LedgerEvent[]): string | null {
  return events.filter((e): e is Extract<LedgerEvent, { type: "sprint" }> => e.type === "sprint" && e.action === "start").at(-1)?.id ?? null;
}

export interface PromoteOptions {
  root: string;
  adapter: Adapter;
  nodes?: NodeSet;
  /** 지금 열린 스프린트 (승격할 때 남김). 없으면 원장의 마지막 스프린트에 패킷을 둠 */
  sprint: string | null;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export interface PromoteOutcome {
  promoted: string[];
  held: string[];
  proposed: string[];
  blocked: string[];
  /** 승격 리뷰 세션을 돌린 노드 실행 (없으면 null) */
  runId: string | null;
  /** 승격 패킷 (.4dd/sprint/<SP>/learn.md). 스프린트가 없으면 null */
  packet: string | null;
  stop?: string;
  text: string;
}

/** 커밋하지 않은 변경이 있는 파일 (git status) */
function changedPaths(root: string): string[] {
  try {
    return git(root, ["status", "--porcelain", "-uall"])
      .split("\n")
      .filter(Boolean)
      .map((l) => l.slice(3).trim());
  } catch {
    return [];
  }
}

/** 승격 리뷰 세션 (L1, 읽기 전용, 새 세션). 원장에는 N44의 다른 차례(part: promote)로 남는다 */
function runPromoteReview(root: string, nodes: NodeSet, adapter: Adapter, sprint: string, packetText: string, ids: string[], timeoutMs: number): { runId: string; verdict: Map<string, { promote: boolean; why: string }> | null; stop?: string; turn: TurnResult } {
  const H = nodes.version;
  const runId = nextId(readEvents(root).events, "NR");
  appendEvent(root, H, { type: "node_start", id: runId, node: "N44", task: null, sprint, session: null });
  const ipath = join(nodes.dir, PROMOTE_INSTRUCTION);
  const instruction = readFileSync(ipath, "utf8");
  const prompt =
    [
      `# 4DD 하네스 · N44 승격 리뷰 (리뷰 세션) · 스프린트 ${sprint}`,
      [
        "당신은 4DD 하네스가 띄운 리뷰 세션입니다. 이번 차례에는 승격 리뷰 하나만 하고 끝냅니다.",
        "- 이 노드에서 고칠 수 있는 곳: 없음 (읽기 전용)",
        "- 커밋하지 않습니다. 사람 명령(4dd human, story, review)은 쓰지 않습니다.",
        "- 까닭(why)은 한국어로 씁니다. 사람이 승격 검토 페이지에서 읽습니다.",
      ].join("\n"),
      instruction.trim(),
      `## 판정할 줄 (${ids.length}개)\n${ids.map((id) => `- ${id}`).join("\n")}`,
      packetText.trim(),
    ].join("\n\n") + "\n";
  const snap = ledgerSnapshot(root);
  // 읽기 전용 세션이다. 세션 동안 바뀐 파일이 있는지만 본다 (하네스가 이미 고친 학습 항목·시험 결과는 되돌리지 않음)
  const before = new Set(changedPaths(root));
  const turn = adapter.runTurn({ root, prompt, sessionId: null, env: { FOURDD_ROOT: root, FOURDD_NODE: "N44", FOURDD_NODE_RUN: runId }, timeoutMs, readOnly: true, jsonSchema: PROMOTE_SCHEMA });
  let stop: string | undefined;
  const intact = ledgerIntact(root, snap);
  if (!intact.allowed) stop = `원장이 승격 리뷰 동안 바뀌었습니다: ${intact.reason}`;
  if (!stop && turn.ok && !readEvents(root).events.some((e) => e.type === "hook_run" && e.check === "session" && e.run === runId)) stop = `훅이 돌지 않았습니다 (${adapter.agent} 승격 리뷰 세션 시작 기록 없음)`;
  const touched = changedPaths(root).filter((x) => !before.has(x) && !x.startsWith(".4dd/"));
  if (!stop && touched.length) stop = `읽기 전용 승격 리뷰가 파일을 바꿨습니다: ${touched.join(", ")}`;
  const verdict = !stop && turn.ok ? parsePromoteVerdict(turn.structured ?? safeJson(turn.text), ids) : null;
  appendEvent(root, H, {
    type: "node_end",
    id: runId,
    node: "N44",
    task: null,
    sprint,
    // N44 자체는 이미 통과했다. 이 차례는 그 안의 승격 리뷰라 통과로 남기고(다음 할 일을 바꾸지 않음) 결과는 learning 이벤트로 남긴다
    result: "pass",
    part: "promote",
    ...(turn.sessionId ? { review_session: turn.sessionId } : {}),
    ...(turn.sessionId && turn.costUsd !== undefined ? { session_cost: { session: turn.sessionId, usd: turn.costUsd } } : {}),
    loaded: [{ kind: "instruction", id: "N44.promote", hash: shortHash(instruction) }],
    ...(turn.tokens ? { tokens: turn.tokens } : {}),
    ...(turn.costUsd !== undefined ? { cost_usd: turn.costUsd } : {}),
    minutes: turn.minutes,
    ...(turn.turns !== undefined ? { turns: turn.turns } : {}),
  });
  return { runId, verdict, ...(stop ? { stop } : {}), turn };
}

/**
 * 승격 차례 (N44 뒤, 시험 다음): 차례를 정하고, 승격 패킷을 쓰고, L1에 보낼 줄이 있으면 승격 리뷰 세션을 돌려 승격하거나 시험 중으로 둔다.
 * 리뷰 세션이 실패하거나 답을 읽지 못하면 아무것도 바꾸지 않는다 (다음 승격 차례에 다시 봄)
 */
export function runPromotion(opts: PromoteOptions): PromoteOutcome {
  const { root, adapter } = opts;
  const nodes = opts.nodes ?? loadNodes();
  const H = nodes.version;
  const log = opts.log ?? (() => {});
  const plan = planPromotions(root, nodes, opts.sprint);
  const sprint = opts.sprint ?? lastSprint(readEvents(root).events);
  const out: PromoteOutcome = { promoted: [], held: [], proposed: plan.proposed, blocked: plan.blocked.map((b) => b.id), runId: null, packet: null, text: "" };
  if (!sprint) {
    out.text = "스프린트가 없어 승격 패킷을 두지 않았습니다";
    return out;
  }
  const packet = learnFile(sprint);
  out.packet = packet;
  const first = renderLearnPacket(root, nodes, sprint, plan);
  writeFile(root, packet, first);
  const results: string[] = [];
  if (plan.l1.length) {
    const ids = plan.l1.map((l) => l.id);
    log(`N44 승격 리뷰(L1)에 보냅니다: ${ids.join(", ")} (${packet})`);
    const r = runPromoteReview(root, nodes, adapter, sprint, first, ids, opts.timeoutMs ?? nodes.defaults.turn_timeout_min * 60_000);
    out.runId = r.runId;
    if (r.stop) out.stop = r.stop;
    if (!r.verdict) {
      const why = r.stop ?? (r.turn.ok ? "승격 리뷰의 답을 정해진 형식으로 읽지 못했습니다" : `승격 리뷰 세션이 실패했습니다: ${r.turn.error ?? "알 수 없는 오류"}`);
      results.push(`- 승격 리뷰를 마치지 못해 아무것도 바꾸지 않았습니다: ${why}. 다음 승격 차례에 다시 봅니다`);
    } else {
      const list = readLearnings(root);
      const open = opts.sprint;
      for (const l0 of plan.l1) {
        const l = list.find((x) => x.id === l0.id)!;
        const d = r.verdict.get(l.id);
        if (!d) {
          results.push(`- ${l.id}: 승격 리뷰가 판정하지 않아 그대로 둡니다 (다음 승격 차례에 다시 봄)`);
          continue;
        }
        if (d.promote) {
          l.status = "promoted";
          l.approved = { by: "L1", at: today(), ...(open ? { sprint: open } : {}) };
          const ih = instructionHash(nodes, l.node!);
          if (ih) l.instruction_hash = ih;
          delete l.held;
          appendEvent(root, H, { type: "learning", id: l.id, action: "promote", node: l.node!, grade: "L1", compare: l.trial!.compare, verdict: "better", ...(open ? { sprint: open } : {}) });
          out.promoted.push(l.id);
          results.push(`- ${l.id} 승격 (L1): ${d.why || "-"}`);
        } else {
          l.held = { compare: l.trial!.compare, why: d.why || "-", ...(open ? { sprint: open } : {}) };
          appendEvent(root, H, { type: "learning", id: l.id, action: "hold", node: l.node!, grade: "L1", compare: l.trial!.compare, ...(open ? { sprint: open } : {}) });
          out.held.push(l.id);
          results.push(`- ${l.id} 승격하지 않음 (L1, 시험 중으로 둠): ${d.why || "-"}`);
        }
      }
      writeLearnings(root, list);
    }
    writeFile(root, packet, renderLearnPacket(root, nodes, sprint, { ...plan, l1: plan.l1 }, results));
  }
  const pending = readLearnings(root).filter((l) => l.proposal && l.status !== "retired");
  out.text = [
    `승격: ${out.promoted.join(", ") || "없음"} · 시험 중으로 둠: ${out.held.join(", ") || "없음"}${out.blocked.length ? ` · 예산이 차 보내지 못함: ${out.blocked.join(", ")}` : ""}`,
    ...(pending.length ? [`사람이 정할 것 ${pending.length}개: ${pending.map((l) => `${l.id} ${proposalWord(l.proposal!, l.scope)}`).join(", ")} (PO 창구가 4dd review --learn으로 승격 검토 페이지를 만듦)`] : []),
    ...(out.stop ? [`승격 리뷰 멈춤: ${out.stop}`] : []),
  ].join("\n");
  return out;
}

// ---------------------------------------------------------------- 사람의 결정 (승격 검토 페이지, 4dd learn retire|keep)

export interface HumanDecision {
  review?: string;
  channel?: "chat" | "terminal" | "page";
  who?: string;
  comment?: string;
  text_hash?: string;
  /** 사람이 남긴 까닭 (4dd learn retire --reason) */
  why?: string;
}

/** 마지막 applyProposals가 올린 하네스 버전 (공통 층을 바꾸면) */
let lastBump: string | null = null;
let commonTouched = false;
/** 마지막 applyProposals가 공통 층을 바꿨나, 올린 하네스 버전 */
export const lastCommonChange = () => ({ touched: commonTouched, bumped: lastBump });

/** 사람이 정할 제안 (아직 퇴역하지 않은 항목) */
export function pendingProposals(root: string): Learning[] {
  return readLearnings(root)
    .filter((l) => l.proposal && l.status !== "retired")
    .sort((a, b) => idNum(a.id) - idNum(b.id));
}

/** 승격 검토 페이지가 보이는 제안 목록 (사람이 승인하는 것). 줄마다 `- L2 · 퇴역 · 시험에서 나빠짐 · N24 「…」 · 까닭` */
export function renderLearnReview(root: string, sprint: string): string {
  const list = pendingProposals(root);
  const L = [`# ${sprint} 승격 검토 (사람이 정할 것)`, "", "> 승인하면 아래 제안을 모두 따릅니다. 일부만 따르려면 고칠 점에 적습니다 (예: L5는 남겨 주세요).", ""];
  for (const l of list) L.push(`- ${l.id} · ${proposalWord(l.proposal!, l.scope)} · ${l.node ?? "-"} 「${l.line ?? l.change.replace(/\s+/g, " ").slice(0, 80)}」 · ${l.proposal!.why}`);
  if (!list.length) L.push("- 없음");
  return L.join("\n") + "\n";
}

/** 제안 목록 파일의 항목 ID */
export function reviewedIds(text: string): string[] {
  return [...text.matchAll(/^- (LC?\d+) · /gm)].map((m) => m[1]);
}

/**
 * 제안을 사람의 결정으로 따른다: 퇴역 제안은 퇴역, 다시 시험 제안은 시험 중으로 되돌림(시험 기록을 비움). 원장에 learning(retire·trial)을
 * grade human으로 남긴다. 따른 항목 ID
 */
export function applyProposals(root: string, H: string, ids: readonly string[], d: HumanDecision, sprint: string | null): string[] {
  const list = readLearnings(root);
  const done: string[] = [];
  lastBump = null;
  commonTouched = false;
  const page = { ...(d.review ? { review: d.review } : {}), ...(d.channel ? { channel: d.channel } : {}), ...(d.who ? { who: d.who } : {}), ...(d.comment ? { comment: d.comment } : {}), ...(d.text_hash ? { text_hash: d.text_hash } : {}) };
  for (const id of ids) {
    const l = list.find((x) => x.id === id);
    if (!l?.proposal || l.status === "retired") continue;
    const p = l.proposal;
    if (p.action === "common" || p.action === "uncommon") {
      commonTouched = true;
      // 공통 층 (5단계): 프로젝트 층의 줄은 공통(시험 중)으로 올리고, 공통 층 사본은 「공통」으로 확정하거나 공통 층에서 뺀다
      if (p.action === "common" && (l.scope ?? "project") === "project") lastBump = addToCommon(root, H, l, d, sprint).bumped ?? lastBump;
      else lastBump = settleCommon(root, H, l, p.action === "common" ? "confirm" : "uncommon", d, sprint) ?? lastBump;
    } else if (p.action === "retire") {
      l.status = "retired";
      l.retired = { reason: p.reason, why: d.why ?? p.why, ...(sprint ? { sprint } : {}) };
      appendEvent(root, H, { type: "learning", id, action: "retire", ...(l.node ? { node: l.node } : {}), grade: "human", reason: p.reason as "worse", ...(sprint ? { sprint } : {}), ...page });
    } else {
      // 다시 시험 (지시문이 바뀐 승격된 주의점): 시험 중으로 되돌리고 시험 기록을 비워 다음 시험 차례에 들어가게 한다
      l.status = "trial";
      delete l.trial;
      delete l.trials;
      delete l.held;
      delete l.approved;
      delete l.instruction_hash;
      appendEvent(root, H, { type: "learning", id, action: "trial", ...(l.node ? { node: l.node } : {}), grade: "human", reason: "stale", ...(sprint ? { sprint } : {}), ...page });
    }
    delete l.proposal;
    done.push(id);
  }
  writeLearnings(root, list);
  return done;
}

/**
 * 사람이 정한 퇴역 (4dd learn retire): 제안이 없어도 퇴역시킬 수 있다(시험 중이거나 승격된 항목). 까닭은 human
 */
export function retireByHuman(root: string, H: string, ids: readonly string[], d: HumanDecision, sprint: string | null): { done: string[]; problems: string[] } {
  const list = readLearnings(root);
  const done: string[] = [];
  const problems: string[] = [];
  const page = { ...(d.review ? { review: d.review } : {}), ...(d.channel ? { channel: d.channel } : {}), ...(d.who ? { who: d.who } : {}), ...(d.comment ? { comment: d.comment } : {}), ...(d.text_hash ? { text_hash: d.text_hash } : {}) };
  for (const id of ids) {
    const l = list.find((x) => x.id === id);
    if (!l) problems.push(`${id}는 학습 항목에 없습니다`);
    else if (l.status === "retired") problems.push(`${id}는 이미 퇴역했습니다`);
    else {
      const reason = l.proposal?.action === "retire" ? l.proposal.reason : "human";
      l.status = "retired";
      l.retired = { reason, why: d.why ?? l.proposal?.why ?? "사람이 정함", ...(sprint ? { sprint } : {}) };
      delete l.proposal;
      appendEvent(root, H, { type: "learning", id, action: "retire", ...(l.node ? { node: l.node } : {}), grade: "human", reason: reason as "human", ...(sprint ? { sprint } : {}), ...page });
      done.push(id);
    }
  }
  writeLearnings(root, list);
  return { done, problems };
}

/** 사람이 제안을 따르지 않기로 함 (4dd learn keep): 제안을 지우고 그대로 둔다. 원장에 learning(hold, grade human) */
export function keepByHuman(root: string, H: string, ids: readonly string[], d: HumanDecision, sprint: string | null): { done: string[]; problems: string[] } {
  const list = readLearnings(root);
  const done: string[] = [];
  const problems: string[] = [];
  const page = { ...(d.review ? { review: d.review } : {}), ...(d.channel ? { channel: d.channel } : {}), ...(d.who ? { who: d.who } : {}), ...(d.comment ? { comment: d.comment } : {}), ...(d.text_hash ? { text_hash: d.text_hash } : {}) };
  for (const id of ids) {
    const l = list.find((x) => x.id === id);
    if (!l?.proposal) problems.push(`${id}에는 사람이 정할 제안이 없습니다`);
    else {
      if (l.proposal.action === "common" && (l.scope ?? "project") === "project") l.common_declined = true;
      delete l.proposal;
      // 「차이 없음」을 세 스프린트 이어 퇴역 제안이 됐던 줄은 시험 기록을 그대로 두면 다음 차례에 또 제안된다. 이력을 마지막 시험 하나로 줄인다
      if (l.trial) l.trials = [l.trial];
      appendEvent(root, H, { type: "learning", id, action: "hold", ...(l.node ? { node: l.node } : {}), grade: "human", ...(sprint ? { sprint } : {}), ...page });
      done.push(id);
    }
  }
  writeLearnings(root, list);
  return { done, problems };
}

/** 승격 검토 페이지의 몸 (review.ts가 페이지 틀을 씌움) */
export function learnReviewBody(root: string, sprint: string, files: { path: string }[]): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const text = files.map((f) => (existsSync(join(root, f.path)) ? readFileSync(join(root, f.path), "utf8") : "")).join("\n");
  const ids = reviewedIds(text);
  const list = readLearnings(root);
  const nodes = loadNodes();
  const budget = budgetOf(root);
  const { notes: active } = activeNotes(root, nodes, budget);
  const cards = ids
    .map((id) => list.find((l) => l.id === id))
    .filter((l): l is Learning => !!l?.proposal)
    .map((l) => {
      const p = l.proposal!;
      const tone = p.action === "common" && l.scope === "common" ? "공통으로 확정" : (ACTION_WORD[p.action] ?? p.action);
      return `<div class="card" data-card="${esc(l.id)}"><p><span class="id id-L">${esc(l.id)}</span> <b>${esc(tone)}</b> · ${esc(reasonWord(p.reason, l.scope))}</p><p>${esc(l.node ?? "-")} 「${esc(l.line ?? l.change.replace(/\s+/g, " ").slice(0, 120))}」</p><p class="muted">${esc(p.why)}</p></div>`;
    })
    .join("");
  const promoted = list.filter((l) => l.status === "promoted" && l.approved?.by === "L1" && (!l.approved.sprint || l.approved.sprint === sprint));
  const byNode = new Map<string, Note[]>();
  for (const n of active) byNode.set(n.node, [...(byNode.get(n.node) ?? []), n]);
  const dots = (n: number, max: number) => "●".repeat(Math.min(n, max)) + "○".repeat(Math.max(0, max - n));
  return [
    `<p class="muted">회고(N44) 뒤 하네스가 시험 세트로 학습 후보를 견주었습니다. 주의점을 더하는 것은 리뷰 세션이 정했고, 빼는 것(퇴역, 다시 시험)은 사람이 정합니다. 「승인」을 누르면 아래 제안을 모두 따릅니다. 일부만 따르려면 고칠 점에 적어 주세요 (예: L5는 남겨 주세요).</p>`,
    `<h2>사람이 정할 것 (${ids.length}개)</h2>`,
    cards || `<p class="muted">없음</p>`,
    `<h2>이번에 승격된 주의점 (리뷰 세션 L1)</h2>`,
    promoted.length ? promoted.map((l) => `<div class="card"><p><span class="id id-L">${esc(l.id)}</span> ${esc(l.node ?? "-")} 「${esc(l.line ?? "")}」</p><p class="muted">다음 스프린트를 열 때부터 ${esc(l.node ?? "-")}의 맥락에 들어갑니다</p></div>`).join("") : `<p class="muted">없음</p>`,
    `<h2>노드마다 주의점 (예산 ${budget.lines}줄·${budget.chars}자)</h2>`,
    byNode.size ? [...byNode].map(([node, ns]) => `<p><b>${esc(node)}</b> ${dots(ns.length, budget.lines)} ${ns.reduce((s, n) => s + n.line.length, 0)}자 · ${ns.map((n) => esc(n.id)).join(", ")}</p>`).join("") : `<p class="muted">아직 넣는 주의점이 없습니다</p>`,
  ].join("\n");
}

/** 승격 검토 페이지를 만들 스프린트: 열린 스프린트, 없으면 마지막 스프린트 */
export function learnSprint(root: string, open: string | null): string | null {
  return open ?? lastSprint(readEvents(root).events);
}
