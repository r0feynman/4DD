// 현재 상태 .4dd/state.json (하네스 설계 ② 4층의 맨 아래 층)
//
// state.json은 원장을 차례로 접어서 만든다. 언제든 원장에서 다시 만들 수 있으므로,
// 지휘 프로그램이나 세션이 죽어도 그 자리부터 이어 갈 수 있다.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIR, readEvents, type LedgerEvent } from "./ledger.ts";

export const STATE_FILE = "state.json";
/** 접는 규칙이 바뀌면 올린다. 그러면 저장된 state.json을 버리고 원장에서 다시 만든다 (3: 리뷰 세션을 작업 세션으로 쓰지 않음, 4: 스프린트, 5: 제품 목표, 6: 스프린트 리뷰 피드백, 8: 표본 카드의 고칠 점은 기다림을 풀지 않음, 9: 스파이크, 10: 가린 비교의 답은 기다림을 풀지 않음) */
export const STATE_SCHEMA_VERSION = 10;
export const statePath = (root: string) => join(root, DIR, STATE_FILE);

export type Status = "idle" | "running" | "waiting_human" | "done" | "stopped";

export interface State {
  schema_version: number;
  /** 마지막 이벤트를 쓴 하네스 버전 */
  harness: string | null;
  run: string | null;
  agent: "claude" | "codex" | null;
  feature: string | null;
  status: Status;
  task: string | null;
  node: string | null;
  /** 지금 노드 실행의 ID (NR…) */
  node_run: string | null;
  /** 작업 세션 ID. 같은 작업 안에서는 이어 쓰고, 작업이 바뀌면 비운다 */
  session: string | null;
  /**
   * 리뷰 세션 ID (최근 것 몇 개). 작업 세션으로 쓰지 않는다 (2026-11-27 Codex 실제 실행: 리뷰가 실패한 뒤 작업 노드가
   * 리뷰 세션을 이어 써, Codex는 리뷰의 읽기 전용 샌드박스에서 아무것도 고치지 못함). 예전 원장은 N27 node_end의 session이 리뷰 세션이다
   */
  review_sessions?: string[];
  /** Stage 0을 도는 기능 (조각 2). 조각 4부터는 스토리 줄(stories)의 맨 앞이고, 스프린트가 열려 있는 동안은 비어 있다 */
  planning: string | null;
  /** 스토리를 받았고 N04 승인(패킷 0 → 1)을 아직 받지 않은 기능, 받은 순서대로 (조각 4) */
  stories: string[];
  /** N04에서 승인됐고 아직 스프린트에 묶이지 않은 기능 (조각 4) */
  approved: string[];
  /** 지금 스프린트 (조각 4). 묶을 때 열고 끝날 때 닫는다 */
  sprint: string | null;
  sprint_features: string[];
  /** 스프린트의 Stage 1이 끝났나 (N15 승인, 패킷 1 → 2) */
  sprint_planned: boolean;
  /**
   * 제품 목표 (조각 4). none: 받은 적 없음 · asked: PO가 4dd product로 말했고 N00 승인을 아직 받지 않음
   * (스토리의 Stage 0보다 먼저 N00을 돈다) · approved: N00 승인(패킷 product)을 받음
   */
  product: "none" | "asked" | "approved";
  /** 서비스 완성 (조각 4): N44에서 PO가 승인함. PO가 제품 목표를 다시 말하면(4dd product) 풀린다 */
  project_done: boolean;
  /** 아직 돌리지 않은 스파이크 (조각 5 7단계): spike 스토리는 Stage 0·1 없이 임시 폴더에서 돌므로 스토리 줄에 서지 않는다 */
  spikes: string[];
  /** 지금 작업에서 노드별 연속 실패 수. 통과하면 0 */
  fails: Record<string, number>;
  /** 지금 작업의 되돌림 총합 */
  task_backtracks: number;
  /** 사람을 기다리는 이유 */
  waiting: { node: string; task: string | null; reason: string } | null;
  /** 마지막으로 실패한 관문 실행 기록 (다음 차례의 맥락에 붙임) */
  last_gate: string | null;
  done_tasks: string[];
  held_tasks: string[];
  /** 접은 이벤트 수. 원장이 이보다 길면 state.json이 낡은 것이다 */
  events: number;
  updated_at: string | null;
}

