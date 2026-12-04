// 세션 노드 한 차례: 노드 진입 기록 → 맥락 → 세션 한 차례 → 원장 지키기 → 훅 확인 → 차례 뒤 변경 검사 → 관문 → 노드 종료 기록
//
// 지휘 프로그램(4dd run)은 이 함수를 노드마다 부르고, 통과하면 커밋하고 다음 노드로 간다.

import { FIGMA_WRITE_TOOLS, type Adapter, type FigmaAccess, type TurnResult } from "./adapters.ts";
import type { Config } from "./config.ts";
import { buildContext } from "./context.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GATE_DIR, REVIEW_NOTE_HEAD, runGate, type GateOutcome } from "./gate.ts";
import { checkDiff } from "./guard.ts";
import { appendEvent, nextId, readEvents } from "./ledger.ts";
import { ledgerIntact, ledgerSnapshot } from "./lock.ts";
import { claimableCauses, getNode, resolveWrites, sessionScope, type Cause, type NodeDef, type NodeSet } from "./nodes.ts";
import { matchesAny } from "./glob.ts";
import { sprintTag } from "./route.ts";
import { loadState, type State } from "./state.ts";
import type { LedgerEvent } from "./ledger.ts";

export interface SessionNodeOptions {
  root: string;
  config: Config;
  nodes: NodeSet;
  nodeId: string;
  /** Stage 2의 작업. Stage 0·1에서는 null (Stage 2에서 돌아온 경우에는 원래 작업) */
  task: string | null;
  /** 지금 기능 폴더 이름 (조각 2: writes의 {feature}, Stage 0·1 관문과 맥락) */
  feature?: string | null;
  adapter: Adapter;
  timeoutMs?: number;
}

/** 이어 쓸 작업 세션: 작업마다(task) 또는 기능의 스테이지마다(stage, 조각 2). 스프린트의 Stage 1은 스프린트에 하나 (조각 4) */
export function pickSession(events: LedgerEvent[], nodes: NodeSet, node: NodeDef, task: string | null, feature: string | null, state: State, sprint?: string): string | null {
  const scope = sessionScope(node);
  if (scope === "task") return task && state.task === task ? state.session : null;
  // 제품 목표(N00, 조각 4): 마지막으로 받은 PO의 말 뒤의 N00 세션만 이어 쓴다 (예전에 제품 목표를 쓴 세션은 쓰지 않음)
  if (node.approve?.packet === "product") {
    const since = events.findLastIndex((e) => e.type === "human" && e.kind === "product");
    const hit = events.slice(since + 1).filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end" && e.node === node.id && !!e.session).at(-1);
    return hit?.session ?? null;
  }
  // 회고를 다시 하면(4dd retro again, 조각 5 9단계) 그 앞의 세션은 이어 쓰지 않는다. 다른 도구로 연 세션이거나 오래되어
  // 이어 쓸 수 없다(9단계 실제 실행: Codex가 연 회고 세션을 Claude가 이어 쓰려다 실패). 다시 연 뒤 새 세션으로 시작한다
  const reopen = task === null && sprint ? events.findLastIndex((e) => e.type === "sprint" && e.action === "retro" && e.id === sprint) : -1;
  const before = new Set(reopen >= 0 ? events.slice(0, reopen).flatMap((e) => (e.type === "node_end" && e.session ? [e.session] : [])) : []);
  // stage: 같은 스테이지의 작업 세션 노드끼리 · design: 디자인 노드(N00F·N03W·N03F)끼리 (조각 3: 스테이지 세션과 따로)
  const hit = events
    .slice(reopen + 1)
    .filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end" && !!e.session && !before.has(e.session))
    .filter((e) => e.task === task && (task !== null || (sprint ? e.sprint === sprint : !e.sprint && e.feature === feature)))
    .filter((e) => {
      const n = nodes.nodes[e.node];
      return n?.actor === "worker" && n.stage === node.stage && sessionScope(n) === scope;
    })
    .at(-1);
  return hit?.session ?? null;
}

export interface SessionNodeOutcome {
  runId: string;
  passed: boolean;
  /** 기계가 정한 실패 원인 (env, test_flaky) */
  cause?: Cause;
  /** 하네스가 멈추고 사람을 불러야 하는 이유 (원장이 고쳐짐, 훅이 꺼짐, 세션 오류) */
  stop?: string;
  turn: TurnResult;
  gate?: GateOutcome;
  reverted: string[];
  summary: string;
}

