// PO 창구가 부르는 사람 명령 (조각 2 명세 「PO 창구」, 「승인과 되돌림」, 「승인을 지키는 겹」)
//
//   4dd product N00: PO가 말한 만들 서비스를 그대로 남긴다. 스토리의 Stage 0보다 먼저 N00이 제품 목표와 완성 조건을 쓴다 (조각 4)
//   4dd story   N01: PO의 말을 그대로 story.md로 남기고 그 기능의 Stage 0을 시작한다
//   4dd review  기다리는 승인(N04, N15)의 검토 페이지를 만들고 무엇을 보여 줬는지 해시로 남긴다
//   4dd human approve|reject --review RV…  PO의 답을 그대로 남긴다. 승인은 검토 해시가 지금 파일과 같을 때만
//   4dd feedback --review RV…   스프린트 리뷰(N33)에서 PO와 이해관계자의 말을 그대로 남긴다. PO의 답이 오면 분류 세션이 나눈다 (조각 4)
//
// 하네스가 띄운 작업 세션(FOURDD_NODE가 있음)에서는 아무것도 하지 않는다. 승인을 에이전트가 남길 수 없게 하기 위해서다.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { HUMAN_DIR } from "./context.ts";
import { git } from "./git.ts";
import { addLearningCandidate } from "./human.ts";
import { appendEvent, DIR, FEATURE_NAME, nextId, readEvents, type LedgerEvent } from "./ledger.ts";
import { computeBaseline, writeBaseline } from "./lock.ts";
import { allowedCauses, approvalNode, getNode, isProductNode, loadNodes, type Cause, type NodeSet } from "./nodes.ts";
import { combinedHash, featureIds, featureOfTask, featurePath, hashFiles, openQuestions, readText, reviewFilesFor, sha256, SPRINT_FILE, type StoryType } from "./plan.ts";
import { featureTitle, renderReviewPage } from "./review.ts";
import { PRODUCT_FILE, hasProduct, readProduct } from "./product.ts";
import { demoFile, openBugs, serviceComplete, sideFile, sprintProgress, verifyFile } from "./sprintreview.ts";
import { retroFile } from "./retro.ts";
import { reopening } from "./feedback.ts";
import { sprintTag } from "./route.ts";
import { loadState, type State } from "./state.ts";
import { parseTasks } from "./trace.ts";

export const REVIEW_DIR = `${DIR}/review`;

export class PoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PoError";
  }
}

export interface Speaker {
  /** po: PO의 말을 창구가 옮김 · dev: 개발자가 직접 · script: 각본 PO */
  by?: "po" | "dev" | "script";
  channel?: "chat" | "terminal";
  /** 기능의 작업 유형 (조각 3, 4dd story --type). 프로젝트가 「기능 단위」일 때 씀 */
  type?: StoryType;
}

/** 하네스가 띄운 세션에서는 사람 명령을 쓰지 않는다 (승인을 지키는 겹: 사람 명령의 세션 검사) */
function refuseInSession(env: NodeJS.ProcessEnv = process.env): void {
  if (env.FOURDD_NODE) throw new PoError(`하네스가 띄운 세션(${env.FOURDD_NODE})에서는 사람 명령을 쓸 수 없습니다. 승인과 되돌림은 PO 창구만 남깁니다`);
}

function saveText(root: string, id: string, text: string): string {
  mkdirSync(join(root, HUMAN_DIR), { recursive: true });
  writeFileSync(join(root, HUMAN_DIR, `${id}.md`), text.trim() + "\n");
  return sha256(text.trim()).slice(0, 12);
}

/** feature: 제품 목표(N00)의 커밋이면 null */
function commit(root: string, node: string, feature: string | null, subject: string, trailers: string[]): string {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "--allow-empty", "-m", [subject, "", `4DD-Node: ${node}`, ...trailers].join("\n")], { FOURDD_NODE: node, ...(feature ? { FOURDD_FEATURE: feature } : {}) });
  return git(root, ["rev-parse", "HEAD"]).trim();
}

interface Waiting {
  node: string;
  /** 스프린트의 검토(N15)면 첫 기능. 제품 목표의 검토(N00)면 없음 */
  feature: string | null;
  task: string | null;
  /** 스프린트의 검토면 그 스프린트와 기능 모두 (조각 4) */
  sprint?: string;
  features?: string[];
}

