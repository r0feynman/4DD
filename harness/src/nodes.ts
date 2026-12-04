// 노드 정의(nodes.yaml) 읽기와 형식 검사 (하네스 설계 ①)
//
// nodes.yaml이 노드 정의의 유일한 원본이다. 지휘 프로그램은 여기서 다음 노드,
// 고칠 수 있는 경로, 관문, 실패 원인별로 갈 곳, 횟수 제한을 읽는다.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

/**
 * 실패 원인 통제 어휘 (workflow.md 「실패 원인」). 단어를 더하려면 회고에서 승인받는다.
 * test_wrong (조각 5, 2026-12-03 승인): 구현 노드(N24)가 앞 노드(N23)의 단위 테스트가 스펙이나 기존 API 계약과 다르다고 남긴 원인
 */
export const CAUSES = [
  "code_bug",
  "ui_mismatch",
  "spec_ambiguous",
  "spec_missing_state",
  "design_missing_state",
  "design_wrong",
  "arch_wrong",
  "test_flaky",
  "test_wrong",
  "env",
  "budget_exceeded",
] as const;
export type Cause = (typeof CAUSES)[number];

export const WORK_TYPES = ["mobile", "web", "backend", "feature"] as const;
export type WorkType = (typeof WORK_TYPES)[number];

export const NODE_ID = /^N[0-9][0-9D][FW]?$/;
export const CONTEXT_ITEMS = [
  "task", "requirements", "scenarios", "design", "last_gate", "hint", "diff",
  // 조각 2 (Stage 0·1)
  "story", "spec", "other_specs", "other_designs", "src_map", "ids", "sprint", "tasks", "review_results",
  // 조각 3 (화면 기능)
  "states", "design_system",
  // 조각 3 (Stage 2의 화면 작업: 기준 화면, 플로우 파일, 화면 상태, 디자인 시스템 부품)
  "screens",
  // 조각 4: 제품 목표와 완성 조건 (N00은 PO의 말과 지금 파일, N02는 완성 조건 목록)
  "product",
  // 조각 4: 스프린트 리뷰 (N32가 판정할 요구사항과 그 시연 증거)
  "demo",
  // 조각 4: 스프린트 리뷰 피드백 (N33 분류 세션이 나눌 PO·이해관계자의 말과 프로젝트의 기능 목록)
  "feedback",
  // 조각 4: 회고 (N41~N44). 하네스가 원장으로 뽑은 회고 패킷과 지금까지 쓴 회고
  "retro_packet", "retro",
  // 조각 6: 디자인 레퍼런스. 디자인 원칙(하네스 공통), 브랜드 방향(제품 목표의 칸), 좋은 화면 예(이미지, 하네스가 줄여 넘김), 디자인 근거 기록
  "design_principles", "brand", "design_refs", "rationale",
  // 조각 6 (오너 결정 2026-12-04): 화면 패턴. 화면 종류마다 잘 만든 앱들이 공통으로 하는 것과 피할 흔한 기본값 (하네스 공통, 글만)
  "screen_patterns",
  // 조각 6 (2026-12-04 오너 결정): PO가 고른 시안 (디자인 시스템과 화면이 따름)
  "draft",
] as const;
export const GATE_CHECKS = [
  "scenario_files_exist", "new_tests", "test_count_kept", "tdd_order", "no_new_skips", "locked_unchanged",
  // 조각 2 (Stage 0·1)
  "spec_sections", "trace_scenarios", "trace_full", "design_sections", "sprint_goal", "backlog_ids", "packet_unchanged", "requirements_kept",
  // 조각 3 (화면 기능)
  "tokens_match", "code_connect_complete", "states_complete", "frames_complete", "visual_match", "app_builds",
  // 조각 4 (제품 목표: N00은 칸과 이미 있는 요구사항 잇기, N02는 요구사항마다 완성 조건 ID)
  "product_sections", "product_links",
  // 조각 4 (Stage 3: N31 시연이 시나리오를 모두 담았나, N32가 요구사항마다 판정했나)
  "demo_complete", "verify_complete",
  // 조각 4 (N33: 피드백마다 분류가 있나 · 버그로 다시 연 기능의 N03이 그 잘못을 잡는 시나리오를 더했나)
  "feedback_classified", "bug_scenario",
  // 조각 4 (Stage 4 회고: 줄마다 근거 ID가 원장에 있나 · 개선 항목이 후보로만 더해지고 이미 있는 학습 항목을 고치지 않았나)
  "retro_evidence", "learnings_append_only",
  // 조각 5 (N44 거르기: 거를 후보마다 규칙·스펙에 둘 것·한 번뿐과 까닭, 규칙인 지시문 후보는 노드와 한 줄)
  "triage_complete",
  // 조각 6 (N00F: 글자·바탕 대비 4.5:1, 글자 다섯 단계와 4의 배수 간격, 디자인 근거 기록의 칸과 근거 줄)
  "design_contrast", "design_scale", "rationale_complete",
] as const;
/** 검토 페이지에 넣을 수 있는 것 (조각 2) */
export const REVIEW_ITEMS = ["story", "spec", "scenarios", "sprint", "design", "tasks", "review_results", "states", "frames", "design_system", "product", "retro"] as const;
/** 스테이지 패킷의 경계. product: 제품 목표와 완성 조건 (N00, 조각 4) · done: 서비스 완성 (N44, 조각 4) */
export const PACKETS = ["0-1", "1-2", "product", "done"] as const;
export type Packet = (typeof PACKETS)[number];

