// 원장 .4dd/events.jsonl 쓰기·읽기 (하네스 설계 ②·③, 첫 구현 조각 명세 「원장 이벤트」)
//
// 한 줄에 사실 하나를 추가만 한다. 내용은 남기지 않고 ID, 해시, 숫자만 남긴다.
// state.json과 지표는 모두 이 원장에서 다시 만든다. 원장은 기계만 쓴다.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CAUSES, NODE_ID, PACKETS } from "./nodes.ts";

/** 학습 항목이 바뀐 일 (조각 5): 거르기, 시험, 승격, 퇴역, 공통 층으로 올림 */
export const LEARNING_ACTIONS = ["triage", "trial", "promote", "hold", "retire", "common"] as const;
/** 학습 항목 ID: 프로젝트 층 L5, 공통 층 LC1 (조각 5 5단계: 공통 층은 하네스 저장소에 따로 번호를 매겨 프로젝트의 L 번호와 겹치지 않음) */
export const LEARNING_ID = /^L(C)?\d+$/;
/**
 * 학습 항목 판정 (조각 5). 거르기: rule(규칙) · spec(스펙에 둘 것) · once(한 번뿐)
 * · 시험: better(흔들림보다 크게 나아짐) · same(차이 없음) · worse(나빠짐) · incomplete(다 돌지 못함)
 */
export const LEARNING_VERDICTS = ["rule", "spec", "once", "better", "same", "worse", "incomplete"] as const;
/**
 * 퇴역이나 미룸의 까닭 (조각 5): spec·once(거르기) · worse(시험에서 나빠짐) · no_gain(세 스프린트 동안 나아지지 않음)
 * · budget(크기 예산을 넘음) · stale(지시문이 승격 때와 다름) · no_evidence(근거가 원장에 없음) · human(사람이 정함) · cost(시험 비용 상한)
 */
export const LEARNING_REASONS = ["spec", "once", "worse", "no_gain", "budget", "stale", "no_evidence", "human", "cost"] as const;

