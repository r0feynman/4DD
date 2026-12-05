// 4dd run: 지휘 프로그램 (첫 구현 조각 명세 「구조」, 조각 2 명세 「구조」)
//
// 원장으로 다음 할 일을 정하고(route.ts), 노드를 맡는 쪽에 따라 돌리고, 통과한 노드마다 커밋한다.
// 에이전트는 다음 노드로 넘어가거나 판정하지 않는다. 사람이 필요하면 멈추고 끝낸다(기다리며 돌지 않음).
// 일감은 Stage 2에서는 작업(T4), Stage 0·1에서는 기능(스토리를 받은 기능, 작업이 아직 없음)이다.

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { adapterFor, type Adapter, type Agent } from "./adapters.ts";
import { loadConfig, type Config } from "./config.ts";
import { classifyFailure } from "./classify.ts";
import { GATE_DIR, runGate, taskPlatforms, taskScenarios } from "./gate.ts";
import { git } from "./git.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "./ledger.ts";
import { baselineDiff, computeBaseline, writeBaseline } from "./lock.ts";
import { budgetFor, failRoute, getNode, loadNodes, resolveWrites, type Cause, type NodeSet } from "./nodes.ts";
import { matchesAny } from "./glob.ts";
import { featureOfTask, featurePath, featureWorkType, openQuestions, readSprint, readText } from "./plan.ts";
import { DeviceError, deviceDown, deviceSettings, deviceUp } from "./device.ts";
import { decideNext, firstReviewNode, productTurn, sprintPlanning, sprintTag } from "./route.ts";
import { demoLivePlatforms, runDemoNode, runFeedbackNode, runSideNode, runVerifyNode, type Stage3Outcome } from "./stage3.ts";
import { poAnswered } from "./feedback.ts";
import { completionLeft, writeRetroPacket } from "./retro.ts";
import { applyRetroLearnings, runTrials, trialQueue, TRIAL_WORD, type TrialOptions } from "./learn.ts";
import { activeNotes, ISSUE_WORD } from "./notes.ts";
import { pendingProposals, proposalWord, proposeUsedCommon, runPromotion } from "./promote.ts";
import { readLearnings } from "./retro.ts";
import { readProduct } from "./product.ts";
import { recordReplayTask } from "./replay.ts";
import { criteriaChanged, drawSample } from "./sample.ts";
import { featureProfile, profileSkipsBetween, sprintNodeRuns, skippedByProfile } from "./profile.ts";
import { runSpike, type SpikeOptions } from "./spike.ts";
import { carrySkipped } from "./ledger.ts";
import { closeIssuesForSprint, intakeEnabled, intakeIssues } from "./intake.ts";
import { loadState, type State } from "./state.ts";
import { localDay, progressDay, writeProgress, PROGRESS_FILE } from "./progress.ts";
import { checkProject, type FeatureTrace, type Task } from "./trace.ts";
import { perTurnCost, runReviewNode, runSessionNode } from "./turn.ts";
import { draftPlan } from "./draftplan.ts";
import { DRAFT_NODE, runDraftPart } from "./drafts.ts";
import { figmaLimitStop } from "./figmalimit.ts";
import { projectHasScreens } from "./product.ts";
import { remoteVisibility } from "./po.ts";

export interface RunOptions {
  root: string;
  agent?: Agent;
  adapter?: Adapter;
  /** 이만큼 작업을 끝내면 멈춘다 */
  maxTasks?: number;
  /** 무한 루프를 막는 노드 수 한도 */
  maxSteps?: number;
  /** 노드마다 한 줄씩 알린다 */
  log?: (line: string) => void;
  /**
   * 회고(N44) 뒤 학습 후보 시험 (조각 5). 4dd run(CLI)이 켠다. 시험은 하네스 버전·러너·설치를 바꿔 끼울 수 있다.
   * 없으면 시험하지 않는다 (지휘 루프 시험, 다시 돌리는 실행)
   */
  trials?: Pick<TrialOptions, "version" | "runner" | "install" | "timeoutMin">;
  /** 이 노드를 통과하면 멈춘다 (조각 5 7단계: 스파이크는 N25까지) */
  stopAfter?: string;
  /** 스파이크를 돌리는 법 (조각 5 7단계). 시험은 의존 패키지를 링크로 넣는다 */
  spike?: Pick<SpikeOptions, "install">;
  /** 이슈 통로 (조각 5 8단계): 시작할 때와 멈추기 전에 라벨 이슈를 읽는다. 4dd run(CLI)이 켠다 (설정에 po.github가 있어야 돎) */
  intake?: { env?: NodeJS.ProcessEnv };
}

export interface RunOutcome {
  /** paused는 작업 수 한도로 잠시 멈춤, stopped는 사람이 고치고 승인해야 다시 감 */
  reason: "done" | "wait_human" | "paused" | "stopped" | "error";
  message: string;
  run: string | null;
}

