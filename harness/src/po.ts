// PO 창구가 부르는 사람 명령 (조각 2 명세 「PO 창구」, 「승인과 되돌림」, 「승인을 지키는 겹」)
//
//   4dd product N00: PO가 말한 만들 서비스를 그대로 남긴다. 스토리의 Stage 0보다 먼저 N00이 제품 목표와 완성 조건을 쓴다 (조각 4)
//               PO가 준 사진(좋은 화면 예)은 design/references/에 넣고 목록을 원장에 남긴다 (조각 6)
//   4dd story   N01: PO의 말을 그대로 story.md로 남기고 그 기능의 Stage 0을 시작한다
//   4dd review  기다리는 승인(N04, N15)의 검토 페이지를 만들고 무엇을 보여 줬는지 해시로 남긴다
//   4dd human approve|reject --review RV…  PO의 답을 그대로 남긴다. 승인은 검토 해시가 지금 파일과 같을 때만
//   4dd feedback --review RV…   스프린트 리뷰(N33)에서 PO와 이해관계자의 말을 그대로 남긴다. PO의 답이 오면 분류 세션이 나눈다 (조각 4)
//
// 하네스가 띄운 작업 세션(FOURDD_NODE가 있음)에서는 아무것도 하지 않는다. 승인을 에이전트가 남길 수 없게 하기 위해서다.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { imageExt, MAX_REFS, REFS_DIR, refFiles, type IncomingImage } from "./designref.ts";
import { applyChosenDraft, DRAFT_NODE, draftRoundPages, draftsForPage } from "./drafts.ts";
import { decodeBlind, type BlindKey } from "./blind.ts";
import { chosenDraft, draftPlan, draftsPending } from "./draftplan.ts";
import { approvedScreenFeatures } from "./design.ts";
export { approvedScreenFeatures };
import { HUMAN_DIR } from "./context.ts";
import { git } from "./git.ts";
import { addLearningCandidate } from "./human.ts";
import { appendEvent, DIR, FEATURE_NAME, nextId, readEvents, type LedgerEvent } from "./ledger.ts";
import { computeBaseline, writeBaseline } from "./lock.ts";
import { allowedCauses, altRoute, approvalNode, getNode, isProductNode, loadNodes, type Cause, type NodeSet, type Profile, type WorkType } from "./nodes.ts";
import { hasDesignSystem } from "./profile.ts";
import { spikeReport } from "./spike.ts";
import { noteReviewOnIssues } from "./intake.ts";
import { combinedHash, featureIds, featureOfTask, featurePath, featureWorkType, hashFiles, openQuestions, readText, reviewFilesFor, sha256, SPRINT_FILE, type FileHash, type StoryType } from "./plan.ts";
import { featureTitle, renderReviewPage } from "./review.ts";
import { PRODUCT_FILE, hasProduct, readProduct } from "./product.ts";
import { demoFile, openBugs, serviceComplete, sideFile, sprintProgress, verifyFile } from "./sprintreview.ts";
import { retroFile } from "./retro.ts";
import { applyProposals, keepByHuman, lastCommonChange, learnReviewFile, learnSprint, pendingProposals, proposeUsedCommon, renderLearnReview, retireByHuman, reviewedIds } from "./promote.ts";
import { commonByHuman } from "./common.ts";
import { reopening } from "./feedback.ts";
import { sprintTag } from "./route.ts";
import { loadState, type State } from "./state.ts";
import { checkProject, parseTasks } from "./trace.ts";
import { parseSampleButton, sampleAnswers, sampleDraws } from "./sample.ts";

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
  /** page: 검토 페이지의 버튼으로 온 답 (조각 4 7단계, 아티팩트 댓글의 Claude에게 보내기) */
  channel?: "chat" | "terminal" | "page";
  /** GitHub 이슈로 온 스토리의 이슈 번호 (조각 5 8단계). 있으면 원장의 통로는 issue */
  issue?: number;
  /** 보낸 사람 이름 (원장에는 해시만). 버튼 답이면 꼭 있어야 하고 설정의 PO와 견준다 */
  who?: string;
  /** 버튼 글이나 댓글의 아티팩트 댓글 ID */
  comment?: string;
  /** 기능의 작업 유형 (조각 3, 4dd story --type). 프로젝트가 「기능 단위」일 때 씀 */
  type?: StoryType;
  /** 스토리의 프로필 (조각 5 7단계, 4dd story --profile): full(기본) · lite · spike */
  profile?: Profile;
  /** 시안 (조각 6): 제품 목표를 승인하며 고른 시안이나 다듬을 시안의 글자 (A, B, C) */
  draft?: string;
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

/** PO 창구가 커밋하는 곳: 원장과 사람의 말(.4dd), 스펙·스토리·제품 목표(specs), 좋은 화면 예(design/references). 작업 폴더의 다른 변경은 올리지 않는다 */
export const PO_COMMIT_PATHS = [DIR, "specs", REFS_DIR];

/** 이 명령이 시작할 때의 원장 크기와 사람 글 (커밋이 막히면 이 명령이 붙인 것을 되돌림) */
const ops = new Map<string, { size: number; human: Set<string> }>();
function beginOp(root: string): void {
  const file = join(root, DIR, "events.jsonl");
  const dir = join(root, HUMAN_DIR);
  ops.set(root, { size: existsSync(file) ? statSync(file).size : 0, human: new Set(existsSync(dir) ? readdirSync(dir) : []) });
}

