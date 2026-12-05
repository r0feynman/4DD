// 프로젝트 설정(4dd.config.yaml) 읽기 (하네스 설계 ⑤ 「실행 도구 어댑터」)

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { WORK_TYPES } from "./nodes.ts";

const ConfigSchema = z.strictObject({
  work_type: z.enum(WORK_TYPES),
  profile: z.enum(["full", "lite", "spike"]).default("full"),
  agent: z.enum(["claude", "codex"]).default("claude"),
  platforms: z.array(z.enum(["android", "ios", "web"])).optional(),
  commands: z.strictObject({
    unit: z.string().min(1),
    acceptance: z.string().min(1),
    /** 파일을 받아 그 테스트만 돌리는 명령 (작업의 시나리오만 돌릴 때). 없으면 acceptance를 쓴다 */
    run_files: z.string().min(1).optional(),
    build: z.string().min(1).optional(),
    visual: z.string().min(1).optional(),
    /** 작업이 package.json에 더한 패키지를 관문 전에 설치하는 명령 (그 package.json이 있는 폴더에서 돎). 없으면 npm install --no-audit --no-fund */
    install: z.string().min(1).optional(),
    /** 화면 기능의 플랫폼별 명령 (조각 3): build는 앱을 빌드해 기기에 올림, run_files는 플로우·테스트 파일을 받아 돌림 */
    e2e: z
      .strictObject({
        // flow_seconds: 플로우 파일 하나에 더 주는 시간 (관문 시간 제한 = 기본 10분 + 파일 수 × 이 값). 기본 Android 180초, 웹 60초
        android: z.strictObject({ build: z.string().min(1).optional(), run_files: z.string().min(1), flow_seconds: z.number().int().positive().optional() }).optional(),
        web: z.strictObject({ build: z.string().min(1).optional(), run_files: z.string().min(1), flow_seconds: z.number().int().positive().optional() }).optional(),
      })
      .optional(),
  }),
  locked: z.array(z.string().min(1)).default([]),
  /**
   * Figma (조각 3). server: 오너가 `claude mcp add`로 등록하고 로그인한 Figma MCP 서버 이름 (작업 세션은 이 서버 하나만 엶),
   * plan: 디자인 시스템(N00F)이 Figma 파일을 만들 팀 (없으면 쓰기 시트가 있는 유일한 팀)
   */
  figma: z
    .strictObject({
      server: z.string().min(1).default("figma-4dd"),
      url: z.string().url().default("https://mcp.figma.com/mcp"),
      plan: z.string().regex(/^(team|organization)::\d+$/).optional(),
      /** 하루 Figma 호출 상한 (조각 6 8단계, 오너 결정 2026-12-05). UTC 날짜와 미국 서부 날짜로 각각 세어 많은 쪽 */
      daily_limit: z.number().int().min(0).optional(),
      /** 같은 Figma 계정을 쓰는 다른 프로젝트 폴더 (이 폴더 기준 상대 경로 가능). 그 원장의 호출도 함께 센다 */
      count_with: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  /**
   * 화면 비교 (조각 3, N26F). 사람이 정하는 기준이라 잠긴 설정에 둔다: 허용 비율(%), 시나리오별 예외, 비교에서 뺄 위·아래 띠(px)
   */
  visual: z
    .strictObject({
      tolerance_percent: z.number().min(0).max(100).optional(),
      overrides: z.record(z.string().regex(/^S\d+$/), z.number().min(0).max(100)).optional(),
      ignore: z.strictObject({ top: z.number().int().min(0).optional(), bottom: z.number().int().min(0).optional() }).optional(),
    })
    .optional(),
  /**
   * PO 한 사람 (조각 4 7단계). 검토 페이지의 버튼(Claude에게 보내기)으로 온 승인은 보낸 사람이 이 이름일 때만 받는다.
   * 다른 사람의 글은 의견(N00·N04·N15·N44)이나 이해관계자 피드백(N33)으로만 남는다
   */
  /** name: 검토 페이지의 버튼 답을 견주는 이름 (조각 4) · github: 이슈를 쓰는 PO의 GitHub 이름 (조각 5 8단계: 이 사람의 이슈만 스토리가 됨) */
  po: z.strictObject({ name: z.string().min(1), github: z.string().min(1).optional() }).optional(),
  /**
   * 채팅 밖의 입력 통로 (조각 5 8단계). repo: 이슈를 읽을 저장소(없으면 프로젝트의 git 원격으로 gh가 정함), label: 스토리로 읽을 라벨 (기본 4dd).
   * po.github가 있어야 켜진다
   */
  issues: z.strictObject({ repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(), label: z.string().min(1).default("4dd") }).optional(),
  /**
   * 개발자 한 사람 (조각 5 6단계). 있으면 스프린트 리뷰 페이지의 작업 완료 표본(코드가 보임)이 「개발자 칸」으로 따로 보이고,
   * 버튼 답은 PO와 이 사람이 할 수 있다
   */
  dev: z.strictObject({ name: z.string().min(1) }).optional(),
  /**
   * 사람 표본 (조각 5 6단계). 사람이 정하는 기준값이라 잠긴 설정에 둔다. start: 처음 비율, min: 가장 낮은 비율.
   * 표본 자리(N12 통과, N29 작업 완료)마다 최근 표본 10개에서 고친 것이 없으면 반으로, 고친 것이 20%를 넘으면 두 배로(최대 100%)
   */
  sample: z
    .strictObject({
      start: z.number().min(0).max(1).default(0.5),
      min: z.number().min(0).max(1).default(0.1),
    })
    .optional(),
  /**
   * 학습 승격 (조각 5). 사람이 정하는 기준값이라 잠긴 설정에 둔다. max_candidates: 회고 뒤 스프린트마다 시험할 후보 수,
   * max_usd: 그 시험의 표시 가격 상한 (Codex는 표시 가격이 없어 후보 수로만 막음), budget_lines·budget_chars: 노드마다 주의점 크기 예산 (4단계)
   */
  learn: z
    .strictObject({
      max_candidates: z.number().int().min(0).default(2),
      max_usd: z.number().min(0).default(30),
      budget_lines: z.number().int().min(1).default(5),
      budget_chars: z.number().int().min(50).default(600),
    })
    .optional(),
  /** 가상 기기 (조각 3, 모바일). avd 이름, SDK 경로(없으면 ANDROID_HOME, ~/Android/Sdk), 부팅 기다리는 시간 */
  device: z
    .strictObject({
      avd: z.string().min(1).optional(),
      sdk: z.string().min(1).optional(),
      boot_timeout_sec: z.number().int().min(10).optional(),
    })
    .optional(),
});

export type Config = z.infer<typeof ConfigSchema>;
export const CONFIG_FILE = "4dd.config.yaml";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function parseConfig(text: string): Config {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new ConfigError(`${CONFIG_FILE}을 읽지 못했습니다: ${(e as Error).message}`);
  }
  const r = ConfigSchema.safeParse(raw);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `${i.path.join(".") || "(맨 위)"}: ${i.message}`);
    throw new ConfigError(`${CONFIG_FILE} 형식 오류:\n- ${lines.join("\n- ")}`);
  }
  return r.data;
}

export function loadConfig(root: string): Config {
  const file = join(root, CONFIG_FILE);
  if (!existsSync(file)) throw new ConfigError(`${CONFIG_FILE}이 없습니다: ${root}`);
  return parseConfig(readFileSync(file, "utf8"));
}