/** 지금 기다리는 승인의 노드와 기능 */
function waitingReview(root: string, nodes: NodeSet, state: State): Waiting {
  if (state.status !== "waiting_human" || state.waiting?.reason !== "review") {
    throw new PoError(`검토 승인을 기다리는 중이 아닙니다 (상태: ${state.status}${state.waiting ? `, ${state.waiting.node}에서 ${state.waiting.reason}` : ""})`);
  }
  const node = state.waiting.node;
  if (!getNode(nodes, node).approve && !getNode(nodes, node).answer) throw new PoError(`${node}는 사람 승인 노드가 아닙니다`);
  const task = state.waiting.task ?? state.task;
  if (isProductNode(nodes, node)) return { node, feature: null, task: null };
  // 스프린트 리뷰 (조각 4 N33): 스프린트의 기능 모두를 한 장에. 승인이 아니라 PO의 답(4dd feedback)을 받는다
  if (getNode(nodes, node).answer && state.sprint) return { node, feature: null, task: null, sprint: state.sprint, features: [...state.sprint_features] };
  const sprint = !task ? sprintTag(state, nodes, node) : undefined;
  if (sprint) {
    if (!state.sprint_features.length) throw new PoError(`${sprint} 스프린트에 기능이 없습니다`);
    return { node, feature: state.sprint_features[0], task, sprint, features: [...state.sprint_features] };
  }
  const feature = state.planning ?? (task ? featureOfTask(root, task) : null) ?? state.feature;
  if (!feature) throw new PoError("어느 기능의 승인인지 모릅니다");
  return { node, feature, task };
}

// ---------------------------------------------------------------- 4dd product (N00, 조각 4)

/** 제품 목표가 아직 없으면 스토리를 받기 전에 먼저 받는다 (조각 4 명세: N00은 첫 스토리의 N01보다 먼저) */
export function tellProduct(root: string, text: string, who: Speaker = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  if (!text.trim()) throw new PoError("만들 서비스를 적은 PO의 말이 필요합니다");
  const nodes = loadNodes();
  const H = nodes.version;
  const node = approvalNode(nodes, "product");
  if (!node) throw new PoError("노드 정의에 제품 목표 노드(approve.packet: product)가 없습니다");
  // 다른 승인을 기다리는 중이어도 받는다. 그 답을 받고 하던 일이 끝나면 N00을 돈다
  const { events } = readEvents(root);
  const id = nextId(events, "HU");
  const hash = saveText(root, id, text);
  appendEvent(root, H, { type: "human", id, node, task: null, kind: "product", text_hash: hash, by: who.by ?? "po", channel: who.channel ?? "chat" });
  const sha = commit(root, node, null, `${node}: 제품 목표 (${id})`, [`4DD-Human: ${id}`]);
  appendEvent(root, H, { type: "commit", sha, node, task: null });
  const after = loadState(root).state;
  const change = hasProduct(root) ? "제품 목표를 바꾸는 말로 받았습니다" : "만들 서비스를 받았습니다";
  const when = after.task ? `지금 작업 ${after.task}이 끝난 뒤` : after.sprint ? `${after.sprint} 스프린트가 끝난 뒤` : "4dd run으로 바로";
  return `${id} ${change}. ${when} 제품 목표와 완성 조건(N00)을 쓰고 PO 승인을 받습니다. 스토리는 그 뒤에 스펙(N02)부터 진행합니다`;
}

// ---------------------------------------------------------------- 4dd story (N01)