export function runSessionNode(opts: SessionNodeOptions): SessionNodeOutcome {
  const { root, nodes, nodeId, task } = opts;
  const feature = opts.feature ?? null;
  const node = getNode(nodes, nodeId);
  if (node.actor !== "worker") throw new Error(`${nodeId}는 작업 세션 노드가 아닙니다 (${node.actor})`);
  const H = nodes.version;
  const timeoutMs = opts.timeoutMs ?? nodes.defaults.turn_timeout_min * 60_000;

  const { events } = readEvents(root);
  const { state } = loadState(root);
  const runId = nextId(events, "NR");
  const sprint = sprintTag(state, nodes, nodeId);
  const session = pickSession(events, nodes, node, task, feature, state, sprint);
  const featureField = { ...(feature ? { feature } : {}), ...(sprint ? { sprint } : {}) };
  appendEvent(root, H, { type: "node_start", id: runId, node: nodeId, task, ...featureField, session });

  const ctx = buildContext({ root, nodes, nodeId, task, feature });
  const snap = ledgerSnapshot(root);
  const env = { FOURDD_ROOT: root, FOURDD_NODE: nodeId, FOURDD_NODE_RUN: runId, ...(feature ? { FOURDD_FEATURE: feature } : {}) };
  const raw = opts.adapter.runTurn({ root, prompt: ctx.prompt, sessionId: session, env, timeoutMs, ...figmaFor(node, opts.config), ...imagesOf(ctx) });
  const { turn, sessionCost } = perTurnCost(events, raw, session);

  const notes: string[] = [];
  let stop: string | undefined;
  let cause: Cause | undefined;

  // 1. 원장 지키기: 세션 동안 원장에는 훅 실행 기록만 덧붙어야 한다.
  const intact = ledgerIntact(root, snap);
  if (!intact.allowed) stop = `원장이 세션 동안 바뀌었습니다: ${intact.reason}`;

  // 2. 새 세션이면 세션 시작 훅이 원장에 남긴 줄이 있어야 한다. 없으면 훅이 꺼진 것이다.
  if (!stop && session === null && turn.ok) {
    const alive = readEvents(root).events.some((e) => e.type === "hook_run" && e.check === "session" && e.run === runId);
    if (!alive) stop = `훅이 돌지 않았습니다 (${opts.adapter.agent} 세션 시작 기록 없음). Codex라면 /hooks에서 4DD 훅을 신뢰해야 합니다`;
  }

  // 3. 세션 오류나 시간 초과는 실행 환경 문제로 본다.
  if (!turn.ok) {
    cause = "env";
    notes.push(`세션 차례가 실패했습니다: ${turn.error ?? "알 수 없는 오류"}`);
  }

  // 4. 차례 뒤 변경 검사: 이 노드에서 고칠 수 없는 곳은 되돌린다.
  const diff = checkDiff(root, nodeId, runId, true, nodes, feature);
  if (diff.violations.length) notes.push(diff.message);

  // 5. 관문
  let gate: GateOutcome | undefined;
  if (!stop && turn.ok && node.gate) {
    gate = runGate({ root, config: opts.config, nodes, nodeId, task, feature, runId });
    if (gate.cause) cause = gate.cause;
    notes.push(gate.summary);
  }

  // 6. 관문의 리뷰 세션 (조각 2: N13 설계, N14 작업 나누기). 기계 검사를 통과했을 때만 돈다.
  let review: GateReview | undefined;
  if (!stop && turn.ok && diff.violations.length === 0 && gate?.passed && node.gate?.review) {
    review = runGateReview({ ...opts, feature, runId, env, timeoutMs, gateSummary: gate.summary });
    if (review.stop) stop = review.stop;
    if (review.cause) cause = review.cause;
    notes.push(review.summary);
  }

  // 7. 작업 노드가 스스로 남긴 원인 (조각 5: N24의 test_wrong). 관문이 실패했고 세션이 그 원인을 남겼으면 리뷰 세션(L1)이 확인한다.
  //    맞으면 그 원인으로 실패시켜 정해진 노드(N23)로 보내고, 아니면 원인 없이 실패시켜 같은 노드를 다시 한다
  let claim: ClaimReview | undefined;
  const claimed = !stop && turn.ok && diff.violations.length === 0 && gate && !gate.passed && !gate.cause ? claimedCause(nodes, nodeId, turn.text) : null;
  if (claimed) {
    claim = runClaimReview({ ...opts, feature, runId, env, timeoutMs, gateSummary: gate!.summary, ...claimed });
    if (claim.stop) stop = claim.stop;
    else if (claim.confirmed) cause = claimed.cause;
    notes.push(claim.summary);
  }

  const passed = !stop && turn.ok && diff.violations.length === 0 && (gate?.passed ?? true) && (review?.passed ?? true);
  const both = [review?.turn, claim?.turn].reduce<TurnResult>((a, t) => (t ? sumTurns(a, t) : a), turn);
  // Figma 호출: Claude는 훅이 원장에 남긴 것, Codex는 차례 출력에서 센 것 (그린 세션과 리뷰 세션 합)
  const figmaCalls = node.figma
    ? [turn, review?.turn].reduce((a, t) => ({ read: a.read + (t?.figmaCalls?.read ?? 0), write: a.write + (t?.figmaCalls?.write ?? 0) }), countFigmaCalls(readEvents(root).events, runId))
    : undefined;
  appendEvent(root, H, {
    type: "node_end",
    id: runId,
    node: nodeId,
    task,
    ...featureField,
    result: stop ? "wait" : passed ? "pass" : "fail",
    ...(cause && !passed ? { cause } : {}),
    ...(passed && gate?.alreadyMet ? { already_met: true } : {}),
    session: turn.sessionId,
    loaded: uniqueLoaded([...ctx.loaded, ...(review?.loaded ?? []), ...(claim?.loaded ?? [])]),
    ...(both.tokens ? { tokens: both.tokens } : {}),
    ...(both.costUsd !== undefined ? { cost_usd: both.costUsd } : {}),
    ...(sessionCost ? { session_cost: sessionCost } : {}),
    minutes: both.minutes,
    ...(both.turns !== undefined ? { turns: both.turns } : {}),
    ...(figmaCalls ? { figma_calls: figmaCalls } : {}),
  });
  if (claimed && claim?.confirmed && !stop) {
    // 리뷰 세션이 확인한 원인: 분류 기록을 남긴다 (사람을 부르지 않음)
    appendEvent(root, H, { type: "classify", run: runId, node: nodeId, cause: claimed.cause, by: "agent", needs_human: false });
  }
  loadState(root); // state.json을 원장에 맞춘다

  const head = stop ? `${nodeId} 멈춤: ${stop}` : passed ? `${nodeId} 통과` : `${nodeId} 실패`;
  return {
    runId,
    passed,
    ...(cause ? { cause } : {}),
    ...(stop ? { stop } : {}),
    turn,
    ...(gate ? { gate } : {}),
    reverted: diff.violations,
    summary: [head, ...notes].join("\n"),
  };
}