export function waitingMessage(s: State): string {
  const w = s.waiting;
  const unit = w?.task ?? s.task ?? (productTurn(s) ? "제품 목표" : null) ?? s.planning ?? s.sprint ?? "-";
  const where = w ? `${unit}의 ${w.node}에서 ${w.reason}` : `${unit}의 ${s.node ?? "-"}`;
  if (w?.reason === "review" && loadNodes().nodes[w.node]?.answer === "feedback") {
    // 스프린트 리뷰 (조각 4 N33): PO의 답을 피드백으로 받는다 (승인하지 않음)
    return [
      `스프린트 리뷰에서 PO의 답을 기다립니다: ${where}`,
      "PO 창구가 할 것:",
      "  4dd review                                   스프린트 리뷰 페이지를 만들고 아티팩트로 게시한 뒤 4dd review --url <주소>",
      '  4dd feedback --review <RV…> --quote "<PO의 말>" [--fill P3]          PO의 답 (「의견 없음」도 답). 고칠 점이 여럿이면 하나씩',
      '  4dd feedback --review <RV…> --by stakeholder --who <이름> --quote "<말>"   이해관계자의 말 (기다림을 풀지 않음)',
      '  버튼 글(「피드백 RV… · <글>」)과 카드 댓글은 --channel page --who <보낸 사람> --comment <댓글 ID>를 붙여 그대로 옮김 (설정의 PO가 아니면 이해관계자의 말)',
      '  표본 카드(「표본 SM… RV… · 그대로 | <고칠 점>」)는 같은 4dd feedback으로 옮김 (채팅이면 --sample SM… --answer keep|fix). 표본 답은 스프린트 리뷰의 답이 아님',
    ].join("\n");
  }
  if (w?.reason === "review" && loadNodes().nodes[w.node]?.approve?.packet === "done") {
    // 서비스 완성 (조각 4 N44): 완성 조건을 모두 채웠고 열린 버그가 없다. PO가 승인하면 서비스 완성
    return [
      `서비스 완성 승인을 기다립니다: ${where} (완성 조건을 모두 채웠고 열린 버그가 없습니다)`,
      "PO 창구가 할 것:",
      "  4dd review                                   서비스 완성 검토 페이지를 만들고 아티팩트로 게시한 뒤 4dd review --url <주소>",
      '  4dd human approve --review <RV…> --quote "<PO의 말>"   서비스 완성',
      '  4dd human reject --review <RV…> --quote "<PO의 말>"    아직 아님: 스프린트를 닫고 다음 스프린트의 스토리를 기다림',
      '  버튼 글(「승인 RV… · 해시 8자」, 「고칠 점 RV… · <글>」)은 --channel page --who <보낸 사람> --comment <댓글 ID>를 붙여 그대로 옮김',
    ].join("\n");
  }
  if (w?.reason === "review") {
    return [
      `사람의 검토 승인을 기다립니다: ${where}`,
      "PO 창구가 할 것:",
      "  4dd review                                   검토 페이지를 만들고 아티팩트로 게시한 뒤 4dd review --url <주소>",
      '  4dd human approve --review <RV…> --quote "<PO의 말>"',
      '  4dd human reject --review <RV…> (--cause <원인> | --to <노드>) --quote "<PO의 말>"',
      '  버튼 글(「승인 RV… · 해시 8자」, 「고칠 점 RV… · <글>」)은 --channel page --who <보낸 사람> --comment <댓글 ID>를 붙여 그대로 옮김 (설정의 PO만 승인)',
      '  표본 카드(「표본 SM… RV… · 그대로 | <고칠 점>」)는 4dd feedback --review <RV…> --channel page …로 옮김 (승인과 따로, 실행은 기다리지 않음)',
    ].join("\n");
  }
  if (w?.reason === "story") {
    return [`스토리를 다시 기다립니다: ${where}`, '  4dd story --feature <기능> "<PO의 말>"   다시 받은 스토리로 스펙(N02)부터', "  4dd human hold                           이 스토리를 스프린트에서 뺌"].join("\n");
  }
  return [
    `사람을 기다립니다: ${where}`,
    "할 수 있는 것:",
    '  4dd human hint "<힌트>"       힌트를 주고 다시 시도',
    '  4dd human approve ["<답>"]    스펙·설계로 돌아가기를 승인하거나, 고쳤거나 그대로 진행해도 될 때 (잠긴 파일의 기준 해시를 새로 고정)',
    "  4dd human reclassify <원인>  실패 원인을 바로잡기",
    "  4dd human hold               이 작업(또는 스토리)을 보류하고 다음으로",
  ].join("\n");
}

function featureTrace(root: string, task: string | null): FeatureTrace | undefined {
  const traces = checkProject(root);
  return (task && traces.find((t) => t.tasks.some((x) => x.id === task))) || traces[0];
}

/** 지금 일감의 기능 폴더 이름 */
function unitFeature(root: string, state: State): string | null {
  return state.planning ?? (state.task ? featureOfTask(root, state.task) : null);
}

/** 통과한 노드를 커밋한다. 트레일러로 원장과 코드를 잇는다. 잠긴 파일을 고친 노드(Stage 0·1)가 있으므로 기준 해시를 새로 적어 함께 올린다. */
export function commitNode(root: string, nodes: NodeSet, node: string, task: string | null, runId: string, title: string, config?: Config, feature?: string | null): string {
  if (config) writeBaseline(root, computeBaseline(root, config));
  git(root, ["add", "-A"]);
  const refs = task ? [...(featureTrace(root, task)?.tasks.find((t) => t.id === task)?.reqs ?? []), ...taskScenarios(root, task).ids] : [];
  const message = [
    `${node}${task ? ` ${task}` : feature ? ` ${feature}` : ""}: ${title}`,
    "",
    `4DD-Node: ${node}`,
    ...(task ? [`4DD-Task: ${task}`] : []),
    ...(feature ? [`4DD-Feature: ${feature}`] : []),
    ...(refs.length ? [`4DD-Refs: ${refs.join(",")}`] : []),
    `4DD-Run: ${runId}`,
  ].join("\n");
  git(root, ["commit", "-q", "--allow-empty", "-m", message], { FOURDD_NODE: node, FOURDD_NODE_RUN: runId, ...(feature ? { FOURDD_FEATURE: feature } : {}) });
  const sha = git(root, ["rev-parse", "HEAD"]).trim();
  appendEvent(root, nodes.version, { type: "commit", sha, node, task });
  return sha;
}

function needHuman(root: string, nodes: NodeSet, runId: string, node: string, cause: Cause): void {
  appendEvent(root, nodes.version, { type: "classify", run: runId, node, cause, by: "harness", needs_human: true });
}

/** 다음에 할 작업: 스프린트 백로그(N15에서 승인)의 순서대로. 백로그가 없으면 tasks.md 순서대로 (조각 1의 시험 프로젝트) */
export function nextTask(root: string, state: State): Task | null {
  const skip = new Set([...state.done_tasks, ...state.held_tasks]);
  const traces = checkProject(root);
  const all = traces.flatMap((t) => t.tasks);
  const sprint = readSprint(root);
  const order = sprint?.backlog.length ? sprint.backlog.map((id) => all.find((t) => t.id === id)).filter((t): t is Task => !!t) : all;
  return order.find((x) => !x.done && !skip.has(x.id)) ?? null;
}

/** N21: 다음 작업을 고른다. 없으면 null. */
function pickTask(root: string, nodes: NodeSet, config: Config, state: State): { task: string; runId: string } | null {
  const t = nextTask(root, state);
  if (!t) return null;
  const { events } = readEvents(root);
  const runId = nextId(events, "NR");
  appendEvent(root, nodes.version, { type: "node_start", id: runId, node: "N21", task: null, session: null });
  appendEvent(root, nodes.version, { type: "node_end", id: runId, node: "N21", task: t.id, result: "pass", minutes: 0 });
  commitNode(root, nodes, "N21", t.id, runId, `작업 선택: ${t.title}`, config);
  return { task: t.id, runId };
}