export function tellStory(root: string, feature: string, text: string, who: Speaker = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  const nodes = loadNodes();
  const H = nodes.version;
  if (!FEATURE_NAME.test(feature)) throw new PoError(`기능 이름은 영문 소문자, 숫자, -만 씁니다 (예: password-reset): ${feature}`);
  if (!text.trim()) throw new PoError("스토리 글이 필요합니다");
  const { state } = loadState(root);
  // 조각 4: 제품 목표가 없으면 먼저 받는다 (4dd product가 N00을 시작함)
  if (state.product === "none" && !hasProduct(root)) throw new PoError(`제품 목표가 아직 없습니다 (${PRODUCT_FILE}). 먼저 PO가 만들 서비스를 4dd product "<PO의 말>"로 넘깁니다`);
  // 조각 4: 서비스 완성 뒤에는 스토리를 받지 않는다. 새로 바라는 것은 제품 목표와 완성 조건부터 다시 정한다
  if (state.project_done) throw new PoError(`서비스를 완성했습니다. 새로 바라는 것은 4dd product "<PO의 말>"로 제품 목표와 완성 조건부터 다시 정합니다`);
  // 다시 받는 스토리: N01이 기다리는 Stage 0의 기능, 또는 스프린트의 N12가 준비 안 됨으로 멈춘 기능
  const waitingN12 = state.status === "waiting_human" && state.waiting?.node === "N12" && state.sprint_features.includes(feature);
  const retell = (state.status === "waiting_human" && state.waiting?.node === "N01" && state.planning === feature) || waitingN12;
  // 조각 4: 스프린트 리뷰가 다시 연 기능(화면 수정·버그)을 PO가 N04에서 보류했으면, 같은 기능 이름의 스토리로 다시 받는다 (열린 버그가 완성을 막지 않게)
  const { events: before } = readEvents(root);
  const queued = state.stories.includes(feature) || state.approved.includes(feature) || state.sprint_features.includes(feature);
  const retake = !retell && !queued && !!reopening(before, feature);
  if (!retell && !retake) {
    // 조각 4: 스토리는 여러 개를 줄 세워 받는다. 지금 도는 일(다른 기능의 Stage 0, 스프린트)을 건드리지 않고, 차례가 오면 Stage 0을 돈다
    if (state.stories.includes(feature) || state.approved.includes(feature) || state.sprint_features.includes(feature)) throw new PoError(`이미 받은 스토리입니다: ${feature}`);
    if (readText(root, featurePath(feature, "spec.md")) !== null) throw new PoError(`이미 있는 기능입니다: specs/${feature}/. 새 기능 이름을 정합니다`);
  }
  const { events } = readEvents(root);
  const id = nextId(events, "HU");
  const runId = nextId(events, "NR");
  // 작업 유형: 프로젝트가 「기능 단위」면 기능마다 정해 story.md 머리에 남긴다(없으면 backend). 아니면 프로젝트 유형과 같아야 함
  const projectType = loadConfig(root).work_type;
  if (who.type && projectType !== "feature" && who.type !== projectType) throw new PoError(`이 프로젝트의 작업 유형은 ${projectType}입니다. 기능마다 유형을 정하려면 4dd.config.yaml의 work_type이 feature여야 합니다`);
  const typeLine = projectType === "feature" ? `작업 유형: ${who.type ?? "backend"}\n\n` : "";
  mkdirSync(join(root, "specs", feature), { recursive: true });
  if (retake) {
    // 다시 받은 스토리: 다시 연 스토리 아래에 덧붙인다 (기능 폴더와 작업 유형은 그대로)
    const prev = readText(root, featurePath(feature, "story.md")) ?? `# 스토리: ${feature}\n`;
    writeFileSync(join(root, featurePath(feature, "story.md")), `${prev.trimEnd()}\n\n## 다시 받은 스토리 (${id})\n${text.trim()}\n`);
  } else writeFileSync(join(root, featurePath(feature, "story.md")), `# 스토리: ${feature} (${id})\n\n${typeLine}${text.trim()}\n`);
  const hash = saveText(root, id, text);
  appendEvent(root, H, { type: "node_start", id: runId, node: "N01", task: null, feature, session: null });
  appendEvent(root, H, { type: "node_end", id: runId, node: "N01", task: null, feature, result: "pass", minutes: 0 });
  appendEvent(root, H, { type: "human", id, node: "N01", task: null, kind: "story", feature, text_hash: hash, by: who.by ?? "po", channel: who.channel ?? "chat" });
  // story.md는 잠긴 경로(specs/**)라, 기준 해시를 새로 적고 함께 커밋한다
  writeBaseline(root, computeBaseline(root, loadConfig(root)));
  const sha = commit(root, "N01", feature, `N01: 스토리 (${feature})`, [`4DD-Human: ${id}`]);
  appendEvent(root, H, { type: "commit", sha, node: "N01", task: null });
  loadState(root);
  const after = loadState(root).state;
  if (after.product === "asked") return `${id} 스토리를 받았습니다: specs/${feature}/story.md. 제품 목표(N00)가 승인된 뒤 스펙(N02)부터 진행합니다`;
  if (after.planning === feature) return `${id} 스토리를 받았습니다: specs/${feature}/story.md. 4dd run으로 스펙(N02)부터 진행합니다`;
  const ahead = after.stories.indexOf(feature);
  const where = after.sprint ? `${after.sprint} 스프린트가 끝난 뒤` : `앞의 스토리 ${ahead}개 다음에`;
  return `${id} 스토리를 받았습니다: specs/${feature}/story.md. ${where} 스펙(N02)부터 진행합니다 (스프린트에 함께 묶임)`;
}