// ---------------------------------------------------------------- 리뷰 세션 (N27, 승인 L1)

/** 리뷰 세션이 돌려줄 정해진 출력 형식. Codex의 엄격한 형식에도 맞게 모든 필드를 필수로 둔다. */
export const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    pass: { type: "boolean" },
    cause: { type: ["string", "null"], enum: ["code_bug", "arch_wrong", null] },
    // code_bug일 때 고칠 곳 (2026-11-25 오너 결정): 동작이 틀림 → N23, 동작은 맞고 구조만 다름 → N25, 인수 테스트가 덜 확인 → N22
    fix_in: { type: ["string", "null"], enum: ["behavior", "structure", "acceptance_test", "unit_test", null] },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: { file: { type: "string" }, line: { type: ["integer", "null"] }, why: { type: "string", description: "한국어로 씀 (PO가 검토 페이지에서 읽음)" } },
        required: ["file", "line", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["pass", "cause", "fix_in", "findings"],
  additionalProperties: false,
} as const;

export interface ReviewVerdict {
  pass: boolean;
  cause: "code_bug" | "arch_wrong" | null;
  /** code_bug일 때 고칠 곳 */
  fixIn: "behavior" | "structure" | "acceptance_test" | "unit_test" | null;
  findings: { file: string; line: number | null; why: string }[];
}

export function parseVerdict(v: unknown): ReviewVerdict | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.pass !== "boolean" || !Array.isArray(o.findings)) return null;
  const cause = o.cause === "code_bug" || o.cause === "arch_wrong" ? o.cause : null;
  const findings = o.findings
    .filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null)
    .map((f) => ({ file: String(f.file ?? ""), line: typeof f.line === "number" ? f.line : null, why: String(f.why ?? "") }));
  const c = o.pass ? null : (cause ?? "code_bug");
  // 고칠 곳을 답하지 않았으면, 지적이 모두 인수 테스트 파일을 가리킬 때만 인수 테스트로 본다.
  const testsOnly = findings.length > 0 && findings.every((f) => f.file.startsWith("tests/acceptance/"));
  const known = ["behavior", "structure", "acceptance_test", "unit_test"] as const;
  const given = known.find((k) => k === o.fix_in);
  const fixIn = c !== "code_bug" ? null : (given ?? (testsOnly ? "acceptance_test" : "behavior"));
  return { pass: o.pass, cause: c, fixIn, findings };
}

