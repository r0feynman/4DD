// 채팅 밖의 입력 통로: GitHub 이슈 (조각 5 8단계)
//
//   4dd run이 시작할 때와 멈추기 전에(그리고 4dd intake가) `4dd` 라벨이 붙은 열린 이슈를 gh로 읽는다.
//   쓴 사람이 설정의 PO(po.github)면 스토리(4dd story, 원장의 통로 issue와 이슈 번호), 아니면 의견으로만 남긴다.
//   하네스가 이슈에 받은 것을 답글로 달고, 검토 페이지를 게시하면 주소를 달고, 그 기능의 스프린트가 끝나면 이슈를 닫는다.
//   승인은 지금처럼 검토 페이지와 채팅에서 받는다(이슈 댓글로 승인하지 않음).
//   이슈 글은 믿을 수 없는 입력이다: PO의 말 그대로 story.md에 들어갈 뿐 하네스는 그 글의 지시를 따르지 않고, 원장에는 해시만 남긴다.
//   하네스가 다는 답글은 정해진 글(기능 이름, 검토 페이지 주소)뿐이고 이슈 글을 되풀어 옮기지 않는다.
//   같은 이슈는 원장에 그 번호가 있으면 다시 받지 않는다. PO가 그 뒤 새 댓글에 「4dd 다시」라고 쓰면 고친 이슈를 다시 받는다.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { loadConfig, type Config } from "./config.ts";
import { git } from "./git.ts";
import { HUMAN_DIR } from "./context.ts";
import { appendEvent, FEATURE_NAME, nextId, readEvents, type LedgerEvent } from "./ledger.ts";
import { loadNodes } from "./nodes.ts";
import { featurePath, readText, sha256, STORY_TYPES, type StoryType } from "./plan.ts";
import { PoError, tellStory } from "./po.ts";
import { loadState } from "./state.ts";
import { mkdirSync, writeFileSync } from "node:fs";

export const RETAKE_WORD = "4dd 다시";
/** 하네스가 다는 답글의 머리. 하네스는 PO의 gh 계정으로 답글을 달기도 하므로, 이 머리로 시작하는 댓글은 PO의 말로 보지 않는다 */
export const REPLY_HEAD = "4DD 하네스";

export class IntakeError extends Error {
  /** 2: 환경 (gh가 없거나 로그인 안 됨) */
  readonly code: number;
  constructor(message: string, code = 2) {
    super(message);
    this.name = "IntakeError";
    this.code = code;
  }
}

interface GhAuthor {
  login: string;
}
export interface GhComment {
  author: GhAuthor;
  body: string;
  createdAt: string;
}
export interface GhIssue {
  number: number;
  title: string;
  body: string;
  author: GhAuthor;
  labels: { name: string }[];
  url?: string;
  comments?: GhComment[];
}

/** gh 명령 (시험은 FOURDD_GH로 대역을 씀) */
const ghBin = (env: NodeJS.ProcessEnv = process.env) => env.FOURDD_GH || "gh";

function gh(root: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const r = spawnSync(ghBin(env), args, { cwd: root, encoding: "utf8", timeout: 60_000, env: { ...env, GH_PROMPT_DISABLED: "1" } });
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") throw new IntakeError("gh가 없습니다. GitHub CLI를 설치하고 gh auth login으로 로그인합니다");
  if (r.status !== 0) throw new IntakeError(`gh ${args.slice(0, 2).join(" ")}가 실패했습니다: ${String(r.stderr || r.stdout).trim().split("\n")[0].slice(0, 200)}`);
  return r.stdout;
}

const repoArgs = (config: Config) => (config.issues?.repo ? ["-R", config.issues.repo] : []);
const labelOf = (config: Config) => config.issues?.label ?? "4dd";

/** 이슈 통로가 켜졌나: 설정에 PO의 GitHub 이름이 있어야 한다 */
export const intakeEnabled = (config: Config): boolean => !!config.po?.github;

/**
 * 열린 이슈 가운데 라벨이 붙은 것 (번호 순). 라벨은 여기서 거른다: gh의 --label 거르기는 검색 색인을 써서
 * 새 이슈가 1분쯤 늦게 보인다 (2026-12-03 비공개 시험 저장소에서 확인)
 */
export function listIssues(root: string, config: Config, env: NodeJS.ProcessEnv = process.env): GhIssue[] {
  const out = gh(root, ["issue", "list", ...repoArgs(config), "--state", "open", "--limit", "100", "--json", "number,title,body,author,labels,url,comments"], env);
  let list: GhIssue[];
  try {
    list = JSON.parse(out) as GhIssue[];
  } catch {
    throw new IntakeError("gh가 돌려준 이슈 목록을 읽지 못했습니다");
  }
  const label = labelOf(config);
  return (Array.isArray(list) ? list : []).filter((i) => (i.labels ?? []).some((l) => l.name === label)).sort((a, b) => a.number - b.number);
}

function comment(root: string, config: Config, issue: number, body: string, env: NodeJS.ProcessEnv): void {
  gh(root, ["issue", "comment", String(issue), ...repoArgs(config), "--body", body], env);
}

