// Stage 3 스프린트 리뷰를 돌린다 (조각 4 4단계): N31 시연, N31F 나란히 비교, N32 검증과 완성 조건 진행도.
//
//   N31  하네스. 시연할 시나리오를 확인하는 곳마다 결과와 끝 화면을 모은다. 마지막 N28 전체 회귀 뒤로 코드가 그대로면
//        (그 뒤 커밋이 specs/와 .4dd/만 바꿈: N29의 작업 체크) 그 결과와 화면을 다시 쓰고, 다를 때만 다시 돌린다.
//        실패한 시나리오는 「실패」로 남기고 넘어간다(되돌리지 않음). 기기·빌드 도구 문제만 env로 사람을 부른다.
//   N31F 하네스. 화면 시나리오마다 고정된 프레임, Android 화면, 웹 화면을 한 장으로 붙이고 차이 비율을 남긴다.
//   N32  리뷰 세션(읽기 전용)이 요구사항마다 「검증됨, 안 됨」과 근거를 정한다. 하네스가 verify.json에 남기고
//        관문(verify_complete)을 통과하면 완성 조건 진행도를 세어 원장(progress)에 남긴다.
//   N33  PO가 스프린트 리뷰 페이지를 보고 답하면(4dd feedback), 분류 세션(읽기 전용)이 피드백마다 넷으로 나눈다 (조각 4 5단계).
//        관문(feedback_classified)을 통과하면 분류를 원장(classify)에 남기고 다음 스프린트의 스토리를 만들며, 진행도를 다시 센다
//        (PO가 「채움」이라고 한 조건, 버그가 남은 요구사항은 다시 못 채움, 열린 버그).

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import type { Adapter, TurnResult } from "./adapters.ts";
import type { Config } from "./config.ts";
import { buildContext } from "./context.ts";
import { FRAMES_DIR } from "./design.ts";
import { ACCEPTANCE_DIR, FLOW_SECONDS, GATE_DIR, GATE_TIMEOUT_MS, record, runCommand, runGate, type GateContext } from "./gate.ts";
import { git } from "./git.ts";
import { appendEvent, nextId, readEvents, type LedgerEvent } from "./ledger.ts";
import { checkDiff } from "./guard.ts";
import { ledgerIntact, ledgerSnapshot } from "./lock.ts";
import type { Cause, NodeSet } from "./nodes.ts";
import { e2eFile, type Platform } from "./plan.ts";
import { countProgress, demoFile, demoScope, lastProgress, openBugs, readDemo, sideFile, sprintDir, verifyFile, verifyScope, type Demo, type DemoItem, type Place, type SideItem, type Verdict } from "./sprintreview.ts";
import { applyClassification, FEEDBACK_SCHEMA, parseFeedbackItems, unclassified, writeFeedbackFile } from "./feedback.ts";
import { sampleFixes } from "./sample.ts";
import { loadState } from "./state.ts";
import { perTurnCost, safeJson } from "./turn.ts";
import { compareShot, SHOTS_DIR, visualSettings } from "./visual.ts";

export interface Stage3Outcome {
  runId: string;
  passed: boolean;
  cause?: Cause;
  stop?: string;
  summary: string;
  turn?: TurnResult;
}

type NodeEnd = Extract<LedgerEvent, { type: "node_end" }>;
type GateRun = Extract<LedgerEvent, { type: "gate_run" }>;

/**
 * 마지막 N28(전체 회귀)이 통과한 뒤로 코드가 그대로인가. 그대로면 그 실행과 커밋, 그 관문 실행 기록.
 * 그 뒤 커밋은 N29의 작업 체크(specs/)와 원장(.4dd/)뿐이어야 한다
 */
export function lastRegression(root: string, events: LedgerEvent[]): { run: string; commit: string; runs: GateRun[] } | null {
  const end = events.filter((e): e is NodeEnd => e.type === "node_end" && e.node === "N28" && e.result === "pass").at(-1);
  if (!end) return null;
  const commit = events.slice(events.indexOf(end) + 1).find((e): e is Extract<LedgerEvent, { type: "commit" }> => e.type === "commit" && e.node === "N28");
  if (!commit) return null;
  const changed = git(root, ["diff", "--name-only", commit.sha, "HEAD", "--", ".", ":(exclude)specs", ":(exclude).4dd"]).trim();
  const dirty = git(root, ["status", "--porcelain", "--", ".", ":(exclude)specs", ":(exclude).4dd"]).trim();
  if (changed || dirty) return null;
  return { run: end.id, commit: commit.sha, runs: events.filter((e): e is GateRun => e.type === "gate_run" && e.run === end.id) };
}