const NodeId = z.string().regex(NODE_ID, "노드 ID 꼴(N21, N26F …)이 아닙니다");
const CauseSchema = z.enum(CAUSES);

const OnFailSchema = z.strictObject({
  when: z.union([CauseSchema, z.array(CauseSchema).min(1)]),
  goto: z.union([NodeId, z.literal("human")]),
  then: NodeId.optional(),
  /**
   * true면 goto가 노드여도 사람이 먼저 승인해야 간다 (앞 스테이지로 돌아가는 원인: 스펙·설계를 고치러 감).
   * reviewer: 작업 노드가 스스로 남긴 원인을 리뷰 세션(L1, 읽기 전용)이 맞다고 할 때만 간다 (조각 5: N24의 test_wrong → N23).
   * 아니라고 하면 그 작업 노드를 다시 한다
   */
  confirm: z.union([z.boolean(), z.literal("reviewer")]).optional(),
  /** confirm: reviewer일 때 확인하는 리뷰 세션의 지시문 (nodes.yaml 기준 경로) */
  review: z.string().min(1).optional(),
  /**
   * 사람이 되돌리며 고를 수 있는 다른 출발점 (조각 6: N04 design_wrong에서 PO가 「디자인 시스템부터」를 고르면 N03F 대신 N00F).
   * 그 기능 앞에 이미 N04를 통과한 화면 기능이 없을 때만 고를 수 있다 (PO 창구가 막음). 실패 원인 단어는 그대로다
   */
  alt: NodeId.optional(),
});

/** 원인 단어 없이 실패했을 때 갈 곳 (N12 → N01처럼 원인을 가르지 않는 판단 노드) */
const OtherwiseSchema = z.strictObject({
  goto: z.union([NodeId, z.literal("human")]),
  then: NodeId.optional(),
});