/** 스프린트 리뷰 피드백의 분류 (조각 4 N33): 새 요구, 화면 수정, 버그, 의견 */
export const FEEDBACK_KINDS = ["new", "screen", "bug", "opinion"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const SCHEMA_VERSION = 1;
export const DIR = ".4dd";
export const EVENTS_FILE = "events.jsonl";

export const eventsPath = (root: string) => join(root, DIR, EVENTS_FILE);

const Node = z.string().regex(NODE_ID);
const Task = z.string().regex(/^T\d+$/);
const Cause = z.enum(CAUSES);
const Id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}\\d+$`), `${prefix}숫자 꼴이어야 합니다`);
/** 기능 폴더 이름 (specs/<기능>/) */
export const FEATURE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const Feature = z.string().regex(FEATURE_NAME, "기능 이름은 영문 소문자, 숫자, -만 씁니다");
/** 스프린트 ID (조각 4: 스토리 여러 개를 한 스프린트로 묶음) */
const Sprint = Id("SP");
const FileHash = z.strictObject({ path: z.string().min(1), hash: z.string().min(1) });

const Common = {
  ts: z.iso.datetime({ offset: true }),
  schema_version: z.literal(SCHEMA_VERSION),
  harness: z.string().regex(/^\d+\.\d+\.\d+$/),
};

const Loaded = z.strictObject({
  kind: z.enum(["instruction", "skill", "learning", "file"]),
  id: z.string().min(1),
  hash: z.string().min(1).optional(),
  /** 넣으려다 넣지 않은 이미지의 까닭 (조각 6: 이미지가 아님, 해독하지 못함, 너무 큼, 관문이 재지 못함) */
  skipped: z.string().min(1).optional(),
});

export const EventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("run_start"), ...Common, run: Id("RUN"), agent: z.enum(["claude", "codex"]), feature: z.string().min(1), stage: z.number().int().min(0).max(4).optional() }),
  z.strictObject({
    type: z.literal("node_start"),
    ...Common,
    id: Id("NR"),
    node: Node,
    task: Task.nullable(),
    feature: Feature.optional(),
    sprint: Sprint.optional(),
    session: z.string().min(1).nullable(),
    /**
     * 이 노드 바로 앞에서 프로필 때문에 건너뛴 노드 (조각 5 7단계: lite는 N03W·N03F·N26F·N31F, 스프린트 기능이 모두 lite면 N41~N43).
     * 건너뛴 노드마다 node_end를 쓰면 첫 통과율 같은 지표에 섞이므로, 그다음에 도는 노드의 시작에 남긴다
     */
    skipped: z.array(z.strictObject({ node: Node, reason: z.enum(["profile"]) })).min(1).optional(),
  }),
  z.strictObject({
    type: z.literal("node_end"),
    ...Common,
    id: Id("NR"),
    node: Node,
    task: Task.nullable(),
    /** Stage 0·1의 노드에는 작업이 없으므로 기능으로 묶는다 (조각 2) */
    feature: Feature.optional(),
    /** Stage 1의 노드는 스프린트로 묶는다 (조각 4). N11·N15는 기능 없이, N12~N14는 기능과 함께 */
    sprint: Sprint.optional(),
    result: z.enum(["pass", "fail", "wait"]),
    cause: Cause.optional(),
    /** N29에서 작업을 끝냈을 때 true */
    task_done: z.boolean().optional(),
    /** N22에서 작업의 시나리오가 앞 작업의 구현으로 이미 통과했을 때 true (작업 분해가 겹친 신호) */
    already_met: z.boolean().optional(),
    /** 실패했을 때 원인 경로 대신 갈 곳 (N27 리뷰가 인수 테스트를 고치라고 했을 때 N22) */
    next: Node.optional(),
    /** next에서 고친 뒤 이어서 갈 곳 (N22에서 인수 테스트를 고친 뒤 N26) */
    then: Node.optional(),
    /** 이 차례가 쓴 작업 세션 ID (Codex는 첫 차례가 끝나야 안다) */
    session: z.string().min(1).nullable().optional(),
    loaded: z.array(Loaded).default([]),
    tokens: z.strictObject({ input: z.number().int().min(0), output: z.number().int().min(0), cached: z.number().int().min(0).optional() }).optional(),
    cost_usd: z.number().min(0).optional(),
    minutes: z.number().min(0),
    turns: z.number().int().min(0).optional(),
    /** 이어 쓴 세션의 누적 표시 가격 (cost_usd는 이번 차례 몫만). 다음 차례가 이 값을 빼서 자기 몫을 낸다 */
    session_cost: z.strictObject({ session: z.string().min(1), usd: z.number().min(0) }).optional(),
    /** 리뷰 세션 노드(N27)의 세션. 작업 세션(session)과 따로 두어, 다음 작업 노드가 리뷰 세션을 이어 쓰지 않게 한다 */
    review_session: z.string().min(1).optional(),
    /** Figma 도구를 부른 수 (조각 3: 하루 읽기 한도 안에 드는지) */
    figma_calls: z.strictObject({ read: z.number().int().min(0), write: z.number().int().min(0) }).optional(),
    /** 노드 안의 다른 차례 (조각 5 4단계): promote = N44 뒤 승격 리뷰(L1). 노드의 통과·실패와 상관없이 그 차례의 비용만 남긴다 */
    part: z.enum(["promote", "research", "drafts"]).optional(),
    /** 시안 차례 번호 (조각 6, N00F의 research·drafts 부분): design/drafts/r<번호>/ */
    round: z.number().int().min(1).optional(),
    /**
     * 디자인 노드 리뷰의 등급과 점수 (조각 6). 숫자만 남긴다: 등급별 지적 수, 닐슨 휴리스틱 합계와 매긴 수(N03F),
     * 「다른 제품이 그대로 써도 되나」(N00F·N03F). 합격은 등급(P0·P1 없음)으로만 가르고 점수는 회고의 추이로 쓴다
     */
    review_scores: z
      .strictObject({
        p0: z.number().int().min(0),
        p1: z.number().int().min(0),
        p2: z.number().int().min(0),
        p3: z.number().int().min(0),
        heuristics: z.number().int().min(0).max(40).optional(),
        applicable: z.number().int().min(0).max(10).optional(),
        generic: z.boolean().optional(),
      })
      .optional(),
  }),
  z.strictObject({
    type: z.literal("gate_run"),
    ...Common,
    id: Id("GR"),
    node: Node,
    task: Task.nullable(),
    run: Id("NR"),
    exit: z.number().int(),
    result: z.enum(["pass", "fail"]),
    flaky_rerun: z.boolean().optional(),
    tests: z.strictObject({ total: z.number().int().min(0), failed: z.number().int().min(0), skipped: z.number().int().min(0).optional() }).optional(),
    /** 화면 기능의 인수 테스트를 돌린 플랫폼 (조각 3) */
    platform: z.enum(["android", "web"]).optional(),
    /** 명령이 걸린 시간 (조각 3: 앱 빌드·플로우 시간을 보고서에서 봄) */
    seconds: z.number().min(0).optional(),
    /** 앱 빌드 명령 ({e2e.build}) */
    build: z.boolean().optional(),
    /** 작업이 package.json에 더한 패키지를 하네스가 설치한 명령 (조각 3) */
    install: z.boolean().optional(),
    /** 화면 비교 한 건 (N26F): 시나리오, 다른 픽셀 비율, 허용 비율 */
    scenario: z.string().regex(/^S\d+$/).optional(),
    diff_percent: z.number().min(0).optional(),
    tolerance: z.number().min(0).optional(),
  }),
  z.strictObject({
    type: z.literal("hook_run"),
    ...Common,
    id: Id("HR"),
    hook: z.string().min(1),
    check: z.enum(["trace", "path", "bash", "session", "commit", "diff_lock", "figma"]),
    run: Id("NR").nullable(),
    target: z.string().optional(),
    result: z.enum(["allowed", "blocked"]),
  }),
  /**
   * 분류. 실패 원인 분류(조각 1~3: cause)이거나, 스프린트 리뷰 피드백의 분류(조각 4 N33: feedback, kind) 가운데 하나다.
   * 피드백 분류 kind: new(새 요구 → 새 기능의 스토리) · screen(화면 수정 → 그 기능을 다시 엶) · bug(버그 → 그 기능을 다시 엶, refs의 요구사항은 다시 못 채움)
   * · opinion(의견 → 스토리가 되지 않음). 앞의 셋은 다음 스프린트의 스토리가 된다 (출처는 피드백 ID)
   */
  z
    .strictObject({
      type: z.literal("classify"),
      ...Common,
      run: Id("NR"),
      node: Node,
      cause: Cause.optional(),
      by: z.enum(["harness", "agent", "human"]),
      needs_human: z.boolean(),
      feedback: Id("FB").optional(),
      kind: z.enum(FEEDBACK_KINDS).optional(),
      /** 이어진 기능 (새 요구면 새 기능 이름) */
      feature: Feature.optional(),
      /** 피드백이 겨냥하는 요구사항·시나리오 */
      refs: z.array(z.string().regex(/^[RS]\d+$/)).optional(),
    })
    .refine((e) => (e.cause ? !e.feedback && !e.kind : !!e.feedback && !!e.kind), { message: "실패 원인(cause)이나 피드백 분류(feedback, kind) 가운데 하나만 씁니다" }),
  z.strictObject({
    type: z.literal("human"),
    ...Common,
    id: Id("HU"),
    node: Node,
    task: Task.nullable(),
    /**
     * product: PO가 만들 서비스를 말함 (조각 4, 4dd product). 그 말이 N00의 입력이다
     * · opinion: 설정의 PO가 아닌 사람이 검토 페이지에서 보낸 승인·고칠 점 (조각 4 7단계). 의견으로만 남고 기다림을 풀지 않는다
     */
    kind: z.enum(["approve", "edit", "hint", "reject", "reclassify", "hold", "story", "product", "opinion", "drafts", "blind"]),
    reason: Cause.optional(),
    /** reclassify일 때 바로잡은 원인, reject(N04)일 때 고칠 곳의 원인 */
    cause: Cause.optional(),
    minutes: z.number().min(0).optional(),
    /** 힌트 글, PO의 말, 스토리는 .4dd/human/<id>.md에 두고 원장에는 해시만 */
    text_hash: z.string().optional(),
    // 조각 2: 승인 통로
    feature: Feature.optional(),
    /** 어느 검토 페이지를 보고 한 승인·되돌림인가 */
    review: Id("RV").optional(),
    /** po: PO의 말을 창구가 옮김 · dev: 개발자가 직접 · script: 각본 PO (사람 개입 수에 넣지 않음) */
    by: z.enum(["po", "dev", "script"]).optional(),
    /** page: 검토 페이지의 버튼(아티팩트 댓글의 Claude에게 보내기)으로 온 답 (조각 4 7단계) · issue: GitHub 이슈로 온 스토리·의견 (조각 5 8단계) */
    channel: z.enum(["chat", "terminal", "page", "issue"]).optional(),
    /** 이슈로 온 스토리·의견의 이슈 번호 (조각 5 8단계). 같은 이슈는 한 번만 받는다 */
    issue: z.number().int().positive().optional(),
    /** 보낸 사람 이름의 해시 (조각 4 7단계: 버튼과 댓글) */
    who: z.string().min(1).optional(),
    /** 버튼 글이나 댓글의 아티팩트 댓글 ID (나중에 대조할 수 있게) */
    comment: z.string().min(1).optional(),
    /** 카드 댓글이면 그 카드 (조각 4 7단계, 의견) */
    on: z.string().regex(/^[RSTP]\d+$/).optional(),
    /** 작업 노드의 승인을 되돌릴 때 고칠 노드 (N15 → N11·N13·N14·N15) */
    to: Node.optional(),
    /** 스프린트의 Stage 1에서 한 개입 (조각 4) */
    sprint: Sprint.optional(),
    /** 스토리의 프로필 (조각 5 7단계): full(기본) · lite(화면 Figma 노드를 건너뜀) · spike(임시 폴더에서 N21~N25만 돌고 결과 보고만 남김) */
    profile: z.enum(["full", "lite", "spike"]).optional(),
    /**
     * 시안 (조각 6, 2026-12-04 오너 결정). approve: PO가 고른 시안 (r2/B) · drafts: 「이 시안 다듬기」면 다듬을 시안, 없으면 「새 시안 3개 다시」
     */
    draft: z.string().regex(/^r\d+\/[A-Z]$/).optional(),
    /** approve에서 그 차례 시안 리뷰가 추천한 시안 (조각 6 10단계, r5/C). draft와 다르면 PO가 리뷰의 고름을 바꾼 것 (회고의 학습 후보) */
    draft_pick: z.string().regex(/^r\d+\/[A-Z]$/).optional(),
    /** PO가 제품 목표의 말과 함께 준 좋은 화면 예 (조각 6 2단계, 4dd product): PO 창구가 design/references/에 넣은 파일과 해시, 받은 순서 */
    photos: z.array(FileHash).min(1).max(5).optional(),
    /** 가린 전후 비교의 오너 답 (조각 6, kind blind): 비교 ID, 새 하네스 쪽을 고른 화면 수, 고른 화면 수, 전체 평가 */
    blind: z.strictObject({ id: z.string().min(1), new: z.number().int().min(0), picked: z.number().int().min(0), of: z.number().int().min(1), overall: z.enum(["ready", "not_yet"]).nullable(), old_harness: z.string(), new_harness: z.string() }).optional(),
  }),
  /** 사람 승인이나 스토리를 기다리기 시작함 (조각 2). 기다리는 동안 지휘 프로그램은 돌지 않는다 */
  z.strictObject({ type: z.literal("await_human"), ...Common, node: Node, task: Task.nullable(), feature: Feature.optional(), sprint: Sprint.optional(), reason: z.enum(["review", "story", "not_ready"]) }),
  /** 검토 페이지를 만들거나(built) 게시함(published) (조각 2) */
  z.strictObject({
    type: z.literal("review"),
    ...Common,
    id: Id("RV"),
    action: z.enum(["built", "published"]),
    node: Node,
    task: Task.nullable(),
    /** 제품 목표의 검토(N00)에는 기능이 없다 (조각 4) */
    feature: Feature.optional(),
    /** 스프린트의 검토 페이지(N15)면 스프린트와 그 기능 모두 (feature는 첫 기능) (조각 4) */
    sprint: Sprint.optional(),
    features: z.array(Feature).min(1).optional(),
    files: z.array(FileHash).default([]),
    hash: z.string().min(1),
    url: z.string().url().optional(),
    /** 승격 검토 페이지 (조각 5 4단계): 사람 대기 없이 만드는 N44의 페이지. 서비스 완성 검토와 따로 센다 */
    page: z.enum(["learn"]).optional(),
  }),
  /** 스테이지 패킷: 승인된 산출물의 해시와 ID를 고정함 (설계 ②, 조각 2) */
  z.strictObject({
    type: z.literal("packet"),
    ...Common,
    id: Id("PK"),
    boundary: z.enum(PACKETS),
    /** 제품 목표의 패킷(product)에는 기능이 없다 (조각 4) */
    feature: Feature.optional(),
    /** 스프린트의 패킷 1 → 2는 스프린트의 기능 모두를 고정한다 (feature는 첫 기능) (조각 4) */
    sprint: Sprint.optional(),
    features: z.array(Feature).min(1).optional(),
    files: z.array(FileHash).min(1),
    refs: z.array(z.string()).default([]),
    review: Id("RV"),
  }),
  /**
   * 스프린트 (조각 4). start: N04에서 승인된 기능을 모두 묶어 Stage 1을 시작함 · drop: 기능이 스프린트에서 빠짐(보류, 스토리를 다시 받음)
   * · end: 스프린트가 끝남 · retro: 끝난 스프린트의 회고 노드(node)를 지금 하네스로 다시 함 (조각 5 9단계, 개발자의 `4dd retro again`)
   */
  z.strictObject({
    type: z.literal("sprint"),
    ...Common,
    id: Sprint,
    action: z.enum(["start", "drop", "end", "retro"]),
    /** retro: 다시 할 회고 노드 */
    node: Node.optional(),
    features: z.array(Feature).default([]),
    reason: z.string().min(1).optional(),
    /** 스프린트를 열 때 넣기로 정한 승격된 주의점 (조각 5 4단계). 스프린트 안에서는 이 목록만 넣는다 */
    notes: z.array(z.string().regex(LEARNING_ID)).optional(),
  }),
  /** 가상 기기를 띄우거나 끔 (조각 3) */
  z.strictObject({
    type: z.literal("device"),
    ...Common,
    action: z.enum(["up", "down"]),
    avd: z.string().min(1),
    result: z.enum(["ok", "already", "fail"]),
    boot_seconds: z.number().int().min(0).optional(),
  }),
  /**
   * 완성 조건 진행도 (조각 4). N32가 끝나면 하네스가 센다. filled: 채운 완성 조건 ID · total: 완성 조건 수 · open_bugs: 백로그에 남은 버그 피드백
   * · verified/failed: 이 N32까지 「검증됨」, 「안 됨」인 요구사항 (요구사항마다 가장 최근 판정)
   */
  z.strictObject({
    type: z.literal("progress"),
    ...Common,
    sprint: Sprint,
    run: Id("NR"),
    filled: z.array(z.string().regex(/^P\d+$/)).default([]),
    total: z.number().int().min(0),
    open_bugs: z.number().int().min(0).default(0),
    verified: z.array(z.string().regex(/^R\d+$/)).default([]),
    failed: z.array(z.string().regex(/^R\d+$/)).default([]),
  }),
  /**
   * 스프린트 리뷰 피드백 (조각 4, 4dd feedback). PO나 이해관계자의 말을 그대로 .4dd/human/<FB>.md에 두고 원장에는 해시만.
   * by: po(PO의 답, 스프린트 리뷰의 대기를 풂) · stakeholder(이해관계자, 대기를 풀지 않음) · script(각본 PO)
   * fills: PO가 확인하는 완성 조건을 PO가 「채움」이라고 함 · who: 보낸 사람 이름의 해시 · on: 어느 카드에 단 말인가
   */
  z.strictObject({
    type: z.literal("feedback"),
    ...Common,
    id: Id("FB"),
    node: Node,
    sprint: Sprint,
    review: Id("RV"),
    /** dev: 설정의 개발자가 작업 완료 표본 카드에 단 고칠 점 (조각 5 6단계) */
    by: z.enum(["po", "stakeholder", "script", "dev"]),
    who: z.string().min(1).optional(),
    quote_hash: z.string().min(1),
    on: z.string().regex(/^[RSTP]\d+$/).optional(),
    fills: z.array(z.string().regex(/^P\d+$/)).optional(),
    channel: z.enum(["chat", "terminal", "page"]),
    /** 버튼 글이나 카드 댓글의 아티팩트 댓글 ID (조각 4 7단계) */
    comment: z.string().min(1).optional(),
    /** 표본 카드의 고칠 점 (조각 5 6단계): 하네스가 바로 버그로 분류하고, 스프린트 리뷰의 기다림을 풀지 않는다 */
    sample: Id("SM").optional(),
  }),
  /**
   * 사람 표본 (조각 5 6단계). 표본 자리(N12 통과, N29 작업 완료)마다 비율로 뽑고(picked), 이미 있는 사람 페이지(N15, N33)에 카드로 붙인다.
   * 뽑기: run(그 자리의 노드 실행), rate(그때 비율), picked, forced(criteria: 기준 변경이 있었던 작업은 비율과 상관없이 늘 뽑음)
   * · 답: review(카드가 붙은 페이지), answer(keep 그대로 · fix 고칠 점), feedback(고칠 점이면 하네스가 버그로 분류한 FB), 보낸 사람
   */
  z
    .strictObject({
      type: z.literal("sample"),
      ...Common,
      id: Id("SM"),
      point: Node,
      /** 기능(N12)이나 작업(N29) */
      target: z.string().regex(/^(T\d+|[a-z0-9][a-z0-9-]*)$/),
      sprint: Sprint,
      run: Id("NR").optional(),
      rate: z.number().min(0).max(1).optional(),
      picked: z.boolean().optional(),
      forced: z.enum(["criteria"]).optional(),
      review: Id("RV").optional(),
      answer: z.enum(["keep", "fix"]).optional(),
      feedback: Id("FB").optional(),
      by: z.enum(["po", "dev", "script"]).optional(),
      channel: z.enum(["chat", "terminal", "page"]).optional(),
      who: z.string().min(1).optional(),
      comment: z.string().min(1).optional(),
    })
    .refine((e) => (e.answer ? e.picked === undefined && !!e.review : e.picked !== undefined && e.rate !== undefined), { message: "표본은 뽑기(rate, picked)나 답(answer, review) 가운데 하나만 씁니다" }),
  /**
   * 서비스 완성 (조각 4). 완성 조건을 모두 채우고 열린 버그가 없는 스프린트의 회고(N44) 뒤 PO가 승인함.
   * 그 뒤 4dd run은 「서비스 완성」이라 답하고 돌지 않는다. PO가 제품 목표를 다시 말하면(4dd product) 다시 연다
   */
  z.strictObject({ type: z.literal("project_done"), ...Common, sprint: Sprint, filled: z.array(z.string().regex(/^P\d+$/)).min(1), review: Id("RV") }),
  /**
   * 시험 세트의 작업 하나를 하네스 한 버전으로 다시 돌린 결과 (조각 4, 4dd replay). compare: 한 번의 비교(같은 세트를 base와 candidate로)
   * · harness_commit: 그 하네스 버전의 커밋 · result: done(끝까지 감) · stopped(사람이 필요해져 그 자리에서 멈춤, 시간 초과 포함) · error(하네스 오류)
   * · first_pass/decisions: 판단 노드 첫 통과 · backtracks: 되돌림(실패한 노드 실행) · stopped: 멈춘 횟수 · from: 앞 비교의 결과를 다시 씀(--reuse-base)
   */
  z.strictObject({
    type: z.literal("replay"),
    ...Common,
    compare: Id("RP"),
    set: z.enum(["small", "large"]),
    role: z.enum(["base", "candidate"]),
    task: Task,
    harness_commit: z.string().regex(/^[0-9a-f]{7,40}$/),
    platforms: z.array(z.enum(["android", "web"])).default([]),
    result: z.enum(["done", "stopped", "error"]),
    first_pass: z.number().int().min(0),
    decisions: z.number().int().min(0),
    backtracks: z.number().int().min(0),
    tokens: z.number().int().min(0),
    cost_usd: z.number().min(0).optional(),
    minutes: z.number().min(0),
    stopped: z.number().int().min(0),
    agent: z.enum(["claude", "codex"]).optional(),
    from: Id("RP").optional(),
    /** 이 실행에 넣은 승격된 주의점 목록의 해시 (조각 5: 같은 하네스 커밋에 줄 하나만 더한 후보와 견줄 때). 없으면 주의점 없이 돎 */
    notes: z.string().regex(/^[0-9a-f]{8,}$/).optional(),
    /** 후보가 시험한 학습 항목 (조각 5, 후보 역할에만) */
    learning: z.string().regex(LEARNING_ID).optional(),
  }),
  /**
   * 학습 항목의 상태가 바뀜 (조각 5, 명세 「원장 이벤트」). 항목의 글은 .4dd/learnings.yaml에 있고 원장에는 ID와 판정만.
   * triage: 회고(N44)가 거름 (verdict rule·spec·once, escalate: 그 노드에 같은 뜻의 주의점이 이미 있어 하네스 변경으로 올림)
   * · trial: 시험 세트로 지금 규칙과 견줌 (compare, verdict) · promote: 승격된 주의점이 됨 (grade L1·human)
   * · retire: 퇴역 (reason) · common: 공통 층으로 올림 (layer common)
   */
  z.strictObject({
    type: z.literal("learning"),
    ...Common,
    id: z.string().regex(LEARNING_ID, "L숫자나 LC숫자 꼴이어야 합니다"),
    action: z.enum(LEARNING_ACTIONS),
    /** 주의점을 넣을 노드 */
    node: Node.optional(),
    layer: z.enum(["project", "common"]).default("project"),
    grade: z.enum(["L1", "human"]).optional(),
    compare: Id("RP").optional(),
    verdict: z.enum(LEARNING_VERDICTS).optional(),
    review: Id("RV").optional(),
    reason: z.enum(LEARNING_REASONS).optional(),
    escalate: z.boolean().optional(),
    /** 어느 스프린트의 회고에서 (거르기, 시험) */
    sprint: Sprint.optional(),
    /** 사람이 승격 검토 페이지에서 정함 (조각 5 4단계): 경로, 보낸 사람(해시), 댓글 ID, 남긴 말(.4dd/human/) */
    channel: z.enum(["chat", "terminal", "page"]).optional(),
    who: z.string().min(1).optional(),
    comment: z.string().min(1).optional(),
    text_hash: z.string().min(1).optional(),
  }),
  /**
   * 스파이크 결과 (조각 5 7단계). spike 스토리를 임시 폴더에서 N21~N25로 돌리고 코드는 버린다. 프로젝트에는 이 이벤트와 결과 보고(report)만 남는다.
   * result: done(N25까지 통과) · stopped(사람이 필요해지거나 횟수를 넘어 멈춤) · error(하네스 오류) · tokens: 입력+출력
   */
  z.strictObject({
    type: z.literal("spike"),
    ...Common,
    feature: Feature,
    task: Task,
    result: z.enum(["done", "stopped", "error"]),
    minutes: z.number().min(0),
    tokens: z.number().int().min(0),
    cost_usd: z.number().min(0).optional(),
    report: z.string().min(1),
    /** 멈춘 노드 */
    node: Node.optional(),
    review: Id("HU").optional(),
  }),
  z.strictObject({ type: z.literal("commit"), ...Common, sha: z.string().regex(/^[0-9a-f]{7,40}$/), node: Node, task: Task.nullable() }),
  /** paused: 작업 수 한도로 잠시 멈춤 (그대로 다시 돌리면 됨) · stopped: 사람이 고치고 승인해야 다시 감 · error: 하네스 오류 */
  z.strictObject({ type: z.literal("run_end"), ...Common, run: Id("RUN"), reason: z.enum(["done", "wait_human", "paused", "error", "stopped"]) }),
]);

export type LedgerEvent = z.infer<typeof EventSchema>;
export type EventType = LedgerEvent["type"];
/** 쓰는 쪽이 채우지 않아도 되는 공통 필드를 뺀 이벤트 (기본값이 있는 필드는 빼도 된다) */
type EventInput = z.input<typeof EventSchema>;
export type NewEvent = EventInput extends infer E ? (E extends EventInput ? Omit<E, "ts" | "schema_version" | "harness"> & { ts?: string } : never) : never;

export class LedgerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerError";
  }
}

function describe(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join(".") || "(맨 위)"}: ${i.message}`).join("; ");
}