/** feature: 제품 목표(N00)의 커밋이면 null */
function commit(root: string, node: string, feature: string | null, subject: string, trailers: string[]): string {
  const paths = PO_COMMIT_PATHS.filter((p) => existsSync(join(root, p)));
  try {
    git(root, ["add", "-A", "--", ...paths]);
    git(root, ["commit", "-q", "--allow-empty", "-m", [subject, "", `4DD-Node: ${node}`, ...trailers].join("\n")], { FOURDD_NODE: node, ...(feature ? { FOURDD_FEATURE: feature } : {}) });
  } catch (e) {
    // 커밋이 막히면 이 명령이 원장에 붙인 줄과 새로 쓴 사람 글을 되돌린다 (원장에 먼저 붙어 남지 않게, 2026-12-04 5차 실행에서 찾음)
    const op = ops.get(root);
    const file = join(root, DIR, "events.jsonl");
    if (op && existsSync(file) && statSync(file).size > op.size) truncateSync(file, op.size);
    const dir = join(root, HUMAN_DIR);
    if (op && existsSync(dir)) for (const f of readdirSync(dir)) if (!op.human.has(f)) rmSync(join(dir, f), { force: true });
    try {
      git(root, ["reset", "-q"]);
    } catch {
      // 되돌리기의 실패는 원래 오류를 가리지 않는다
    }
    loadState(root);
    const why = String((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split("\n").filter((l) => /\[4DD\]|막았|fatal|error/i.test(l)).slice(0, 4).join(" / ");
    throw new PoError(`커밋이 막혀 이 명령이 남긴 것을 원장에서 되돌렸습니다: ${why || (e as Error).message.split("\n")[0]}`);
  }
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

// ---------------------------------------------------------------- 검토 페이지의 버튼 (조각 4 7단계)

/**
 * 버튼 글: `승인 RV7 · 1a2b3c4d` · `고칠 점 RV7 · <글>` · `피드백 RV7 · <글>` (스프린트 리뷰).
 * 창구는 받은 글을 그대로 --quote로 넘기고, 하네스가 검토 ID와 해시 앞 8자를 확인한다
 */
export function parseButtonText(text: string): { kind: "approve" | "fix" | "feedback" | "again" | "refine"; review: string; hash?: string; draft?: string; body: string } | null {
  const t = text.trim();
  // 조각 6 시안: 「승인 RV3 · 1a2b3c4d · 시안 B」(고른 시안과 함께 승인), 뒤에 카드마다 적은 의견이 붙기도 함 「· A: … / 전체: …」
  const ok = /^승인\s+(RV\d+)\s*·\s*([0-9a-f]{8})(?:\s*·\s*시안\s+([A-Z])(?:\s*·\s*([\s\S]*))?)?\s*$/.exec(t);
  if (ok) return { kind: "approve", review: ok[1], hash: ok[2], ...(ok[3] ? { draft: ok[3] } : {}), body: (ok[4] ?? "").trim() };
  // 「다시 RV3 · <의견>」(새 시안 3개) · 「다듬기 RV3 · 시안 B · <의견>」
  const again = /^다시\s+(RV\d+)\s*·\s*([\s\S]*)$/.exec(t);
  if (again) return { kind: "again", review: again[1], body: again[2].trim() };
  const refine = /^다듬기\s+(RV\d+)\s*·\s*시안\s+([A-Z])\s*·\s*([\s\S]+)$/.exec(t);
  if (refine) return { kind: "refine", review: refine[1], draft: refine[2], body: refine[3].trim() };
  const m = /^(고칠 점|피드백)\s+(RV\d+)\s*·\s*([\s\S]+)$/.exec(t);
  return m ? { kind: m[1] === "고칠 점" ? "fix" : "feedback", review: m[2], body: m[3].trim() } : null;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** 이슈로 온 스토리: 이슈 번호와 쓴 사람(해시) (조각 5 8단계) */
const issueFields = (who: Speaker) => (who.issue ? { channel: "issue" as const, issue: who.issue, ...(who.who?.trim() ? { who: sha256(who.who.trim()).slice(0, 12) } : {}) } : {});
const whoHash = (who: string | undefined) => (who?.trim() ? { who: sha256(who.trim()).slice(0, 12) } : {});

/** 이미 옮긴 댓글인가 (같은 버튼 글이나 댓글을 두 번 옮기지 않게) */
function commentUsed(events: LedgerEvent[], comment: string | undefined): boolean {
  return !!comment && events.some((e) => (e.type === "human" || e.type === "feedback") && e.comment === comment);
}

/**
 * 버튼 답(channel: page) 확인: 설정에 PO가 있고, 보낸 사람이 있으며, 같은 댓글을 두 번 옮기지 않음.
 * 돌려주는 값: 보낸 사람이 설정의 PO인가
 */
function checkPageSpeaker(root: string, who: Speaker, events: LedgerEvent[]): boolean {
  if (who.channel !== "page") return true;
  const po = loadConfig(root).po?.name;
  if (!po) throw new PoError("4dd.config.yaml에 po(PO 한 사람)가 없어 버튼 답을 받을 수 없습니다. 채팅으로 받은 답만 옮깁니다");
  if (!who.who?.trim()) throw new PoError("버튼 답에는 보낸 사람(--who)이 있어야 합니다");
  if (commentUsed(events, who.comment)) throw new PoError(`이미 옮긴 댓글입니다: ${who.comment}`);
  return sameName(who.who, po);
}

/** PO가 아닌 사람이 검토 페이지에서 보낸 승인·고칠 점: 의견으로만 남기고 거부한다 (조각 4 7단계) */
function refuseAsOpinion(root: string, nodes: NodeSet, node: string, reviewId: string, quote: string, who: Speaker, scope: { task: string | null; feature?: string | null; sprint?: string }): never {
  const H = nodes.version;
  const { events } = readEvents(root);
  const id = nextId(events, "HU");
  const hash = saveText(root, id, quote);
  appendEvent(root, H, {
    type: "human",
    id,
    node,
    task: scope.task,
    kind: "opinion",
    ...(scope.sprint ? { sprint: scope.sprint } : scope.feature ? { feature: scope.feature } : {}),
    review: reviewId,
    by: "po",
    channel: "page",
    text_hash: hash,
    ...whoHash(who.who),
    ...(who.comment ? { comment: who.comment } : {}),
  });
  const sha = commit(root, node, scope.feature ?? null, `${node}: 의견 (${reviewId}, PO가 아닌 사람)`, [`4DD-Human: ${id}`, `4DD-Review: ${reviewId}`]);
  appendEvent(root, H, { type: "commit", sha, node, task: scope.task });
  loadState(root);
  throw new PoError(`${who.who}님은 설정의 PO가 아니라 승인이나 되돌림을 받지 않습니다. 의견 ${id}로 남겼습니다 (기다림은 그대로)`);
}

/**
 * 검토 페이지(승인 페이지)의 카드 댓글을 의견으로 남긴다 (조각 4 7단계). 창구가 승인이나 고칠 점을 옮길 때 그 페이지의 댓글을 읽어 그대로 남긴다.
 * 의견은 승인·되돌림이 되지 않고 기다림을 바꾸지 않는다. 스프린트 리뷰(N33)의 댓글은 4dd feedback으로 남긴다
 */
export function recordOpinion(root: string, reviewId: string, quote: string, who: Speaker & { on?: string }, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  if (!quote.trim()) throw new PoError("댓글을 그대로 남겨야 합니다 (--quote \"…\")");
  if (!who.who?.trim()) throw new PoError("댓글을 단 사람(--who)이 있어야 합니다");
  if (who.on && !/^[RSTP]\d+$/.test(who.on)) throw new PoError(`--on은 카드 ID(R4, S5, T6, P1) 하나입니다: ${who.on}`);
  const nodes = loadNodes();
  const H = nodes.version;
  const { events } = readEvents(root);
  const review = events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId);
  if (!review) throw new PoError(`검토 페이지 ${reviewId}가 없습니다`);
  if (getNode(nodes, review.node).answer) throw new PoError(`${reviewId}는 스프린트 리뷰 페이지입니다. 댓글은 4dd feedback --review ${reviewId} --by stakeholder로 남깁니다`);
  if (commentUsed(events, who.comment)) throw new PoError(`이미 옮긴 댓글입니다: ${who.comment}`);
  const po = loadConfig(root).po?.name;
  const id = nextId(events, "HU");
  const hash = saveText(root, id, quote);
  appendEvent(root, H, {
    type: "human",
    id,
    node: review.node,
    task: review.task,
    kind: "opinion",
    ...(review.sprint ? { sprint: review.sprint } : review.feature ? { feature: review.feature } : {}),
    review: reviewId,
    ...(po && sameName(who.who, po) ? { by: "po" as const } : {}),
    channel: "page",
    text_hash: hash,
    ...whoHash(who.who),
    ...(who.comment ? { comment: who.comment } : {}),
    ...(who.on ? { on: who.on } : {}),
  });
  const sha = commit(root, review.node, review.sprint ? null : (review.feature ?? null), `${review.node}: 의견 (${reviewId}${who.on ? `, ${who.on}` : ""})`, [`4DD-Human: ${id}`, `4DD-Review: ${reviewId}`]);
  appendEvent(root, H, { type: "commit", sha, node: review.node, task: review.task });
  loadState(root);
  return `${id} 댓글을 의견으로 남겼습니다 (${reviewId}${who.on ? ` · ${who.on}` : ""}). 승인이나 되돌림은 아닙니다`;
}

// ---------------------------------------------------------------- 4dd product (N00, 조각 4)

/** PO가 제품 목표의 말과 함께 준 좋은 화면 예 (조각 6 2단계) */
export interface ProductPhotos {
  images: IncomingImage[];
  /** 이미 있는 좋은 화면 예를 지우고 새로 넣음 (PO가 사진을 다시 고름) */
  replace?: boolean;
}

/** 프로젝트 git 원격이 공개인가 (조각 6: 남의 앱 화면 이미지를 공개 저장소에 올리지 않음). 원격이 없으면 none */
export function remoteVisibility(root: string, env: NodeJS.ProcessEnv = process.env): { visibility: "none" | "private" | "public" | "unknown"; remote?: string } {
  const remotes = git(root, ["remote"]).split("\n").map((r) => r.trim()).filter(Boolean);
  if (!remotes.length) return { visibility: "none" };
  let worst: { visibility: "private" | "public" | "unknown"; remote?: string } = { visibility: "private" };
  for (const name of remotes) {
    const url = git(root, ["remote", "get-url", name]).trim();
    const gh = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
    let v: "private" | "public" | "unknown";
    if (gh) {
      const r = spawnSync(env.FOURDD_GH || "gh", ["repo", "view", gh[1], "--json", "visibility", "-q", ".visibility"], { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...env, GH_PROMPT_DISABLED: "1" } });
      const out = r.status === 0 ? String(r.stdout).trim().toUpperCase() : "";
      v = out === "PUBLIC" ? "public" : out === "PRIVATE" || out === "INTERNAL" ? "private" : "unknown";
    } else v = /^(\/|\.|file:)/.test(url) ? "private" : "unknown"; // 이 컴퓨터의 폴더는 공개가 아님. 다른 호스팅은 알 수 없음
    if (v === "public" || (v === "unknown" && worst.visibility === "private")) worst = { visibility: v, remote: url };
  }
  return worst;
}

/**
 * 좋은 화면 예를 design/references/에 넣고 커밋한다 (PO 창구만 씀, 5장까지, ref<번호>.<형식>).
 * design/는 잠긴 경로라 기준 해시를 새로 적고 잠금을 풀어(FOURDD_ALLOW_LOCKED) 하네스 이름으로 커밋한다
 */
function saveReferences(root: string, H: string, node: string, photos: ProductPhotos, env: NodeJS.ProcessEnv): FileHash[] {
  if (!photos.images.length) throw new PoError("넣을 사진이 없습니다. 채팅에 붙인 사진 수(--chat-photos)나 공유 폴더(--photos)를 확인합니다");
  const vis = remoteVisibility(root, env);
  if (vis.visibility === "public") throw new PoError(`프로젝트 원격(${vis.remote})이 공개라 남의 앱 화면 이미지를 저장소에 둘 수 없습니다. 사진 대신 링크와 따라 할 점을 PO의 말로 넘깁니다`);
  if (vis.visibility === "unknown") throw new PoError(`프로젝트 원격(${vis.remote})이 공개인지 확인하지 못했습니다(gh auth login 확인). 공개 저장소에는 남의 앱 화면 이미지를 둘 수 없어 넣지 않았습니다`);
  const bad = photos.images.filter((i) => !imageExt(i.data));
  if (bad.length) throw new PoError(`이미지가 아닙니다 (PNG, JPEG, WebP만 받음): ${bad.map((b) => b.from).join(", ")}`);
  const existing = refFiles(root);
  const keep = photos.replace ? [] : existing;
  if (keep.length + photos.images.length > MAX_REFS) {
    throw new PoError(`좋은 화면 예는 ${MAX_REFS}장까지입니다 (이미 ${keep.length}장, 새로 ${photos.images.length}장). PO가 다시 고른 것이면 --replace-photos로 바꿉니다`);
  }
  if (photos.replace) for (const f of existing) rmSync(join(root, f));
  let k = Math.max(0, ...keep.map((f) => Number(/ref(\d+)\.\w+$/.exec(f)?.[1] ?? 0)));
  mkdirSync(join(root, REFS_DIR), { recursive: true });
  const saved: FileHash[] = [];
  for (const img of photos.images) {
    const path = `${REFS_DIR}/ref${++k}.${imageExt(img.data)}`;
    writeFileSync(join(root, path), img.data);
    saved.push({ path, hash: sha256(img.data).slice(0, 12) });
  }
  writeBaseline(root, computeBaseline(root, loadConfig(root)));
  git(root, ["add", "-A", "--", REFS_DIR, ".4dd/baseline.json"]);
  git(root, ["commit", "-q", "-m", [`${node}: 좋은 화면 예 ${saved.length}장 (PO 창구${photos.replace ? ", 바꿈" : ""})`, "", `4DD-Node: ${node}`].join("\n")], { FOURDD_ALLOW_LOCKED: "1" });
  appendEvent(root, H, { type: "commit", sha: git(root, ["rev-parse", "HEAD"]).trim(), node, task: null });
  return saved;
}

/**
 * 제품 목표가 아직 없으면 스토리를 받기 전에 먼저 받는다 (조각 4 명세: N00은 첫 스토리의 N01보다 먼저).
 * 조각 6: PO가 브랜드 방향과 함께 사진(좋은 화면 예)을 주면 design/references/에 넣고, 그 목록을 PO의 말과 함께 N00에 넘긴다
 */
export function tellProduct(root: string, text: string, who: Speaker = {}, env: NodeJS.ProcessEnv = process.env, photos?: ProductPhotos): string {
  refuseInSession(env);
  beginOp(root);
  if (!text.trim()) throw new PoError("만들 서비스를 적은 PO의 말이 필요합니다");
  const nodes = loadNodes();
  const H = nodes.version;
  const node = approvalNode(nodes, "product");
  if (!node) throw new PoError("노드 정의에 제품 목표 노드(approve.packet: product)가 없습니다");
  const saved = photos ? saveReferences(root, H, node, photos, env) : [];
  // 다른 승인을 기다리는 중이어도 받는다. 그 답을 받고 하던 일이 끝나면 N00을 돈다
  const { events } = readEvents(root);
  const id = nextId(events, "HU");
  const hash = saveText(root, id, text);
  appendEvent(root, H, { type: "human", id, node, task: null, kind: "product", text_hash: hash, by: who.by ?? "po", channel: who.channel ?? "chat", ...(saved.length ? { photos: saved } : {}) });
  const sha = commit(root, node, null, `${node}: 제품 목표 (${id})`, [`4DD-Human: ${id}`]);
  appendEvent(root, H, { type: "commit", sha, node, task: null });
  const after = loadState(root).state;
  const change = hasProduct(root) ? "제품 목표를 바꾸는 말로 받았습니다" : "만들 서비스를 받았습니다";
  const when = after.task ? `지금 작업 ${after.task}이 끝난 뒤` : after.sprint ? `${after.sprint} 스프린트가 끝난 뒤` : "4dd run으로 바로";
  const pics = saved.length ? ` 좋은 화면 예 ${saved.length}장을 넣었습니다: ${saved.map((f) => f.path).join(", ")}.` : "";
  return `${id} ${change}.${pics} ${when} 제품 목표와 완성 조건(N00)을 쓰고 PO 승인을 받습니다. 스토리는 그 뒤에 스펙(N02)부터 진행합니다`;
}

// ---------------------------------------------------------------- 4dd story (N01)

export function tellStory(root: string, feature: string, text: string, who: Speaker = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  const nodes = loadNodes();
  const H = nodes.version;
  if (!FEATURE_NAME.test(feature)) throw new PoError(`기능 이름은 영문 소문자, 숫자, -만 씁니다 (예: password-reset): ${feature}`);
  if (!text.trim()) throw new PoError("스토리 글이 필요합니다");
  const { state } = loadState(root);
  // 조각 4: 제품 목표가 없으면 먼저 받는다 (4dd product가 N00을 시작함)
  if (state.product === "none" && !hasProduct(root)) throw new PoError(`제품 목표가 아직 없습니다 (${PRODUCT_FILE}). 먼저 PO가 만들 서비스를 4dd product "<PO의 말>"로 넘깁니다`);
  // 조각 4: 서비스 완성 뒤에는 스토리를 받지 않는다. 새로 바라는 것은 제품 목표와 완성 조건부터 다시 정한다
  if (state.project_done) throw new PoError(`서비스를 완성했습니다. 새로 바라는 것은 4dd product "<PO의 말>"로 제품 목표와 완성 조건부터 다시 정합니다`);
  // 스파이크 (조각 5 7단계): 스토리 줄에 서지 않고, 다음 4dd run이 임시 폴더에서 N21~N25를 돌려 결과 보고만 남긴다
  if (who.profile === "spike") return tellSpike(root, nodes, state, feature, text, who);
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
  // lite (조각 5 7단계): 화면 기능이면 이미 있는 디자인 시스템 부품만 쓰므로 디자인 시스템이 있어야 받는다
  const featureType = projectType === "feature" ? (who.type ?? "backend") : projectType;
  if (who.profile === "lite" && featureType !== "backend" && !hasDesignSystem(root, readEvents(root).events)) {
    throw new PoError("lite 화면 기능은 이미 있는 디자인 시스템 부품만 씁니다. 디자인 시스템이 아직 없어 받을 수 없습니다. 처음 화면 기능은 full로 받습니다 (--profile 없이)");
  }
  const profileLine = who.profile === "lite" ? "프로필: lite\n\n" : "";
  mkdirSync(join(root, "specs", feature), { recursive: true });
  if (retake) {
    // 다시 받은 스토리: 다시 연 스토리 아래에 덧붙인다 (기능 폴더와 작업 유형은 그대로)
    const prev = readText(root, featurePath(feature, "story.md")) ?? `# 스토리: ${feature}\n`;
    writeFileSync(join(root, featurePath(feature, "story.md")), `${prev.trimEnd()}\n\n## 다시 받은 스토리 (${id})\n${text.trim()}\n`);
  } else writeFileSync(join(root, featurePath(feature, "story.md")), `# 스토리: ${feature} (${id})\n\n${typeLine}${profileLine}${text.trim()}\n`);
  const hash = saveText(root, id, text);
  appendEvent(root, H, { type: "node_start", id: runId, node: "N01", task: null, feature, session: null });
  appendEvent(root, H, { type: "node_end", id: runId, node: "N01", task: null, feature, result: "pass", minutes: 0 });
  appendEvent(root, H, { type: "human", id, node: "N01", task: null, kind: "story", feature, text_hash: hash, by: who.by ?? "po", channel: who.channel ?? "chat", ...(who.profile && who.profile !== "full" ? { profile: who.profile } : {}), ...issueFields(who) });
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

/** 스파이크 스토리를 받는다 (조각 5 7단계): story.md를 만들지 않고 PO의 말과 원장만. 백엔드 작업으로 돈다 */
function tellSpike(root: string, nodes: NodeSet, state: State, feature: string, text: string, who: Speaker): string {
  const H = nodes.version;
  const projectType = loadConfig(root).work_type;
  if (projectType !== "feature" && projectType !== "backend") throw new PoError(`스파이크는 백엔드 작업으로 돕니다. 작업 유형이 ${projectType}인 프로젝트에서는 받지 않습니다 (기능 단위(feature)나 backend 프로젝트)`);
  if (who.type && who.type !== "backend") throw new PoError("스파이크는 백엔드 작업으로만 돕니다 (--type backend 또는 빼기)");
  if (readText(root, featurePath(feature, "spec.md")) !== null || state.stories.includes(feature) || state.approved.includes(feature) || state.sprint_features.includes(feature)) throw new PoError(`이미 있는 기능 이름입니다: ${feature}. 스파이크는 새 이름을 씁니다`);
  if ((state.spikes ?? []).includes(feature)) throw new PoError(`이미 받은 스파이크입니다: ${feature}`);
  if (readText(root, spikeReport(feature)) !== null) throw new PoError(`이미 돌린 스파이크입니다: ${spikeReport(feature)}. 새 이름을 씁니다`);
  const { events } = readEvents(root);
  const id = nextId(events, "HU");
  const hash = saveText(root, id, text);
  appendEvent(root, H, { type: "human", id, node: "N01", task: null, kind: "story", feature, text_hash: hash, by: who.by ?? "po", channel: who.channel ?? "chat", profile: "spike", ...issueFields(who) });
  const sha = commit(root, "N01", null, `N01: 스파이크 (${feature})`, [`4DD-Human: ${id}`]);
  appendEvent(root, H, { type: "commit", sha, node: "N01", task: null });
  loadState(root);
  return `${id} 스파이크로 받았습니다: ${feature}. 다음 4dd run이 맨 먼저 임시 폴더에서 구현만 해 보고(N21~N25) 결과 보고 ${spikeReport(feature)}를 남깁니다. 코드는 남기지 않고 스프린트에도 들지 않습니다`;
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
  /** 시안 차례 (시안이 있는 제품 목표 검토) */
  round?: number;
}

export function buildReview(root: string, env: NodeJS.ProcessEnv = process.env): ReviewBuilt {
  refuseInSession(env);
  beginOp(root);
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
  // 조각 6: 제품 목표의 검토는 좋은 화면 예 이미지도 함께 보여 주고 고정한다 (PO가 승인한 사진만 디자인 노드가 받음)
  // 시안이 있으면 지금 차례의 시안 파일과 이미지도 (PO가 본 시안과 고르는 시안이 같게)
  const draftFiles = w.feature === null && !chosenDraft(events) ? (draftsForPage(root, events)?.files ?? []) : [];
  const files = hashFiles(root, review ?? (w.feature === null ? [PRODUCT_FILE, ...refFiles(root), ...draftFiles] : features.flatMap((f) => reviewFilesFor(root, f, node.review ?? []))));
  const hash = combinedHash(files);
  const html = renderReviewPage({ root, node, feature: w.feature, features, sprint: w.sprint, id, hash, files, events });
  mkdirSync(join(root, REVIEW_DIR), { recursive: true });
  const file = `${REVIEW_DIR}/${id}.html`;
  writeFileSync(join(root, file), html, "utf8");
  appendEvent(root, nodes.version, { type: "review", id, action: "built", node: w.node, task: w.task, ...(w.feature ? { feature: w.feature } : {}), ...(w.sprint ? { sprint: w.sprint, features } : {}), files, hash });
  const round = w.feature === null && !chosenDraft(events) ? draftsForPage(root, events)?.round : undefined;
  const title = node.answer && w.sprint ? `${w.sprint} 스프린트 리뷰` : done ? "서비스 완성 검토" : w.sprint ? `${w.sprint} 스프린트 검토` : w.feature ? `${featureTitle(root, w.feature)} 검토` : round ? `시안 ${round}차 · 제품 목표 검토` : "제품 목표 검토";
  return { id, node: w.node, feature: w.feature, file, title, hash, ...(round ? { round } : {}) };
}

/**
 * 지난 시안 차례의 페이지를 다시 만든다 (2026-12-04 오너 지시: 차례마다 새 아티팩트, 앞뒤 차례를 서로 이음).
 * 그 차례의 버튼은 잠그고 「이 차례는 끝났습니다」와 다음 차례 주소를 보인다. 원장은 바꾸지 않는다(이미 게시한 그 차례의 주소에 다시 게시)
 */
export function buildDraftRoundPage(root: string, round: number, env: NodeJS.ProcessEnv = process.env): { id: string; file: string; title: string; url?: string } {
  refuseInSession(env);
  beginOp(root);
  const nodes = loadNodes();
  const { events } = readEvents(root);
  const page = draftRoundPages(events).get(round);
  if (!page) throw new PoError(`${round}차 시안의 검토 페이지가 없습니다`);
  const built = events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === page.id)!;
  if (!draftsForPage(root, events, round)) throw new PoError(`${round}차 시안이 없습니다`);
  const html = renderReviewPage({ root, node: getNode(nodes, built.node), feature: null, id: built.id, hash: built.hash, files: built.files, events, draftRound: round });
  mkdirSync(join(root, REVIEW_DIR), { recursive: true });
  const file = `${REVIEW_DIR}/drafts-r${round}.html`;
  writeFileSync(join(root, file), html, "utf8");
  return { id: built.id, file, title: `시안 ${round}차 · 제품 목표 검토`, ...(page.url ? { url: page.url } : {}) };
}

type ReviewEvent = Extract<LedgerEvent, { type: "review" }>;

function lastBuilt(events: LedgerEvent[], node?: string): ReviewEvent | undefined {
  // 승격 검토 페이지(조각 5)는 사람 대기 없이 만드는 페이지라, 기다리는 승인의 최신 페이지를 셀 때 빼고 센다
  return events.filter((e): e is ReviewEvent => e.type === "review" && e.action === "built" && (!node || (e.node === node && e.page !== "learn"))).at(-1);
}

/** 검토 페이지를 아티팩트로 게시한 주소를 남긴다 (사람 대기 시간을 재는 시작점) */
export function recordPublished(root: string, url: string, reviewId?: string, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  const nodes = loadNodes();
  const { events } = readEvents(root);
  const built = reviewId ? events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId) : lastBuilt(events);
  if (!built) throw new PoError(reviewId ? `검토 페이지 ${reviewId}가 없습니다` : "만든 검토 페이지가 없습니다. 4dd review로 먼저 만듭니다");
  appendEvent(root, nodes.version, { type: "review", id: built.id, action: "published", node: built.node, task: built.task, ...(built.feature ? { feature: built.feature } : {}), ...(built.sprint ? { sprint: built.sprint, features: built.features } : {}), files: built.files, hash: built.hash, url, ...(built.page ? { page: built.page } : {}) });
  // 이슈 통로 (조각 5 8단계): 그 기능이 이슈로 온 스토리면 이슈에 검토 페이지 주소를 답글로 단다
  const feats = built.features ?? (built.feature ? [built.feature] : []);
  const noted = feats.length ? noteReviewOnIssues(root, feats, built.sprint ? `${built.sprint} ${built.node === "N15" ? "스프린트 검토" : "검토"}` : `${built.feature} 검토`, url, env) : [];
  return `${built.id} 게시 주소를 남겼습니다: ${url}${noted.length ? ` (이슈 ${noted.join(", ")}에 주소를 달았습니다)` : ""}`;
}

// ---------------------------------------------------------------- 승격 검토 페이지 (조각 5 4단계)

/**
 * 4dd review --learn: 사람이 정할 학습 항목 제안(퇴역, 다시 시험, 공통 층)을 한 장에 모은 승격 검토 페이지를 만든다.
 * 사람 대기 없이 만드는 페이지다(실행은 기다리지 않음). 승인하는 것은 제안 목록 파일(.4dd/sprint/<SP>/learn-review.md)의 해시
 */
export function buildLearnReview(root: string, env: NodeJS.ProcessEnv = process.env): ReviewBuilt {
  refuseInSession(env);
  beginOp(root);
  const nodes = loadNodes();
  const { state } = loadState(root);
  // 이미 열린 스프린트에서 쓰이기 시작한 승격된 줄도 공통 층 제안으로 올린다 (조각 5 9단계)
  proposeUsedCommon(root, nodes, state.sprint);
  const proposals = pendingProposals(root);
  if (!proposals.length) throw new PoError("승격 검토 페이지에 올릴 제안이 없습니다 (4dd learn list로 학습 항목을 봅니다)");
  const sprint = learnSprint(root, state.sprint);
  if (!sprint) throw new PoError("스프린트가 없어 승격 검토 페이지를 만들 수 없습니다");
  const rel = learnReviewFile(sprint);
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), renderLearnReview(root, sprint), "utf8");
  const { events } = readEvents(root);
  const id = nextId(events, "RV");
  const files = hashFiles(root, [rel]);
  const hash = combinedHash(files);
  const start = events.find((e): e is Extract<LedgerEvent, { type: "sprint" }> => e.type === "sprint" && e.action === "start" && e.id === sprint);
  const features = start?.features.length ? start.features : undefined;
  const node = getNode(nodes, "N44");
  const html = renderReviewPage({ root, node, feature: null, features: features ?? [], sprint, id, hash, files, events, page: "learn" });
  mkdirSync(join(root, REVIEW_DIR), { recursive: true });
  const file = `${REVIEW_DIR}/${id}.html`;
  writeFileSync(join(root, file), html, "utf8");
  appendEvent(root, nodes.version, { type: "review", id, action: "built", node: "N44", task: null, sprint, ...(features ? { features } : {}), files, hash, page: "learn" });
  return { id, node: "N44", feature: null, file, title: `${sprint} 승격 검토`, hash };
}