const GateSchema = z
  .strictObject({
    run: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    expect: z.enum(["pass", "fail"]).optional(),
    flaky_rerun: z.boolean().optional(),
    /**
     * any: 그 작업에서 N24(구현)가 이미 통과했으면 명령 결과를 따지지 않는다 (구현이 있는 작업으로 다시 돌아온 경우)
     * spec_changed: 그 작업이 스펙이나 설계를 고치러 갔다 N04·N15에서 다시 승인받고 돌아온 뒤 이 노드가 아직 통과하지 않았으면,
     *   명령 결과를 따지지 않고, 새 테스트 대신 기존 테스트를 새 스펙에 맞게 고친 것도 받는다 (N23, 2026-11-26·27 실제 실행)
     */
    reentry: z.enum(["same", "any", "spec_changed"]).optional(),
    /** expect: fail인데 명령이 이미 통과하고 다른 검사도 통과하면 「이미 충족」으로 보고 이 노드로 간다 (앞 작업이 이미 구현한 경우) */
    already_met: NodeId.optional(),
    checks: z.array(z.enum(GATE_CHECKS)).optional(),
    /**
     * 화면 기능의 작업이면 run 대신(시나리오 파일을 받는 명령) 플랫폼마다 돌리는 명령 (조각 3).
     * {e2e.build}, {e2e.run_files}는 그 플랫폼의 commands.e2e, {task.scenario_files}는 그 플랫폼의 플로우 파일, {platform.all_files}는 그 플랫폼의 모든 플로우
     */
    platform_run: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    /** platform_run을 이 플랫폼에서만 돌린다 (조각 3: N24는 빠른 웹 플로우로 화면까지 이었는지 확인, 2026-11-27 오너 결정) */
    platforms: z.array(z.enum(["android", "web"])).min(1).optional(),
    /** 기계 검사를 통과한 뒤 리뷰 세션(L1)이 판정한다. 값은 리뷰 지시문 경로 (조각 2: N13, N14) */
    review: z.string().min(1).optional(),
    /** retro_evidence가 볼 회고 칸 (조각 4: N41은 잘된 점·아쉬운 점, N42는 스펙과 화면 품질까지 …) */
    sections: z.array(z.string().min(1)).min(1).optional(),
  })
  .refine((g) => !g.run || g.expect, { message: "명령(run)이 있으면 expect(pass·fail)도 있어야 합니다" })
  .refine((g) => g.run || g.checks?.length || g.review, { message: "관문에는 명령, 검사, 리뷰 가운데 하나는 있어야 합니다" });

const ApproveSchema = z.strictObject({
  /** 승인되면 남기는 스테이지 패킷의 경계 */
  packet: z.enum(PACKETS),
  /**
   * 승인하기 전에 채워야 하는 것. no_open_questions: 물을 것이 남지 않음 ·
   * service_complete: 그 스프린트의 마지막 진행도가 완성 조건을 모두 채웠고 열린 버그가 없음 (N44, 조각 4)
   */
  requires: z.array(z.enum(["no_open_questions", "service_complete"])).default([]),
});

const NodeSchema = z.strictObject({
  name: z.string().min(1),
  stage: z.number().int().min(0).max(4),
  method: z.enum(["sdd", "bdd", "tdd", "figma", "scrum"]),
  kind: z.enum(["work", "decision"]),
  actor: z.enum(["harness", "worker", "reviewer", "human"]),
  applies_to: z.array(z.enum(WORK_TYPES)).min(1).default([...WORK_TYPES]),
  /**
   * 작업 세션을 나누는 단위. task: 작업마다 하나 (Stage 2) · stage: 기능의 스테이지마다 하나 (Stage 0·1)
   * · design: 기능의 디자인 노드(N00F·N03W·N03F)끼리 하나, 스테이지 세션과 따로 (조각 3). 없으면 Stage 2는 task, 그 앞은 stage
   */
  session: z.enum(["task", "stage", "design"]).optional(),
  /** 노드가 쓸 수 있는 Figma 도구 (조각 3): write는 그리기까지, read는 읽기만. 없으면 Figma를 열지 않음 */
  figma: z.enum(["write", "read"]).optional(),
  /** project: 프로젝트에 한 번만 도는 노드 (N00F, N00). N00F는 이미 통과했으면 건너뛰고, N00은 PO가 제품 목표를 바꾸면(4dd product) 다시 돈다 */
  once: z.enum(["project"]).optional(),
  /** sprint: 스프린트에 한 번 도는 노드 (조각 4: N11, N15). 없으면 Stage 1의 노드는 스프린트의 기능마다 돈다 */
  unit: z.enum(["sprint"]).optional(),
  /**
   * 반복 노드 (조각 4: N2D 진행 요약). 노드 순서와 상관없이 돈다. run_end: 실행이 멈출 때마다 · daily: 실행이 이어지면 그날 처음 끝난 작업 뒤에 한 번.
   * 다음 노드를 정할 때는 건너뛴다
   */
  repeat: z.strictObject({ on: z.array(z.enum(["run_end", "daily"])).min(1) }).optional(),
  /**
   * 세션을 띄우기 전에 사람의 답을 먼저 받는 노드 (조각 4: N33). feedback: 스프린트 리뷰 페이지를 보이고 PO의 답(4dd feedback)을 기다린 뒤,
   * 분류 세션(읽기 전용)이 그 답을 나눈다. 이해관계자의 말은 받아 두되 기다림을 풀지 않는다
   */
  answer: z.enum(["feedback"]).optional(),
  instruction: z.string().min(1).optional(),
  reads: z.array(z.enum(CONTEXT_ITEMS)).default([]),
  writes: z.array(z.string().min(1)).default([]),
  gate: GateSchema.optional(),
  /** 사람 승인을 기다리는 노드: 검토 페이지에 넣을 것 */
  review: z.array(z.enum(REVIEW_ITEMS)).min(1).optional(),
  approve: ApproveSchema.optional(),
  /** 작업 노드의 사람 승인이 되돌려졌을 때 사람이 고를 수 있는 노드 (N15 → N11·N13·N14·N15) */
  on_reject: z.array(NodeId).min(1).optional(),
  on_fail: z.array(OnFailSchema).default([]),
  otherwise: OtherwiseSchema.optional(),
  next: NodeId.optional(),
  budget: z.number().int().positive().optional(),
  /**
   * 사람 표본 자리 (조각 5 6단계: N12 통과, N29 작업 완료). 실행을 멈추지 않고, 정한 비율로 뽑은 것을 이미 있는 사람 페이지(page)에 카드로 붙인다
   */
  sample: z.strictObject({ page: NodeId }).optional(),
  /**
   * 이 노드가 도는 프로필 (조각 5 7단계). 없으면 full과 lite. lite가 건너뛰는 화면 Figma 노드(N03W·N03F·N26F·N31F)와
   * 회고 노드(N41~N43, 스프린트 기능이 모두 lite일 때)는 [full], spike가 도는 N21~N25는 [full, lite, spike]
   */
  profiles: z.array(z.enum(["full", "lite", "spike"])).min(1).optional(),
});