/**
 * 다음 node_start에 붙일 「프로필 때문에 건너뛴 노드」 (조각 5 7단계). 지휘 프로그램이 노드를 돌리기 직전에 정하고,
 * 그 노드의 시작을 쓰는 곳(작업 세션, 리뷰 세션, 하네스 판단, 스프린트 리뷰)이 따로 넘기지 않아도 붙는다
 */
let pendingSkips: { root: string; node: string; skipped: { node: string; reason: "profile" }[] } | null = null;
export function carrySkipped(root: string, node: string, skipped: string[]): void {
  pendingSkips = skipped.length ? { root, node, skipped: skipped.map((n) => ({ node: n, reason: "profile" as const })) } : null;
}

/** 원장에 한 줄을 추가한다. 형식이 틀리면 쓰지 않고 던진다. */
export function appendEvent(root: string, harness: string, event: NewEvent): LedgerEvent {
  const carry = event.type === "node_start" && pendingSkips && pendingSkips.root === root && pendingSkips.node === event.node ? { skipped: pendingSkips.skipped } : {};
  if (event.type === "node_start" && pendingSkips?.root === root) pendingSkips = null;
  const full = { ts: new Date().toISOString(), schema_version: SCHEMA_VERSION, harness, ...event, ...carry };
  const parsed = EventSchema.safeParse(full);
  if (!parsed.success) throw new LedgerError(`원장에 쓸 수 없는 이벤트입니다 (${(event as { type?: string }).type ?? "?"}): ${describe(parsed.error)}`);
  mkdirSync(join(root, DIR), { recursive: true });
  // 한 줄을 한 번에 덧붙인다. 훅과 지휘 프로그램이 같은 원장에 쓰더라도 줄이 섞이지 않게 하기 위해서다.
  appendFileSync(eventsPath(root), JSON.stringify(parsed.data) + "\n", { encoding: "utf8", flag: "a" });
  return parsed.data;
}