// ---------------------------------------------------------------- 4dd review

export interface ReviewBuilt {
  id: string;
  node: string;
  /** 제품 목표의 검토(N00)면 없음 */
  feature: string | null;
  file: string;
  title: string;
  hash: string;
}

export function buildReview(root: string, env: NodeJS.ProcessEnv = process.env): ReviewBuilt {
  refuseInSession(env);
  const nodes = loadNodes();
  const { state } = loadState(root);
  const w = waitingReview(root, nodes, state);
  const node = getNode(nodes, w.node);
  const { events } = readEvents(root);
  const id = nextId(events, "RV");
  const features = w.features ?? (w.feature ? [w.feature] : []);
  // 제품 목표의 검토(N00)는 product.md 하나를 보여 주고 고정한다 (조각 4). 스프린트 리뷰(N33)는 완성 조건, 기능의 스펙, 시연·판정 결과
  const done = node.approve?.packet === "done" && !!w.sprint;
  const review = node.answer && w.sprint
    ? [PRODUCT_FILE, ...features.map((f) => featurePath(f, "spec.md")), demoFile(w.sprint), verifyFile(w.sprint), ...(existsSync(join(root, sideFile(w.sprint))) ? [sideFile(w.sprint)] : [])]
    : done
      ? [PRODUCT_FILE, retroFile(w.sprint!)]
      : null;
  const files = hashFiles(root, review ?? (w.feature === null ? [PRODUCT_FILE] : features.flatMap((f) => reviewFilesFor(root, f, node.review ?? []))));
  const hash = combinedHash(files);
  const html = renderReviewPage({ root, node, feature: w.feature, features, sprint: w.sprint, id, hash, files, events });
  mkdirSync(join(root, REVIEW_DIR), { recursive: true });
  const file = `${REVIEW_DIR}/${id}.html`;
  writeFileSync(join(root, file), html, "utf8");
  appendEvent(root, nodes.version, { type: "review", id, action: "built", node: w.node, task: w.task, ...(w.feature ? { feature: w.feature } : {}), ...(w.sprint ? { sprint: w.sprint, features } : {}), files, hash });
  const title = node.answer && w.sprint ? `${w.sprint} 스프린트 리뷰` : done ? "서비스 완성 검토" : w.sprint ? `${w.sprint} 스프린트 검토` : w.feature ? `${featureTitle(root, w.feature)} 검토` : "제품 목표 검토";
  return { id, node: w.node, feature: w.feature, file, title, hash };
}

type ReviewEvent = Extract<LedgerEvent, { type: "review" }>;

function lastBuilt(events: LedgerEvent[], node?: string): ReviewEvent | undefined {
  return events.filter((e): e is ReviewEvent => e.type === "review" && e.action === "built" && (!node || e.node === node)).at(-1);
}

/** 검토 페이지를 아티팩트로 게시한 주소를 남긴다 (사람 대기 시간을 재는 시작점) */
export function recordPublished(root: string, url: string, reviewId?: string, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  const nodes = loadNodes();
  const { events } = readEvents(root);
  const built = reviewId ? events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId) : lastBuilt(events);
  if (!built) throw new PoError(reviewId ? `검토 페이지 ${reviewId}가 없습니다` : "만든 검토 페이지가 없습니다. 4dd review로 먼저 만듭니다");
  appendEvent(root, nodes.version, { type: "review", id: built.id, action: "published", node: built.node, task: built.task, ...(built.feature ? { feature: built.feature } : {}), ...(built.sprint ? { sprint: built.sprint, features: built.features } : {}), files: built.files, hash: built.hash, url });
  return `${built.id} 게시 주소를 남겼습니다: ${url}`;
}

// ---------------------------------------------------------------- 4dd human approve|reject --review