/** 백엔드 시나리오의 인수 테스트 파일 (없으면 null) */
function acceptanceFile(root: string, scenario: string): string | null {
  const dir = join(root, ACCEPTANCE_DIR);
  const hit = existsSync(dir) ? readdirSync(dir).find((f) => f.startsWith(`${scenario}.`) && /\.(test|spec)\.[cm]?[jt]sx?$/.test(f)) : undefined;
  return hit ? `${ACCEPTANCE_DIR}/${hit}` : null;
}

/** 시연에서 직접 돌려야 하는 플랫폼 (마지막 N28을 다시 쓸 수 없는 것). 지휘 프로그램이 Android면 가상 기기를 먼저 띄운다 */
export function demoLivePlatforms(root: string, config: Config, sprintFeatures: string[], events: LedgerEvent[]): Platform[] {
  const reg = lastRegression(root, events);
  const places = new Set(demoScope(root, config, sprintFeatures).flatMap((x) => x.places));
  return [...places].filter((p): p is Platform => p !== "backend" && !(reg && reg.runs.some((r) => r.platform === p && !r.build && r.result === "pass")));
}

function nodeStart(root: string, nodes: NodeSet, nodeId: string, sprint: string): string {
  const runId = nextId(readEvents(root).events, "NR");
  appendEvent(root, nodes.version, { type: "node_start", id: runId, node: nodeId, task: null, sprint, session: null });
  return runId;
}

function nodeEnd(root: string, nodes: NodeSet, nodeId: string, sprint: string, runId: string, passed: boolean, minutes: number, cause?: Cause): void {
  appendEvent(root, nodes.version, { type: "node_end", id: runId, node: nodeId, task: null, sprint, result: passed ? "pass" : "fail", ...(cause && !passed ? { cause } : {}), minutes });
  if (!passed && cause === "env") appendEvent(root, nodes.version, { type: "classify", run: runId, node: nodeId, cause, by: "harness", needs_human: true });
}

function writeSummary(root: string, runId: string, summary: string): void {
  mkdirSync(join(root, GATE_DIR), { recursive: true });
  writeFileSync(join(root, GATE_DIR, `${runId}.summary.md`), summary + "\n", "utf8");
}

const minutesSince = (t0: number) => Math.round(((Date.now() - t0) / 60_000) * 100) / 100;

// ---------------------------------------------------------------- N31 시연