/** 승격 검토 페이지의 승인: 설정의 PO만, 버튼 글의 검토 ID와 해시가 같아야 하고, 페이지를 만든 뒤 제안이 바뀌지 않았어야 한다 */
function approveLearnReview(root: string, review: ReviewEvent, quote: string, who: Speaker): string {
  const nodes = loadNodes();
  const H = nodes.version;
  const events = readEvents(root).events;
  const newer = events.filter((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.page === "learn").at(-1);
  if (newer && newer.id !== review.id) throw new PoError(`${review.id}보다 새 승격 검토 페이지 ${newer.id}가 있습니다. PO가 본 최신 페이지로 답합니다`);
  if (!checkPageSpeaker(root, who, events)) refuseAsOpinion(root, nodes, "N44", review.id, quote, who, { task: null, ...(review.sprint ? { sprint: review.sprint } : {}) });
  if (who.channel === "page") {
    const b = parseButtonText(quote);
    if (!b || b.kind !== "approve") throw new PoError(`버튼 승인 글은 「승인 ${review.id} · ${review.hash.slice(0, 8)}」 꼴입니다: ${quote.slice(0, 60)}`);
    if (b.review !== review.id || b.hash !== review.hash.slice(0, 8)) throw new PoError(`버튼을 누른 페이지(${b.review} · ${b.hash})가 지금 승격 검토 페이지(${review.id} · ${review.hash.slice(0, 8)})와 다릅니다. 새 페이지를 보여 주고 다시 받습니다`);
  }
  const rel = review.files[0]?.path;
  if (!rel || combinedHash(hashFiles(root, review.files.map((f) => f.path))) !== review.hash) throw new PoError(`승격 검토 페이지를 보낸 뒤 제안이 바뀌었습니다. 4dd review --learn으로 새 페이지를 만들어 다시 받습니다`);
  // 페이지를 만든 뒤 하네스가 제안을 바꿨는지 (같은 제안 목록이어야 함)
  if (renderLearnReview(root, review.sprint!) !== (readText(root, rel) ?? "")) throw new PoError(`승격 검토 페이지를 만든 뒤 학습 항목의 제안이 바뀌었습니다. 4dd review --learn으로 새 페이지를 만들어 다시 받습니다`);
  const ids = reviewedIds(readText(root, rel) ?? "");
  const hash = saveText(root, review.id, quote);
  const done = applyProposals(root, H, ids, { review: review.id, channel: who.channel ?? "chat", ...whoHash(who.who), ...(who.comment ? { comment: who.comment } : {}), text_hash: hash }, review.sprint ?? null);
  const sha = commit(root, "N44", null, `N44: 승격 검토 승인 (${review.id}: ${done.join(", ") || "없음"})`, [`4DD-Review: ${review.id}`]);
  appendEvent(root, H, { type: "commit", sha, node: "N44", task: null });
  return `${review.id} 승격 검토를 승인했습니다: ${done.join(", ") || "따를 제안이 없었습니다"} (.4dd/learnings.yaml). 다음 스프린트를 열 때부터 적용됩니다${harnessNote(lastCommonChange())}`;
}

/**
 * 승격 검토 페이지의 고칠 점: 제안은 그대로 두고 PO의 말을 의견으로 남긴다(다음 할 일을 바꾸지 않음).
 * 창구는 PO의 말대로 4dd learn retire|keep <L…> --review로 하나씩 정한다
 */
function fixLearnReview(root: string, review: ReviewEvent, quote: string, who: Speaker): string {
  const nodes = loadNodes();
  const H = nodes.version;
  const events = readEvents(root).events;
  const isPo = checkPageSpeaker(root, who, events);
  if (who.channel === "page") {
    const b = parseButtonText(quote);
    if (!b || b.kind !== "fix" || b.review !== review.id) throw new PoError(`버튼 고칠 점 글은 「고칠 점 ${review.id} · <글>」 꼴입니다: ${quote.slice(0, 60)}`);
    quote = b.body;
  }
  const id = nextId(events, "HU");
  const hash = saveText(root, id, quote);
  appendEvent(root, H, {
    type: "human",
    id,
    node: "N44",
    task: null,
    kind: "opinion",
    ...(review.sprint ? { sprint: review.sprint } : {}),
    review: review.id,
    ...(isPo ? { by: "po" as const } : {}),
    channel: who.channel ?? "chat",
    text_hash: hash,
    ...whoHash(who.who),
    ...(who.comment ? { comment: who.comment } : {}),
  });
  const sha = commit(root, "N44", null, `N44: 승격 검토 고칠 점 (${review.id})`, [`4DD-Human: ${id}`, `4DD-Review: ${review.id}`]);
  appendEvent(root, H, { type: "commit", sha, node: "N44", task: null });
  return `${id} 승격 검토의 고칠 점을 남겼습니다 (${review.id}). 제안은 그대로입니다. PO의 말대로 4dd learn retire|keep <L…> --review ${review.id} --quote "<PO의 말>"로 하나씩 정합니다`;
}

/** 공통 층을 바꾸면 하네스 저장소에 커밋할 것을 알린다 */
function harnessNote(c: { touched: boolean; bumped: string | null }): string {
  if (!c.touched) return "";
  return `\n하네스 공통 층(learnings.yaml)이 바뀌었습니다${c.bumped ? `. 하네스 버전을 ${c.bumped}로 올렸습니다` : ""}. 개발자가 하네스 저장소에 learnings.yaml과 nodes/nodes.yaml을 커밋합니다`;
}

/** 4dd learn retire|keep|common: 사람이 학습 항목을 하나씩 정함 (승격 검토 페이지의 고칠 점이나 채팅). PO 창구가 부른다 */
export function decideLearnings(root: string, action: "retire" | "keep" | "common", ids: string[], quote: string, who: Speaker & { review?: string } = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  if (!ids.length) throw new PoError("정할 학습 항목 ID를 적습니다 (예: L5)");
  if (!quote.trim()) throw new PoError("PO의 말(까닭)을 그대로 남겨야 합니다 (--reason \"…\")");
  const nodes = loadNodes();
  const H = nodes.version;
  const events = readEvents(root).events;
  if (who.channel === "page" && !checkPageSpeaker(root, who, events)) throw new PoError(`${who.who}님은 설정의 PO가 아니라 학습 항목을 정할 수 없습니다`);
  if (who.review && !events.some((e) => e.type === "review" && e.action === "built" && e.id === who.review && e.page === "learn")) throw new PoError(`${who.review}는 승격 검토 페이지가 아닙니다`);
  const { state } = loadState(root);
  const sprint = learnSprint(root, state.sprint);
  const textId = `${who.review ?? "learn"}-${ids.join("-")}-${action}`;
  const hash = saveText(root, textId, quote);
  const d = { ...(who.review ? { review: who.review } : {}), channel: who.channel ?? "chat", ...whoHash(who.who), ...(who.comment ? { comment: who.comment } : {}), text_hash: hash, why: quote.trim() } as const;
  const r = action === "retire" ? retireByHuman(root, H, ids, d, sprint) : action === "keep" ? keepByHuman(root, H, ids, d, sprint) : commonByHuman(root, H, ids, d, sprint);
  if (!r.done.length) throw new PoError(r.problems.join(" · "));
  const verb = action === "retire" ? "퇴역" : action === "keep" ? "그대로 둠" : "공통 층으로";
  const sha = commit(root, "N44", null, `N44: 학습 항목 ${verb} (${r.done.join(", ")})`, [...(who.review ? [`4DD-Review: ${who.review}`] : [])]);
  appendEvent(root, H, { type: "commit", sha, node: "N44", task: null });
  const note = action === "common" ? harnessNote({ touched: true, bumped: (r as { bumped?: string | null }).bumped ?? null }) : "";
  return `${r.done.join(", ")}을 ${action === "retire" ? "퇴역시켰습니다" : action === "keep" ? "그대로 두었습니다 (제안을 지움)" : "공통 층(시험 중)으로 올렸습니다"}${r.problems.length ? ` · ${r.problems.join(" · ")}` : ""}. 다음 스프린트를 열 때부터 적용됩니다${note}`;
}

// ---------------------------------------------------------------- 가린 비교의 오너 답 (조각 6)

/**
 * 4dd blind --decode … --root: 오너가 가린 비교 페이지에서 보낸 답을 풀어 원장에 남긴다 (사람 글과 결과 숫자).
 * 어느 하네스 버전이 오너에게 더 나았는지가 원장에 남아 회고·보고서가 볼 수 있다
 */
export function recordBlind(root: string, key: BlindKey, quote: string, who: Speaker = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  const nodes = loadNodes();
  const r = decodeBlind(key, quote);
  const picked = r.picks.filter((p) => p.picked);
  const { events } = readEvents(root);
  if (who.comment && commentUsed(events, who.comment)) throw new PoError(`이미 옮긴 댓글입니다: ${who.comment}`);
  const id = nextId(events, "HU");
  const hash = saveText(root, id, quote);
  appendEvent(root, nodes.version, { type: "human", id, node: "N04", task: null, kind: "blind", text_hash: hash, by: who.by ?? "po", channel: who.channel ?? "chat", ...whoHash(who.who), ...(who.comment ? { comment: who.comment } : {}), blind: { id: key.id, new: picked.filter((p) => p.picked === "new").length, picked: picked.length, of: key.pairs.length, overall: r.overall, old_harness: key.old.harness, new_harness: key.new.harness } });
  const sha = commit(root, "N04", null, `가린 비교 ${key.id}의 오너 답 (${picked.filter((p) => p.picked === "new").length}/${picked.length} 새 하네스)`, [`4DD-Human: ${id}`]);
  appendEvent(root, nodes.version, { type: "commit", sha, node: "N04", task: null });
  return `${id} 가린 비교 ${key.id}의 답을 남겼습니다: 새 하네스(${key.new.harness}) 쪽 ${picked.filter((p) => p.picked === "new").length}/${picked.length} · 전체 ${r.overall === "ready" ? "완성 선언해도 됨" : r.overall === "not_yet" ? "아직" : "답 없음"}`;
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

/**
 * 시안 다시·다듬기 (조각 6, 2026-12-04 오너 결정): PO가 제품 목표 검토 페이지에서 「새 시안 3개 다시」나 「이 시안 다듬기」를 고름.
 * 횟수 제한 없이 받는다. 다음 4dd run이 새 시안 차례를 돌고 새 검토 페이지를 기다린다
 */
export function requestDrafts(root: string, reviewId: string, quote: string, who: Speaker = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  const nodes = loadNodes();
  const H = nodes.version;
  const { events } = readEvents(root);
  const { state } = loadState(root);
  // 차례 중에 더하는 말 (2026-12-04): PO가 다시·다듬기를 보낸 뒤 새 시안이 나오기 전에 말을 더하면, 지금 차례를 그 말까지 넣어 처음부터 다시 한다
  const amend = !(state.status === "waiting_human" && state.waiting?.reason === "review") && draftsPending(events);
  let node: string;
  if (amend) {
    const review = events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId);
    if (!review) throw new PoError(`검토 페이지 ${reviewId}가 없습니다`);
    node = review.node;
    if (!isProductNode(nodes, node)) throw new PoError(`${reviewId}는 제품 목표 검토 페이지가 아닙니다. 시안은 제품 목표 검토 페이지에서 고릅니다`);
    const latest = lastBuilt(events, node);
    if (latest && latest.id !== reviewId) throw new PoError(`${reviewId}보다 새 검토 페이지 ${latest.id}가 있습니다. PO가 본 최신 페이지로 답합니다`);
  } else {
    node = checkReview(root, nodes, reviewId).node;
    if (!isProductNode(nodes, node)) throw new PoError(`${reviewId}는 제품 목표 검토 페이지가 아닙니다. 시안은 제품 목표 검토 페이지에서 고릅니다`);
  }
  const plan = draftPlan(events);
  const drafts = draftsForPage(root, events) ?? (amend && plan.round > 1 ? draftsForPage(root, events, plan.round - 1) : null);
  if (!drafts || chosenDraft(events)) throw new PoError("이 페이지에는 고를 시안이 없습니다");
  if (!checkPageSpeaker(root, who, events)) refuseAsOpinion(root, nodes, node, reviewId, quote, who, { task: null, feature: null });
  let body = quote.trim();
  let letter = (who.draft ?? "").trim().toUpperCase();
  if (who.channel === "page") {
    const b = parseButtonText(quote);
    if (!b || (b.kind !== "again" && b.kind !== "refine") || b.review !== reviewId) throw new PoError(`버튼 글은 「다시 ${reviewId} · <의견>」이나 「다듬기 ${reviewId} · 시안 B · <의견>」 꼴입니다: ${quote.slice(0, 60)}`);
    body = b.body;
    letter = b.draft ?? "";
  }
  if (letter && !drafts.drafts.some((d) => d.id === letter)) throw new PoError(`이번 차례(r${drafts.round})에 시안 ${letter}가 없습니다: ${drafts.drafts.map((d) => d.id).join(", ")}`);
  if (letter && !body) throw new PoError("다듬을 점을 한 줄 적어 주세요 (--quote)");
  const id = nextId(events, "HU");
  const hash = saveText(root, id, body || "(의견 없이 새 시안 3개)");
  const ref = letter ? `r${drafts.round}/${letter}` : undefined;
  appendEvent(root, H, { type: "human", id, node, task: null, kind: "drafts", review: reviewId, by: who.by ?? "po", channel: who.channel ?? "chat", text_hash: hash, ...(ref ? { draft: ref } : {}), ...whoHash(who.who), ...(who.comment ? { comment: who.comment } : {}) });
  const sha = commit(root, node, null, `${node}: 시안 ${ref ? `${ref} 다듬기` : "새 3개"} 요청 (${reviewId})`, [`4DD-Human: ${id}`, `4DD-Review: ${reviewId}`]);
  appendEvent(root, H, { type: "commit", sha, node, task: null });
  loadState(root);
  if (amend) return `${id} ${ref ? `시안 ${ref} 다듬기` : "새 시안 3개"}를 남겼습니다 (${reviewId}, 차례 중에 더한 말). 4dd run이 지금 차례 r${plan.round}를 앞서 받은 말과 이 말을 함께 넣어 처음부터 다시 하고 검토 페이지를 기다립니다 (돌고 있는 세션이 있으면 원장이 바뀌어 멈추니 4dd run을 다시 부릅니다)`;
  return `${id} ${ref ? `시안 ${ref} 다듬기` : "새 시안 3개"}를 남겼습니다 (${reviewId}). 4dd run이 새 차례 r${drafts.round + 1}을 돌고 다시 검토 페이지를 기다립니다`;
}

/** 시안 리뷰의 추천과 PO의 고름이 다를 때 학습 후보의 글 (조각 6 10단계). 한 줄로 */
function draftPickText(pick: string, chosen: string, quote: string, why: string): string {
  const one = (t: string, n: number) => t.replace(/\s+/g, " ").trim().slice(0, n);
  return `시안 리뷰는 ${pick.split("/")[1]}를 추천했지만(${one(why, 60) || "까닭 없음"}) PO는 ${chosen.split("/")[1]}를 골랐습니다. PO의 말: 「${one(quote, 80)}」`;
}

/** N04 되돌림이 디자인을 「아직」으로 본 것이면 그 디자인 노드 (조각 6 10단계): 디자인 노드로 되돌리거나 디자인 원인이면 */
export function designRejectNode(nodes: NodeSet, to: string | undefined, cause: Cause | undefined): string | null {
  if (to && getNode(nodes, to).figma) return to;
  if (cause === "design_wrong" || cause === "design_missing_state") return "N03F";
  return null;
}

export function approveReview(root: string, reviewId: string, quote: string, who: Speaker = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  if (!quote.trim()) throw new PoError("PO의 말을 그대로 남겨야 합니다 (--quote \"…\")");
  const learnPage = readEvents(root).events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId && e.page === "learn");
  if (learnPage) return approveLearnReview(root, learnPage, quote, who);
  const nodes = loadNodes();
  const H = nodes.version;
  const { review, node, feature, task, sprint, features } = checkReview(root, nodes, reviewId);
  const def = getNode(nodes, node);
  if (def.answer) throw new PoError(`${reviewId}는 스프린트 리뷰 페이지입니다. 승인하지 않고 PO의 답을 4dd feedback --review ${reviewId} --quote "<PO의 말>"로 남깁니다`);
  // 버튼 답 (조각 4 7단계): 설정의 PO만 승인한다. 버튼 글의 검토 ID와 해시 앞 8자가 이 페이지와 같아야 한다
  if (!checkPageSpeaker(root, who, readEvents(root).events)) refuseAsOpinion(root, nodes, node, reviewId, quote, who, { task, feature, ...(sprint ? { sprint } : {}) });
  if (who.channel === "page") {
    const b = parseButtonText(quote);
    if (!b || b.kind !== "approve") throw new PoError(`버튼 승인 글은 「승인 ${reviewId} · ${review.hash.slice(0, 8)}」 꼴입니다: ${quote.slice(0, 60)}`);
    if (b.review !== reviewId || b.hash !== review.hash.slice(0, 8)) throw new PoError(`버튼을 누른 페이지(${b.review} · ${b.hash})가 지금 검토 페이지(${reviewId} · ${review.hash.slice(0, 8)})와 다릅니다. 새 페이지를 보여 주고 다시 받습니다`);
    if (b.draft) who = { ...who, draft: b.draft };
  }
  const page = { ...whoHash(who.who), ...(who.comment ? { comment: who.comment } : {}) };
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
    appendEvent(root, H, { type: "human", id, node, task: null, kind: "approve", sprint, review: reviewId, by: who.by ?? "po", channel: who.channel ?? "chat", text_hash: hash, ...page });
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
    // 조각 6 시안: 시안이 있는 검토면 PO가 고른 시안이 브랜드 방향과 레퍼런스가 된다 (고르지 않으면 승인하지 않음)
    const drafts = draftsForPage(root, events);
    let chosen: string | null = null;
    let files = review.files;
    if (drafts && !chosenDraft(events)) {
      const letter = (who.draft ?? "").trim().toUpperCase();
      if (!letter) throw new PoError(`시안 ${drafts.drafts.length}개 가운데 하나를 골라 승인합니다 (--draft ${drafts.drafts.map((d) => d.id).join("|")}). 다시 보고 싶으면 4dd drafts again|refine`);
      if (!drafts.drafts.some((d) => d.id === letter)) throw new PoError(`이번 차례(r${drafts.round})에 시안 ${letter}가 없습니다: ${drafts.drafts.map((d) => d.id).join(", ")}`);
      chosen = `r${drafts.round}/${letter}`;
      files = hashFiles(root, applyChosenDraft(root, H, chosen));
    }
    // 조각 6 10단계: 그 차례 시안 리뷰의 추천을 함께 남긴다. PO가 다른 시안을 고르면 회고의 학습 후보 (각본 PO는 빼고, 되돌림과 같음)
    const pick = chosen && drafts?.review?.pick ? `r${drafts.round}/${drafts.review.pick}` : null;
    appendEvent(root, H, { type: "human", id, node, task: null, kind: "approve", review: reviewId, by: who.by ?? "po", channel: who.channel ?? "chat", text_hash: hash, ...page, ...(chosen ? { draft: chosen } : {}), ...(pick ? { draft_pick: pick } : {}) });
    const lid = chosen && pick && pick !== chosen && who.by !== "script" ? addLearningCandidate(root, H, draftPickText(pick, chosen, quote, drafts?.review?.pick_why ?? ""), [reviewId, id], DRAFT_NODE, "draft_pick") : null;
    const pk = nextId(readEvents(root).events, "PK");
    appendEvent(root, H, { type: "packet", id: pk, boundary: "product", files, refs: (readProduct(root)?.conditions ?? []).map((c) => c.id), review: reviewId });
    writeBaseline(root, computeBaseline(root, loadConfig(root)));
    const sha = commit(root, node, null, `${node}: 승인 (제품 목표, ${reviewId})`, [`4DD-Human: ${id}`, `4DD-Review: ${reviewId}`, `4DD-Packet: ${pk}`]);
    appendEvent(root, H, { type: "commit", sha, node, task: null });
    loadState(root);
    return `${id} 승인을 남겼습니다 (${reviewId}, 패킷 product ${pk}${chosen ? `, 고른 시안 ${chosen}을 브랜드 방향과 레퍼런스로` : ""}${lid ? `. 시안 리뷰의 추천(${pick})과 달라 학습 후보 ${lid}로 더했습니다` : ""}). 4dd run으로 이어 갑니다`;
  }
  appendEvent(root, H, { type: "human", id, node, task, kind: "approve", ...(sprint ? { sprint } : { feature }), review: reviewId, by: who.by ?? "po", channel: who.channel ?? "chat", text_hash: hash, ...page });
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
  beginOp(root);
  if (!quote.trim()) throw new PoError("PO의 말을 그대로 남겨야 합니다 (--quote \"…\")");
  const learnPage = readEvents(root).events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId && e.page === "learn");
  if (learnPage) return fixLearnReview(root, learnPage, quote, opts);
  const nodes = loadNodes();
  const H = nodes.version;
  const { node, feature, task, sprint, features } = checkReview(root, nodes, reviewId);
  const def = getNode(nodes, node);
  // 버튼 답 (조각 4 7단계): 설정의 PO만 되돌린다. 버튼 글 「고칠 점 RV7 · <글>」의 글만 PO의 말로 남긴다
  if (!checkPageSpeaker(root, opts, readEvents(root).events)) refuseAsOpinion(root, nodes, node, reviewId, quote, opts, { task, feature, ...(sprint ? { sprint } : {}) });
  if (opts.channel === "page") {
    const b = parseButtonText(quote);
    if (!b || b.kind !== "fix" || b.review !== reviewId) throw new PoError(`버튼 되돌림 글은 「고칠 점 ${reviewId} · <글>」 꼴입니다: ${quote.slice(0, 60)}`);
    quote = b.body;
  }
  const page = { ...whoHash(opts.who), ...(opts.comment ? { comment: opts.comment } : {}) };
  if (def.approve?.packet === "done" && sprint) {
    // 서비스 완성을 미룸 (조각 4 N44): 스프린트를 닫고 다음 스프린트의 스토리를 기다린다. PO의 말은 그대로 남긴다
    const { events } = readEvents(root);
    const id = nextId(events, "HU");
    const hash = saveText(root, id, quote);
    appendEvent(root, H, { type: "human", id, node, task: null, kind: "reject", sprint, review: reviewId, by: opts.by ?? "po", channel: opts.channel ?? "chat", text_hash: hash, ...page });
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
    // 조각 6: 「디자인 시스템부터」 (N04 design_wrong → N00F). 이미 N04를 통과한 화면 기능이 없을 때만
    if (opts.to) {
      const alt = altRoute(nodes, node, opts.cause);
      if (alt !== opts.to) throw new PoError(`${node}에서 ${opts.cause}로 되돌릴 때 고를 수 있는 다른 출발점은 ${alt ?? "없습니다"} (--to)`);
      const blocker = approvedScreenFeatures(root, readEvents(root).events);
      if (blocker.length) throw new PoError(`이미 화면을 승인한 기능(${blocker.join(", ")})이 있어 디자인 시스템부터 다시 그릴 수 없습니다. 화면만 고치려면 --to 없이 ${opts.cause}로 되돌립니다`);
    }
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
    ...page,
  });
  // PO의 말도 학습 후보 (조각 2 정한 것): 같은 종류의 되돌림이 반복되면 지시문 「주의점」 후보가 된다.
  // 디자인을 「아직」으로 되돌리면(디자인 노드로, 또는 디자인 원인) 그 디자인 노드의 후보로 (조각 6 10단계)
  const design = designRejectNode(nodes, opts.to, opts.cause);
  const lid = opts.by === "script" ? null : design ? addLearningCandidate(root, H, quote, [reviewId, id], design, "design_reject") : addLearningCandidate(root, H, quote, [reviewId, id], node);
  const sha = commit(root, node, target ?? feature, `${node}: 되돌림 (${sprint ?? feature ?? "제품 목표"}, ${reviewId})`, [...(task ? [`4DD-Task: ${task}`] : []), `4DD-Human: ${id}`, `4DD-Review: ${reviewId}`]);
  appendEvent(root, H, { type: "commit", sha, node, task });
  loadState(root);
  const where = opts.cause && opts.to ? `${opts.cause}, 디자인 시스템(${opts.to})부터` : opts.cause ? `${opts.cause}로 스펙부터` : feature === null ? "제품 목표를 다시" : `${opts.to}${target ? ` (${target})` : ""}부터`;
  return `${id} 되돌림을 남겼습니다 (${where}). PO의 말이 다음 차례의 힌트가 됩니다${lid ? `. 학습 후보 ${lid}로 더했습니다` : ""}. 4dd run으로 이어 갑니다`;
}

