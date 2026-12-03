// 스프린트 리뷰 피드백 (조각 4 5단계, N33)
//
//   PO 창구가 PO와 이해관계자의 말을 그대로 4dd feedback으로 남긴다 (원장 feedback, 말은 .4dd/human/<FB>.md).
//   PO의 답이 오면 분류 세션(읽기 전용)이 피드백마다 넷으로 나눈다: 새 요구 · 화면 수정 · 버그 · 의견.
//   하네스가 분류를 .4dd/sprint/<SP>/feedback.json에 두고 관문(feedback_classified)을 통과하면 원장(classify)에 남기고,
//   앞의 셋을 다음 스프린트의 스토리로 만든다. 새 요구는 새 기능 폴더, 화면 수정·버그는 그 기능을 다시 연다(story.md에 덧붙임).
//   specs/backlog.md는 다음 스프린트로 넘어갈 것의 기록이고 하네스만 쓴다 (원장에서 다시 만든다).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "./config.ts";
import { git } from "./git.ts";
import { appendEvent, DIR, FEATURE_NAME, FEEDBACK_KINDS, readEvents, type FeedbackKind, type LedgerEvent } from "./ledger.ts";
import type { NodeSet } from "./nodes.ts";
import { featureIds, featurePath, featureWorkType, readText, STORY_TYPES, type StoryType } from "./plan.ts";
import { conditionLinks, readProduct, stripTags } from "./product.ts";
import { readVerify, sprintDir } from "./sprintreview.ts";
import { checkProject, featureNames, parseFeature, parseSpec } from "./trace.ts";
import { sampleFixes } from "./sample.ts";

export const BACKLOG_FILE = "specs/backlog.md";
/** 사람의 말을 두는 곳 (context.ts의 HUMAN_DIR과 같음, 순환 import를 피해 따로 둠) */
const HUMAN_DIR = `${DIR}/human`;
export const feedbackFile = (sprint: string) => `${sprintDir(sprint)}/feedback.json`;
export const KIND_WORD: Record<FeedbackKind, string> = { new: "새 요구", screen: "화면 수정", bug: "버그", opinion: "의견" };
export const BY_WORD = { po: "PO", stakeholder: "이해관계자", script: "PO(각본)", dev: "개발자" } as const;

type FeedbackEvent = Extract<LedgerEvent, { type: "feedback" }>;
type ClassifyEvent = Extract<LedgerEvent, { type: "classify" }>;

/** 이 스프린트의 피드백 (원장 순서) */
export function sprintFeedback(events: LedgerEvent[], sprint: string): FeedbackEvent[] {
  return events.filter((e): e is FeedbackEvent => e.type === "feedback" && e.sprint === sprint);
}

/** 피드백 분류 (실패 원인 분류는 빼고) */
export function feedbackClasses(events: LedgerEvent[]): ClassifyEvent[] {
  return events.filter((e): e is ClassifyEvent => e.type === "classify" && !!e.feedback && !!e.kind);
}

/** 아직 분류하지 않은 이 스프린트의 피드백 */
export function unclassified(events: LedgerEvent[], sprint: string): FeedbackEvent[] {
  const done = new Set(feedbackClasses(events).map((c) => c.feedback));
  return sprintFeedback(events, sprint).filter((f) => !done.has(f.id));
}

/** PO의 답이 왔나 (이해관계자의 말만으로는 스프린트 리뷰를 끝내지 않는다) */
export const poAnswered = (events: LedgerEvent[], sprint: string): boolean => sprintFeedback(events, sprint).some((f) => f.by !== "stakeholder" && !f.sample);