export function runDemoNode(root: string, config: Config, nodes: NodeSet, nodeId: string): Stage3Outcome {
  const { state } = loadState(root);
  const sprint = state.sprint!;
  const t0 = Date.now();
  const runId = nodeStart(root, nodes, nodeId, sprint);
  const ctx: GateContext = { root, config, nodes, nodeId, task: null, feature: null, runId };
  const { events } = readEvents(root);
  const scope = demoScope(root, config, state.sprint_features);
  const reg = lastRegression(root, events);
  const items: DemoItem[] = [];
  const notes: string[] = [];
  let cause: Cause | undefined;
  const base = (x: (typeof scope)[number], place: Place) => ({ scenario: x.scenario.id, title: x.scenario.title, reqs: x.scenario.reqs, feature: x.feature, place });
  const shotOf = (p: Platform, id: string) => (existsSync(join(root, SHOTS_DIR, p, `${id}.png`)) ? `${SHOTS_DIR}/${p}/${id}.png` : undefined);
  const logOf = (gr: GateRun) => `${GATE_DIR}/${gr.id}.log`;

  // 백엔드: 마지막 N28의 인수 테스트 전체가 통과했으면 그 결과, 아니면 시나리오마다 돌림
  const backend = scope.filter((x) => x.places.includes("backend"));
  const regAcceptance = reg?.runs.filter((r) => !r.platform && !r.install && r.result === "pass").at(-1);
  for (const x of backend) {
    const file = acceptanceFile(root, x.scenario.id);
    if (!file) {
      items.push({ ...base(x, "backend"), result: "missing", from: "N31" });
      continue;
    }
    if (reg && regAcceptance) {
      items.push({ ...base(x, "backend"), result: "pass", log: logOf(regAcceptance), from: "N28" });
      continue;
    }
    const command = `${config.commands.run_files ?? config.commands.acceptance} ${file}`;
    const r = runCommand(root, command, GATE_TIMEOUT_MS);
    const env = r.timedOut || r.exit === 126 || r.exit === 127;
    const run = record(ctx, command, r.exit, r.exit === 0 ? "pass" : "fail", false, r.output, undefined, { seconds: r.seconds, scenario: x.scenario.id });
    if (env) cause = "env";
    items.push({ ...base(x, "backend"), result: r.exit === 0 ? "pass" : "fail", log: run.log, from: "N31" });
  }

  // 화면: 플랫폼마다. 마지막 N28이 그 플랫폼의 플로우 전체를 통과시켰으면 그 결과와 화면, 아니면 빌드하고 시나리오마다 돌림
  const platforms = [...new Set(scope.flatMap((x) => x.places))].filter((p): p is Platform => p !== "backend");
  for (const p of platforms) {
    const mine = scope.filter((x) => x.places.includes(p));
    const regRun = reg?.runs.filter((r) => r.platform === p && !r.build && r.result === "pass").at(-1);
    if (reg && regRun) {
      for (const x of mine) {
        const file = e2eFile(p, x.scenario.id);
        if (!existsSync(join(root, file))) items.push({ ...base(x, p), result: "missing", from: "N31" });
        else items.push({ ...base(x, p), result: "pass", log: logOf(regRun), ...(shotOf(p, x.scenario.id) ? { shot: shotOf(p, x.scenario.id) } : {}), from: "N28" });
      }
      continue;
    }
    const e2e = config.commands.e2e?.[p];
    if (!e2e) {
      notes.push(`${p}: 4dd.config.yaml에 commands.e2e.${p}가 없어 돌리지 못했습니다`);
      cause = "env";
      for (const x of mine) items.push({ ...base(x, p), result: "fail", from: "N31" });
      continue;
    }
    let buildLog: string | undefined;
    if (e2e.build) {
      const r = runCommand(root, e2e.build, GATE_TIMEOUT_MS);
      const run = record(ctx, e2e.build, r.exit, r.exit === 0 ? "pass" : "fail", false, r.output, p, { seconds: r.seconds, build: true });
      if (r.timedOut || r.exit === 126 || r.exit === 127) cause = "env";
      if (r.exit !== 0) {
        buildLog = run.log;
        notes.push(`${p} 앱 빌드가 실패했습니다 (${run.log}). 이 플랫폼의 시나리오는 「실패」로 남깁니다`);
      }
    }
    for (const x of mine) {
      const file = e2eFile(p, x.scenario.id);
      if (!existsSync(join(root, file))) {
        items.push({ ...base(x, p), result: "missing", from: "N31" });
        continue;
      }
      if (buildLog) {
        items.push({ ...base(x, p), result: "fail", log: buildLog, from: "N31" });
        continue;
      }
      const command = `${e2e.run_files} ${file}`;
      const r = runCommand(root, command, GATE_TIMEOUT_MS + (e2e.flow_seconds ?? FLOW_SECONDS[p]) * 1000);
      const run = record(ctx, command, r.exit, r.exit === 0 ? "pass" : "fail", false, r.output, p, { seconds: r.seconds, scenario: x.scenario.id });
      if (r.timedOut || r.exit === 126 || r.exit === 127) cause = "env";
      items.push({ ...base(x, p), result: r.exit === 0 ? "pass" : "fail", log: run.log, ...(shotOf(p, x.scenario.id) ? { shot: shotOf(p, x.scenario.id) } : {}), from: "N31" });
    }
  }

  // 끝 화면은 스프린트 폴더에 복사해 둔다 (다음 작업의 플로우가 .4dd/shots를 덮어써도 남게)
  for (const it of items) {
    if (!it.shot) continue;
    const to = `${sprintDir(sprint)}/demo/${it.place}/${it.scenario}.png`;
    mkdirSync(dirname(join(root, to)), { recursive: true });
    copyFileSync(join(root, it.shot), join(root, to));
    it.shot = to;
  }
  const demo: Demo = { sprint, run: runId, reused: reg && (regAcceptance || reg.runs.some((r) => r.platform)) ? { run: reg.run, commit: reg.commit } : null, items };
  mkdirSync(dirname(join(root, demoFile(sprint))), { recursive: true });
  writeFileSync(join(root, demoFile(sprint)), JSON.stringify(demo, null, 2) + "\n", "utf8");

  const gate = runGate(ctx);
  const passed = gate.passed && cause === undefined;
  const summary = [`${nodeId} ${passed ? "통과" : "실패"} (시연)`, ...notes, gate.summary].join("\n");
  writeSummary(root, runId, summary);
  nodeEnd(root, nodes, nodeId, sprint, runId, passed, minutesSince(t0), passed ? undefined : (cause ?? "env"));
  return { runId, passed, ...(passed ? {} : { cause: cause ?? "env" }), summary };
}