/**
 * N29: 작업을 체크하고 기준 해시를 새로 적는다 (tasks.md의 체크만 바뀜).
 * 시험 세트 (조각 4): 끝낸 작업을 .4dd/replay/<T>.yaml에 쌓아 같은 커밋에 넣는다. 쌓지 못해도 작업 완료는 그대로 간다.
 */
function completeTask(root: string, nodes: NodeSet, config: Config, task: string): string {
  const trace = featureTrace(root, task);
  if (!trace) throw new Error(`${task}가 있는 기능을 찾지 못했습니다`);
  const file = join(root, trace.dir, "tasks.md");
  const text = readFileSync(file, "utf8");
  const checked = text.replace(new RegExp(`^(\\s*[-*]\\s+\\[) (\\]\\s+${task}\\b)`, "m"), "$1x$2");
  writeFileSync(file, checked);
  const { events } = readEvents(root);
  const runId = nextId(events, "NR");
  appendEvent(root, nodes.version, { type: "node_start", id: runId, node: "N29", task, session: null });
  appendEvent(root, nodes.version, { type: "node_end", id: runId, node: "N29", task, result: "pass", task_done: true, minutes: 0 });
  try {
    recordReplayTask(root, nodes, config, task);
  } catch {
    // 시험 세트에 쌓지 못해도 작업은 끝낸다 (다음 작업을 막지 않음)
  }
  // 사람 표본 (조각 5 6단계): 스프린트의 작업 완료를 비율로 뽑아 N33 스프린트 리뷰 페이지에 카드로 붙인다 (실행은 멈추지 않음)
  const sprint = loadState(root).state.sprint;
  if (sprint && getNode(nodes, "N29").sample) {
    const after = readEvents(root).events;
    drawSample(root, nodes.version, config, after, { point: "N29", target: task, sprint, run: runId, ...(criteriaChanged(after, task, featureOfTask(root, task)) ? { forced: "criteria" as const } : {}) });
  }
  commitNode(root, nodes, "N29", task, runId, "작업 완료 체크", config);
  return runId;
}

/** 하네스가 직접 판정하는 노드 (N12, N26, N28). 실패하면 원인을 정한다: 기계가 정하거나, 그 작업의 세션이 고르거나, 기본 원인. 원인 단어를 쓰지 않는 노드(N12)는 고르지 않는다. */
function runHarnessDecision(root: string, nodes: NodeSet, config: Config, nodeId: string, task: string | null, feature: string | null, adapter: Adapter, session: string | null) {
  const { events } = readEvents(root);
  const runId = nextId(events, "NR");
  const sprint = sprintTag(loadState(root).state, nodes, nodeId);
  const featureField = { ...(!task && feature ? { feature } : {}), ...(sprint ? { sprint } : {}) };
  appendEvent(root, nodes.version, { type: "node_start", id: runId, node: nodeId, task, ...featureField, session: null });
  const t0 = Date.now();
  const gate = runGate({ root, config, nodes, nodeId, task, feature, runId });
  const node = getNode(nodes, nodeId);
  const pickCause = !gate.passed && !(node.otherwise && !gate.cause) && task !== null;
  const c = pickCause ? classifyFailure({ root, nodes, nodeId, task: task!, runId, ...(gate.cause ? { machineCause: gate.cause } : {}), gateSummary: gate.summary, session, adapter }) : undefined;
  const minutes = Math.round(((Date.now() - t0) / 60_000) * 100) / 100;
  // 분류 차례는 새 세션이므로 그 차례 금액이 그대로 몫이다
  const priced = c?.turn ? perTurnCost(events, c.turn, null) : undefined;
  const t = priced?.turn;
  appendEvent(root, nodes.version, {
    type: "node_end",
    id: runId,
    node: nodeId,
    task,
    ...featureField,
    result: gate.passed ? "pass" : "fail",
    ...(c ? { cause: c.cause } : !gate.passed && gate.cause ? { cause: gate.cause } : {}),
    ...(c?.next ? { next: c.next, ...(c.then ? { then: c.then } : {}) } : {}),
    ...(t?.tokens ? { tokens: t.tokens } : {}),
    ...(t?.costUsd !== undefined ? { cost_usd: t.costUsd } : {}),
    ...(priced?.sessionCost ? { session_cost: priced.sessionCost } : {}),
    minutes,
  });
  if (c) {
    appendEvent(root, nodes.version, { type: "classify", run: runId, node: nodeId, cause: c.cause, by: c.by, needs_human: c.needsHuman });
    if (c.evidence) writeFileSync(join(root, GATE_DIR, `${runId}.summary.md`), `${gate.summary}\n\n실패 원인: ${c.cause} (${c.by === "agent" ? "에이전트" : "하네스"}가 정함)\n근거: ${c.evidence}\n`, "utf8");
  }
  return { runId, passed: gate.passed, cause: c?.cause ?? gate.cause, needsHuman: c?.needsHuman ?? false, summary: gate.summary };
}

const lastNodeEnd = (events: LedgerEvent[]) => events.filter((e) => e.type === "node_end").at(-1);

/**
 * 승인 없이 바뀐 잠긴 파일. 이제 돌 노드가 고칠 수 있는 파일은 뺀다: Stage 0·1의 작업 노드는 잠긴 specs/를 고치므로,
 * 그 노드가 실패해 다시 할 때 지난 차례가 남긴 변경(커밋 전)은 승인 없이 바뀐 기준이 아니라 하던 일이다 (조각 2 실제 실행에서 발견).
 */
export function unapprovedDrift(root: string, config: Config, nodes: NodeSet, nodeId: string | null, feature: string | null): string[] {
  const d = baselineDiff(root, config);
  const writes = nodeId ? resolveWrites(getNode(nodes, nodeId), feature) : [];
  return [...d.changed, ...d.added, ...d.removed].filter((f) => !matchesAny(f, writes));
}