export interface ReadResult {
  events: LedgerEvent[];
  /** 마지막 줄이 쓰다 끊긴 경우처럼, 읽고 넘어간 문제 */
  warnings: string[];
}

/** 원장을 읽는다. 중간 줄이 깨졌으면 던지고, 마지막 줄만 깨졌으면(쓰다 끊김) 주의로 남기고 넘어간다. */
export function readEvents(root: string): ReadResult {
  const file = eventsPath(root);
  if (!existsSync(file)) return { events: [], warnings: [] };
  const lines = readFileSync(file, "utf8").split("\n");
  const lastIndex = lines.reduce((last, l, i) => (l.trim() ? i : last), -1);
  const events: LedgerEvent[] = [];
  const warnings: string[] = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      if (i === lastIndex) {
        warnings.push(`${i + 1}번째 줄(마지막 줄)이 쓰다 끊겨 읽지 않았습니다`);
        return;
      }
      throw new LedgerError(`원장 ${i + 1}번째 줄이 JSON이 아닙니다`);
    }
    const v = (raw as { schema_version?: unknown }).schema_version;
    if (typeof v === "number" && v > SCHEMA_VERSION) {
      throw new LedgerError(`원장 ${i + 1}번째 줄은 더 새 하네스가 썼습니다 (schema_version ${v})`);
    }
    const parsed = EventSchema.safeParse(raw);
    if (!parsed.success) throw new LedgerError(`원장 ${i + 1}번째 줄 형식 오류: ${describe(parsed.error)}`);
    events.push(parsed.data);
  });
  return { events, warnings };
}