const DefaultsSchema = z.strictObject({
  budget: z.number().int().positive(),
  task_budget: z.number().int().positive(),
  flaky_retries: z.number().int().min(0),
  turn_timeout_min: z.number().positive(),
});

export type NodeDef = z.infer<typeof NodeSchema> & { id: string };
export type Defaults = z.infer<typeof DefaultsSchema>;
export type OnFail = z.infer<typeof OnFailSchema>;

export interface NodeSet {
  version: string;
  defaults: Defaults;
  /** 파일에 적힌 노드 순서 */
  order: string[];
  nodes: Record<string, NodeDef>;
  /** nodes.yaml이 있는 폴더 (지시문 경로의 기준) */
  dir: string;
}

export class NodesError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`노드 정의 오류 ${problems.length}개:\n- ${problems.join("\n- ")}`);
    this.name = "NodesError";
    this.problems = problems;
  }
}

export const DEFAULT_NODES_FILE = fileURLToPath(new URL("../nodes/nodes.yaml", import.meta.url));

function zodProblems(prefix: string, err: z.ZodError): string[] {
  return err.issues.map((i) => `${prefix}${i.path.length ? "." + i.path.join(".") : ""}: ${i.message}`);
}

/** nodes.yaml 글을 읽어 검사한다. 문제가 하나라도 있으면 전부 모아 NodesError로 던진다. */
export function parseNodes(text: string, dir: string): NodeSet {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new NodesError([`YAML을 읽지 못했습니다: ${(e as Error).message}`]);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new NodesError(["맨 위가 키와 값의 묶음이어야 합니다"]);
  }
  const top = raw as Record<string, unknown>;

  const version = top.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    problems.push("version: 0.1.0 꼴의 하네스 버전이 있어야 합니다");
  }
  const defaults = DefaultsSchema.safeParse(top.defaults);
  if (!defaults.success) problems.push(...zodProblems("defaults", defaults.error));

  const order: string[] = [];
  const nodes: Record<string, NodeDef> = {};
  for (const [key, value] of Object.entries(top)) {
    if (key === "version" || key === "defaults") continue;
    if (!NODE_ID.test(key)) {
      problems.push(`${key}: 알 수 없는 키입니다 (노드 ID, version, defaults만 씁니다)`);
      continue;
    }
    const parsed = NodeSchema.safeParse(value);
    if (!parsed.success) {
      problems.push(...zodProblems(key, parsed.error));
      continue;
    }
    order.push(key);
    nodes[key] = { ...parsed.data, id: key };
  }
  if (order.length === 0) problems.push("노드가 하나도 없습니다");

  // 노드 사이의 관계 검사
  const exists = (id: string) => id in nodes;
  for (const id of order) {
    const n = nodes[id];
    const bySession = n.actor === "worker" || n.actor === "reviewer";
    if (!bySession && n.instruction) problems.push(`${id}: 하네스나 사람이 하는 노드에는 지시문을 두지 않습니다`);
    if (bySession) {
      if (!n.instruction) {
        problems.push(`${id}: 세션이 하는 노드에는 지시문(instruction)이 있어야 합니다`);
      } else if (!existsSync(join(dir, n.instruction))) {
        problems.push(`${id}: 지시문 파일이 없습니다 (${n.instruction})`);
      }
    }
    if (n.gate?.review && !existsSync(join(dir, n.gate.review))) problems.push(`${id}: 리뷰 지시문 파일이 없습니다 (${n.gate.review})`);
    if (n.actor === "worker" && !n.gate) problems.push(`${id}: 작업 세션 노드에는 끝났는지 볼 관문(gate)이 있어야 합니다`);
    if (n.actor === "human" && n.gate) problems.push(`${id}: 사람이 하는 노드에는 관문을 두지 않습니다 (판정은 사람이 함)`);
    if (n.session && n.actor !== "worker") problems.push(`${id}: session은 작업 세션 노드에만 씁니다`);
    if (n.repeat && (n.actor !== "harness" || n.kind !== "work")) problems.push(`${id}: 반복 노드(repeat)는 하네스가 하는 작업 노드여야 합니다`);
    if (n.answer && (n.actor !== "reviewer" || n.unit !== "sprint")) problems.push(`${id}: 사람의 답을 먼저 받는 노드(answer)는 스프린트에 한 번 도는 리뷰 세션 노드여야 합니다`);
    if (n.kind === "decision") {
      if (!n.gate && n.actor !== "reviewer" && n.actor !== "human") problems.push(`${id}: 판단 노드에는 관문(gate), 리뷰 세션, 사람 가운데 하나가 있어야 합니다`);
      if (n.on_fail.length === 0 && !n.otherwise) problems.push(`${id}: 판단 노드에는 실패했을 때 갈 곳(on_fail이나 otherwise)이 있어야 합니다`);
    }
    // 작업 노드는 조건을 못 채우면 같은 노드를 다시 한다. 다만 노드가 스스로 남기고 리뷰 세션이 확인하는 원인은 둘 수 있다 (조각 5: N24 test_wrong)
    if (n.kind === "work" && n.on_fail.some((r) => r.confirm !== "reviewer")) problems.push(`${id}: 작업 노드는 조건을 못 채우면 같은 노드를 다시 하므로 on_fail을 두지 않습니다 (리뷰 세션이 확인하는 원인 confirm: reviewer만 둠)`);
    if (n.kind === "decision" && n.on_fail.some((r) => r.confirm === "reviewer")) problems.push(`${id}: confirm: reviewer는 작업 노드가 스스로 남기는 원인에만 씁니다 (판단 노드의 원인은 관문·리뷰·분류가 정함)`);
    if (n.kind === "work" && n.otherwise) problems.push(`${id}: otherwise는 판단 노드에만 씁니다`);
    if (!!n.review !== !!n.approve) problems.push(`${id}: 사람 승인 노드에는 검토 페이지(review)와 승인(approve)이 함께 있어야 합니다`);
    if (n.actor === "human" && n.kind === "decision" && !n.approve) problems.push(`${id}: 사람이 판정하는 노드에는 승인(approve)이 있어야 합니다`);
    if (n.on_reject) {
      if (!n.approve || n.kind !== "work") problems.push(`${id}: on_reject는 사람 승인이 있는 작업 노드에만 씁니다 (판단 노드는 on_fail)`);
      for (const r of n.on_reject) {
        if (!exists(r)) problems.push(`${id}: on_reject ${r}는 정의되지 않은 노드입니다`);
        else if (nodes[r].stage !== n.stage) problems.push(`${id}: on_reject ${r}는 같은 스테이지의 노드여야 합니다`);
      }
    }
    if (n.otherwise) {
      if (n.otherwise.goto !== "human" && !exists(n.otherwise.goto)) problems.push(`${id}: otherwise ${n.otherwise.goto}는 정의되지 않은 노드입니다`);
      if (n.otherwise.then && !exists(n.otherwise.then)) problems.push(`${id}: otherwise then ${n.otherwise.then}는 정의되지 않은 노드입니다`);
      if (n.otherwise.goto === "human" && !n.otherwise.then) problems.push(`${id}: 사람에게 가는 otherwise에는 승인 뒤 갈 곳(then)이 있어야 합니다`);
    }
    if (n.next && !exists(n.next)) problems.push(`${id}: next ${n.next}는 정의되지 않은 노드입니다`);
    if (n.gate?.already_met && !exists(n.gate.already_met)) problems.push(`${id}: already_met ${n.gate.already_met}는 정의되지 않은 노드입니다`);
    if (n.gate?.checks?.includes("retro_evidence") && !n.gate.sections?.length) problems.push(`${id}: retro_evidence 검사에는 볼 회고 칸(sections)이 있어야 합니다`);
    if (n.gate?.sections && !n.gate.checks?.includes("retro_evidence")) problems.push(`${id}: sections는 retro_evidence 검사에만 씁니다`);
    if (n.sample) {
      if (!exists(n.sample.page)) problems.push(`${id}: 표본 카드를 붙일 페이지 ${n.sample.page}는 정의되지 않은 노드입니다`);
      else if (!nodes[n.sample.page].approve && !nodes[n.sample.page].answer) problems.push(`${id}: 표본 카드는 사람이 보는 페이지(승인이나 답을 받는 노드)에만 붙입니다 (${n.sample.page})`);
      if (n.actor !== "harness") problems.push(`${id}: 표본 자리는 하네스가 하는 노드입니다 (사람 승인을 줄이는 자리)`);
    }

    const seen = new Set<string>();
    for (const r of n.on_fail) {
      for (const c of Array.isArray(r.when) ? r.when : [r.when]) {
        if (seen.has(c)) problems.push(`${id}: 실패 원인 ${c}가 on_fail에 두 번 있습니다`);
        seen.add(c);
      }
      if (r.goto !== "human" && !exists(r.goto)) problems.push(`${id}: ${r.goto}는 정의되지 않은 노드입니다`);
      if (r.then && !exists(r.then)) problems.push(`${id}: then ${r.then}는 정의되지 않은 노드입니다`);
      if (r.goto === "human" && !r.then) problems.push(`${id}: 사람에게 가는 경로에는 승인 뒤 갈 곳(then)이 있어야 합니다`);
      if (r.confirm && r.goto === "human") problems.push(`${id}: goto가 human이면 confirm은 필요 없습니다`);
      if (r.confirm === "reviewer") {
        if (!r.review) problems.push(`${id}: confirm: reviewer에는 확인할 리뷰 세션의 지시문(review)이 있어야 합니다`);
        else if (!existsSync(join(dir, r.review))) problems.push(`${id}: 리뷰 지시문 파일이 없습니다 (${r.review})`);
        if (r.goto !== "human" && exists(r.goto) && nodes[r.goto].stage !== n.stage) problems.push(`${id}: 리뷰 세션이 확인하는 원인은 같은 스테이지의 노드로만 갑니다 (${r.goto})`);
      } else if (r.review) problems.push(`${id}: review는 confirm: reviewer에만 씁니다`);
      if (r.alt) {
        if (!exists(r.alt)) problems.push(`${id}: alt ${r.alt}는 정의되지 않은 노드입니다`);
        else if (nodes[r.alt].stage !== n.stage) problems.push(`${id}: alt ${r.alt}는 같은 스테이지의 노드여야 합니다`);
        if (n.actor !== "human") problems.push(`${id}: alt는 사람이 되돌리는 노드에만 씁니다`);
      }
      // 앞 스테이지로 돌아가는 경로는 다음 승인(패킷)에서 돌아올 곳(then)이 있어야 하고, 사람이 먼저 승인해야 한다
      if (r.goto !== "human" && exists(r.goto) && nodes[r.goto].stage < n.stage) {
        if (!r.then) problems.push(`${id}: 앞 스테이지(${r.goto})로 돌아가는 경로에는 승인 뒤 돌아올 곳(then)이 있어야 합니다`);
        if (!r.confirm) problems.push(`${id}: 앞 스테이지(${r.goto})로 돌아가는 경로는 사람이 먼저 승인해야 합니다 (confirm: true)`);
      }
    }
  }
  // 사람 승인 노드는 경계마다 하나씩
  for (const p of PACKETS) {
    const owners = order.filter((id) => nodes[id].approve?.packet === p);
    if (owners.length > 1) problems.push(`패킷 ${p}을 남기는 승인 노드가 여럿입니다: ${owners.join(", ")}`);
  }

  if (problems.length > 0) throw new NodesError(problems);
  return { version: version as string, defaults: defaults.data as Defaults, order, nodes, dir };
}