// ---------------------------------------------------------------- N31F 나란히 비교

/** 가로 폭 width로 줄인다 (가까운 픽셀) */
function scaleTo(png: PNG, width: number): PNG {
  if (png.width <= width) return png;
  const height = Math.round((png.height * width) / png.width);
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const sy = Math.min(png.height - 1, Math.floor((y * png.height) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(png.width - 1, Math.floor((x * png.width) / width));
      png.data.copy(out.data, (y * width + x) * 4, (sy * png.width + sx) * 4, (sy * png.width + sx) * 4 + 4);
    }
  }
  return out;
}

/** 이미지들을 왼쪽부터 나란히 (흰 바탕, 사이 16px) */
function sideBySide(images: PNG[], panel = 360, gap = 16): PNG {
  const scaled = images.map((p) => scaleTo(p, panel));
  const width = scaled.reduce((a, p) => a + p.width, 0) + gap * (scaled.length + 1);
  const height = Math.max(...scaled.map((p) => p.height)) + gap * 2;
  const out = new PNG({ width, height });
  out.data.fill(255);
  let x0 = gap;
  for (const p of scaled) {
    for (let y = 0; y < p.height; y++) p.data.copy(out.data, ((y + gap) * width + x0) * 4, y * p.width * 4, (y + 1) * p.width * 4);
    x0 += p.width + gap;
  }
  return out;
}

export function runSideNode(root: string, config: Config, nodes: NodeSet, nodeId: string): Stage3Outcome {
  const { state } = loadState(root);
  const sprint = state.sprint!;
  const t0 = Date.now();
  const runId = nodeStart(root, nodes, nodeId, sprint);
  const demo = readDemo(root, sprint);
  const settings = visualSettings(config);
  const screens = [...new Set((demo?.items ?? []).filter((d) => d.place !== "backend").map((d) => d.scenario))];
  const items: SideItem[] = [];
  for (const id of screens) {
    const frameRel = `${FRAMES_DIR}/${id}.png`;
    const frame = existsSync(join(root, frameRel)) ? frameRel : null;
    const shots = (demo?.items ?? []).filter((d) => d.scenario === id && d.place !== "backend" && d.shot) as (DemoItem & { place: Platform; shot: string })[];
    const diffs = shots.map((d) => {
      const r = compareShot(root, id, d.place, settings);
      return { platform: d.place, ...(r.diffPercent !== undefined ? { percent: r.diffPercent } : {}), ok: r.ok, ...(r.error ? { error: r.error } : {}) };
    });
    const pngs = [...(frame ? [frameRel] : []), ...shots.map((d) => d.shot)].map((f) => PNG.sync.read(readBytes(root, f)));
    let image: string | null = null;
    if (pngs.length) {
      image = `${sprintDir(sprint)}/side/${id}.png`;
      mkdirSync(dirname(join(root, image)), { recursive: true });
      writeFileSync(join(root, image), PNG.sync.write(sideBySide(pngs)));
    }
    items.push({ scenario: id, image, frame, diffs });
  }
  mkdirSync(dirname(join(root, sideFile(sprint))), { recursive: true });
  writeFileSync(join(root, sideFile(sprint)), JSON.stringify({ sprint, items }, null, 2) + "\n", "utf8");
  const over = items.flatMap((x) => x.diffs.filter((d) => !d.ok).map((d) => `${x.scenario}(${d.platform}${d.percent !== undefined ? ` ${d.percent}%` : ""})`));
  const summary = screens.length
    ? `${nodeId} 통과 (나란히 비교): 화면 시나리오 ${screens.length}개${over.length ? ` · 허용 비율을 넘거나 비교하지 못한 화면 ${over.join(", ")} (N32와 PO가 봄)` : ""}`
    : `${nodeId} 통과: 시연에 화면 시나리오가 없어 건너뜁니다`;
  writeSummary(root, runId, summary);
  nodeEnd(root, nodes, nodeId, sprint, runId, true, minutesSince(t0));
  return { runId, passed: true, summary };
}