const ID_FIELDS: Record<string, (e: LedgerEvent) => string | undefined> = {
  RUN: (e) => (e.type === "run_start" ? e.run : undefined),
  NR: (e) => (e.type === "node_start" ? e.id : undefined),
  GR: (e) => (e.type === "gate_run" ? e.id : undefined),
  HR: (e) => (e.type === "hook_run" ? e.id : undefined),
  HU: (e) => (e.type === "human" ? e.id : undefined),
  RV: (e) => (e.type === "review" ? e.id : undefined),
  PK: (e) => (e.type === "packet" ? e.id : undefined),
  SP: (e) => (e.type === "sprint" && e.action === "start" ? e.id : undefined),
  FB: (e) => (e.type === "feedback" ? e.id : undefined),
  RP: (e) => (e.type === "replay" ? e.compare : undefined),
  SM: (e) => (e.type === "sample" && e.picked !== undefined ? e.id : undefined),
};

/** 원장에서 이 종류의 다음 ID를 정한다 (RUN, NR, GR, HR, HU, RV, PK, SP, FB, RP, SM). */
export function nextId(events: LedgerEvent[], prefix: keyof typeof ID_FIELDS): string {
  const pick = ID_FIELDS[prefix];
  let max = 0;
  for (const e of events) {
    const id = pick(e);
    if (id) max = Math.max(max, Number(id.slice(prefix.length)));
  }
  return `${prefix}${max + 1}`;
}