export function loadNodes(file: string = DEFAULT_NODES_FILE): NodeSet {
  return parseNodes(readFileSync(file, "utf8"), dirname(file));
}

export function getNode(set: NodeSet, id: string): NodeDef {
  const n = set.nodes[id];
  if (!n) throw new Error(`정의되지 않은 노드입니다: ${id}`);
  return n;
}

/** 통과한 뒤 갈 노드. next가 있으면 그것, 없으면 파일 순서에서 이 작업 유형에 켜지는 다음 노드. 끝이면 null. */
export function nextNode(set: NodeSet, id: string, workType: WorkType, skip?: (node: string) => boolean): string | null {
  const n = getNode(set, id);
  if (n.next) return n.next;
  const i = set.order.indexOf(id);
  for (const candidate of set.order.slice(i + 1)) {
    // 반복 노드(N2D)는 순서로 가지 않는다
    if (set.nodes[candidate].repeat) continue;
    if (set.nodes[candidate].applies_to.includes(workType) && !skip?.(candidate)) return candidate;
  }
  return null;
}

/** once: project인 노드(N00F)가 이 프로젝트에서 이미 통과했는가 (조각 3). nextNode의 skip으로 쓴다 */
export function onceDone(set: NodeSet, events: readonly { type: string; node?: string; result?: string; part?: string }[]): (node: string) => boolean {
  // 노드 안의 부분 차례(조각 6: N00F의 레퍼런스·시안 차례)는 그 노드를 했다고 세지 않는다
  return (node) => set.nodes[node]?.once === "project" && events.some((e) => e.type === "node_end" && e.node === node && e.result === "pass" && !(e as { part?: string }).part);
}