export function initialState(): State {
  return {
    schema_version: STATE_SCHEMA_VERSION,
    harness: null,
    run: null,
    agent: null,
    feature: null,
    status: "idle",
    task: null,
    node: null,
    node_run: null,
    session: null,
    planning: null,
    stories: [],
    approved: [],
    sprint: null,
    sprint_features: [],
    sprint_planned: false,
    product: "none",
    project_done: false,
    spikes: [],
    fails: {},
    task_backtracks: 0,
    waiting: null,
    last_gate: null,
    done_tasks: [],
    held_tasks: [],
    events: 0,
    updated_at: null,
  };
}

/** 새 작업으로 넘어갈 때 작업 단위 값을 비운다. */
function enterTask(s: State, task: string): void {
  if (s.task === task) return;
  s.task = task;
  s.session = null;
  s.fails = {};
  s.task_backtracks = 0;
  s.last_gate = null;
}

/** Stage 0의 노드 기록 (작업 없이 기능으로 묶임) */
function enterPlanning(s: State, feature: string): void {
  if (s.planning === feature && s.task === null) return;
  s.planning = feature;
  s.feature = feature;
}

/** 일감(기능, 스프린트)이 바뀔 때 일감 단위 값을 비운다 */
function resetUnit(s: State): void {
  s.session = null;
  s.fails = {};
  s.task_backtracks = 0;
  s.last_gate = null;
}

const without = (xs: string[], x: string) => xs.filter((y) => y !== x);

/** 줄에 선 다른 스토리가 Stage 0을 돌고 있나 (그 사이 들어온 스토리의 N01 기록이 Stage 0을 빼앗지 않게) */
const queuedElsewhere = (s: State, feature: string) => !!s.planning && s.planning !== feature && s.stories.includes(s.planning);

/**
 * Stage 0을 돌 기능: 스프린트가 열려 있지 않을 때 스토리 줄의 맨 앞 (조각 4).
 * 스프린트가 도는 중에 들어온 스토리는 그 스프린트가 끝난 뒤에 Stage 0을 돈다.
 */
function settlePlanning(s: State): void {
  // 스토리 줄 없이 노드 기록만 있는 원장(조각 3까지의 시험 원장)은 그 기능을 승인 전까지 그대로 둔다
  const next = s.sprint ? null : (s.stories[0] ?? (s.planning && !s.approved.includes(s.planning) ? s.planning : null));
  if (next !== s.planning) {
    s.planning = next;
    if (next) s.feature = next;
    // 조각 3까지의 프로젝트(스프린트 없음)에서 작업 중에 스토리가 들어오면 작업의 값은 그대로 둔다
    if (!s.task) resetUnit(s);
  }
}