/** 피드백의 말 그대로 */
export function readQuote(root: string, id: string): string {
  const file = join(root, HUMAN_DIR, `${id}.md`);
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- 분류 세션의 출력

export interface FeedbackItem {
  feedback: string;
  /** 피드백을 여럿으로 나눴을 때 그 부분 (PO의 말 그대로). 하나면 빈 글자 */
  part: string;
  kind: FeedbackKind;
  /** 이어진 기능 (새 요구면 새 기능 이름, 의견이면 빈 글자) */
  feature: string;
  /** 새 기능의 작업 유형 (기능 단위 프로젝트) */
  type: "" | StoryType;
  refs: string[];
  why: string;
}

export interface FeedbackFile {
  sprint: string;
  run: string;
  items: FeedbackItem[];
}

/** 분류 세션이 돌려줄 형식 (구조화된 출력: 모든 칸이 있어야 하므로 없으면 빈 글자·빈 목록) */
export const FEEDBACK_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          feedback: { type: "string", description: "피드백 ID (FB1)" },
          part: { type: "string", description: "피드백 하나를 여럿으로 나눴을 때 그 부분, PO의 말 그대로. 하나면 빈 글자" },
          kind: { type: "string", enum: [...FEEDBACK_KINDS], description: "new 새 요구 · screen 화면 수정 · bug 버그 · opinion 의견" },
          feature: { type: "string", description: "이어진 기능 이름 (새 요구면 새 기능 이름, 의견이면 빈 글자)" },
          type: { type: "string", enum: ["", ...STORY_TYPES], description: "새 기능의 작업 유형 (기능마다 유형을 정하는 프로젝트의 새 요구만, 아니면 빈 글자)" },
          refs: { type: "array", items: { type: "string" }, description: "피드백이 겨냥하는 요구사항·시나리오 ID (R4, S5). 버그면 요구사항 하나 이상" },
          why: { type: "string", description: "그렇게 나눈 이유 한 문장 (한국어, PO가 읽음)" },
        },
        required: ["feedback", "part", "kind", "feature", "type", "refs", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
} as const;

export function parseFeedbackItems(raw: unknown): FeedbackItem[] | null {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { items?: unknown }).items)) return null;
  const out: FeedbackItem[] = [];
  for (const v of (raw as { items: unknown[] }).items) {
    const x = v as Partial<FeedbackItem>;
    if (typeof x?.feedback !== "string" || !(FEEDBACK_KINDS as readonly string[]).includes(String(x.kind))) return null;
    const type = String(x.type ?? "");
    out.push({
      feedback: x.feedback.trim(),
      part: typeof x.part === "string" ? x.part : "",
      kind: x.kind as FeedbackKind,
      feature: typeof x.feature === "string" ? x.feature.trim() : "",
      type: (STORY_TYPES as readonly string[]).includes(type) ? (type as StoryType) : "",
      refs: Array.isArray(x.refs) ? x.refs.map((r) => String(r).trim()).filter(Boolean) : [],
      why: typeof x.why === "string" ? x.why : "",
    });
  }
  return out;
}

export function readFeedbackFile(root: string, sprint: string): FeedbackFile | null {
  const text = readText(root, feedbackFile(sprint));
  if (text === null) return null;
  try {
    return JSON.parse(text) as FeedbackFile;
  } catch {
    return null;
  }
}

export function writeFeedbackFile(root: string, file: FeedbackFile): void {
  const rel = feedbackFile(file.sprint);
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), JSON.stringify(file, null, 2) + "\n", "utf8");
}

// ---------------------------------------------------------------- 관문 (feedback_classified)

export interface CheckResult {
  ok: boolean;
  detail: string;
}

/**
 * N33 관문: 분류할 피드백마다 분류가 하나 이상 있고, 나눈 부분은 PO의 말 그대로이며, 기능과 카드가 맞음.
 * 새 요구는 새 기능 이름, 화면 수정은 화면이 있는 기능, 버그는 그 기능의 요구사항 하나 이상
 */