export interface Route {
  goto: string;
  then?: string;
  /** 사람이 먼저 승인해야 감 */
  confirm?: boolean;
  /** 작업 노드가 남긴 원인을 리뷰 세션이 확인한 뒤에 감 (그 리뷰 지시문, 조각 5) */
  reviewer?: string;
}

/** 판단 노드가 이 원인으로 실패했을 때 갈 곳. 정의되지 않은 원인이면 null(사람이 정함). */
export function failRoute(set: NodeSet, id: string, cause: Cause): Route | null {
  for (const r of getNode(set, id).on_fail) {
    const causes = Array.isArray(r.when) ? r.when : [r.when];
    if (causes.includes(cause)) return { goto: r.goto, ...(r.then ? { then: r.then } : {}), ...(r.confirm === true ? { confirm: true } : {}), ...(r.confirm === "reviewer" && r.review ? { reviewer: r.review } : {}) };
  }
  return null;
}

/** 이 원인으로 되돌릴 때 사람이 고를 수 있는 다른 출발점 (조각 6: N04 design_wrong → N00F 「디자인 시스템부터」) */
export function altRoute(set: NodeSet, id: string, cause: Cause): string | null {
  return getNode(set, id).on_fail.find((r) => (Array.isArray(r.when) ? r.when : [r.when]).includes(cause))?.alt ?? null;
}