/** 서비스 완성 뒤의 답 (조각 4) */
function doneMessage(root: string): string {
  const { events } = readEvents(root);
  const done = events.filter((e): e is Extract<LedgerEvent, { type: "project_done" }> => e.type === "project_done").at(-1);
  const goal = readProduct(root)?.goal;
  return `서비스 완성: ${done ? `${done.sprint} 스프린트에서 완성 조건 ${done.filled.join(", ")}를 모두 채웠고 PO가 승인했습니다 (${done.review})` : "PO가 승인했습니다"}${goal ? `. 제품 목표: ${goal.replace(/[.。]\s*$/, "")}` : ""}. 더 돌지 않습니다. 새로 바라는 것은 4dd product로 제품 목표와 완성 조건부터 다시 정합니다`;
}

/** 할 일이 없을 때의 답. 제품 목표가 있으면 서비스 완성까지 남은 것과 PO가 할 일을 함께 (조각 4) */
function noWorkMessage(root: string, state: State, events: LedgerEvent[]): string {
  const base = "남은 작업이 없습니다. Stage 2 끝 (새 스토리는 4dd story로 받습니다)";
  const queued = [...state.stories, ...state.approved, ...state.sprint_features];
  const left = completionLeft(root, events, queued);
  const lastEnd = events.filter((e): e is Extract<LedgerEvent, { type: "sprint" }> => e.type === "sprint" && e.action === "end").at(-1);
  const deferred = lastEnd?.reason?.startsWith("PO가 서비스 완성을 미룸") ? ["PO가 서비스 완성을 미뤘습니다. 바라는 것을 4dd story로 넘기면 다음 스프린트로 이어 갑니다"] : [];
  if (!left.length && !deferred.length) return base;
  return [`${base}. 서비스 완성 전입니다:`, ...[...left, ...deferred].map((x) => `- ${x}`), ...(left.length ? ["다음 스프린트에 할 스토리가 없습니다. PO가 바라는 것을 4dd story로 넘기면 이어 갑니다"] : [])].join("\n");
}

/** 던지는 대신 Error를 돌려준다 (루프가 멈출 이유로 쓴다) */
function attempt<T>(fn: () => T): T | Error {
  try {
    return fn();
  } catch (e) {
    const err = e as Error & { stderr?: string };
    return new Error(String(err.stderr || err.message).trim().slice(0, 600));
  }
}