export function checkFeedback(root: string, config: Config, sprint: string | null, events: LedgerEvent[]): CheckResult {
  if (!sprint) return { ok: false, detail: "열린 스프린트가 없습니다 (하네스 오류)" };
  const file = readFeedbackFile(root, sprint);
  if (!file) return { ok: false, detail: `${feedbackFile(sprint)}이 없습니다 (분류를 정해진 형식으로 받지 못함)` };
  const pending = unclassified(events, sprint);
  const ids = new Set(pending.map((f) => f.id));
  const features = new Set(featureNames(root));
  const problems: string[] = [];
  for (const fb of pending) {
    const mine = file.items.filter((i) => i.feedback === fb.id);
    if (!mine.length) {
      problems.push(`${fb.id}: 분류가 없습니다`);
      continue;
    }
    const quote = norm(readQuote(root, fb.id));
    if (mine.length > 1 && mine.some((i) => !norm(i.part))) problems.push(`${fb.id}: 여럿으로 나눴으면 항목마다 part에 PO의 말 그대로를 옮깁니다`);
    for (const i of mine) if (norm(i.part) && !quote.includes(norm(i.part))) problems.push(`${fb.id}: part가 PO의 말 그대로가 아닙니다 (「${norm(i.part).slice(0, 40)}」)`);
  }
  for (const i of file.items) {
    if (!ids.has(i.feedback)) {
      problems.push(`분류할 피드백이 아닌 ${i.feedback || "(빈 ID)"}`);
      continue;
    }
    const f = i.feature;
    if (i.kind === "new") {
      if (!FEATURE_NAME.test(f)) problems.push(`${i.feedback}: 새 요구의 기능 이름은 영문 소문자, 숫자, -만 씁니다 (${f || "없음"})`);
      else if (features.has(f) || existsSync(join(root, "specs", f))) problems.push(`${i.feedback}: ${f}는 이미 있는 기능입니다. 새 요구는 새 기능 이름을 짓고, 이미 있는 기능을 고치는 말이면 screen이나 bug로 나눕니다`);
      if (config.work_type === "feature" && !i.type) problems.push(`${i.feedback}: 새 기능의 작업 유형(type: mobile, web, backend)이 없습니다`);
    } else if (i.kind === "screen" || i.kind === "bug") {
      if (!features.has(f)) {
        problems.push(`${i.feedback}: ${KIND_WORD[i.kind]}는 이미 있는 기능을 다시 엽니다. 「기능 목록」의 이름을 씁니다 (${f || "없음"})`);
        continue;
      }
      if (i.kind === "screen" && featureWorkType(root, f, config.work_type) === "backend") problems.push(`${i.feedback}: ${f}는 화면이 없는 기능이라 화면 수정이 될 수 없습니다`);
      const own = featureIds(root, f);
      const foreign = i.refs.filter((r) => !own.R.includes(r) && !own.S.includes(r));
      if (foreign.length) problems.push(`${i.feedback}: ${f}의 ID가 아닌 refs ${foreign.join(", ")}`);
      if (i.kind === "bug" && !i.refs.some((r) => own.R.includes(r))) problems.push(`${i.feedback}: 버그는 스펙과 다르게 동작하는 요구사항 ID를 refs에 하나 이상 적습니다`);
    }
  }
  const count = (k: FeedbackKind) => file.items.filter((i) => i.kind === k && ids.has(i.feedback)).length;
  return problems.length
    ? { ok: false, detail: `N33 분류: ${problems.join(" · ")}` }
    : { ok: true, detail: `N33 분류: 피드백 ${pending.length}개를 ${file.items.length}개로 나눔 (새 요구 ${count("new")}, 화면 수정 ${count("screen")}, 버그 ${count("bug")}, 의견 ${count("opinion")})` };
}

// ---------------------------------------------------------------- 분류 세션의 맥락