/**
 * 사람이 원인을 정했을 때 갈 곳. 판단 노드는 자기 경로를 쓴다. 작업 노드(N23~N25)는 경로가 없으므로,
 * 같은 스테이지에서 그 뒤에 오는 판단 노드 가운데 그 원인을 다루는 첫 노드의 경로를 쓴다
 * (예: N24가 횟수 제한을 넘었는데 사람이 spec_ambiguous로 바로잡으면 N26의 경로 → N02, then N22).
 * workflow.md 「횟수 제한」: 한도를 넘으면 사람이 분류를 바로잡거나 스펙을 고칠 수 있다.
 */
export function stageRoute(set: NodeSet, id: string, cause: Cause): Route | null {
  const own = failRoute(set, id, cause);
  if (own || getNode(set, id).kind !== "work") return own;
  const stage = getNode(set, id).stage;
  const after = set.order.slice(set.order.indexOf(id) + 1);
  for (const other of after) {
    const n = set.nodes[other];
    if (n.stage !== stage || n.kind !== "decision") continue;
    const r = failRoute(set, other, cause);
    if (r) return r;
  }
  return null;
}

/** 앞 스테이지(스펙, 설계)로 가는 경로인가 */
export function goesBack(set: NodeSet, id: string, r: Route | null): boolean {
  return !!r && r.goto !== "human" && !!set.nodes[r.goto] && set.nodes[r.goto].stage < getNode(set, id).stage;
}