const readBytes = (root: string, rel: string): Buffer => readFileSync(join(root, rel));

// ---------------------------------------------------------------- N32 검증과 진행도

/** 리뷰 세션이 돌려줄 판정 (구조화된 출력) */
export const VERIFY_SCHEMA = {
  type: "object",
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          req: { type: "string", description: "요구사항 ID (R4)" },
          verified: { type: "boolean", description: "시연 증거로 스펙대로 동작함을 확인했으면 true" },
          evidence: { type: "array", items: { type: "string" }, description: "근거: 시나리오 ID(S4)나 화면·로그 파일 경로" },
          why: { type: "string", description: "판정 이유 한두 문장 (한국어, PO가 읽음)" },
        },
        required: ["req", "verified", "evidence", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["verdicts"],
  additionalProperties: false,
} as const;

export function parseVerdicts(raw: unknown): Verdict[] | null {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { verdicts?: unknown }).verdicts)) return null;
  const out: Verdict[] = [];
  for (const v of (raw as { verdicts: unknown[] }).verdicts) {
    const x = v as Partial<Verdict>;
    if (typeof x?.req !== "string" || typeof x.verified !== "boolean" || !Array.isArray(x.evidence) || typeof x.why !== "string") return null;
    out.push({ req: x.req.trim(), verified: x.verified, evidence: x.evidence.map(String), why: x.why });
  }
  return out;
}

export function runVerifyNode(opts: { root: string; config: Config; nodes: NodeSet; nodeId: string; adapter: Adapter; timeoutMs?: number }): Stage3Outcome {
  const { root, config, nodes, nodeId, adapter } = opts;
  const H = nodes.version;
  const { state } = loadState(root);
  const sprint = state.sprint!;
  const before = readEvents(root).events;
  const runId = nodeStart(root, nodes, nodeId, sprint);
  const ctx = buildContext({ root, nodes, nodeId, task: null, readOnly: true });
  const snap = ledgerSnapshot(root);
  const raw = adapter.runTurn({
    root,
    prompt: ctx.prompt,
    sessionId: null,
    env: { FOURDD_ROOT: root, FOURDD_NODE: nodeId, FOURDD_NODE_RUN: runId },
    timeoutMs: opts.timeoutMs ?? nodes.defaults.turn_timeout_min * 60_000,
    readOnly: true,
    jsonSchema: VERIFY_SCHEMA,
  });
  const { turn } = perTurnCost(before, raw, null);
  let stop: string | undefined;
  const intact = ledgerIntact(root, snap);
  if (!intact.allowed) stop = `원장이 리뷰 세션 동안 바뀌었습니다: ${intact.reason}`;
  if (!stop && turn.ok && !readEvents(root).events.some((e) => e.type === "hook_run" && e.check === "session" && e.run === runId)) {
    stop = `훅이 돌지 않았습니다 (${adapter.agent} 리뷰 세션 시작 기록 없음)`;
  }
  const diff = checkDiff(root, nodeId, runId, true, nodes);
  const verdicts = turn.ok ? parseVerdicts(turn.structured ?? safeJson(turn.text)) : null;
  const notes: string[] = [];
  let cause: Cause | undefined;
  if (!turn.ok) {
    cause = "env";
    notes.push(`리뷰 세션이 실패했습니다: ${turn.error ?? "알 수 없는 오류"}`);
  } else if (!verdicts) {
    notes.push("판정을 정해진 형식으로 받지 못했습니다. 같은 노드를 다시 합니다");
  }
  if (verdicts) {
    const feats = new Map(verifyScope(root, sprint, state.sprint_features, before).judge.map((j) => [j.req, j.feature]));
    mkdirSync(dirname(join(root, verifyFile(sprint))), { recursive: true });
    writeFileSync(join(root, verifyFile(sprint)), JSON.stringify({ sprint, run: runId, verdicts: verdicts.map((v) => ({ ...v, feature: feats.get(v.req) ?? "-" })) }, null, 2) + "\n", "utf8");
  }
  const gate = verdicts && !stop ? runGate({ root, config, nodes, nodeId, task: null, feature: null, runId }) : null;
  if (gate) notes.push(gate.summary);
  if (diff.violations.length) notes.push(diff.message);
  const passed = !stop && turn.ok && !!verdicts && !!gate?.passed && diff.violations.length === 0;

  let progressLine = "";
  if (passed) {
    const scope = verifyScope(root, sprint, state.sprint_features, before);
    const p = countProgress(root, before, verdicts!, scope.carried);
    // 열린 버그: 이 스프린트가 다시 연 기능의 버그는 이 검증으로 닫힌다
    const bugs = openBugs(before, state.sprint_features).length;
    appendEvent(root, H, { type: "progress", sprint, run: runId, filled: p.filled, total: p.total, open_bugs: bugs, verified: p.verified, failed: p.failed });
    progressLine = `완성 조건 진행도: ${p.filled.length} / ${p.total}${p.filled.length ? ` (채움 ${p.filled.join(", ")})` : ""} · 검증됨 ${p.verified.length}, 안 됨 ${p.failed.length}${bugs ? ` · 열린 버그 ${bugs}개` : ""}`;
  }
  const summary = [stop ? `${nodeId} 멈춤: ${stop}` : passed ? `${nodeId} 통과 (리뷰 세션)` : `${nodeId} 실패 (리뷰 세션)`, ...notes, ...(progressLine ? [progressLine] : [])].join("\n");
  writeSummary(root, runId, summary);
  appendEvent(root, H, {
    type: "node_end",
    id: runId,
    node: nodeId,
    task: null,
    sprint,
    result: stop ? "wait" : passed ? "pass" : "fail",
    ...(cause && !passed ? { cause } : {}),
    ...(turn.sessionId ? { review_session: turn.sessionId } : {}),
    ...(turn.sessionId && turn.costUsd !== undefined ? { session_cost: { session: turn.sessionId, usd: turn.costUsd } } : {}),
    loaded: ctx.loaded,
    ...(turn.tokens ? { tokens: turn.tokens } : {}),
    ...(turn.costUsd !== undefined ? { cost_usd: turn.costUsd } : {}),
    minutes: turn.minutes,
    ...(turn.turns !== undefined ? { turns: turn.turns } : {}),
  });
  if (!passed && !stop && cause === "env") appendEvent(root, H, { type: "classify", run: runId, node: nodeId, cause, by: "harness", needs_human: true });
  return { runId, passed, ...(cause && !passed ? { cause } : {}), ...(stop ? { stop } : {}), summary, turn };
}