function checkReview(root: string, nodes: NodeSet, reviewId: string): Waiting & { review: ReviewEvent } {
  const { state } = loadState(root);
  const w = waitingReview(root, nodes, state);
  const { events } = readEvents(root);
  const review = events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId);
  if (!review) throw new PoError(`검토 페이지 ${reviewId}가 없습니다`);
  if (review.node !== w.node) throw new PoError(`${reviewId}는 ${review.node}의 검토 페이지입니다. 지금 기다리는 승인은 ${w.node}입니다`);
  const latest = lastBuilt(events, w.node);
  if (latest && latest.id !== reviewId) throw new PoError(`${reviewId}보다 새 검토 페이지 ${latest.id}가 있습니다. PO가 본 최신 페이지로 답합니다`);
  return { ...w, review };
}

export function approveReview(root: string, reviewId: string, quote: string, who: Speaker = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  if (!quote.trim()) throw new PoError("PO의 말을 그대로 남겨야 합니다 (--quote \"…\")");
  const nodes = loadNodes();
  const H = nodes.version;
  const { review, node, feature, task, sprint, features } = checkReview(root, nodes, reviewId);
  const def = getNode(nodes, node);
  if (def.answer) throw new PoError(`${reviewId}는 스프린트 리뷰 페이지입니다. 승인하지 않고 PO의 답을 4dd feedback --review ${reviewId} --quote "<PO의 말>"로 남깁니다`);
  // 검토 해시: PO가 본 것과 승인되는 것이 같아야 한다
  const now = combinedHash(hashFiles(root, review.files.map((f) => f.path)));
  if (now !== review.hash) {
    const changed = review.files.filter((f) => hashFiles(root, [f.path])[0].hash !== f.hash).map((f) => f.path);
    throw new PoError(`검토 페이지를 보낸 뒤 파일이 바뀌었습니다: ${changed.join(", ")}. 4dd review로 새 페이지를 만들어 다시 받습니다`);
  }
  if (def.approve?.requires.includes("no_open_questions")) {
    if (feature === null) {
      const q = readProduct(root)?.questions ?? [];
      if (q.length) throw new PoError(`제품 목표에 답하지 않은 물을 것이 ${q.length}개 있어 승인할 수 없습니다. PO의 답을 4dd human reject --quote로 넘겨 제품 목표를 고칩니다`);
    } else {
      const q = openQuestions(readText(root, featurePath(feature, "spec.md")) ?? "");
      if (q.length) throw new PoError(`스펙에 답하지 않은 물을 것이 ${q.length}개 있어 승인할 수 없습니다. PO의 답을 4dd human reject --cause spec_ambiguous로 넘겨 스펙을 고칩니다`);
    }
  }
  const { events } = readEvents(root);
  const id = nextId(events, "HU");
  if (def.approve?.packet === "done" && sprint) {
    // 서비스 완성 (조각 4 N44): 그 스프린트의 진행도가 완성 조건을 모두 채웠고 열린 버그가 없어야 한다
    if (!serviceComplete(events, sprint) || openBugs(events).length) throw new PoError(`${sprint} 스프린트는 완성 조건을 모두 채우지 못했거나 열린 버그가 있어 서비스 완성을 승인할 수 없습니다`);
    const filled = sprintProgress(events, sprint)!.filled;
    const hash = saveText(root, id, quote);
    appendEvent(root, H, { type: "human", id, node, task: null, kind: "approve", sprint, review: reviewId, by: who.by ?? "po", channel: who.channel ?? "chat", text_hash: hash });
    const pk = nextId(readEvents(root).events, "PK");
    appendEvent(root, H, { type: "packet", id: pk, boundary: "done", sprint, files: review.files, refs: filled, review: reviewId });
    appendEvent(root, H, { type: "project_done", sprint, filled, review: reviewId });
    const sha = commit(root, node, null, `${node}: 서비스 완성 (${sprint}, ${reviewId})`, [`4DD-Human: ${id}`, `4DD-Review: ${reviewId}`, `4DD-Packet: ${pk}`]);
    appendEvent(root, H, { type: "commit", sha, node, task: null });
    loadState(root);
    return `${id} 서비스 완성을 남겼습니다 (${reviewId}, 패킷 done ${pk}, 완성 조건 ${filled.join(", ")}). 4dd run은 스프린트를 닫고 「서비스 완성」으로 멈춥니다`;
  }
  const hash = saveText(root, id, quote);
  if (feature === null) {
    // 제품 목표 (조각 4): 패킷 product 하나가 product.md와 완성 조건 ID를 고정한다
    appendEvent(root, H, { type: "human", id, node, task: null, kind: "approve", review: reviewId, by: who.by ?? "po", channel: who.channel ?? "chat", text_hash: hash });
    const pk = nextId(readEvents(root).events, "PK");
    appendEvent(root, H, { type: "packet", id: pk, boundary: "product", files: review.files, refs: (readProduct(root)?.conditions ?? []).map((c) => c.id), review: reviewId });
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    const sha = commit(root, node, null, `${node}: 승인 (제품 목표, ${reviewId})`, [`4DD-Human: ${id}`, `4DD-Review: ${reviewId}`, `4DD-Packet: ${pk}`]);
    appendEvent(root, H, { type: "commit", sha, node, task: null });
    loadState(root);
    return `${id} 승인을 남겼습니다 (${reviewId}, 패킷 product ${pk}). 4dd run으로 이어 갑니다`;
  }
  appendEvent(root, H, { type: "human", id, node, task, kind: "approve", ...(sprint ? { sprint } : { feature }), review: reviewId, by: who.by ?? "po", channel: who.channel ?? "chat", text_hash: hash });
  // 스프린트의 패킷 1 → 2는 기능마다 하나씩, 그 기능의 파일과 스프린트 파일을 고정한다 (조각 4)
  const pks: string[] = [];
  for (const f of features ?? [feature]) {
    const ids = featureIds(root, f);
    const tasks = def.approve!.packet === "1-2" ? parseTasks(readText(root, featurePath(f, "tasks.md")) ?? "", "tasks.md").tasks.map((t) => t.id) : [];
    const files = sprint ? review.files.filter((x) => x.path.startsWith(`specs/${f}/`) || x.path === SPRINT_FILE) : review.files;
    const pk = nextId(readEvents(root).events, "PK");
    appendEvent(root, H, { type: "packet", id: pk, boundary: def.approve!.packet, feature: f, ...(sprint ? { sprint } : {}), files, refs: [...ids.R, ...ids.S, ...tasks], review: reviewId });
    pks.push(pk);
  }
  const pk = pks.join(",");
  writeBaseline(root, computeBaseline(root, loadConfig(root)));
  const sha = commit(root, node, feature, `${node}: 승인 (${sprint ?? feature}, ${reviewId})`, [...(task ? [`4DD-Task: ${task}`] : []), `4DD-Human: ${id}`, `4DD-Review: ${reviewId}`, `4DD-Packet: ${pk}`]);
  appendEvent(root, H, { type: "commit", sha, node, task });
  loadState(root);
  return `${id} 승인을 남겼습니다 (${reviewId}, 패킷 ${def.approve!.packet} ${pk}). 4dd run으로 이어 갑니다`;
}