/** 이슈 제목으로 기능 이름 후보: 영문·숫자 낱말을 잇고, 없으면 issue-<번호> */
export function featureFromTitle(title: string, issue: number): string {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
  const name = words.join("-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return name && FEATURE_NAME.test(name) ? name : `issue-${issue}`;
}

/** 라벨로 작업 유형(4dd:mobile·web·backend)과 프로필(4dd:lite·spike) */
export function labelsOf(labels: { name: string }[]): { type?: StoryType; profile?: "lite" | "spike" } {
  const names = labels.map((l) => l.name.toLowerCase());
  const type = STORY_TYPES.find((t) => names.includes(`4dd:${t}`));
  const profile = (["lite", "spike"] as const).find((p) => names.includes(`4dd:${p}`));
  return { ...(type ? { type } : {}), ...(profile ? { profile } : {}) };
}

type Human = Extract<LedgerEvent, { type: "human" }>;

/** 이 이슈를 원장에 받은 기록 (스토리나 의견), 원장 순서 */
export function issueRecords(events: LedgerEvent[], issue: number): Human[] {
  return events.filter((e): e is Human => e.type === "human" && e.issue === issue);
}

const sameLogin = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** 이슈의 글 그대로 (제목과 본문). story.md에 PO의 말로 들어간다 */
const issueText = (i: GhIssue) => `${i.title.trim()}\n\n${(i.body ?? "").trim()}`.trim();

function freeFeature(root: string, want: string, issue: number): string {
  const { state } = loadState(root);
  const taken = (f: string) => readText(root, featurePath(f, "spec.md")) !== null || readText(root, featurePath(f, "story.md")) !== null || [...state.stories, ...state.approved, ...state.sprint_features, ...(state.spikes ?? [])].includes(f);
  if (!taken(want)) return want;
  const alt = `${want.slice(0, 40)}-${issue}`;
  return taken(alt) ? `issue-${issue}` : alt;
}

/** PO가 아닌 사람의 이슈 (또는 받지 못한 이슈): 의견으로만 남긴다 */
function recordIssueOpinion(root: string, i: GhIssue, note: string): string {
  const nodes = loadNodes();
  const H = nodes.version;
  const { events } = readEvents(root);
  const id = nextId(events, "HU");
  mkdirSync(join(root, HUMAN_DIR), { recursive: true });
  const text = issueText(i);
  writeFileSync(join(root, HUMAN_DIR, `${id}.md`), text + "\n");
  appendEvent(root, H, { type: "human", id, node: "N01", task: null, kind: "opinion", text_hash: sha256(text).slice(0, 12), channel: "issue", issue: i.number, who: sha256(i.author.login.trim()).slice(0, 12) });
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "--allow-empty", "-m", `N01: 이슈 #${i.number} 의견 (${note})\n\n4DD-Node: N01\n4DD-Human: ${id}`], { FOURDD_NODE: "N01" });
  appendEvent(root, H, { type: "commit", sha: git(root, ["rev-parse", "HEAD"]).trim(), node: "N01", task: null });
  return id;
}

export interface IntakeResult {
  /** 받은 스토리: 이슈 번호와 기능 */
  stories: { issue: number; feature: string }[];
  opinions: number[];
  lines: string[];
}

/**
 * 라벨이 붙은 열린 이슈를 읽어 스토리나 의견으로 남기고 답글을 단다. 이미 받은 이슈는 건너뛰되,
 * 받은 뒤 PO가 「4dd 다시」 댓글을 달았으면 고친 이슈를 다시 받는다
 */