/** N27: 별도 리뷰 세션(읽기 전용, 매번 새 세션)이 변경분과 설계를 대조한다. */
export function runReviewNode(opts: SessionNodeOptions): SessionNodeOutcome & { verdict: ReviewVerdict | null } {
  const { root, nodes, nodeId, task } = opts;
  const node = getNode(nodes, nodeId);
  if (node.actor !== "reviewer") throw new Error(`${nodeId}는 리뷰 세션 노드가 아닙니다 (${node.actor})`);
  const H = nodes.version;
  const timeoutMs = opts.timeoutMs ?? nodes.defaults.turn_timeout_min * 60_000;
  const { events } = readEvents(root);
  const runId = nextId(events, "NR");
  appendEvent(root, H, { type: "node_start", id: runId, node: nodeId, task, session: null });

  const ctx = buildContext({ root, nodes, nodeId, task });
  const snap = ledgerSnapshot(root);
  const turn = opts.adapter.runTurn({
    root,
    prompt: ctx.prompt,
    sessionId: null,
    env: { FOURDD_ROOT: root, FOURDD_NODE: nodeId, FOURDD_NODE_RUN: runId },
    timeoutMs,
    readOnly: true,
    jsonSchema: REVIEW_SCHEMA,
  });

  let stop: string | undefined;
  const intact = ledgerIntact(root, snap);
  if (!intact.allowed) stop = `원장이 리뷰 세션 동안 바뀌었습니다: ${intact.reason}`;
  if (!stop && turn.ok && !readEvents(root).events.some((e) => e.type === "hook_run" && e.check === "session" && e.run === runId)) {
    stop = `훅이 돌지 않았습니다 (${opts.adapter.agent} 리뷰 세션 시작 기록 없음)`;
  }
  const diff = checkDiff(root, nodeId, runId, true, nodes);
  const verdict = turn.ok ? parseVerdict(turn.structured ?? safeJson(turn.text)) : null;

  let cause: Cause | undefined;
  const notes: string[] = [];
  if (verdict?.fixIn) {
    const corrected = correctFixIn(verdict, nodes, root);
    if (corrected && corrected !== verdict.fixIn) {
      notes.push(`리뷰는 고칠 곳을 ${verdict.fixIn}(${FIX_WRITER[verdict.fixIn]})로 골랐지만 그 노드는 지적한 파일을 고칠 수 없어, ${corrected}(${FIX_WRITER[corrected]})로 보냅니다`);
      verdict.fixIn = corrected;
    }
  }
  if (!turn.ok) {
    cause = "env";
    notes.push(`리뷰 세션이 실패했습니다: ${turn.error ?? "알 수 없는 오류"}`);
  } else if (!verdict) {
    cause = "env";
    notes.push("리뷰 결과를 정해진 형식으로 읽지 못했습니다");
  } else if (!verdict.pass) {
    cause = verdict.cause ?? "code_bug";
    const where = verdict.fixIn ? ` · ${FIX_ROUTE[verdict.fixIn].label}` : "";
    notes.push(`설계와 다른 곳 (${cause}${where}):\n${verdict.findings.map((f) => `- ${f.file}${f.line ? `:${f.line}` : ""} ${f.why}`).join("\n")}`);
  }
  // 인수 테스트가 시나리오를 제대로 확인하지 않으면 원인 경로(N23) 대신 인수 테스트를 쓰는 N22로 보낸다.
  // 동작이 틀린 경우는 원인 경로(N23)대로 가고, 구조나 인수 테스트는 그 노드에서 고친 뒤 N26부터 다시 확인한다.
  const route = !passed0(stop, turn.ok, verdict, diff.violations.length) && verdict?.fixIn ? FIX_ROUTE[verdict.fixIn] : undefined;
  const nextOverride = route?.next;
  if (diff.violations.length) notes.push(diff.message);
  const passed = !stop && turn.ok && !!verdict?.pass && diff.violations.length === 0;
  const summary = [stop ? `${nodeId} 멈춤: ${stop}` : passed ? `${nodeId} 통과 (리뷰 세션)` : `${nodeId} 실패 (리뷰 세션)`, ...notes].join("\n");
  mkdirSync(join(root, GATE_DIR), { recursive: true });
  writeFileSync(join(root, GATE_DIR, `${runId}.summary.md`), summary + "\n", "utf8");

  appendEvent(root, H, {
    type: "node_end",
    id: runId,
    node: nodeId,
    task,
    result: stop ? "wait" : passed ? "pass" : "fail",
    ...(cause && !passed ? { cause } : {}),
    ...(nextOverride ? { next: nextOverride, then: route?.then ?? "N26" } : {}),
    // 리뷰 세션은 작업 세션이 아니다: session에 두면 다음 작업 노드가 이어 써, Codex는 읽기 전용 샌드박스에 갇힌다
    ...(turn.sessionId ? { review_session: turn.sessionId } : {}),
    // 매번 새 세션이므로 그 차례 금액이 그대로 몫이다
    ...(turn.sessionId && turn.costUsd !== undefined ? { session_cost: { session: turn.sessionId, usd: turn.costUsd } } : {}),
    loaded: ctx.loaded,
    ...(turn.tokens ? { tokens: turn.tokens } : {}),
    ...(turn.costUsd !== undefined ? { cost_usd: turn.costUsd } : {}),
    minutes: turn.minutes,
    ...(turn.turns !== undefined ? { turns: turn.turns } : {}),
  });
  if (!passed && !stop && cause) {
    appendEvent(root, H, { type: "classify", run: runId, node: nodeId, cause, by: cause === "env" ? "harness" : "agent", needs_human: cause === "env" || cause === "arch_wrong" });
  }
  loadState(root);
  return { runId, passed, ...(cause ? { cause } : {}), ...(stop ? { stop } : {}), turn, reverted: diff.violations, summary, verdict };
}