export interface RejectOptions extends Speaker {
  cause?: Cause;
  to?: string;
  /** 스프린트의 검토(N15)를 기능마다 도는 노드(N13, N14)로 되돌릴 때 고칠 기능 (조각 4). 기능이 하나면 생략 */
  feature?: string;
}

export function rejectReview(root: string, reviewId: string, quote: string, opts: RejectOptions = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  if (!quote.trim()) throw new PoError("PO의 말을 그대로 남겨야 합니다 (--quote \"…\")");
  const nodes = loadNodes();
  const H = nodes.version;
  const { node, feature, task, sprint, features } = checkReview(root, nodes, reviewId);
  const def = getNode(nodes, node);
  if (def.approve?.packet === "done" && sprint) {
    // 서비스 완성을 미룸 (조각 4 N44): 스프린트를 닫고 다음 스프린트의 스토리를 기다린다. PO의 말은 그대로 남긴다
    const { events } = readEvents(root);
    const id = nextId(events, "HU");
    const hash = saveText(root, id, quote);
    appendEvent(root, H, { type: "human", id, node, task: null, kind: "reject", sprint, review: reviewId, by: opts.by ?? "po", channel: opts.channel ?? "chat", text_hash: hash });
    const sha = commit(root, node, null, `${node}: 서비스 완성을 미룸 (${sprint}, ${reviewId})`, [`4DD-Human: ${id}`, `4DD-Review: ${reviewId}`]);
    appendEvent(root, H, { type: "commit", sha, node, task: null });
    loadState(root);
    return `${id} 서비스 완성을 미뤘습니다 (${reviewId}). 4dd run이 스프린트를 닫습니다. 바라는 것을 4dd story로 넘기면 다음 스프린트로 이어 갑니다`;
  }
  if (def.answer) throw new PoError(`${reviewId}는 스프린트 리뷰 페이지입니다. 되돌리지 않고 고칠 점을 4dd feedback --review ${reviewId} --quote "<PO의 말>"로 남기면 다음 스프린트의 스토리가 됩니다`);
  // 스프린트의 검토를 기능마다 도는 노드로 되돌리면 어느 기능인지 정한다
  const perFeature = !!sprint && !!opts.to && nodes.nodes[opts.to]?.unit !== "sprint";
  if (perFeature && opts.feature && !features!.includes(opts.feature)) throw new PoError(`${opts.feature}는 ${sprint} 스프린트의 기능이 아닙니다: ${features!.join(", ")}`);
  if (perFeature && !opts.feature && features!.length > 1) throw new PoError(`${opts.to}로 되돌릴 기능을 고릅니다: ${features!.join(", ")} (--feature)`);
  const target = perFeature ? (opts.feature ?? features![0]) : undefined;
  // 고칠 노드가 하나뿐이면(N00 → N00) --to 없이 그 노드로
  if (!opts.to && def.kind === "work" && def.on_reject?.length === 1) opts = { ...opts, to: def.on_reject[0] };
  if (def.kind === "decision") {
    const causes = allowedCauses(nodes, node);
    if (!opts.cause || !causes.includes(opts.cause)) throw new PoError(`${node}에서 되돌릴 때는 원인을 고릅니다: ${causes.join(", ")} (--cause)`);
  } else if (!opts.to || !(def.on_reject ?? []).includes(opts.to)) {
    throw new PoError(`${node}에서 되돌릴 때는 고칠 노드를 고릅니다: ${(def.on_reject ?? []).join(", ")} (--to)`);
  }
  const { events } = readEvents(root);
  const id = nextId(events, "HU");
  const hash = saveText(root, id, quote);
  appendEvent(root, H, {
    type: "human",
    id,
    node,
    task,
    kind: "reject",
    ...(sprint ? { sprint, ...(target ? { feature: target } : {}) } : feature ? { feature } : {}),
    review: reviewId,
    by: opts.by ?? "po",
    channel: opts.channel ?? "chat",
    text_hash: hash,
    ...(opts.cause ? { cause: opts.cause } : {}),
    ...(opts.to ? { to: opts.to } : {}),
  });
  // PO의 말도 학습 후보 (조각 2 정한 것): 같은 종류의 되돌림이 반복되면 지시문 「주의점」 후보가 된다
  const lid = opts.by === "script" ? null : addLearningCandidate(root, H, quote, [reviewId, id], node);
  const sha = commit(root, node, target ?? feature, `${node}: 되돌림 (${sprint ?? feature ?? "제품 목표"}, ${reviewId})`, [...(task ? [`4DD-Task: ${task}`] : []), `4DD-Human: ${id}`, `4DD-Review: ${reviewId}`]);
  appendEvent(root, H, { type: "commit", sha, node, task });
  loadState(root);
  const where = opts.cause ? `${opts.cause}로 스펙부터` : feature === null ? "제품 목표를 다시" : `${opts.to}${target ? ` (${target})` : ""}부터`;
  return `${id} 되돌림을 남겼습니다 (${where}). PO의 말이 다음 차례의 힌트가 됩니다${lid ? `. 학습 후보 ${lid}로 더했습니다` : ""}. 4dd run으로 이어 갑니다`;
}