/** 이벤트 하나를 상태에 접는다. 원래 상태는 바꾸지 않는다. */
export function reduce(prev: State, e: LedgerEvent): State {
  const s: State = structuredClone(prev);
  s.events += 1;
  s.updated_at = e.ts;
  s.harness = e.harness;

  switch (e.type) {
    case "run_start":
      s.run = e.run;
      s.agent = e.agent;
      s.feature = e.feature;
      if (s.status !== "waiting_human") s.status = "running";
      break;
    case "node_start":
      if (e.task) enterTask(s, e.task);
      else if (e.feature && !e.sprint && !queuedElsewhere(s, e.feature)) enterPlanning(s, e.feature);
      s.node = e.node;
      s.node_run = e.id;
      if (e.session && !(s.review_sessions ?? []).includes(e.session)) s.session = e.session;
      break;
    case "node_end": {
      if (e.task) enterTask(s, e.task);
      else if (e.feature && !e.sprint && !queuedElsewhere(s, e.feature)) enterPlanning(s, e.feature);
      const review = e.review_session ?? (e.node === "N27" ? e.session : undefined);
      if (review) s.review_sessions = [...(s.review_sessions ?? []), review].slice(-20);
      else if (e.session && !(s.review_sessions ?? []).includes(e.session)) s.session = e.session;
      if (e.result === "fail") {
        s.fails[e.node] = (s.fails[e.node] ?? 0) + 1;
        s.task_backtracks += 1;
      } else if (e.result === "pass") {
        s.fails[e.node] = 0;
      }
      if (e.task_done && s.task) {
        if (!s.done_tasks.includes(s.task)) s.done_tasks.push(s.task);
        s.task = null;
        s.session = null;
        s.fails = {};
        s.task_backtracks = 0;
        s.last_gate = null;
      }
      break;
    }
    case "gate_run":
      s.last_gate = e.result === "fail" ? e.id : null;
      break;
    case "classify":
      if (e.needs_human && e.cause) {
        s.status = "waiting_human";
        s.waiting = { node: e.node, task: s.task, reason: e.cause };
      }
      // 스프린트 리뷰 피드백의 분류 (조각 4 N33): 새 요구·화면 수정·버그는 다음 스프린트의 스토리로 줄에 선다.
      // 지금 스프린트의 기능이어도 그 스프린트에서 빼지 않는다 (곧 닫히고, 다시 연 기능은 그 뒤 Stage 0부터 돈다)
      if (e.feedback && e.kind && e.kind !== "opinion" && e.feature) {
        s.approved = without(s.approved, e.feature);
        if (!s.stories.includes(e.feature)) s.stories.push(e.feature);
      }
      break;
    case "feedback":
      // PO의 답(이해관계자 말고)이 오면 스프린트 리뷰의 기다림을 푼다. 그다음 4dd run이 분류 세션을 돌린다
      // 표본 카드의 고칠 점(조각 5 6단계)은 스프린트 리뷰의 답이 아니다
      if (e.by !== "stakeholder" && !e.sample && s.waiting?.node === e.node && s.sprint === e.sprint) {
        s.waiting = null;
        s.status = "idle";
      }
      break;
    case "await_human":
      s.status = "waiting_human";
      s.waiting = { node: e.node, task: e.task, reason: e.reason };
      break;
    case "packet":
      if (e.boundary === "product") {
        // N00 승인: 제품 목표와 완성 조건이 정해짐. 줄에 선 스토리가 있으면 그 Stage 0으로 이어 간다
        s.product = "approved";
        if (!s.task) resetUnit(s);
      } else if (!e.feature) {
        break;
      } else if (e.boundary === "0-1" && !s.task) {
        // N04 승인: 스토리 줄에서 빼고 스프린트를 기다리는 기능에 넣는다 (Stage 2에서 돌아온 작업의 재승인은 빼고)
        s.stories = without(s.stories, e.feature);
        if (!s.approved.includes(e.feature) && !s.sprint_features.includes(e.feature)) s.approved.push(e.feature);
        if (s.planning === e.feature) resetUnit(s);
      } else if (e.boundary === "1-2") {
        if (e.sprint && e.sprint === s.sprint) {
          // N15 승인: 스프린트의 Stage 1이 끝남
          s.sprint_planned = true;
          resetUnit(s);
        } else if (!e.sprint) {
          // 조각 3까지의 패킷(기능 하나의 Stage 1)이나 4dd init이 남긴 패킷: 그 기능을 닫는다
          for (const f of e.features ?? [e.feature]) s.approved = without(s.approved, f);
          if (s.planning === e.feature) {
            s.stories = without(s.stories, e.feature);
            resetUnit(s);
          }
        }
      }
      break;
    case "sprint":
      if (e.action === "start") {
        s.sprint = e.id;
        s.sprint_features = [...e.features];
        s.sprint_planned = false;
        s.approved = s.approved.filter((f) => !e.features.includes(f));
        s.task = null;
        resetUnit(s);
      } else if (e.action === "drop" && e.id === s.sprint) {
        s.sprint_features = s.sprint_features.filter((f) => !e.features.includes(f));
      } else if (e.action === "end" && e.id === s.sprint) {
        s.sprint = null;
        s.sprint_features = [];
        s.sprint_planned = false;
        resetUnit(s);
      } else if (e.action === "retro" && !s.sprint) {
        // 끝난 스프린트의 회고를 다시 함 (조각 5 9단계): 그 스프린트를 다시 열고 백로그를 마친 상태로 둔다
        s.sprint = e.id;
        s.sprint_features = [...e.features];
        s.sprint_planned = true;
        s.task = null;
        resetUnit(s);
      }
      break;
    case "review":
      break;
    case "human":
      // PO가 아닌 사람의 의견 (조각 4 7단계)과 가린 비교의 답 (조각 6): 남기기만 하고 기다림이나 횟수를 바꾸지 않는다
      // (조각 6 9단계에서 찾음: 가린 비교 답이 N04 대기를 풀어 「도는 중」으로 보였음)
      if (e.kind === "opinion" || e.kind === "blind") break;
      if (e.kind === "product") {
        // 제품 목표를 받음 (조각 4): 지금 하던 작업·스프린트가 끝나면 스토리의 Stage 0보다 먼저 N00을 돈다.
        // N00이 검토를 기다리던 중에 새로 말하면 그 대기를 풀고 새 말로 다시 쓴다
        s.product = "asked";
        s.project_done = false;
        if (s.waiting?.node === e.node) {
          s.waiting = null;
          s.status = "idle";
        }
        break;
      }
      if (e.kind === "story") {
        // 스토리: 스토리 줄 끝에 넣는다 (조각 4). 다시 받은 스토리(N01·N12가 기다림)는 그 기능의 대기를 푼다
        const f = e.feature;
        if (!f) break;
        // 스파이크 (조각 5 7단계): 스토리 줄에 서지 않고, 다음 4dd run이 임시 폴더에서 돌린다. 하던 일과 기다림을 바꾸지 않는다
        if (e.profile === "spike") {
          s.spikes = [...(s.spikes ?? []).filter((x) => x !== f), f];
          break;
        }
        const retold = s.waiting !== null && (s.waiting.node === "N01" || s.waiting.node === "N12") && (s.planning === f || s.sprint_features.includes(f));
        s.approved = without(s.approved, f);
        if (s.sprint_features.includes(f)) s.sprint_features = without(s.sprint_features, f);
        if (!s.stories.includes(f)) s.stories.push(f);
        if (retold || (!s.task && !s.planning && !s.sprint)) {
          s.task = null;
          s.node = e.node;
          resetUnit(s);
          s.status = "idle";
          s.waiting = null;
        }
        break;
      }
      if (e.kind === "hold") {
        if (e.task && !s.held_tasks.includes(e.task)) s.held_tasks.push(e.task);
        // 작업 없이 Stage 0을 돌던 기능을 보류하면 그 스토리를 내려놓는다. 스프린트의 Stage 1이면 그 기능이 스프린트에서 빠진다 (조각 4)
        if (!e.task && e.feature) {
          if (s.planning === e.feature) s.planning = null;
          s.stories = without(s.stories, e.feature);
          s.approved = without(s.approved, e.feature);
          s.sprint_features = without(s.sprint_features, e.feature);
        } else if (!e.task && s.planning) {
          s.stories = without(s.stories, s.planning);
          s.planning = null;
        }
        s.task = null;
        s.node = null;
        s.node_run = null;
        s.session = null;
        s.fails = {};
        s.task_backtracks = 0;
        s.last_gate = null;
        s.status = "idle";
      } else {
        // 사람이 승인하거나 힌트를 주면 그 노드와 작업의 횟수를 새로 준다.
        s.fails[e.node] = 0;
        s.task_backtracks = 0;
        s.status = "running";
      }
      s.waiting = null;
      break;
    case "run_end":
      if (e.reason === "done") s.status = "done";
      else if (e.reason === "wait_human") s.status = "waiting_human";
      else if (e.reason === "paused") s.status = "idle";
      else s.status = "stopped";
      break;
    case "project_done":
      s.project_done = true;
      break;
    case "spike":
      s.spikes = (s.spikes ?? []).filter((x) => x !== e.feature);
      break;
    case "hook_run":
    case "commit":
    case "replay":
    case "sample":
      break;
  }
  settlePlanning(s);
  return s;
}