export function safeJson(text: string): unknown {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return undefined;
  try {
    return JSON.parse(m[0]);
  } catch {
    return undefined;
  }
}

function passed0(stop: string | undefined, ok: boolean, verdict: ReviewVerdict | null, violations: number): boolean {
  return !stop && ok && !!verdict?.pass && violations === 0;
}

type FixIn = NonNullable<ReviewVerdict["fixIn"]>;
/** 고칠 곳마다 그 파일을 실제로 고치는 노드 (경로의 첫 노드와 다를 수 있음: behavior는 N23부터 가서 N24가 고침) */
export const FIX_WRITER: Record<FixIn, string> = { behavior: "N24", structure: "N25", acceptance_test: "N22", unit_test: "N23" };

/**
 * 리뷰가 고른 고칠 곳의 노드가 지적한 파일을 하나도 고칠 수 없으면, 그 파일을 모두 고칠 수 있는 곳으로 바로잡는다.
 * 참고로만 적은 지적은 세지 않는다. (2026-11-27 Codex 실제 실행: tests/e2e의 파일 위치를 structure(N25)로 보냈는데 N25는 tests/를 고칠 수 없음)
 */
export function correctFixIn(verdict: ReviewVerdict, nodes: NodeSet, root = ""): FixIn | null {
  if (!verdict.fixIn) return null;
  const files = verdict.findings
    .filter((f) => !/^\s*참고/.test(f.why))
    .map((f) => (root && f.file.startsWith(`${root}/`) ? f.file.slice(root.length + 1) : f.file).replace(/:\d+$/, ""))
    .filter(Boolean);
  // 테스트가 없다는 지적(unit_test, acceptance_test)은 테스트할 코드(src/)를 가리키기도 하므로 바로잡지 않는다.
  // 코드를 고치는 경로(structure, behavior)가 테스트 파일만 가리킬 때만 그 테스트를 쓰는 노드로 보낸다
  if (!files.length || (verdict.fixIn !== "structure" && verdict.fixIn !== "behavior")) return verdict.fixIn;
  const writable = (fix: FixIn) => files.filter((f) => matchesAny(f, resolveWrites(getNode(nodes, FIX_WRITER[fix]), null))).length;
  if (writable(verdict.fixIn) > 0) return verdict.fixIn;
  return (["acceptance_test", "unit_test"] as const).find((f) => writable(f) === files.length) ?? verdict.fixIn;
}

/** 리뷰가 정한 고칠 곳별 경로 */
const FIX_ROUTE: Record<"behavior" | "structure" | "acceptance_test" | "unit_test", { label: string; next?: string; then?: string }> = {
  behavior: { label: "동작이 설계와 다름 (N23부터)" },
  structure: { label: "동작은 맞고 구조만 다름 (N25 리팩터 뒤 N26)", next: "N25" },
  acceptance_test: { label: "인수 테스트가 시나리오를 덜 확인함 (N22 뒤 N26)", next: "N22" },
  // 동작은 이미 설계대로인데 그것을 확인하는 단위 테스트가 없음: 새 테스트는 처음부터 통과하므로 N23의 「처음엔 실패」를 면제하고 다시 리뷰 (2026-11-27 실제 실행)
  unit_test: { label: "동작은 맞는데 그 동작의 단위 테스트가 없음 (N23에서 테스트만 더함, 처음부터 통과해도 됨, 그 뒤 N27)", next: "N23", then: "N27" },
};

// ---------------------------------------------------------------- 작업 노드가 남긴 원인의 확인 (조각 5: N24 test_wrong, 승인 L1)