export function runLoop(opts: RunOptions): RunOutcome {
  const root = resolve(opts.root);
  const config = loadConfig(root);
  const nodes = loadNodes();
  const H = nodes.version;
  const agent = opts.agent ?? config.agent;
  const adapter = opts.adapter ?? adapterFor(agent);
  const log = opts.log ?? (() => {});
  const maxSteps = opts.maxSteps ?? 200;

  // 이슈 통로 (조각 5 8단계): 시작할 때 라벨 이슈를 읽어 스토리·의견으로 남긴다. gh가 안 되면 알리고 하던 일은 그대로
  const intakeLines: string[] = [];
  const readIssues = (when: string) => {
    if (!opts.intake || !intakeEnabled(config)) return;
    const r = attempt(() => intakeIssues(root, opts.intake!.env ?? process.env));
    for (const l of r instanceof Error ? [`이슈를 읽지 못했습니다 (${when}): ${r.message}`] : r.lines) {
      intakeLines.push(l);
      log(l);
    }
  };
  readIssues("시작");
  let state = loadState(root).state;
  // 스파이크 (조각 5 7단계): spike 스토리는 Stage 0·1 없이 임시 폴더에서 N21~N25를 돌리고 결과 보고만 남긴다.
  // 프로젝트의 하던 일과 상관없으므로, 사람을 기다리는 중이어도 먼저 돌린다
  const spikeLines: string[] = [];
  for (const f of state.spikes ?? []) {
    log(`스파이크 ${f}를 임시 폴더에서 돌립니다 (N21~N25, 코드는 버림)`);
    const r = attempt(() => runSpike({ root, nodes, config, feature: f, adapter, agent, log: (l) => log(`  [spike ${f}] ${l}`), ...(opts.spike ?? {}) }));
    spikeLines.push(r instanceof Error ? `스파이크 ${f}를 돌리지 못했습니다: ${r.message}` : r.message);
    log(spikeLines.at(-1)!);
  }
  if (spikeLines.length) state = loadState(root).state;
  const withSpikes = (o: RunOutcome): RunOutcome => {
    const head = [...intakeLines, ...spikeLines];
    return head.length ? { ...o, message: `${head.join("\n")}\n${o.message}` } : o;
  };
  if (state.project_done && state.product !== "asked" && !state.sprint) return withSpikes({ reason: "done", message: doneMessage(root), run: null });
  if (state.status === "waiting_human") return withSpikes({ reason: "wait_human", message: waitingMessage(state), run: null });
  if (state.status === "stopped") return withSpikes({ reason: "stopped", message: "중단된 상태입니다. 원인을 고친 뒤 4dd human approve로 다시 시작합니다", run: null });

  const run = nextId(readEvents(root).events, "RUN");
  // 일감이 아직 없으면 다음에 고를 작업의 기능 (첫 기능이 아니라)
  const upcoming = state.task || state.planning ? null : nextTask(root, state);
  const startFeature = unitFeature(root, state) ?? (upcoming ? featureOfTask(root, upcoming.id) : null) ?? featureTrace(root, state.task)?.dir.split("/").pop() ?? "-";
  const startStage = state.node && nodes.nodes[state.node] ? nodes.nodes[state.node].stage : state.planning ? 0 : 2;
  appendEvent(root, H, { type: "run_start", run, agent, feature: startFeature, stage: startStage });
  let tasksDone = 0;
  // 반복 노드 (조각 4: N2D 진행 요약). 실행이 멈출 때마다, 실행이 이어지면 그날 처음 끝난 작업 뒤에 한 번
  const repeatNode = (on: "run_end" | "daily") => nodes.order.find((id) => nodes.nodes[id].repeat?.on.includes(on)) ?? null;
  const summarize = (reason: RunOutcome["reason"] | null): string | null => {
    try {
      writeProgress(root, nodes, { run, reason });
      return PROGRESS_FILE;
    } catch {
      // 진행 요약을 못 써도 실행 결과는 그대로 돌려준다
      return null;
    }
  };
  // 가상 기기 (조각 3): Android에서 인수 테스트를 돌리는 화면 작업이 처음 나올 때 한 번 띄우고, 이 실행이 띄운 것이면 끝날 때 끈다
  let deviceStarted = false;
  const finish = (reason: RunOutcome["reason"], message: string): RunOutcome => {
    if (deviceStarted) {
      try {
        deviceDown(root, deviceSettings(config), H);
      } catch {
        // 끄지 못해도 실행 결과는 그대로 돌려준다
      }
      deviceStarted = false;
    }
    // 이슈 통로 (조각 5 8단계): 멈추기 전에 한 번 더 읽는다 (받은 스토리는 다음 실행에서 돎)
    readIssues("멈추기 전");
    appendEvent(root, H, { type: "run_end", run, reason });
    loadState(root);
    const progress = repeatNode("run_end") ? summarize(reason) : null;
    // 조각 5: 사람이 정할 학습 항목 제안이 있으면 알린다 (실행은 기다리지 않음)
    let learnLine = "";
    try {
      const pend = pendingProposals(root);
      if (pend.length) learnLine = `\n승격 검토: 사람이 정할 학습 항목 ${pend.length}개 (${pend.map((l) => `${l.id} ${proposalWord(l.proposal!, l.scope)}`).join(", ")}). PO 창구가 4dd review --learn으로 페이지를 만듭니다`;
    } catch {
      // 학습 항목을 못 읽어도 실행 결과는 그대로
    }
    return withSpikes({ reason, message: (progress ? `${message}\n진행 요약: ${progress} (PO에게 전할 말이 맨 위에 있습니다)` : message) + learnLine, run });
  };
  /** 사람 대기를 원장에 남기고 끝낸다 (기다리며 돌지 않음) */
  const awaitHuman = (node: string, reason: "review" | "story" | "not_ready", task: string | null, feature: string | null): RunOutcome => {
    const sprint = sprintTag(loadState(root).state, nodes, node);
    appendEvent(root, H, { type: "await_human", node, task, ...(feature ? { feature } : {}), ...(sprint ? { sprint } : {}), reason });
    return finish("wait_human", waitingMessage(loadState(root).state));
  };

  for (let i = 0; i < maxSteps; i++) {
    state = loadState(root).state;
    const { events } = readEvents(root);
    // 일감(Stage 0·1의 기능, Stage 2의 작업)이 속한 기능의 작업 유형으로 노드를 거른다 (조각 3: 기능마다 작업 유형)
    // 스펙에 물을 것이 남았으면 디자인 노드(Stage 0의 Figma 노드)를 건너뛰고 N04에서 먼저 묻는다 (조각 3)
    // 제품 목표(N00, 조각 4)는 기능이 없다. 줄에 선 스토리의 기능을 붙이지 않는다
    const product = productTurn(state);
    const unitF = product ? null : unitFeature(root, state);
    const asking = !!unitF && !state.task && openQuestions(readText(root, featurePath(unitF, "spec.md")) ?? "").length > 0;
    // 스프린트 리뷰(Stage 3)와 회고(Stage 4) 노드는 작업 유형과 프로필이 맞는 기능이 스프린트에 있을 때만
    // (N31F는 프레임이 있는 화면 기능, N41~N43은 lite가 아닌 기능, 조각 4·5)
    const sprintFeats = state.sprint ? state.sprint_features.map((f) => ({ type: featureWorkType(root, f, config.work_type), profile: featureProfile(events, f) })) : [];
    const unitType = featureWorkType(root, unitF, config.work_type);
    const unitProfile = featureProfile(events, unitF);
    const late = (n: string) => (nodes.nodes[n]?.stage ?? 0) >= 3 && !!state.sprint;
    // 프로필 때문에 건너뛰는 노드 (조각 5 7단계): 작업 유형으로는 도는데 프로필이 맞지 않음
    const profileSkip = (n: string) =>
      !!nodes.nodes[n] &&
      (late(n)
        ? sprintFeats.some((f) => nodes.nodes[n].applies_to.includes(f.type)) && !sprintNodeRuns(nodes, n, sprintFeats)
        : !!unitF && nodes.nodes[n].applies_to.includes(unitType) && skippedByProfile(nodes, n, unitProfile));
    const hold = (n: string) =>
      (asking && nodes.nodes[n]?.stage === 0 && nodes.nodes[n]?.method === "figma") || (late(n) && !sprintNodeRuns(nodes, n, sprintFeats)) || profileSkip(n);
    // 조각 6 (2026-12-04 오너 결정): 화면이 있는 프로젝트는 제품 목표 검토 전에 시안 3개를 만든다
    // (제품 목표의 브랜드 방향이 「- 시안에서 고름」일 때만. 이미 브랜드 방향이 있는 프로젝트는 시안을 만들지 않음)
    let step = decideNext(events, nodes, unitType, state, hold, { drafts: product && projectHasScreens(root) === true && !!readProduct(root)?.brand?.pending });
    const task = state.task;
    const feature = unitF;

    if (step.kind === "human") {
      if (state.status !== "waiting_human") {
        // 스프린트의 Stage 1에서 기다리면 그 노드의 기능을 함께 남긴다 (N12가 준비 안 됨으로 멈춘 기능, 조각 4)
        const last = lastNodeEnd(events);
        const waitFeature = feature ?? (sprintPlanning(state) && last?.type === "node_end" && last.sprint === state.sprint ? (last.feature ?? null) : null);
        if (step.reason === "review" || step.reason === "story" || step.reason === "not_ready") return awaitHuman(step.node, step.reason, task, waitFeature);
        const end = lastNodeEnd(events);
        needHuman(root, nodes, end?.type === "node_end" ? end.id : "NR0", step.node, (step.reason === "stopped" ? "env" : step.reason) as Cause);
      }
      return finish("wait_human", waitingMessage(loadState(root).state));
    }

    // 재사용 전 검증: 노드나 작업 선택을 시작할 때마다 잠긴 파일이 기준 해시와 같은지 본다. 다르면 기준이 승인 없이 바뀐 것이다.
    const drift = unapprovedDrift(root, config, nodes, step.kind === "node" ? step.node : null, step.kind === "node" ? (step.feature ?? feature) : feature);
    if (drift.length) return finish("stopped", `잠긴 파일이 기준 해시와 다릅니다: ${drift.join(", ")}. 되돌리거나, 맞으면 4dd human approve로 기준을 새로 고정합니다`);

    // 조각 4: N04에서 승인된 기능을 모두 묶어 스프린트를 연다 (Stage 0에 남은 기능이 없을 때)
    if (step.kind === "sprint") {
      const id = nextId(events, "SP");
      // 조각 5: 이 스프린트에 넣을 승격된 주의점을 정해 남긴다. 스프린트 안에서는 이 목록만 넣는다 (규칙이 바뀌지 않음)
      const act = activeNotes(root, nodes, undefined, events);
      appendEvent(root, H, { type: "sprint", id, action: "start", features: state.approved, notes: act.notes.map((n) => n.id) });
      log(`${id} 스프린트를 열었습니다: ${state.approved.join(", ")}`);
      if (act.notes.length) log(`${id}에 넣는 승격된 주의점: ${act.notes.map((n) => `${n.node} ${n.id}`).join(", ")}`);
      // 쓰이기 시작한 승격된 줄은 공통 층으로 올릴지 바로 사람에게 묻는다 (조각 5 9단계)
      const common = proposeUsedCommon(root, nodes, id);
      if (common.length) log(`공통 층으로 올릴지 사람이 정할 줄: ${common.join(", ")} (PO 창구가 4dd review --learn으로 승격 검토 페이지를 만듦)`);
      if (act.issues.length) log(`넣지 않는 주의점 (정리 대상, 4dd learn list): ${act.issues.map((i) => `${i.id} ${ISSUE_WORD[i.reason]}`).join(", ")}`);
      continue;
    }
    if (step.kind === "complete") return finish("done", doneMessage(root));
    if (step.kind === "end_sprint") {
      if (state.sprint) appendEvent(root, H, { type: "sprint", id: state.sprint, action: "end", reason: step.reason });
      log(`${state.sprint} 스프린트를 닫았습니다: ${step.reason}`);
      // 이슈 통로 (조각 5 8단계): 스프린트가 끝나면 그 기능의 이슈를 닫는다
      if (opts.intake && state.sprint) {
        const closed = closeIssuesForSprint(root, state.sprint, state.sprint_features, step.reason, opts.intake.env ?? process.env);
        if (closed.length) log(`이슈를 닫았습니다: ${closed.join(", ")}`);
      }
      continue;
    }

    if (step.kind === "pick") {
      if (opts.maxTasks !== undefined && tasksDone >= opts.maxTasks) return finish("paused", `작업 ${tasksDone}개를 끝내고 멈췄습니다 (--max-tasks). 4dd run으로 이어 갑니다`);
      const picked = attempt(() => pickTask(root, nodes, config, state));
      if (picked instanceof Error) return finish("stopped", `작업을 고르다 멈췄습니다: ${picked.message}`);
      if (picked) {
        log(`N21 ${picked.task}을 골랐습니다`);
        continue;
      }
      // 스프린트의 백로그를 모두 끝냈다: 스프린트 리뷰(Stage 3)를 시작한다. 리뷰 노드가 없으면 스프린트를 닫고,
      // 줄에 선 스토리가 있으면 그 Stage 0으로 이어 간다 (조각 4)
      if (!state.sprint || !state.sprint_planned) return finish("done", noWorkMessage(root, state, events));
      const first = firstReviewNode(nodes, hold);
      if (!first) {
        appendEvent(root, H, { type: "sprint", id: state.sprint, action: "end", reason: "백로그를 모두 끝냄" });
        log(`${state.sprint} 스프린트의 작업을 모두 끝냈습니다`);
        continue;
      }
      log(`${state.sprint} 스프린트의 작업을 모두 끝냈습니다. 스프린트 리뷰(Stage 3)를 시작합니다`);
      step = { kind: "node", node: first };
    }
    if (step.kind !== "node") continue;

    const nodeId = step.node;
    const node = getNode(nodes, nodeId);
    // 프로필 때문에 건너뛴 노드를 이 노드의 시작에 남긴다 (조각 5 7단계)
    const prev = lastNodeEnd(events);
    carrySkipped(root, nodeId, profileSkipsBetween(nodes, prev?.type === "node_end" ? prev.node : null, nodeId, profileSkip));
    // 스프린트의 Stage 1에서 기능마다 도는 노드는 그 기능으로 (조각 4). N11·N15는 기능 없이 스프린트로
    const nodeFeature = step.feature ?? feature;
    const unit = task ?? nodeFeature ?? (!task && state.sprint ? state.sprint : null) ?? (product ? "제품 목표" : null);
    if (!unit) return finish("error", `작업이나 기능 없이 ${nodeId}에 왔습니다`);

    // 화면 작업이 Android에서 플로우를 돌리기 전에 가상 기기를 띄운다 (이미 떠 있으면 그대로)
    if (task && !deviceStarted && node.gate?.platform_run && (!node.gate.platforms || node.gate.platforms.includes("android")) && taskPlatforms(root, config, task).includes("android")) {
      try {
        const up = deviceUp(root, deviceSettings(config), H);
        deviceStarted = !up.already;
        if (!up.already) log(`가상 기기를 띄웠습니다 (${up.serial}, ${up.bootSeconds}초)`);
      } catch (e) {
        if (e instanceof DeviceError) return finish("stopped", `가상 기기를 띄우지 못했습니다: ${e.message}`);
        throw e;
      }
    }

    // Figma 하루 상한 (조각 6 8단계, 오너 결정 2026-12-05): Figma를 여는 노드는 상한에 닿았거나 지난번만큼 쓰면 넘을 때 시작하지 않는다.
    // 시안 차례는 시안 부분만 Figma를 연다 (레퍼런스 부분은 웹만)
    const draftPart = product && nodeId === DRAFT_NODE ? draftPlan(events).next : null;
    if (draftPart ? draftPart === "drafts" : !!node.figma && node.actor !== "human") {
      const why = figmaLimitStop(root, config, nodeId, draftPart);
      if (why) return finish("paused", why);
    }

    // 사람이 하는 노드: N04는 검토 승인을 기다리고, N01은 스토리를 다시 기다린다 (N12가 준비 안 됨으로 보냄)
    if (node.actor === "human") {
      if (node.kind === "decision") {
        const runId = nextId(events, "NR");
        const f = !task && nodeFeature ? { feature: nodeFeature } : {};
        appendEvent(root, H, { type: "node_start", id: runId, node: nodeId, task, ...f, session: null });
        appendEvent(root, H, { type: "node_end", id: runId, node: nodeId, task, ...f, result: "wait", minutes: 0 });
        log(`${nodeId} ${unit} 사람 승인을 기다립니다`);
        return awaitHuman(nodeId, "review", task, nodeFeature);
      }
      return awaitHuman(nodeId, "story", task, nodeFeature);
    }

    if (nodeId === "N29") {
      if (!task) return finish("error", "작업 없이 N29에 왔습니다");
      const done = attempt(() => completeTask(root, nodes, config, task));
      if (done instanceof Error) return finish("stopped", `작업 완료 체크에서 멈췄습니다: ${done.message}`);
      tasksDone++;
      log(`N29 ${task} 완료`);
      const daily = repeatNode("daily");
      if (daily && progressDay(root) !== localDay(new Date()) && summarize(null)) log(`${daily} 진행 요약을 썼습니다 (오늘 처음 끝난 작업 뒤): ${PROGRESS_FILE}`);
      continue;
    }

    let runId: string;
    let passed: boolean;
    let cause: Cause | undefined;
    let stop: string | undefined;
    let summary: string;
    if (!task && node.stage >= 3 && node.actor !== "worker") {
      // 스프린트 리뷰 (조각 4): N31 시연, N31F 나란히 비교, N32 검증과 진행도, N33 스프린트 리뷰 페이지와 피드백 분류
      let r: Stage3Outcome;
      if (node.answer === "feedback") {
        // N33: PO의 답이 아직 없으면 스프린트 리뷰 페이지를 기다린다. 답이 오면 분류 세션
        if (!poAnswered(events, state.sprint!)) {
          const runId = nextId(events, "NR");
          appendEvent(root, H, { type: "node_start", id: runId, node: nodeId, task: null, sprint: state.sprint!, session: null });
          appendEvent(root, H, { type: "node_end", id: runId, node: nodeId, task: null, sprint: state.sprint!, result: "wait", minutes: 0 });
          log(`${nodeId} ${unit} 스프린트 리뷰 페이지에서 PO의 답을 기다립니다`);
          return awaitHuman(nodeId, "review", null, null);
        }
        const fr = runFeedbackNode({ root, config, nodes, nodeId, adapter });
        if (fr.passed && fr.stories.length) log(`${nodeId} 피드백이 다음 스프린트의 스토리가 됐습니다: ${fr.stories.join(", ")}`);
        r = fr;
      } else if (node.actor === "reviewer") r = runVerifyNode({ root, config, nodes, nodeId, adapter });
      else if (nodeId === "N31") {
        if (!deviceStarted && demoLivePlatforms(root, config, state.sprint_features, events).includes("android")) {
          try {
            const up = deviceUp(root, deviceSettings(config), H);
            deviceStarted = !up.already;
            if (!up.already) log(`가상 기기를 띄웠습니다 (${up.serial}, ${up.bootSeconds}초)`);
          } catch (e) {
            if (e instanceof DeviceError) return finish("stopped", `가상 기기를 띄우지 못했습니다: ${e.message}`);
            throw e;
          }
        }
        r = runDemoNode(root, config, nodes, nodeId);
      } else if (nodeId === "N31F") r = runSideNode(root, config, nodes, nodeId);
      else return finish("error", `${nodeId}: 스프린트 리뷰에서 돌리는 법을 모르는 노드입니다`);
      ({ runId, passed, cause, stop, summary } = r);
      log(`${nodeId} ${unit} ${passed ? "통과" : stop ? "멈춤" : `실패${cause ? ` (${cause})` : ""}`}${r.turn ? ` · ${r.turn.minutes}분${r.turn.costUsd !== undefined ? ` · $${r.turn.costUsd.toFixed(3)}` : ""}` : ""}`);
    } else if (product && nodeId === DRAFT_NODE) {
      // 조각 6 시안: N00F의 부분 차례(레퍼런스 → 시안 3개와 리뷰). 공개 원격이거나 공개인지 모르면 레퍼런스 이미지를 받지 않는다
      const vis = remoteVisibility(root).visibility;
      const r = runDraftPart({ root, config, nodes, adapter, publicRemote: vis === "public" || vis === "unknown" });
      ({ runId, passed, stop, summary } = r);
      cause = undefined;
      const t = r.turn;
      log(`${nodeId} 시안 ${r.part === "research" ? "레퍼런스" : "시안"} 차례 r${r.round} ${passed ? "통과" : stop ? "멈춤" : "실패"} · ${t.minutes}분${t.costUsd !== undefined ? ` · $${t.costUsd.toFixed(3)}` : ""}`);
    } else if (node.actor === "worker") {
      // 회고 (조각 4 Stage 4): 회고 세션이 읽을 회고 패킷을 원장으로 먼저 만든다 (이미 있으면 그대로)
      if (!task && node.stage === 4 && state.sprint) writeRetroPacket(root, events, nodes, state.sprint);
      const r = runSessionNode({ root, config, nodes, nodeId, task, feature: nodeFeature, adapter });
      ({ runId, passed, cause, stop, summary } = r);
      const t = r.turn;
      log(`${nodeId} ${unit} ${passed ? "통과" : stop ? "멈춤" : "실패"} · ${t.minutes}분${t.costUsd !== undefined ? ` · $${t.costUsd.toFixed(3)}` : ""}`);
    } else if (node.actor === "reviewer") {
      if (!task) return finish("error", `${nodeId} 리뷰는 작업이 있어야 합니다`);
      const r = runReviewNode({ root, config, nodes, nodeId, task, adapter });
      ({ runId, passed, cause, stop, summary } = r);
      log(`${nodeId} ${task} ${passed ? "통과" : stop ? "멈춤" : `실패 (${cause})`} · ${r.turn.minutes}분${r.turn.costUsd !== undefined ? ` · $${r.turn.costUsd.toFixed(3)}` : ""}`);
    } else {
      const r = runHarnessDecision(root, nodes, config, nodeId, task, nodeFeature, adapter, state.session);
      ({ runId, passed, cause, summary } = r);
      stop = undefined;
      // 사람 표본 (조각 5 6단계): 스프린트에서 준비 확인(N12)을 통과한 기능을 비율로 뽑아 N15 검토 페이지에 카드로 붙인다
      if (passed && node.sample && !task && nodeFeature && state.sprint) {
        const d = drawSample(root, H, config, readEvents(root).events, { point: nodeId, target: nodeFeature, sprint: state.sprint, run: runId });
        if (d.picked) log(`${nodeId} ${nodeFeature} 표본으로 뽑혔습니다 (${d.id}, 비율 ${Math.round(d.rate! * 100)}%): ${node.sample.page} 페이지에 카드로 붙습니다`);
      }
      log(`${nodeId} ${unit} ${passed ? "통과" : `실패${cause ? ` (${cause})` : ""}`}`);
      if (!passed && r.needsHuman && cause !== "env") return finish("wait_human", `${summary}\n${waitingMessage(loadState(root).state)}`);
    }

    if (stop) {
      needHuman(root, nodes, runId, nodeId, "env");
      return finish("wait_human", `${summary}\n${waitingMessage(loadState(root).state)}`);
    }
    if (passed && !task && state.sprint && node.gate?.checks?.includes("learnings_append_only")) {
      // N44 (조각 4·5): 거르기를 학습 항목에 적고, 관문을 통과한 개선 항목을 후보로 더해 규칙으로 받는다 (세션은 .4dd/를 쓰지 못함).
      // 규칙인 지시문 후보는 시험 중이 된다. 노드 커밋에 함께 들어간다
      const l = applyRetroLearnings(root, H, state.sprint, nodes);
      if (l.added.length) log(`${nodeId} 개선 항목을 학습 후보로 더했습니다: ${l.added.join(", ")} (.4dd/learnings.yaml)`);
      if (l.trial.length || l.retired.length || l.harness.length) log(`${nodeId} 거르기: 시험 중 ${l.trial.join(", ") || "-"} · 하네스 변경 ${l.harness.join(", ") || "-"} · 퇴역 ${l.retired.join(", ") || "-"}`);
    }
    if (passed) {
      // 커밋이 막히면(pre-commit이 잠금 위반을 찾음) 하네스가 모르는 변경이 섞인 것이다. 멈추고 사람에게 알린다.
      const sha = attempt(() => commitNode(root, nodes, nodeId, task, runId, node.name, config, nodeFeature));
      if (sha instanceof Error) return finish("stopped", `${nodeId} 커밋이 막혔습니다: ${sha.message}`);
      // 스파이크 (조각 5 7단계): 정한 노드(N25)를 통과하면 멈춘다
      if (opts.stopAfter && nodeId === opts.stopAfter) return finish("paused", `${nodeId}를 통과해 멈췄습니다 (--stop-after)`);
      // 회고(N44) 뒤 학습 후보 시험 (조각 5): 시험 중인 줄을 시험 세트로 견준다. 시험하는 동안 다음 스프린트는 기다린다
      if (!task && state.sprint && opts.trials && node.gate?.checks?.includes("triage_complete") && trialQueue(readLearnings(root)).length) {
        log(`${nodeId} 학습 후보를 시험합니다: ${trialQueue(readLearnings(root)).slice(0, config.learn?.max_candidates ?? 2).map((l) => l.id).join(", ")} (시험 세트, 다음 스프린트는 기다림)`);
        const t = attempt(() => runTrials({ root, config, sprint: state.sprint, agent, ...opts.trials, log }));
        if (t instanceof Error) log(`${nodeId} 학습 후보 시험이 멈췄습니다: ${t.message}. 4dd learn trial로 다시 할 수 있습니다`);
        else {
          log(`${nodeId} ${t.text.split("\n").join(" · ")}`);
          const done = t.results.filter((x) => x.verdict).map((x) => `${x.id} ${TRIAL_WORD[x.verdict!]}`);
          const c2 = attempt(() => commitNode(root, nodes, nodeId, null, runId, `학습 후보 시험${done.length ? `: ${done.join(", ")}` : ""}`, config, null));
          if (c2 instanceof Error) return finish("stopped", `${nodeId} 시험 결과 커밋이 막혔습니다: ${c2.message}`);
        }
      }
      // 승격 차례 (조각 5 4단계): 「나아짐」인 줄을 승격 리뷰(L1)에 보내 승격하고, 퇴역·다시 시험은 사람에게 제안한다.
      // 승격은 다음 스프린트를 열 때부터 적용된다
      if (!task && state.sprint && node.gate?.checks?.includes("triage_complete")) {
        const p = attempt(() => runPromotion({ root, adapter, nodes, sprint: state.sprint, log }));
        if (p instanceof Error) log(`${nodeId} 승격 차례가 멈췄습니다: ${p.message}`);
        else {
          log(`${nodeId} ${p.text.split("\n").join(" · ")}`);
          if (p.promoted.length || p.held.length || p.proposed.length) {
            const c3 = attempt(() => commitNode(root, nodes, nodeId, null, p.runId ?? runId, `학습 승격${p.promoted.length ? `: ${p.promoted.join(", ")}` : ""}`, config, null));
            if (c3 instanceof Error) return finish("stopped", `${nodeId} 승격 결과 커밋이 막혔습니다: ${c3.message}`);
          }
        }
      }
      continue;
    }
    // 실패: 실행 환경 문제면 사람, 아니면 횟수 제한을 본다. 리뷰 세션의 사람 원인(arch_wrong)은 runReviewNode가 이미 기다리게 했다.
    if (cause === "env") {
      if (loadState(root).state.status !== "waiting_human") needHuman(root, nodes, runId, nodeId, "env");
      return finish("wait_human", `${summary}\n${waitingMessage(loadState(root).state)}`);
    }
    const s = loadState(root).state;
    if (s.status === "waiting_human") return finish("wait_human", `${summary}\n${waitingMessage(s)}`);
    // 리뷰 세션이 확인한 작업 노드의 원인(N24의 test_wrong)은 그 노드의 잘못이 아니라 다른 노드로 고치러 가는 것이므로 노드 횟수로 멈추지 않는다 (작업 전체 횟수는 봄, 조각 5)
    const routedAway = node.kind === "work" && !!cause && !!failRoute(nodes, nodeId, cause)?.reviewer;
    if ((!routedAway && (s.fails[nodeId] ?? 0) >= budgetFor(nodes, nodeId)) || s.task_backtracks >= nodes.defaults.task_budget) {
      needHuman(root, nodes, runId, nodeId, "budget_exceeded");
      return finish("wait_human", `횟수 제한을 넘었습니다 (${nodeId} 연속 ${s.fails[nodeId] ?? 0}번, ${task ? "작업" : "기능"} 전체 ${s.task_backtracks}번)\n${summary}\n${waitingMessage(loadState(root).state)}`);
    }
  }
  return finish("error", `노드 ${maxSteps}개를 돌아도 끝나지 않아 멈췄습니다`);
}