export function rebuildState(events: LedgerEvent[]): State {
  return events.reduce(reduce, initialState());
}

/** state.json을 통째로 바꿔 쓴다. 임시 파일에 쓰고 이름을 바꿔서, 쓰다 끊겨도 반쪽 파일이 남지 않게 한다. */
export function writeState(root: string, state: State): void {
  mkdirSync(join(root, DIR), { recursive: true });
  const tmp = statePath(root) + ".tmp";
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  renameSync(tmp, statePath(root));
}

export interface LoadResult {
  state: State;
  /** state.json을 원장에서 다시 만들었는지 */
  rebuilt: boolean;
  warnings: string[];
}

/** 상태를 읽는다. state.json이 없거나, 형식이 다르거나, 원장보다 낡았으면 원장에서 다시 만들어 저장한다. */
export function loadState(root: string): LoadResult {
  const { events, warnings } = readEvents(root);
  const file = statePath(root);
  if (existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as State;
      if (saved.schema_version === STATE_SCHEMA_VERSION && saved.events === events.length) {
        return { state: saved, rebuilt: false, warnings };
      }
    } catch {
      // 깨진 state.json은 원장에서 다시 만든다.
    }
  }
  const state = rebuildState(events);
  if (events.length > 0) writeState(root, state);
  return { state, rebuilt: true, warnings };
}