// ---------------------------------------------------------------- N33 피드백 분류와 진행도

export function runFeedbackNode(opts: { root: string; config: Config; nodes: NodeSet; nodeId: string; adapter: Adapter; timeoutMs?: number }): Stage3Outcome & { stories: string[] } {
  const { root, config, nodes, nodeId, adapter } = opts;
  const H = nodes.version;
  const { state } = loadState(root);
  const sprint = state.sprint!;
  const before = readEvents(root).events;
  const runId = nodeStart(root, nodes, nodeId, sprint);
  const pending = unclassified(before, sprint);
  const notes: string[] = [];
  let cause: Cause | undefined;
  let stop: string | undefined;
  let turn: TurnResult | undefined;
  let items: ReturnType<typeof parseFeedbackItems> = [];
  let loaded: ReturnType<typeof buildContext>["loaded"] = [];
  if (pending.length) {
    const ctx = buildContext({ root, nodes, nodeId, task: null, readOnly: true });
    loaded = ctx.loaded;
    const snap = ledgerSnapshot(root);
    const raw = adapter.runTurn({
      root,
      prompt: ctx.prompt,
      sessionId: null,
      env: { FOURDD_ROOT: root, FOURDD_NODE: nodeId, FOURDD_NODE_RUN: runId },
      timeoutMs: opts.timeoutMs ?? nodes.defaults.turn_timeout_min * 60_000,
      readOnly: true,
      jsonSchema: FEEDBACK_SCHEMA,
    });
    turn = perTurnCost(before, raw, null).turn;
    const intact = ledgerIntact(root, snap);
    if (!intact.allowed) stop = `원장이 분류 세션 동안 바뀌었습니다: ${intact.reason}`;
    if (!stop && turn.ok && !readEvents(root).events.some((e) => e.type === "hook_run" && e.check === "session" && e.run === runId)) {
      stop = `훅이 돌지 않았습니다 (${adapter.agent} 분류 세션 시작 기록 없음)`;
    }
    items = turn.ok ? parseFeedbackItems(turn.structured ?? safeJson(turn.text)) : null;
    if (!turn.ok) {
      cause = "env";
      notes.push(`분류 세션이 실패했습니다: ${turn.error ?? "알 수 없는 오류"}`);
    } else if (!items) notes.push("분류를 정해진 형식으로 받지 못했습니다. 같은 노드를 다시 합니다");
  } else {
    notes.push("분류할 피드백이 없습니다 (이미 모두 분류함)");
  }
  const diff = checkDiff(root, nodeId, runId, true, nodes);
  // 분류할 피드백이 없으면(앞 실행이 분류를 남긴 뒤 끊김) 분류 파일을 덮어쓰지 않고 관문 없이 넘어간다
  if (items && pending.length) writeFeedbackFile(root, { sprint, run: runId, items });
  const gate = items && !stop && pending.length ? runGate({ root, config, nodes, nodeId, task: null, feature: null, runId }) : null;
  if (gate) notes.push(gate.summary);
  if (diff.violations.length) notes.push(diff.message);
  const passed = !stop && (!turn || turn.ok) && !!items && (!pending.length || !!gate?.passed) && diff.violations.length === 0;

  let stories: string[] = [];
  let progressLine = "";
  if (passed) {
    stories = applyClassification(root, nodes, nodeId, runId, sprint, items!, config);
    // 진행도를 다시 센다: PO가 「채움」이라고 한 조건, 이번에 버그가 남은 요구사항(다시 못 채움), 열린 버그
    const events = readEvents(root).events;
    // 표본 카드의 고칠 점(조각 5 6단계, 하네스가 버그로 분류함)이 가리킨 요구사항도 다시 못 채움
    const sampled = new Set(sampleFixes(events, sprint).map((x) => x.feedback));
    const sampleRefs = events.flatMap((e) => (e.type === "classify" && e.kind === "bug" && e.feedback && sampled.has(e.feedback) ? (e.refs ?? []) : []));
    const bugRefs = [...new Set([...items!.filter((i) => i.kind === "bug").flatMap((i) => i.refs), ...sampleRefs].filter((r) => /^R\d+$/.test(r)))];
    const p = countProgress(root, events, [], [], undefined, bugRefs);
    const bugs = openBugs(events).length;
    appendEvent(root, H, { type: "progress", sprint, run: runId, filled: p.filled, total: p.total, open_bugs: bugs, verified: p.verified, failed: p.failed });
    const before32 = lastProgress(before);
    const lost = (before32?.filled ?? []).filter((x) => !p.filled.includes(x));
    progressLine = `완성 조건 진행도: ${p.filled.length} / ${p.total}${p.filled.length ? ` (채움 ${p.filled.join(", ")})` : ""}${lost.length ? ` · 다시 못 채움 ${lost.join(", ")}` : ""}${bugs ? ` · 열린 버그 ${bugs}개` : ""}`;
    if (stories.length) notes.push(`다음 스프린트의 스토리: ${stories.join(", ")}`);
  }
  const summary = [stop ? `${nodeId} 멈춤: ${stop}` : passed ? `${nodeId} 통과 (피드백 분류)` : `${nodeId} 실패 (피드백 분류)`, ...notes, ...(progressLine ? [progressLine] : [])].join("\n");
  writeSummary(root, runId, summary);
  appendEvent(root, H, {
    type: "node_end",
    id: runId,
    node: nodeId,
    task: null,
    sprint,
    result: stop ? "wait" : passed ? "pass" : "fail",
    ...(cause && !passed ? { cause } : {}),
    ...(turn?.sessionId ? { review_session: turn.sessionId } : {}),
    ...(turn?.sessionId && turn.costUsd !== undefined ? { session_cost: { session: turn.sessionId, usd: turn.costUsd } } : {}),
    loaded,
    ...(turn?.tokens ? { tokens: turn.tokens } : {}),
    ...(turn?.costUsd !== undefined ? { cost_usd: turn.costUsd } : {}),
    minutes: turn?.minutes ?? 0,
    ...(turn?.turns !== undefined ? { turns: turn.turns } : {}),
  });
  if (!passed && !stop && cause === "env") appendEvent(root, H, { type: "classify", run: runId, node: nodeId, cause, by: "harness", needs_human: true });
  return { runId, passed, ...(cause && !passed ? { cause } : {}), ...(stop ? { stop } : {}), summary, ...(turn ? { turn } : {}), stories };
}