// ---------------------------------------------------------------- 4dd feedback (N33, 조각 4)

export interface FeedbackOptions {
  /** po: PO의 답 (스프린트 리뷰의 기다림을 풂) · stakeholder: 이해관계자 · script: 각본 PO. 버튼 답은 보낸 사람이 설정의 PO가 아니면 이해관계자 */
  by?: "po" | "stakeholder" | "script";
  /** 버튼 글이나 카드 댓글의 아티팩트 댓글 ID (조각 4 7단계) */
  comment?: string;
  /** 보낸 사람 이름 (원장에는 해시만) */
  who?: string;
  /** 어느 카드에 단 말인가 (R4, S5, T6, P1) */
  on?: string;
  /** PO가 「채움」이라고 한 완성 조건 (확인 방법이 PO인 것) */
  fills?: string[];
  channel?: "chat" | "terminal" | "page";
}

/**
 * 스프린트 리뷰 피드백을 그대로 남긴다. 그 스프린트의 리뷰 페이지(N33)에 단 말만, 그 스프린트의 리뷰가 끝나기 전에만 받는다.
 * PO의 답은 최신 페이지에, 「의견 없음」도 답이다. 「채움」은 PO만 할 수 있고 확인 방법이 PO인 완성 조건만이다
 */
export function recordFeedback(root: string, reviewId: string, quote: string, opts: FeedbackOptions = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  if (!quote.trim()) throw new PoError("PO나 이해관계자의 말을 그대로 남겨야 합니다 (--quote \"…\"). 할 말이 없으면 「의견 없음」도 답입니다");
  const nodes = loadNodes();
  const H = nodes.version;
  const { state } = loadState(root);
  const { events } = readEvents(root);
  let by = opts.by ?? "po";
  // 버튼 글과 카드 댓글 (조각 4 7단계): 보낸 사람이 설정의 PO가 아니면 이해관계자의 말로 남는다. 버튼 글 「피드백 RV7 · <글>」은 글만 남긴다
  if (opts.channel === "page") {
    if (by !== "stakeholder" && !checkPageSpeaker(root, { channel: "page", ...(opts.who ? { who: opts.who } : {}), ...(opts.comment ? { comment: opts.comment } : {}) }, events)) {
      if (opts.fills?.length) throw new PoError(`${opts.who}님은 설정의 PO가 아니라 완성 조건을 「채움」으로 정할 수 없습니다`);
      by = "stakeholder";
    } else if (by === "stakeholder" && commentUsed(events, opts.comment)) throw new PoError(`이미 옮긴 댓글입니다: ${opts.comment}`);
    const b = parseButtonText(quote);
    if (b) {
      if (b.kind !== "feedback" || b.review !== reviewId) throw new PoError(`스프린트 리뷰의 버튼 글은 「피드백 ${reviewId} · <글>」 꼴입니다: ${quote.slice(0, 60)}`);
      quote = b.body;
    }
  }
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
    ...(opts.comment ? { comment: opts.comment } : {}),
  });
  const sha = commit(root, review.node, null, `${review.node}: 피드백 ${id} (${review.sprint}, ${reviewId})`, [`4DD-Feedback: ${id}`, `4DD-Review: ${reviewId}`]);
  appendEvent(root, H, { type: "commit", sha, node: review.node, task: null });
  loadState(root);
  if (by === "stakeholder") return `${id} 이해관계자의 말을 남겼습니다 (${review.sprint} 스프린트 리뷰). PO의 답을 받으면 함께 분류합니다`;
  return `${id} PO의 답을 남겼습니다 (${review.sprint} 스프린트 리뷰${fills.length ? `, 채움 ${fills.join(", ")}` : ""}). 고칠 점이 더 있으면 같은 명령으로 하나씩 남기고, 4dd run으로 피드백을 분류해 다음 스프린트로 이어 갑니다`;
}