/** N33 맥락: 분류할 피드백과 프로젝트의 기능 목록 (세션이 기능과 카드를 찾음) */
export function feedbackBrief(root: string, config: Config, sprint: string, sprintFeatures: string[], events: LedgerEvent[]): string {
  const pending = unclassified(events, sprint);
  const lines: string[] = [`## 분류할 피드백 (${pending.length}개)`];
  for (const fb of pending) {
    lines.push("", `### ${fb.id} · ${BY_WORD[fb.by]}${fb.on ? ` · 카드 ${fb.on}` : ""}${fb.fills?.length ? ` · 완성 조건 ${fb.fills.join(", ")}를 「채움」이라고 함` : ""}`, readQuote(root, fb.id) || "(말이 없습니다)");
  }
  const perFeature = config.work_type === "feature";
  lines.push(
    "",
    `## 기능 목록 (${perFeature ? "기능마다 작업 유형을 정하는 프로젝트: 새 요구면 type을 적습니다" : `작업 유형은 프로젝트 전체가 ${config.work_type}: type은 빈 글자`})`,
    `이번 스프린트(${sprint})의 기능: ${sprintFeatures.join(", ") || "-"}`,
  );
  const links = conditionLinks(root);
  for (const t of checkProject(root)) {
    const f = t.dir.split("/").pop() ?? t.dir;
    lines.push("", `### ${f} · ${featureWorkType(root, f, config.work_type)}`);
    for (const r of t.requirements) lines.push(`- ${r.id} ${stripTags(r.text)}${(links.get(r.id) ?? []).length ? ` (완성 조건 ${links.get(r.id)!.join(", ")})` : ""}`);
    if (t.scenarios.length) lines.push(`- 시나리오: ${t.scenarios.map((s) => `${s.id}(${s.reqs.join(",")}) 「${s.title}」`).join(", ")}`);
  }
  const v = readVerify(root, sprint);
  const failed = (v?.verdicts ?? []).filter((x) => !x.verified);
  if (failed.length) lines.push("", "## 이번 스프린트 검증에서 「안 됨」인 요구사항", ...failed.map((x) => `- ${x.req}: ${x.why}`));
  const p = readProduct(root);
  const po = (p?.conditions ?? []).filter((c) => c.method === "PO");
  if (po.length) lines.push("", "## PO가 확인하는 완성 조건 (PO가 「채움」이라고 한 말은 의견입니다)", ...po.map((c) => `- ${c.id} ${c.text}`));
  return lines.join("\n");
}

// ---------------------------------------------------------------- 분류를 원장과 스토리로

const quoteOf = (root: string, i: FeedbackItem) => norm(i.part) || norm(readQuote(root, i.feedback));

/**
 * 관문을 통과한 분류를 원장(classify)에 남기고, 새 요구·화면 수정·버그를 다음 스프린트의 스토리로 만든다.
 * 이미 있는 기능은 story.md에 「다시 연 스토리」를 덧붙이고, 새 요구는 새 기능 폴더에 story.md를 만든다. 돌려주는 것은 스토리가 된 기능
 */