/** 작업 세션을 나누는 단위 */
export function sessionScope(n: NodeDef): "task" | "stage" | "design" {
  return n.session ?? (n.stage >= 2 ? "task" : "stage");
}

/** 이 경계의 패킷을 남기는 승인 노드 */
export function approvalNode(set: NodeSet, packet: Packet): string | null {
  return set.order.find((id) => set.nodes[id].approve?.packet === packet) ?? null;
}

/** 제품 목표 노드(N00)인가: 기능이나 스프린트가 아니라 프로젝트를 일감으로 돈다 (조각 4) */
export const isProductNode = (set: NodeSet, id: string): boolean => set.nodes[id]?.approve?.packet === "product";

/** 노드의 writes에서 {feature}를 지금 기능 폴더 이름으로 바꾼다 */
export function resolveWrites(n: NodeDef, feature: string | null): string[] {
  return n.writes.flatMap((w) => (w.includes("{feature}") ? (feature ? [w.replaceAll("{feature}", feature)] : []) : [w]));
}

/** 지금 기능으로 writes를 풀어 둔 노드 정의 (잠금 검사는 늘 이것으로 한다) */
export function nodeFor(set: NodeSet, id: string, feature: string | null | undefined): NodeDef {
  const n = getNode(set, id);
  return { ...n, writes: resolveWrites(n, feature ?? null) };
}

/** 이 노드에서 고를 수 있는 실패 원인 (분류 차례에서 에이전트에게 보여 줄 단어). 작업 노드가 스스로 남기는 원인(confirm: reviewer)은 빼낸다 */
export function allowedCauses(set: NodeSet, id: string): Cause[] {
  return getNode(set, id).on_fail.filter((r) => r.confirm !== "reviewer").flatMap((r) => (Array.isArray(r.when) ? r.when : [r.when]));
}

/** 작업 노드가 스스로 남길 수 있는 원인과 그 확인 리뷰 지시문 (조각 5: N24의 test_wrong) */
export function claimableCauses(set: NodeSet, id: string): { cause: Cause; review: string; goto: string }[] {
  return getNode(set, id).on_fail.flatMap((r) =>
    r.confirm === "reviewer" && r.review && r.goto !== "human" ? (Array.isArray(r.when) ? r.when : [r.when]).map((cause) => ({ cause, review: r.review!, goto: r.goto })) : [],
  );
}

export function budgetFor(set: NodeSet, id: string): number {
  return getNode(set, id).budget ?? set.defaults.budget;
}

export function instructionPath(set: NodeSet, id: string): string | null {
  const n = getNode(set, id);
  return n.instruction ? join(set.dir, n.instruction) : null;
}

export const PROFILES = ["full", "lite", "spike"] as const;
export type Profile = (typeof PROFILES)[number];

/** 이 노드가 도는 프로필 (없으면 full과 lite, 조각 5 7단계) */
export function nodeProfiles(n: NodeDef): Profile[] {
  return n.profiles ?? ["full", "lite"];
}