export function intakeIssues(root: string, env: NodeJS.ProcessEnv = process.env): IntakeResult {
  const config = loadConfig(root);
  const out: IntakeResult = { stories: [], opinions: [], lines: [] };
  if (!intakeEnabled(config)) {
    out.lines.push("이슈 통로가 꺼져 있습니다 (4dd.config.yaml의 po.github에 PO의 GitHub 이름을 적으면 켜짐)");
    return out;
  }
  const po = config.po!.github!;
  for (const i of listIssues(root, config, env)) {
    const events = readEvents(root).events;
    const seen = issueRecords(events, i.number);
    const fromPo = sameLogin(i.author.login, po);
    if (seen.length) {
      // 이미 받은 이슈: 받은 뒤에 PO가 「4dd 다시」라고 썼을 때만 다시 받는다
      const since = seen.at(-1)!.ts;
      // 하네스의 답글은 PO의 계정으로 달릴 수 있어(2026-12-03 시험 저장소에서 확인) 머리로 가려 뺀다
      const retake = (i.comments ?? []).some((c) => sameLogin(c.author.login, po) && !c.body.trimStart().startsWith(REPLY_HEAD) && c.body.includes(RETAKE_WORD) && Date.parse(c.createdAt) > Date.parse(since));
      if (!retake || !fromPo) continue;
      const story = seen.filter((h) => h.kind === "story").at(-1);
      const feature = story?.feature ?? freeFeature(root, featureFromTitle(i.title, i.number), i.number);
      try {
        tellStory(root, feature, issueText(i), { by: "po", issue: i.number, who: i.author.login, ...labelsOf(i.labels) }, env);
        out.stories.push({ issue: i.number, feature });
        out.lines.push(`이슈 #${i.number}를 다시 받았습니다: ${feature}`);
        comment(root, config, i.number, `4DD 하네스가 고친 이슈를 다시 받았습니다: 기능 \`${feature}\`. 스펙부터 다시 진행하고, 검토 페이지가 나오면 이 이슈에 주소를 남깁니다.`, env);
      } catch (e) {
        if (!(e instanceof PoError)) throw e;
        recordIssueOpinion(root, i, "다시 받지 못함");
        out.lines.push(`이슈 #${i.number}를 다시 받지 못했습니다: ${e.message}`);
        comment(root, config, i.number, `4DD 하네스가 지금은 다시 받지 못했습니다: ${e.message.split(".")[0]}. 다음 스프린트에서 다시 받으려면 새 이슈를 쓰거나 나중에 「${RETAKE_WORD}」라고 남겨 주세요.`, env);
      }
      continue;
    }
    if (!fromPo) {
      recordIssueOpinion(root, i, "PO가 아닌 사람");
      out.opinions.push(i.number);
      out.lines.push(`이슈 #${i.number}는 PO가 아닌 사람이 써서 의견으로 남겼습니다`);
      comment(root, config, i.number, "4DD 하네스가 이 이슈를 의견으로 남겼습니다. 스토리는 PO가 쓴 이슈만 받습니다. 필요하면 PO에게 전해 주세요.", env);
      continue;
    }
    const { type, profile } = labelsOf(i.labels);
    const feature = freeFeature(root, featureFromTitle(i.title, i.number), i.number);
    try {
      const msg = tellStory(root, feature, issueText(i), { by: "po", issue: i.number, who: i.author.login, ...(type ? { type } : {}), ...(profile ? { profile } : {}) }, env);
      out.stories.push({ issue: i.number, feature });
      out.lines.push(`이슈 #${i.number}를 스토리로 받았습니다: ${feature} (${msg.split(". ")[0]})`);
      const what = profile === "spike" ? "스파이크로 받았습니다. 다음 실행에서 해 보기만 하고 결과 보고를 남깁니다" : "스펙부터 진행하고, 검토 페이지가 나오면 이 이슈에 주소를 남깁니다";
      comment(root, config, i.number, `4DD 하네스가 받았습니다: 기능 \`${feature}\`${type ? ` (${type})` : ""}${profile ? ` · 프로필 ${profile}` : ""}. ${what}. 승인은 검토 페이지와 채팅에서 합니다.`, env);
    } catch (e) {
      if (!(e instanceof PoError)) throw e;
      recordIssueOpinion(root, i, "스토리로 받지 못함");
      out.opinions.push(i.number);
      out.lines.push(`이슈 #${i.number}를 스토리로 받지 못했습니다: ${e.message}`);
      comment(root, config, i.number, `4DD 하네스가 스토리로 받지 못했습니다: ${e.message.split(".")[0]}. 고친 뒤 이 이슈에 「${RETAKE_WORD}」라고 남겨 주세요.`, env);
    }
  }
  return out;
}

/** 이 기능들의 스토리가 된 이슈 번호 */
export function issuesOfFeatures(events: LedgerEvent[], features: string[]): number[] {
  return [...new Set(events.filter((e): e is Human => e.type === "human" && e.kind === "story" && !!e.issue && !!e.feature && features.includes(e.feature)).map((e) => e.issue!))];
}

/** 검토 페이지를 게시하면 그 기능의 이슈에 주소를 답글로 단다 (이슈 통로가 꺼졌거나 gh가 실패해도 게시는 그대로) */
export function noteReviewOnIssues(root: string, features: string[], title: string, url: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const config = loadConfig(root);
  if (!intakeEnabled(config)) return [];
  const done: string[] = [];
  for (const n of issuesOfFeatures(readEvents(root).events, features)) {
    try {
      comment(root, config, n, `4DD 하네스: ${title} 페이지를 게시했습니다. ${url}`, env);
      done.push(`#${n}`);
    } catch {
      // 답글을 못 달아도 게시는 그대로
    }
  }
  return done;
}

/** 스프린트가 끝나면 그 기능의 이슈를 닫는다 (이슈 통로가 꺼졌거나 gh가 실패해도 실행은 그대로) */
export function closeIssuesForSprint(root: string, sprint: string, features: string[], reason: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const config = loadConfig(root);
  if (!intakeEnabled(config)) return [];
  const done: string[] = [];
  for (const n of issuesOfFeatures(readEvents(root).events, features)) {
    try {
      gh(root, ["issue", "close", String(n), ...repoArgs(config), "--comment", `4DD 하네스: ${sprint} 스프린트에서 이 기능을 끝냈습니다 (${reason}). 고칠 것이 있으면 새 이슈로 써 주세요.`], env);
      done.push(`#${n}`);
    } catch {
      // 닫지 못해도 실행은 그대로
    }
  }
  return done;
}