export function applyClassification(root: string, nodes: NodeSet, nodeId: string, runId: string, sprint: string, items: FeedbackItem[], config: Config): string[] {
  const H = nodes.version;
  const events = readEvents(root).events;
  const byId = new Map(sprintFeedback(events, sprint).map((f) => [f.id, f]));
  for (const i of items) {
    const action = i.kind !== "opinion";
    appendEvent(root, H, {
      type: "classify",
      run: runId,
      node: nodeId,
      feedback: i.feedback,
      kind: i.kind,
      ...(action && i.feature ? { feature: i.feature } : {}),
      ...(action && i.refs.length ? { refs: i.refs.filter((r) => /^[RS]\d+$/.test(r)) } : {}),
      by: "agent",
      needs_human: false,
    });
  }
  // 표본 카드의 고칠 점 (조각 5 6단계): 하네스가 받을 때 이미 버그로 분류했다. 다시 연 스토리에 함께 적는다
  const sampleOf = new Map(sampleFixes(events, sprint).map((x) => [x.feedback, x.sample]));
  const sampled: FeedbackItem[] = feedbackClasses(events).flatMap((c) =>
    c.feedback && sampleOf.has(c.feedback) && c.kind === "bug" && c.feature ? [{ feedback: c.feedback, part: "", kind: "bug" as const, feature: c.feature, type: "" as const, refs: c.refs ?? [], why: "" }] : [],
  );
  const groups = new Map<string, FeedbackItem[]>();
  for (const i of [...items, ...sampled]) if (i.kind !== "opinion" && i.feature) groups.set(i.feature, [...(groups.get(i.feature) ?? []), i]);
  // 스프린트 리뷰의 검증(N32)이 「안 됨」으로 본 요구사항은 그 까닭을 스토리에 함께 적는다. 다시 연 기능의 스펙·시나리오가
  // 빠진 확인을 채우게 하기 위해서다 (조각 4 9단계: PO의 말만 옮기자 R7의 빠진 확인 대신 다른 확인을 더했음)
  const failedWhy = new Map((readVerify(root, sprint)?.verdicts ?? []).filter((v) => !v.verified).map((v) => [v.req, v.why] as const));
  const whyLines = (i: FeedbackItem) =>
    i.kind === "new" ? [] : i.refs.filter((r) => failedWhy.has(r)).map((r) => `  - ${sprint} 검증에서 ${r}은 「안 됨」: ${norm(failedWhy.get(r)!)}`);
  for (const [f, list] of groups) {
    const lines = list.flatMap((i) => [`- ${i.feedback} · ${KIND_WORD[i.kind]}${i.refs.length ? ` (${i.refs.join(", ")})` : ""} · ${BY_WORD[byId.get(i.feedback)?.by ?? "po"]}${sampleOf.has(i.feedback) ? ` · 표본 ${sampleOf.get(i.feedback)}` : ""}: 「${quoteOf(root, i)}」`, ...whyLines(i)]);
    const rel = featurePath(f, "story.md");
    const prev = readText(root, rel);
    let text: string;
    if (list.some((i) => i.kind !== "new")) {
      // 기능을 다시 엶: 스토리 파일에 덧붙인다 (조각 3까지의 기능은 스토리 파일이 없을 수 있음)
      text = `${(prev ?? `# 스토리: ${f}\n`).trimEnd()}\n\n## 다시 연 스토리 (${sprint} 스프린트 리뷰)\n${lines.join("\n")}\n`;
    } else {
      const type = list.find((i) => i.type)?.type;
      const typeLine = config.work_type === "feature" ? `작업 유형: ${type || "backend"}\n\n` : "";
      text = `# 스토리: ${f} (${sprint} 스프린트 리뷰의 피드백)\n\n${typeLine}${lines.join("\n")}\n`;
    }
    mkdirSync(join(root, "specs", f), { recursive: true });
    writeFileSync(join(root, rel), text, "utf8");
  }
  // 다음 스프린트로 넘어갈 것이 생겼거나 이미 기록이 있으면 다시 쓴다 (의견만 있었던 프로젝트에는 만들지 않음)
  if (groups.size || existsSync(join(root, BACKLOG_FILE))) writeBacklog(root, readEvents(root).events);
  return [...groups.keys()];
}

/** specs/backlog.md: 다음 스프린트로 넘어갈 것 (원장에서 다시 만든다). 의견은 넣지 않는다 */
export function writeBacklog(root: string, events: LedgerEvent[]): void {
  const left: string[] = [];
  const taken: string[] = [];
  const feedbackOf = new Map(events.filter((e): e is FeedbackEvent => e.type === "feedback").map((f) => [f.id, f]));
  events.forEach((c, idx) => {
    if (c.type !== "classify" || !c.feedback || !c.kind || c.kind === "opinion" || !c.feature) return;
    const fb = feedbackOf.get(c.feedback);
    const item = fb ? readFeedbackFile(root, fb.sprint)?.items.find((i) => i.feedback === c.feedback && i.kind === c.kind && i.feature === c.feature) : undefined;
    const said = item ? quoteOf(root, item) : norm(readQuote(root, c.feedback));
    const into = events.slice(idx + 1).find((e): e is Extract<LedgerEvent, { type: "sprint" }> => e.type === "sprint" && e.action === "start" && e.features.includes(c.feature!));
    const line = `- ${c.feedback} · ${KIND_WORD[c.kind]} · ${c.feature}${c.refs?.length ? ` (${c.refs.join(", ")})` : ""}${fb ? ` · ${fb.sprint} 스프린트 리뷰 · ${BY_WORD[fb.by]}` : ""}: 「${said}」`;
    (into ? taken : left).push(into ? `${line} → ${into.id}` : line);
  });
  const text = [
    "# 다음 스프린트로 넘어갈 것",
    "",
    "> 하네스가 스프린트 리뷰(N33)의 피드백 분류로 씁니다. 손으로 고치지 않습니다. 새 요구는 새 기능, 화면 수정과 버그는 그 기능을 다시 열어 다음 스프린트의 Stage 0부터 돕니다.",
    "",
    "## 남은 것",
    ...(left.length ? left : ["- 없음"]),
    "",
    "## 다음 스프린트로 간 것",
    ...(taken.length ? taken : ["- 없음"]),
    "",
  ].join("\n");
  writeFileSync(join(root, BACKLOG_FILE), text, "utf8");
}