/** 확인 리뷰가 돌려줄 정해진 출력 형식 */
export const CLAIM_SCHEMA = {
  type: "object",
  properties: {
    confirm: { type: "boolean" },
    why: { type: "string", description: "한국어 한두 문장 (다음 차례의 맥락에 들어감)" },
    tests: {
      type: "array",
      items: {
        type: "object",
        properties: { file: { type: "string" }, line: { type: ["integer", "null"] }, why: { type: "string" } },
        required: ["file", "line", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["confirm", "why", "tests"],
  additionalProperties: false,
} as const;

export interface ClaimVerdict {
  confirm: boolean;
  why: string;
  tests: { file: string; line: number | null; why: string }[];
}

export function parseClaimVerdict(v: unknown): ClaimVerdict | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.confirm !== "boolean") return null;
  const tests = Array.isArray(o.tests)
    ? o.tests.filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null).map((t) => ({ file: String(t.file ?? ""), line: typeof t.line === "number" ? t.line : null, why: String(t.why ?? "") }))
    : [];
  return { confirm: o.confirm, why: String(o.why ?? "").trim(), tests };
}

/**
 * 세션의 마지막 말에서 이 노드가 스스로 남길 수 있는 원인을 찾는다: `test_wrong: tests/unit/x.test.ts:12 — …` 꼴의 줄.
 * 여러 줄이면 마지막 줄. 이 노드에 그런 원인이 없으면 null
 */
export function claimedCause(nodes: NodeSet, nodeId: string, text: string): { cause: Cause; claim: string; review: string } | null {
  const claimable = claimableCauses(nodes, nodeId);
  if (!claimable.length || !text) return null;
  const lines = text.split("\n").map((l) => l.trim().replace(/^[-*>]\s*/, "").replace(/^`|`$/g, ""));
  for (const line of [...lines].reverse()) {
    for (const c of claimable) {
      const m = new RegExp(`^\\**${c.cause}\\**\\s*[:：]\\s*(.+)$`).exec(line);
      if (m && m[1].trim().length >= 5) return { cause: c.cause, claim: m[1].trim(), review: c.review };
    }
  }
  return null;
}

interface ClaimReview {
  confirmed: boolean;
  stop?: string;
  summary: string;
  turn?: TurnResult;
  loaded: ReturnType<typeof buildContext>["loaded"];
}

/** 작업 세션이 남긴 원인을 새 리뷰 세션(읽기 전용)이 확인한다. 확인 결과는 관문 요약 파일에 붙어 다음 차례의 맥락이 된다 */
function runClaimReview(
  o: SessionNodeOptions & { feature: string | null; runId: string; env: Record<string, string>; timeoutMs: number; gateSummary: string; cause: Cause; claim: string; review: string },
): ClaimReview {
  const { root, nodes, nodeId, task, feature, runId } = o;
  const rctx = buildContext({ root, nodes, nodeId, task, feature, instruction: o.review, readOnly: true });
  const prompt = [
    rctx.prompt.trimEnd(),
    `## 작업 세션의 주장 (${o.cause})\n${o.claim}`,
    `## 관문 결과 (이번 차례, 실패)\n${o.gateSummary.trim()}`,
  ].join("\n\n") + "\n";
  const sessionsBefore = readEvents(root).events.filter((e) => e.type === "hook_run" && e.check === "session" && e.run === runId).length;
  const snap = ledgerSnapshot(root);
  const turn = o.adapter.runTurn({ root, prompt, sessionId: null, env: o.env, timeoutMs: o.timeoutMs, readOnly: true, jsonSchema: CLAIM_SCHEMA });
  let stop: string | undefined;
  const intact = ledgerIntact(root, snap);
  if (!intact.allowed) stop = `원장이 확인 리뷰 동안 바뀌었습니다: ${intact.reason}`;
  const sessionsAfter = readEvents(root).events.filter((e) => e.type === "hook_run" && e.check === "session" && e.run === runId).length;
  if (!stop && turn.ok && sessionsAfter <= sessionsBefore) stop = `훅이 돌지 않았습니다 (${o.adapter.agent} 확인 리뷰 세션 시작 기록 없음)`;
  const diff = checkDiff(root, nodeId, runId, true, nodes, feature);
  const verdict = turn.ok ? parseClaimVerdict(turn.structured ?? safeJson(turn.text)) : null;
  const confirmed = !stop && !!verdict?.confirm && diff.violations.length === 0;
  const lines = [`작업 세션이 남긴 원인 ${o.cause}: ${o.claim}`];
  if (stop) lines.push(`확인 리뷰 멈춤: ${stop}`);
  else if (!turn.ok) lines.push(`확인 리뷰 세션이 실패해 원인을 받지 않았습니다 (${turn.error ?? "알 수 없는 오류"}). 같은 노드를 다시 합니다`);
  else if (!verdict) lines.push("확인 리뷰 결과를 정해진 형식으로 읽지 못해 원인을 받지 않았습니다. 같은 노드를 다시 합니다");
  else if (confirmed) {
    const to = claimableCauses(nodes, nodeId).find((c) => c.cause === o.cause)?.goto ?? "-";
    lines.push(`리뷰 세션이 맞다고 했습니다 → ${to}에서 테스트를 다시 씁니다: ${verdict.why}`, ...verdict.tests.map((t) => `- ${t.file}${t.line ? `:${t.line}` : ""} ${t.why}`));
  } else lines.push(`리뷰 세션이 아니라고 했습니다 (테스트가 맞음, 구현을 고칩니다): ${verdict.why}`);
  if (diff.violations.length) lines.push(diff.message);
  const summary = lines.join("\n");
  mkdirSync(join(root, GATE_DIR), { recursive: true });
  writeFileSync(join(root, GATE_DIR, `${runId}.summary.md`), `${o.gateSummary.trim()}\n\n${summary}\n`, "utf8");
  return { confirmed, ...(stop ? { stop } : {}), summary, turn, loaded: rctx.loaded };
}

// ---------------------------------------------------------------- 관문의 리뷰 세션 (조각 2: N13, N14, 승인 L1)

interface GateReview {
  passed: boolean;
  cause?: Cause;
  stop?: string;
  summary: string;
  turn?: TurnResult;
  loaded: ReturnType<typeof buildContext>["loaded"];
}

function sumTurns(a: TurnResult, b: TurnResult): TurnResult {
  const tokens =
    a.tokens || b.tokens
      ? {
          input: (a.tokens?.input ?? 0) + (b.tokens?.input ?? 0),
          output: (a.tokens?.output ?? 0) + (b.tokens?.output ?? 0),
          ...(a.tokens?.cached !== undefined || b.tokens?.cached !== undefined ? { cached: (a.tokens?.cached ?? 0) + (b.tokens?.cached ?? 0) } : {}),
        }
      : undefined;
  const cost = a.costUsd !== undefined || b.costUsd !== undefined ? (a.costUsd ?? 0) + (b.costUsd ?? 0) : undefined;
  const turns = a.turns !== undefined || b.turns !== undefined ? (a.turns ?? 0) + (b.turns ?? 0) : undefined;
  return { ...a, minutes: Math.round((a.minutes + b.minutes) * 100) / 100, ...(tokens ? { tokens } : {}), ...(cost !== undefined ? { costUsd: cost } : {}), ...(turns !== undefined ? { turns } : {}) };
}

/** 세션이 볼 이미지 (조각 6: 좋은 화면 예). 없으면 인자를 넣지 않는다 */
function imagesOf(ctx: { images: string[] }): { images?: string[] } {
  return ctx.images.length ? { images: ctx.images } : {};
}

/**
 * 같은 것을 두 번 남기지 않는다 (조각 6: 작업 세션과 리뷰 세션이 같은 레퍼런스 파일을 받음). 지시문은 노드와 리뷰가 ID로 갈린다
 */
export function uniqueLoaded<T extends { kind: string; id: string; hash?: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((l) => {
    const key = `${l.kind}\u0000${l.id}\u0000${l.hash ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 노드의 figma 값으로 이 차례에 열 Figma (조각 3). 설정에 figma가 없어도 기본 서버(figma-4dd)를 쓴다 */
function figmaFor(node: NodeDef, config: Config): { figma?: FigmaAccess } {
  if (!node.figma) return {};
  return { figma: { level: node.figma, server: config.figma?.server ?? "figma-4dd", url: config.figma?.url ?? "https://mcp.figma.com/mcp" } };
}

/** 작업 세션이 쓴 것을 새 리뷰 세션(읽기 전용)이 판정한다. 지적은 관문 요약에 붙어 다음 차례의 맥락이 된다. */
function runGateReview(o: SessionNodeOptions & { feature: string | null; runId: string; env: Record<string, string>; timeoutMs: number; gateSummary: string }): GateReview {
  const { root, nodes, nodeId, task, feature, runId } = o;
  const node = getNode(nodes, nodeId);
  const rctx = buildContext({ root, nodes, nodeId, task, feature, instruction: node.gate!.review!, readOnly: true });
  const sessionsBefore = readEvents(root).events.filter((e) => e.type === "hook_run" && e.check === "session" && e.run === runId).length;
  const snap = ledgerSnapshot(root);
  // 디자인 노드의 리뷰는 Figma를 읽기만 한다 (그린 세션과 다른 세션, 조각 3)
  const reviewFigma = node.figma ? figmaFor({ ...node, figma: "read" }, o.config) : {};
  const turn = o.adapter.runTurn({ root, prompt: rctx.prompt, sessionId: null, env: o.env, timeoutMs: o.timeoutMs, readOnly: true, jsonSchema: REVIEW_SCHEMA, ...reviewFigma, ...imagesOf(rctx) });
  const intact = ledgerIntact(root, snap);
  let stop: string | undefined;
  if (!intact.allowed) stop = `원장이 리뷰 세션 동안 바뀌었습니다: ${intact.reason}`;
  const sessionsAfter = readEvents(root).events.filter((e) => e.type === "hook_run" && e.check === "session" && e.run === runId).length;
  if (!stop && turn.ok && sessionsAfter <= sessionsBefore) stop = `훅이 돌지 않았습니다 (${o.adapter.agent} 리뷰 세션 시작 기록 없음)`;
  const diff = checkDiff(root, nodeId, runId, true, nodes, feature);
  const verdict = turn.ok ? parseVerdict(turn.structured ?? safeJson(turn.text)) : null;
  const notes: string[] = [];
  let cause: Cause | undefined;
  if (!turn.ok) {
    cause = "env";
    notes.push(`리뷰 세션이 실패했습니다: ${turn.error ?? "알 수 없는 오류"}`);
  } else if (!verdict) {
    cause = "env";
    notes.push("리뷰 결과를 정해진 형식으로 읽지 못했습니다");
  } else if (!verdict.pass) {
    notes.push(`리뷰 세션의 지적 (고친 뒤 다시 리뷰받습니다):\n${verdict.findings.map((f) => `- ${f.file}${f.line ? `:${f.line}` : ""} ${f.why}`).join("\n")}`);
  } else if (verdict.findings.length) {
    // 통과해도 참고 지적은 남긴다. 「스펙·시나리오 모순」은 검토 페이지가 PO에게 보여 준다
    notes.push(`${REVIEW_NOTE_HEAD}\n${verdict.findings.map((f) => `- ${f.file}${f.line ? `:${f.line}` : ""} ${f.why}`).join("\n")}`);
  }
  if (diff.violations.length) notes.push(diff.message);
  const passed = !stop && turn.ok && !!verdict?.pass && diff.violations.length === 0;
  const summary = [passed ? `${nodeId} 리뷰 세션 통과` : stop ? `${nodeId} 리뷰 멈춤: ${stop}` : `${nodeId} 리뷰 세션 실패`, ...notes].join("\n");
  mkdirSync(join(root, GATE_DIR), { recursive: true });
  writeFileSync(join(root, GATE_DIR, `${runId}.summary.md`), `${o.gateSummary}\n\n${summary}\n`, "utf8");
  return { passed, ...(cause ? { cause } : {}), ...(stop ? { stop } : {}), summary, turn, loaded: rctx.loaded };
}

/** 이 노드 실행(그린 세션과 리뷰 세션)에서 훅이 본 Figma 도구 호출 수 (조각 3) */
export function countFigmaCalls(events: LedgerEvent[], runId: string): { read: number; write: number } {
  const calls = events.filter((e): e is Extract<LedgerEvent, { type: "hook_run" }> => e.type === "hook_run" && e.check === "figma" && e.run === runId);
  const write = calls.filter((e) => FIGMA_WRITE_TOOLS.includes((e.target ?? "").split("__").at(-1) ?? "")).length;
  return { read: calls.length - write, write };
}

/** 원장에 남은 그 세션의 마지막 누적 표시 가격. 옛 기록(session_cost가 없음)은 cost_usd가 누적값이었다 */
export function lastSessionUsd(events: LedgerEvent[], session: string): number {
  let last = 0;
  for (const e of events) {
    if (e.type !== "node_end") continue;
    if (e.session_cost) {
      if (e.session_cost.session === session) last = e.session_cost.usd;
    } else if (e.session === session && e.cost_usd !== undefined) last = Math.max(last, e.cost_usd);
  }
  return last;
}

/**
 * 이번 차례의 표시 가격. `claude -p --resume`의 total_cost_usd는 그 세션의 누적 금액이라(2026-11-27 실제 실행에서 확인),
 * 이어 쓴 세션이면 원장에 남은 직전 누적값을 뺀다. 새 세션이면 그대로. 누적값은 session_cost로 따로 남긴다.
 */
export function perTurnCost(events: LedgerEvent[], turn: TurnResult, resumed: string | null): { turn: TurnResult; sessionCost?: { session: string; usd: number } } {
  if (turn.costUsd === undefined || !turn.sessionId) return { turn };
  const before = resumed ? lastSessionUsd(events, turn.sessionId) : 0;
  const own = Math.max(0, Math.round((turn.costUsd - before) * 1e6) / 1e6);
  return { turn: { ...turn, costUsd: own }, sessionCost: { session: turn.sessionId, usd: turn.costUsd } };
}