// ---------------------------------------------------------------- 4dd feedback (N33, 조각 4)

export interface FeedbackOptions {
  /** po: PO의 답 (스프린트 리뷰의 기다림을 풂) · stakeholder: 이해관계자 · script: 각본 PO */
  by?: "po" | "stakeholder" | "script";
  /** 보낸 사람 이름 (원장에는 해시만) */
  who?: string;
  /** 어느 카드에 단 말인가 (R4, S5, T6, P1) */
  on?: string;
  /** PO가 「채움」이라고 한 완성 조건 (확인 방법이 PO인 것) */
  fills?: string[];
  channel?: "chat" | "terminal";
}

/**
 * 스프린트 리뷰 피드백을 그대로 남긴다. 그 스프린트의 리뷰 페이지(N33)에 단 말만, 그 스프린트의 리뷰가 끝나기 전에만 받는다.
 * PO의 답은 최신 페이지에, 「의견 없음」도 답이다. 「채움」은 PO만 할 수 있고 확인 방법이 PO인 완성 조건만이다
 */
export function recordFeedback(root: string, reviewId: string, quote: string, opts: FeedbackOptions = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  if (!quote.trim()) throw new PoError("PO나 이해관계자의 말을 그대로 남겨야 합니다 (--quote \"…\"). 할 말이 없으면 「의견 없음」도 답입니다");
  const nodes = loadNodes();
  const H = nodes.version;
  const { state } = loadState(root);
  const { events } = readEvents(root);
  const by = opts.by ?? "po";
  const review = events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId);
  if (!review) throw new PoError(`검토 페이지 ${reviewId}가 없습니다`);
  if (!getNode(nodes, review.node).answer || !review.sprint) throw new PoError(`${reviewId}는 스프린트 리뷰 페이지가 아닙니다 (${review.node}). 승인과 되돌림은 4dd human approve|reject로 남깁니다`);
  if (review.sprint !== state.sprint || !state.sprint_planned) throw new PoError(`${review.sprint} 스프린트 리뷰는 이미 끝났습니다. 새로 바라는 것은 4dd story로 받습니다`);
  if (events.some((e) => e.type === "node_end" && e.node === review.node && e.sprint === review.sprint && e.result === "pass")) {
    throw new PoError(`${review.sprint} 스프린트 리뷰의 피드백은 이미 분류했습니다. 새로 바라는 것은 4dd story로 받습니다`);
  }
  if (by !== "stakeholder") {
    const latest = lastBuilt(events, review.node);
    if (latest && latest.id !== reviewId) throw new PoError(`${reviewId}보다 새 스프린트 리뷰 페이지 ${latest.id}가 있습니다. PO가 본 최신 페이지로 답합니다`);
  }
  if (opts.on && !/^[RSTP]\d+$/.test(opts.on)) throw new PoError(`--on은 카드 ID(R4, S5, T6, P1) 하나입니다: ${opts.on}`);
  const fills = [...new Set((opts.fills ?? []).map((x) => x.trim()).filter(Boolean))];
  if (fills.length) {
    if (by === "stakeholder") throw new PoError("완성 조건의 「채움」은 PO만 정합니다. 이해관계자의 말은 피드백으로만 남깁니다");
    const conds = readProduct(root)?.conditions ?? [];
    for (const p of fills) {
      const c = conds.find((x) => x.id === p);
      if (!c) throw new PoError(`없는 완성 조건입니다: ${p}`);
      if (c.method !== "PO") throw new PoError(`${p}는 요구사항으로 확인하는 조건입니다. 이어진 요구사항이 모두 검증되면 하네스가 채웁니다`);
    }
  }
  const id = nextId(events, "FB");
  const hash = saveText(root, id, quote);
  appendEvent(root, H, {
    type: "feedback",
    id,
    node: review.node,
    sprint: review.sprint,
    review: reviewId,
    by,
    ...(opts.who?.trim() ? { who: sha256(opts.who.trim()).slice(0, 12) } : {}),
    quote_hash: hash,
    ...(opts.on ? { on: opts.on } : {}),
    ...(fills.length ? { fills } : {}),
    channel: opts.channel ?? "chat",
  });
  const sha = commit(root, review.node, null, `${review.node}: 피드백 ${id} (${review.sprint}, ${reviewId})`, [`4DD-Feedback: ${id}`, `4DD-Review: ${reviewId}`]);
  appendEvent(root, H, { type: "commit", sha, node: review.node, task: null });
  loadState(root);
  if (by === "stakeholder") return `${id} 이해관계자의 말을 남겼습니다 (${review.sprint} 스프린트 리뷰). PO의 답을 받으면 함께 분류합니다`;
  return `${id} PO의 답을 남겼습니다 (${review.sprint} 스프린트 리뷰${fills.length ? `, 채움 ${fills.join(", ")}` : ""}). 고칠 점이 더 있으면 같은 명령으로 하나씩 남기고, 4dd run으로 피드백을 분류해 다음 스프린트로 이어 갑니다`;
}