// ---------------------------------------------------------------- 다시 연 기능 (화면 수정·버그)

/** 이 기능을 다시 연 마지막 피드백 분류(화면 수정·버그)의 원장 위치. 없으면 -1. 그 뒤 기록만 다시 연 기능의 Stage 0이다 */
export function reopenIndex(events: LedgerEvent[], feature: string | null): number {
  if (!feature) return -1;
  return events.findLastIndex((e) => e.type === "classify" && !!e.feedback && (e.kind === "screen" || e.kind === "bug") && e.feature === feature);
}

export interface Reopening {
  /** 같은 분류 실행에서 이 기능을 다시 연 피드백 */
  feedback: string[];
  kinds: FeedbackKind[];
  refs: string[];
  /** 다시 열 때의 커밋 (분류를 남긴 N33 커밋). 「이미 있는 요구사항」과 시나리오를 이 커밋의 것과 견준다 */
  commit: string | null;
}

/** 다시 연 기능이 아직 N04 승인(패킷 0 → 1)을 받지 않았으면 그 내용. 아니면 null */
export function reopening(events: LedgerEvent[], feature: string | null): Reopening | null {
  const i = reopenIndex(events, feature);
  if (i < 0) return null;
  const at = events[i] as ClassifyEvent;
  const after = events.slice(i + 1);
  if (after.some((e) => e.type === "packet" && e.boundary === "0-1" && e.feature === feature)) return null;
  const mine = feedbackClasses(events).filter((c) => c.run === at.run && c.feature === feature && (c.kind === "screen" || c.kind === "bug"));
  const commit = after.find((e): e is Extract<LedgerEvent, { type: "commit" }> => e.type === "commit" && e.node === at.node)?.sha ?? null;
  return { feedback: mine.map((c) => c.feedback!), kinds: [...new Set(mine.map((c) => c.kind!))], refs: [...new Set(mine.flatMap((c) => c.refs ?? []))], commit };
}

/** 커밋 때의 파일 (없으면 null) */
function showAt(root: string, commit: string, rel: string): string | null {
  try {
    return git(root, ["show", `${commit}:${rel}`]);
  } catch {
    return null;
  }
}

/** 다시 열 때의 요구사항과 이어진 완성 조건 (요구사항 줄의 표시가 먼저, 없으면 product.md의 잇기) */
export function requirementsAt(root: string, feature: string, commit: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const spec = showAt(root, commit, featurePath(feature, "spec.md"));
  if (spec === null) return out;
  const productLinks = readProduct(root)?.links ?? [];
  for (const r of parseSpec(spec, "spec.md").requirements) {
    const m = /\s*\((P(?:\d+|-)(?:\s*,\s*P(?:\d+|-))*)\)\s*$/.exec(r.text);
    const tags = m ? m[1].split(",").map((x) => x.trim()) : productLinks.filter((l) => l.reqs.includes(r.id)).map((l) => l.p);
    out.set(r.id, [...new Set(tags)].sort());
  }
  return out;
}

/** 다시 열 때의 시나리오 ID */
export function scenariosAt(root: string, feature: string, commit: string): string[] {
  let files: string[] = [];
  try {
    files = git(root, ["ls-tree", "--name-only", commit, `specs/${feature}/`]).split("\n").filter((f) => f.endsWith(".feature"));
  } catch {
    files = [];
  }
  return files.flatMap((f) => parseFeature(showAt(root, commit, f) ?? "", f).scenarios.map((s) => s.id));
}