// ---------------------------------------------------------------- 표본 카드의 답 (조각 5 6단계)

export interface SampleAnswerOptions extends Speaker {
  /** keep: 그대로 · fix: 고칠 점. 없으면 글이 「그대로」면 keep, 아니면 fix */
  answer?: "keep" | "fix";
}

/**
 * 표본 카드(N15 페이지의 N12 표본, N33 페이지의 작업 완료 표본)에 단 답을 남긴다. 「그대로」는 답만, 「고칠 점」은 하네스가 바로 버그 피드백으로 분류한다:
 * 다음 스프린트에서 그 기능을 다시 열고(스토리는 스프린트 리뷰 분류 때 함께 적음), 스프린트 리뷰의 기다림은 풀지 않는다.
 * 버튼 답은 설정의 PO만 (작업 완료 표본은 설정의 개발자도). 다른 사람의 글은 의견으로 남는다. 스프린트 리뷰의 피드백 분류가 끝나면 받지 않는다
 */
export function answerSample(root: string, reviewId: string, sampleId: string | null, quote: string, opts: SampleAnswerOptions = {}, env: NodeJS.ProcessEnv = process.env): string {
  refuseInSession(env);
  beginOp(root);
  if (!quote.trim()) throw new PoError('표본의 답을 그대로 남깁니다 (--quote "그대로" 또는 고칠 점)');
  const nodes = loadNodes();
  const H = nodes.version;
  const events = readEvents(root).events;
  let answer = opts.answer;
  let body = quote.trim();
  const button = parseSampleButton(quote);
  if (opts.channel === "page" || button) {
    if (!button) throw new PoError(`표본 카드의 버튼 글은 「표본 SM… ${reviewId} · 그대로」나 「표본 SM… ${reviewId} · <고칠 점>」 꼴입니다: ${quote.slice(0, 60)}`);
    if (button.review !== reviewId || (sampleId && button.sample !== sampleId)) throw new PoError(`버튼 글(${button.sample} · ${button.review})이 고른 표본과 페이지(${sampleId ?? "-"} · ${reviewId})와 다릅니다`);
    sampleId = button.sample;
    answer = button.answer;
    body = button.body;
  }
  if (!sampleId) throw new PoError("어느 표본에 답하는지 --sample SM…로 적습니다");
  if (!answer) answer = body === "그대로" ? "keep" : "fix";
  const draw = sampleDraws(events).find((d) => d.id === sampleId);
  if (!draw?.picked) throw new PoError(`뽑힌 표본 ${sampleId}가 없습니다`);
  if (sampleAnswers(events).some((a) => a.id === sampleId)) throw new PoError(`${sampleId}에는 이미 답했습니다`);
  const review = events.find((e): e is ReviewEvent => e.type === "review" && e.action === "built" && e.id === reviewId);
  if (!review) throw new PoError(`검토 페이지 ${reviewId}가 없습니다`);
  const page = nodes.nodes[draw.point]?.sample?.page;
  if (review.node !== page || review.sprint !== draw.sprint) throw new PoError(`${sampleId}의 카드는 ${draw.sprint} 스프린트의 ${page} 페이지에 있습니다 (${reviewId}는 ${review.sprint ?? "-"}의 ${review.node})`);
  const { state } = loadState(root);
  const reviewed = events.some((e) => e.type === "node_end" && !!nodes.nodes[e.node]?.answer && e.sprint === draw.sprint && e.result === "pass");
  if (state.sprint !== draw.sprint || reviewed) throw new PoError(`${draw.sprint} 스프린트 리뷰가 끝나 표본 ${sampleId}의 답을 받지 않습니다. 고칠 것은 4dd story로 받습니다`);
  let by: "po" | "dev" | "script" = opts.by ?? "po";
  if (opts.channel === "page") {
    const config = loadConfig(root);
    const dev = draw.point === "N29" && !!config.dev && !!opts.who?.trim() && sameName(opts.who, config.dev.name);
    if (dev) {
      if (commentUsed(events, opts.comment)) throw new PoError(`이미 옮긴 댓글입니다: ${opts.comment}`);
      by = "dev";
    } else if (!checkPageSpeaker(root, opts, events)) {
      refuseAsOpinion(root, nodes, review.node, reviewId, quote, opts, { task: null, ...(review.sprint ? { sprint: review.sprint } : {}) });
    }
  }
  const who = { channel: opts.channel ?? "chat", ...whoHash(opts.who), ...(opts.comment ? { comment: opts.comment } : {}) } as const;
  const base = { type: "sample" as const, id: sampleId, point: draw.point, target: draw.target, sprint: draw.sprint, review: reviewId, by, ...who };
  if (answer === "keep") {
    appendEvent(root, H, { ...base, answer: "keep" });
    const sha = commit(root, review.node, null, `${review.node}: 표본 ${sampleId} 그대로 (${draw.target}, ${reviewId})`, [`4DD-Review: ${reviewId}`, `4DD-Sample: ${sampleId}`]);
    appendEvent(root, H, { type: "commit", sha, node: review.node, task: null });
    return `${sampleId} 표본(${draw.target})에 「그대로」를 남겼습니다. 표본 비율은 사람이 고친 비율로 바뀝니다`;
  }
  // 고칠 점: 하네스가 바로 버그 피드백으로 분류한다 (다음 스프린트에서 그 기능을 다시 엶)
  const task = draw.point === "N29" ? draw.target : null;
  const feature = task ? featureOfTask(root, task) : draw.target;
  if (!feature) throw new PoError(`${draw.target}의 기능을 찾지 못했습니다`);
  const refs = task ? (checkProject(root).flatMap((t) => t.tasks).find((t) => t.id === task)?.reqs ?? []) : [];
  const fb = nextId(events, "FB");
  const hash = saveText(root, fb, body);
  appendEvent(root, H, {
    type: "feedback",
    id: fb,
    node: review.node,
    sprint: draw.sprint,
    review: reviewId,
    by: by === "script" ? "script" : by,
    ...whoHash(opts.who),
    quote_hash: hash,
    ...(task ? { on: task } : {}),
    channel: who.channel,
    ...(opts.comment ? { comment: opts.comment } : {}),
    sample: sampleId,
  });
  const run = draw.run ?? events.filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end").at(-1)?.id ?? "NR0";
  appendEvent(root, H, { type: "classify", run, node: review.node, feedback: fb, kind: "bug", feature, ...(refs.length ? { refs } : {}), by: "harness", needs_human: false });
  appendEvent(root, H, { ...base, answer: "fix", feedback: fb });
  const sha = commit(root, review.node, null, `${review.node}: 표본 ${sampleId} 고칠 점 → 버그 ${fb} (${feature}, ${reviewId})`, [`4DD-Feedback: ${fb}`, `4DD-Review: ${reviewId}`, `4DD-Sample: ${sampleId}`]);
  appendEvent(root, H, { type: "commit", sha, node: review.node, task: null });
  loadState(root);
  return `${fb} 표본 ${sampleId}의 고칠 점을 버그 피드백으로 남겼습니다 (${feature}${refs.length ? `, ${refs.join(", ")}` : ""}). 다음 스프린트에서 ${feature}를 다시 엽니다 (스토리는 스프린트 리뷰의 피드백 분류 때 함께 적습니다). 스프린트 리뷰의 답은 따로 받습니다`;
}
