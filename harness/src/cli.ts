#!/usr/bin/env node
// 4dd 명령의 입구. 첫 구현 조각 명세의 「4dd 명령」을 단계마다 하나씩 채운다.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { adapterFor, type Agent } from "./adapters.ts";
import { loadConfig } from "./config.ts";
import { buildContext } from "./context.ts";
import { runGate } from "./gate.ts";
import { humanAction, type HumanKind } from "./human.ts";
import { renderDesignReport, writeReport } from "./report.ts";
import { renderSprintReport, retroAgain, sprintOrder, writeRetroPacket } from "./retro.ts";
import { describeReplaySet, renderReplayReport, runReplay, type ReplaySet } from "./replay.ts";
import { sprintProgress } from "./sprintreview.ts";
import { runLoop } from "./run.ts";
import { setupCodexHooks } from "./setup.ts";
import { runCritique, runSessionNode } from "./turn.ts";
import { buildBlind, decodeBlind, parsePairs, type BlindKey } from "./blind.ts";
import { COLOR_VARIANTS, colorReport, type ColorVariant } from "./color.ts";
import { measureFile, measureReport } from "./measure.ts";
import { FONT_DIR, fetchFont, fontCatalog, fontReport } from "./fonts.ts";
import { checkCommit, checkDiff } from "./guard.ts";
import { figmaUsage, usageLine } from "./figmalimit.ts";
import { runHook, type Tool } from "./hooks.ts";
import { initProject } from "./init.ts";
import { appendEvent, DIR, readEvents } from "./ledger.ts";
import { bashViolation, canSessionWrite } from "./lock.ts";
import { CAUSES, getNode, loadNodes, type Cause } from "./nodes.ts";
import { loadState, type State } from "./state.ts";
import { checkProject, formatIssues, nextIds } from "./trace.ts";
import { answerSample, approveReview, buildDraftRoundPage, recordBlind, buildLearnReview, buildReview, decideLearnings, PoError, recordFeedback, recordOpinion, recordPublished, rejectReview, requestDrafts, tellProduct, tellStory, type Speaker } from "./po.ts";
import { checkProductLinks, readProduct } from "./product.ts";
import { chatImages, chatTranscript, imageExt, MAX_REFS, nameFitsFormat, pathImages, type IncomingImage } from "./designref.ts";
import { writeProgress } from "./progress.ts";
import { featureOfTask, STORY_TYPES, type StoryType } from "./plan.ts";
import { bootedSerial, DeviceError, deviceDown, deviceSettings, deviceUp } from "./device.ts";
import { figmaAccess, figmaCheck, figmaSetupHint } from "./figma.ts";
import { checkRange, checkStaged, VersionError } from "./version.ts";
import { describeLearnings, renderLearningFlow, renderLearningReport, runTrials } from "./learn.ts";
import { runPromotion } from "./promote.ts";
import { renderSampleReport } from "./sample.ts";
import { renderProfileReport } from "./profile.ts";
import { IntakeError, intakeIssues } from "./intake.ts";
import { projectSide, renderProjectCompare } from "./compare.ts";

const USAGE = `사용법: 4dd <명령>

  run [--agent claude|codex] [--max-tasks N] [--root 폴더]   지휘 루프. 끝나거나 사람이 필요할 때까지 돈다 (0 끝 · 3 사람 대기 · 1 오류)
  human <approve|hint|reclassify|hold> [글|원인] [--minutes N] [--by po|dev] [--to <노드>] [--root 폴더]   사람 개입을 남기고 다시 시작할 수 있게 한다. approve --to는 같은 노드를 다시 하지 않고 그 노드부터 이어 감
  drafts again|refine --review RV… [--draft A|B|C] --quote "<PO의 말>"   시안 (제품 목표 검토 페이지): 새 시안 3개 다시, 고른 시안 다듬기. 승인은 4dd human approve --review RV… --draft B (PO 창구, 조각 6)
  font fetch --id <글꼴> [--out mobile/assets/fonts] | font list   하네스 글꼴 목록의 굵기별 파일을 받아 sha256을 확인하고 앱 폴더에 둠 (디자인 시스템 세션이 부름, 조각 6)
  measure --image <PNG·JPEG>   레퍼런스 화면 이미지에서 잴 수 있는 값: 바탕색, 색 코드와 면적 비율, 주 색(면·강조점), 좌우 여백, 내용 띠. 레퍼런스 차례 세션이 부름 (조각 6)
  color --seed <#RRGGBB> [--variant tonal_spot|content|fidelity|vibrant|expressive|neutral]   주 색 하나에서 Material 3 색 역할(tokens.json의 color)과 대비. 디자인 세션이 부름 (조각 6)
  blind --old <프로젝트> --new <프로젝트> --feature <기능> --pairs <짝.json> --out <폴더>   가린 전후 비교 페이지(화면마다 A·B, 좌우 섞음)와 열쇠 파일. --decode <열쇠.json> "<답>"으로 새 하네스 쪽 비율 (개발자, 조각 6)
  critique --feature <기능> [--node N03F|N00F|N03W] [--agent claude|codex] [--figma]   디자인 노드의 리뷰 세션만 지금 파일에 돌려 등급(P0~P3)과 점수를 .4dd/gates/에 남김. 원장과 흐름은 그대로 (개발자, 조각 6)
  product "<PO의 말>" [--by po|dev|script] [--channel chat|terminal]   N00: PO가 말한 만들 서비스를 받는다. 스토리보다 먼저 제품 목표와 완성 조건을 쓰고 PO 승인을 받는다. 완성 조건을 바꿀 때도 같은 명령 (PO 창구, 조각 4)
    [--chat-photos <n>] [--photos <파일|폴더>] [--replace-photos]      PO가 함께 준 사진(좋은 화면 예)을 design/references/에 넣음: 이 채팅 세션에 붙인 사진 끝 n장, 또는 공유 폴더의 이미지. 5장까지, 다시 고르면 --replace-photos (조각 6)
  story --feature <이름> [--type mobile|web|backend] [--profile lite|spike] "<PO의 말>" [--by po|dev|script] [--channel chat|terminal]   N01: 스토리를 받아 줄에 세운다. 차례가 오면 그 기능의 Stage 0을 돌고, N04 승인을 받은 기능은 한 스프린트로 묶인다 (PO 창구). --type은 「기능 단위」 프로젝트에서 기능의 작업 유형. --profile lite는 화면 Figma 노드를 건너뜀(디자인 시스템 부품만), spike는 다음 4dd run이 임시 폴더에서 N21~N25만 돌리고 결과 보고(specs/spikes/)만 남김 (조각 5)
  review [--url <주소> [--id RV…]] [--root 폴더]   기다리는 승인(N00, N04, N15)의 검토 페이지나 스프린트 리뷰 페이지(N33)를 만든다. --url은 게시한 주소를 남긴다 (PO 창구)
  review --round <n> [--root 폴더]              지난 시안 차례(n차)의 페이지를 다시 만듦: 버튼을 잠그고 「이 차례는 끝났습니다」와 다음 차례 주소를 보임. 그 차례의 주소에 다시 게시 (PO 창구, 조각 6)
  review --learn [--root 폴더]                  사람이 정할 학습 항목 제안(퇴역, 다시 시험, 공통 층)을 한 장에 모은 승격 검토 페이지를 만든다. 실행은 기다리지 않음. 승인은 4dd human approve --review (PO 창구, 조각 5)
  feedback --review <RV…> --quote "<말>" [--by po|stakeholder|script] [--who <이름>] [--on <카드 ID>] [--fill P3]   N33: 스프린트 리뷰에서 PO와 이해관계자의 말을 그대로 남긴다. PO의 답(「의견 없음」도 답)이 오면 4dd run이 분류해 다음 스프린트의 스토리로 만든다. --fill은 PO가 「채움」이라고 한 완성 조건 (PO 창구, 조각 4)
  feedback --review <RV…> --sample <SM…> --answer keep|fix --quote "<그대로 | 고칠 점>" [--channel page --who <보낸 사람> --comment <댓글 ID>]   표본 카드(N15의 N12 표본, N33의 작업 완료 표본)의 답. 고칠 점은 하네스가 버그로 분류해 다음 스프린트에서 그 기능을 다시 엶. 버튼 글 「표본 SM3 RV7 · <글>」은 --sample 없이 그대로 (PO 창구, 조각 5)
  human approve --review <RV…> --quote "<PO의 말>" [--channel page --who <보낸 사람> --comment <댓글 ID>]   검토 해시를 확인하고 승인, 스테이지 패킷을 남긴다 (PO 창구). --channel page는 검토 페이지의 버튼 글(「승인 RV7 · 해시 8자」): 설정의 PO가 보낸 것만 승인, 다른 사람의 글은 의견으로 남고 거부 (조각 4)
  human opinion --review <RV…> --who <이름> [--on <카드 ID>] --comment <댓글 ID> --quote "<댓글 그대로>"   승인 페이지의 카드 댓글을 의견으로 남긴다. 승인·되돌림이 아님 (PO 창구, 조각 4)
  human reject --review <RV…> (--cause <원인> | --to <노드> [--feature <기능>]) --quote "<PO의 말>"   되돌린다. PO의 말은 다음 차례의 힌트와 학습 후보가 된다 (PO 창구). 스프린트의 N15를 N13·N14로 되돌릴 때 기능이 여럿이면 --feature
  report [--sprint SP…] [--compare <다른 프로젝트 폴더>] [--root 폴더]          원장만으로 개선 지표와 반복 실수·비효율 질의 결과, 스프린트별 지표 (.4dd/report.md). --sprint는 그 스프린트의 회고 패킷도 다시 만듦 (조각 4)
  sprint [--root 폴더]                         지금 스프린트, 묶인 기능, 스테이지, 완성 조건 진행도 (조각 4)
  replay --set small|large --base <하네스 커밋> --candidate <하네스 커밋> [--agent claude|codex] [--tasks T3,T5] [--timeout-min 120] [--reuse-base] [--keep] [--root 폴더]   시험 세트: 쌓인 작업을 시작 커밋으로 꺼내 하네스 두 버전으로 Stage 2를 사람 없이 돌리고 비교표를 남김 (.4dd/replay/runs/). 같은 커밋 둘이면 흔들림 재기 (0 · 1 나빠짐 · 2 환경, 조각 4)
  replay list [--root 폴더]                    쌓인 작업(.4dd/replay/), 다시 돌릴 수 있는지, 작은 세트
  retro again [--sprint SP…] --reason "<글>" [--root 폴더]   끝난 마지막 스프린트의 회고(N44)를 지금 하네스로 다시 함: 스프린트를 다시 열고 회고 패킷을 다시 만듦. 다음 4dd run이 N44부터 거르기·시험·승격을 돎 (개발자, 조각 5)
  learn list [--root 폴더]                     학습 항목: 상태(후보·시험 중·승격·퇴역), 거르기, 노드와 줄, 시험 결과 (조각 5)
  learn trial [L5 L6 …] [--agent claude|codex] [--max-usd 30] [--timeout-min 120] [--root 폴더]   시험 중인 줄을 시험 세트로 견줌: 같은 하네스 커밋에 지금 주의점(기준)과 그 줄을 더한 것(후보). 줄을 주지 않으면 기다리는 줄을 설정의 수만큼. 그다음 승격 차례(나아진 줄은 승격 리뷰 L1, 퇴역은 사람에게 제안). 4dd run도 회고 뒤에 부름 (0 · 1 나빠짐 · 2 환경, 실제 에이전트라 사용량이 듦)
  learn retire <L…> --reason "<PO의 말>" [--review RV…] [--channel page --who <이름> --comment <댓글 ID>]   사람이 정한 퇴역 (PO 창구, 조각 5)
  learn keep <L…> --reason "<PO의 말>" [--review RV…] [...]   사람이 제안(퇴역, 다시 시험, 공통 층)을 따르지 않기로 함: 제안을 지우고 그대로 둠 (PO 창구, 조각 5)
  learn common <L…> --reason "<PO의 말>" [--review RV…] [...]   프로젝트 층의 승격된 주의점을 공통 층(시험 중, harness/learnings.yaml)으로 올림. 하네스 버전 끝자리를 올림 (PO 창구, 조각 5)
  intake [--root 폴더]                         이슈 통로: 라벨(기본 4dd)이 붙은 열린 GitHub 이슈를 gh로 읽어, 설정의 PO(po.github)가 쓴 것은 스토리, 다른 사람 것은 의견으로 남기고 답글을 닮. 4dd run도 시작할 때와 멈추기 전에 부름 (0 · 2 환경, 조각 5)
  progress [--root 폴더]                       N2D: 원장만으로 진행 요약을 만듦 (.4dd/progress.md). 4dd run도 멈출 때마다 만든다. 맨 위 두세 줄을 창구가 PO에게 전함 (조각 4)
  init <폴더> [--from <원본>] [--no-install]   시험 프로젝트를 새 git 저장소로 만들고 훅과 기준 해시를 건다
  setup codex [--codex-home 폴더]               Codex 사용자 설정(~/.codex/hooks.json)에 4DD 훅을 한 번 넣는다
  status [폴더] [--root 폴더]                  지금 작업과 노드, 스프린트와 줄에 선 스토리, 기다리는 이유
  check trace [폴더] [--stage 0]               추적 ID(R, @S, T)가 이어져 있고 프로젝트 전체에서 겹치지 않는지 (--stage 0은 요구사항과 시나리오만)
  ids [폴더] [--json]                          프로젝트에서 다음에 쓸 R, S, T 번호
  figma check [--agent claude|codex] [--root 폴더]   작업 세션처럼 Figma 서버 하나만 열고 로그인이 이어지는지 확인 (조각 3)
  figma usage [--root 폴더]                      오늘 쓴 Figma 호출 수(UTC 날짜와 미국 서부 날짜, 많은 쪽)와 하루 상한(figma.daily_limit, 기본 200). 원장만 읽음
  device <up|down|status> [--root 폴더]         가상 기기를 창 없이 띄우고 부팅을 기다리거나, 끄거나, 떠 있는지 봄 (조각 3)
  check path <파일> --node <노드> [--root 폴더]  이 노드에서 이 파일을 고쳐도 되는지
  check bash <명령>                            셸 명령에 하네스만 할 수 있는 git 명령이 있는지
  check hook --tool <claude|codex>             훅 입구 (표준 입력의 훅 JSON을 읽음)
  check commit                                 git pre-commit 입구
  check diff --node <노드> [--run NR..] [--revert]  마지막 커밋 뒤 이 노드에서 고칠 수 없는 곳이 바뀌었는지
  check version [--staged | --range <기준>..<끝>]  하네스 파일(nodes/, src/, skills/, design/, learnings.yaml)이 바뀌었는데 nodes.yaml의 version을 올리지 않았으면 막음. pre-commit은 --staged, CI는 --range (0 · 2 막음, 조각 5)
  gate <노드> --task <작업> [--run NR..] [--root 폴더]  관문을 돌리고 원장에 남긴다 (0 통과 · 1 실패)
  context <노드> --task <작업> [--root 폴더]   세션에 보낼 지시문과 「이번 작업」을 출력
  turn <노드> --task <작업> [--agent claude|codex] [--root 폴더]  작업 세션 노드 한 차례만 돌린다 (점검용)

종료 코드: 0 통과 · 2 막음 · 1 잘못된 사용이나 오류`;

const STATUS_WORD: Record<State["status"], string> = {
  idle: "멈춤 (다음 작업을 기다림)",
  running: "도는 중",
  waiting_human: "사람을 기다림",
  done: "끝",
  stopped: "중단됨",
};

/** --이름 값 꼴의 옵션과 나머지 인자를 가른다. */
function parseArgs(args: string[]): { pos: string[]; opt: Record<string, string | true> } {
  const pos: string[] = [];
  const opt: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        opt[key] = next;
        i++;
      } else {
        opt[key] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, opt };
}

const str = (v: string | true | undefined): string | undefined => (typeof v === "string" ? v : undefined);

/** --by, --channel: 누가 어느 통로로 (기본은 PO가 채팅으로) */
/** --by, --channel, --who, --comment: 누가 어느 통로로 (기본은 PO가 채팅으로). page는 검토 페이지의 버튼 (조각 4 7단계) */
function speaker(opt: Record<string, string | true>): Speaker {
  const by = str(opt.by);
  const channel = str(opt.channel);
  if (by && !["po", "dev", "script"].includes(by)) throw new Error("--by는 po, dev, script 가운데 하나입니다");
  if (channel && !["chat", "terminal", "page"].includes(channel)) throw new Error("--channel은 chat, terminal, page 가운데 하나입니다");
  return {
    ...(by ? { by: by as Speaker["by"] } : {}),
    ...(channel ? { channel: channel as Speaker["channel"] } : {}),
    ...(str(opt.who) ? { who: str(opt.who) } : {}),
    ...(str(opt.comment) ? { comment: str(opt.comment) } : {}),
    ...(str(opt.draft) ? { draft: str(opt.draft) } : {}),
  };
}

function out(text: string): void {
  if (text) process.stdout.write(text.endsWith("\n") ? text : text + "\n");
}
function err(text: string): void {
  if (text) process.stderr.write(text.endsWith("\n") ? text : text + "\n");
}

function checkTrace(dir: string | undefined, stage0 = false): number {
  const root = resolve(dir ?? ".");
  const traces = checkProject(root, stage0 ? "scenarios" : "auto");
  const report = formatIssues(traces);
  const errors = traces.reduce((n, t) => n + t.issues.filter((i) => i.level === "error").length, 0);
  const summary = traces.map((t) => `${t.dir}: 요구사항 ${t.requirements.length} · 시나리오 ${t.scenarios.length} · 작업 ${t.tasks.length}`).join("\n");
  // 조각 4: 제품 목표가 있으면 요구사항이 완성 조건에 이어져 있는지도 본다
  const links = readProduct(root) ? checkProductLinks(root) : null;
  if (errors > 0 || (links && !links.ok)) {
    err(`${report}${links && !links.ok ? `\n${links.detail}` : ""}\n추적 검사 실패: 오류 ${errors + (links && !links.ok ? 1 : 0)}개`);
    return 2;
  }
  out(`${summary}${links ? `\n${links.detail}` : ""}\n${report ? report + "\n" : ""}추적 검사 통과`);
  return 0;
}

function status(dir: string | undefined): number {
  const root = resolve(dir ?? ".");
  if (!existsSync(join(root, DIR))) {
    out(`아직 시작하지 않았습니다 (${DIR} 폴더 없음)`);
    return 0;
  }
  const { state: s, rebuilt, warnings } = loadState(root);
  const lines = [
    `상태: ${STATUS_WORD[s.status]}`,
    `기능: ${(s.task ? featureOfTask(root, s.task) : null) ?? s.planning ?? s.feature ?? "-"} · 도구: ${s.agent ?? "-"} · 하네스 ${s.harness ?? "-"}`,
    `작업: ${s.task ?? "-"} · 노드: ${s.node ?? "-"}${s.node_run ? ` (${s.node_run})` : ""}`,
    `되돌림: 작업 전체 ${s.task_backtracks}번${Object.entries(s.fails).filter(([, n]) => n > 0).map(([k, n]) => ` · ${k} 연속 ${n}번`).join("")}`,
    `끝낸 작업: ${s.done_tasks.join(", ") || "-"}${s.held_tasks.length ? ` · 보류: ${s.held_tasks.join(", ")}` : ""}`,
  ];
  // 조각 4: 제품 목표, 스프린트, 줄에 선 스토리
  const product = readProduct(root);
  const PRODUCT_WORD = { none: "아직 없음 (4dd product로 받음)", asked: "PO의 말을 받음, N00 승인 전", approved: "승인됨" } as const;
  lines.push(`제품 목표: ${PRODUCT_WORD[s.product]}${product ? ` · ${product.goal} · 완성 조건 ${product.conditions.map((c) => c.id).join(", ") || "-"}` : ""}`);
  if (s.sprint) lines.push(`스프린트: ${s.sprint} (${s.sprint_planned ? "Stage 2 개발" : "Stage 1 플래닝"}) · 기능: ${s.sprint_features.join(", ") || "-"}`);
  if (s.project_done) lines.push("서비스 완성: PO가 승인했습니다. 새로 바라는 것은 4dd product로 받습니다");
  if (s.stories.length || s.approved.length) lines.push(`스토리 줄: ${s.stories.join(", ") || "-"}${s.approved.length ? ` · 첫 승인을 받고 스프린트를 기다림: ${s.approved.join(", ")}` : ""}`);
  if (s.waiting) lines.push(`기다리는 이유: ${s.waiting.node}에서 ${s.waiting.reason}`);
  // 노드 시작만 있고 끝이 없으면, 지휘 프로그램이 그 노드를 돌다가 꺼졌을 수 있다.
  const { events } = readEvents(root);
  const lastStart = events.filter((e) => e.type === "node_start").at(-1);
  if (s.status === "running" && lastStart?.type === "node_start" && !events.some((e) => e.type === "node_end" && e.id === lastStart.id)) {
    lines.push(`마지막 노드 실행(${lastStart.id}, ${lastStart.node})이 끝나지 않았습니다. 지휘 프로그램이 돌고 있지 않다면 중간에 꺼진 것이고, 4dd run이 그 노드부터 다시 합니다`);
  }
  if (rebuilt && s.events > 0) lines.push("state.json을 원장에서 다시 만들었습니다");
  for (const w of warnings) lines.push(`주의: ${w}`);
  out(lines.join("\n"));
  return 0;
}

function check(sub: string | undefined, args: string[]): number {
  const { pos, opt } = parseArgs(args);
  switch (sub) {
    case "trace":
      return checkTrace(pos[0], str(opt.stage) === "0");
    case "path": {
      const nodeId = str(opt.node);
      if (!pos[0] || !nodeId) break;
      const root = resolve(str(opt.root) ?? ".");
      const d = canSessionWrite(root, getNode(loadNodes(), nodeId), pos[0]);
      if (d.allowed) {
        out("허용");
        return 0;
      }
      err(`[4DD] ${d.reason}`);
      return 2;
    }
    case "bash": {
      if (!pos.length) break;
      const why = bashViolation(pos.join(" "));
      if (!why) {
        out("허용");
        return 0;
      }
      err(`[4DD] ${why}`);
      return 2;
    }
    case "hook": {
      const tool = str(opt.tool);
      if (tool !== "claude" && tool !== "codex") break;
      const input = readFileSync(0, "utf8");
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(input || "{}") as Record<string, unknown>;
      } catch {
        err("[4DD] 훅 입력이 JSON이 아닙니다");
        return 1;
      }
      const r = runHook(tool as Tool, payload, process.env);
      err(r.message);
      return r.exitCode;
    }
    case "commit": {
      const r = checkCommit(resolve("."), process.env);
      err(r.message);
      return r.exitCode;
    }
    case "version": {
      // 하네스 버전 검사 (조각 5): 하네스 저장소에서 부른다 (pre-commit, CI)
      try {
        const range = str(opt.range);
        let r;
        if (range) {
          const [base, head] = range.split("..");
          if (head === undefined) break;
          r = checkRange(base, head || "HEAD");
        } else r = checkStaged();
        if (r.ok) {
          out(r.detail);
          return 0;
        }
        err(`[4DD] ${r.detail}`);
        return 2;
      } catch (e) {
        if (e instanceof VersionError) {
          err(`[4DD] ${e.message}`);
          return 1;
        }
        throw e;
      }
    }
    case "diff": {
      const nodeId = str(opt.node);
      if (!nodeId) break;
      const root = resolve(str(opt.root) ?? ".");
      const r = checkDiff(root, nodeId, str(opt.run) ?? null, opt.revert === true);
      if (r.exitCode === 0) out("고칠 수 없는 곳의 변경 없음");
      err(r.message);
      return r.exitCode;
    }
  }
  err(USAGE);
  return 1;
}

function gate(args: string[]): number {
  const { pos, opt } = parseArgs(args);
  const nodeId = pos[0];
  if (!nodeId) {
    err(USAGE);
    return 1;
  }
  const root = resolve(str(opt.root) ?? ".");
  const runId = str(opt.run) ?? (existsSync(join(root, DIR)) ? loadState(root).state.node_run : null);
  if (!runId) {
    err("[4DD] 노드 실행 ID가 없습니다. --run NR..을 주거나 4dd run 안에서 부르세요");
    return 1;
  }
  const r = runGate({ root, config: loadConfig(root), nodes: loadNodes(), nodeId, task: str(opt.task) ?? null, runId });
  (r.passed ? out : err)(r.summary);
  return r.passed ? 0 : 1;
}

function context(args: string[]): number {
  const { pos, opt } = parseArgs(args);
  const task = str(opt.task);
  if (!pos[0] || !task) {
    err(USAGE);
    return 1;
  }
  out(buildContext({ root: resolve(str(opt.root) ?? "."), nodes: loadNodes(), nodeId: pos[0], task }).prompt);
  return 0;
}

function turn(args: string[]): number {
  const { pos, opt } = parseArgs(args);
  const task = str(opt.task);
  if (!pos[0] || !task) {
    err(USAGE);
    return 1;
  }
  const root = resolve(str(opt.root) ?? ".");
  const config = loadConfig(root);
  const agent = (str(opt.agent) ?? config.agent) as Agent;
  const r = runSessionNode({ root, config, nodes: loadNodes(), nodeId: pos[0], task, adapter: adapterFor(agent) });
  const t = r.turn;
  const cost = [
    `${agent} ${r.runId}: ${t.minutes}분`,
    t.turns !== undefined ? `세션 안 차례 ${t.turns}번` : "",
    t.tokens ? `토큰 입력 ${t.tokens.input} · 캐시 읽기 ${t.tokens.cached ?? 0} · 출력 ${t.tokens.output}` : "",
    t.costUsd !== undefined ? `표시 가격 $${t.costUsd.toFixed(3)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  (r.passed ? out : err)(r.summary + "\n" + cost);
  return r.passed ? 0 : 1;
}

function init(args: string[]): number {
  const { pos, opt } = parseArgs(args);
  if (!pos[0]) {
    err(USAGE);
    return 1;
  }
  const r = initProject(pos[0], { from: str(opt.from), install: opt["no-install"] !== true });
  const config = loadConfig(r.root);
  out(
    [
      `만들었습니다: ${r.root} (첫 커밋 ${r.commit})`,
      `작업 유형 ${config.work_type} · 도구 ${config.agent} · 잠긴 파일 ${r.locked}개의 기준 해시를 고정했습니다`,
      "Codex로 돌릴 때는 한 번만 4dd setup codex를 하고, codex를 열어 /hooks에서 4DD 훅을 신뢰해 주세요",
    ].join("\n"),
  );
  return 0;
}

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "run") {
      const { opt } = parseArgs(rest);
      const r = runLoop({
        root: resolve(str(opt.root) ?? "."),
        ...(str(opt.agent) ? { agent: str(opt.agent) as Agent } : {}),
        ...(str(opt["max-tasks"]) ? { maxTasks: Number(str(opt["max-tasks"])) } : {}),
        // 회고 뒤 학습 후보 시험 (조각 5). 시험 세트가 다시 돌리는 실행(FOURDD_REPLAY)에서는 하지 않는다
        ...(process.env.FOURDD_REPLAY ? {} : { trials: {}, intake: {} }),
        log: (line) => out(`[4DD] ${line}`),
      });
      const fine = r.reason === "done" || r.reason === "paused";
      (fine ? out : err)(r.message);
      return fine ? 0 : r.reason === "error" ? 1 : 3;
    }
    if (cmd === "intake") {
      const { pos, opt } = parseArgs(rest);
      try {
        const r = intakeIssues(resolve(str(opt.root) ?? pos[0] ?? "."));
        out(r.lines.join("\n") || "새로 받을 이슈가 없습니다");
        return 0;
      } catch (e) {
        if (e instanceof IntakeError) {
          err(e.message);
          return e.code;
        }
        throw e;
      }
    }
    if (cmd === "progress") {
      const { pos, opt } = parseArgs(rest);
      const root = resolve(str(opt.root) ?? pos[0] ?? ".");
      if (!existsSync(join(root, DIR))) {
        out(`아직 시작하지 않았습니다 (${DIR} 폴더 없음)`);
        return 0;
      }
      out(writeProgress(root, loadNodes()).text);
      return 0;
    }
    if (cmd === "product") {
      const { pos, opt } = parseArgs(rest);
      if (!pos.length) {
        err('사용법: 4dd product "<PO의 말>" [--chat-photos <n>] [--photos <파일|폴더>] [--replace-photos] [--by po|dev|script] [--channel chat|terminal]');
        return 1;
      }
      // 조각 6: 좋은 화면 예. 채팅 사진은 이 명령을 부른 Claude Code 세션(PO 창구)의 대화 기록에서 꺼낸다
      const images: IncomingImage[] = [];
      const chatN = str(opt["chat-photos"]);
      if (chatN !== undefined) {
        const n = Number(chatN);
        if (!Number.isInteger(n) || n < 1 || n > MAX_REFS) throw new PoError(`--chat-photos는 1~${MAX_REFS}입니다`);
        const file = str(opt.transcript) ?? chatTranscript(process.env);
        if (!file || !existsSync(file)) throw new PoError("이 채팅 세션의 대화 기록을 찾지 못했습니다 (CLAUDE_CODE_SESSION_ID). 사진을 공유 폴더에 넣고 --photos <폴더>로 넘깁니다");
        const found = chatImages(file, n);
        if (found.length < n) throw new PoError(`채팅에 붙인 사진이 ${found.length}장뿐입니다 (${n}장을 찾음). 사진이 파일로 남지 않았으면 공유 폴더에 넣고 --photos <폴더>로 넘깁니다`);
        images.push(...found);
      }
      const path = str(opt.photos);
      if (path) {
        const found = pathImages(resolve(path));
        if (!found.length) throw new PoError(`사진을 찾지 못했습니다: ${path} (PNG, JPEG, WebP 파일이나 그 파일이 든 폴더)`);
        images.push(...found);
      }
      const photos = images.length || opt["replace-photos"] ? { images, replace: !!opt["replace-photos"] } : undefined;
      out(tellProduct(resolve(str(opt.root) ?? "."), pos.join(" "), speaker(opt), process.env, photos));
      return 0;
    }
    if (cmd === "story") {
      const { pos, opt } = parseArgs(rest);
      const feature = str(opt.feature);
      if (!feature || !pos.length) {
        err('사용법: 4dd story --feature <기능 이름> [--type mobile|web|backend] "<PO의 말>" [--by po|dev|script] [--channel chat|terminal]');
        return 1;
      }
      const type = str(opt.type);
      if (type && !(STORY_TYPES as readonly string[]).includes(type)) {
        err(`--type은 ${STORY_TYPES.join(", ")} 가운데 하나입니다`);
        return 1;
      }
      const profile = str(opt.profile);
      if (profile && !["full", "lite", "spike"].includes(profile)) {
        err("--profile은 full, lite, spike 가운데 하나입니다");
        return 1;
      }
      out(tellStory(resolve(str(opt.root) ?? "."), feature, pos.join(" "), { ...speaker(opt), ...(type ? { type: type as StoryType } : {}), ...(profile ? { profile: profile as "full" | "lite" | "spike" } : {}) }));
      return 0;
    }
    if (cmd === "review") {
      const { opt } = parseArgs(rest);
      const root = resolve(str(opt.root) ?? ".");
      const url = str(opt.url);
      if (url) {
        out(recordPublished(root, url, str(opt.id)));
        return 0;
      }
      if (str(opt.round)) {
        // 지난 시안 차례 페이지 (2026-12-04 오너 지시: 차례마다 새 아티팩트): 버튼을 잠그고 다음 차례 주소를 보임. 그 차례의 주소에 다시 게시
        const r = buildDraftRoundPage(root, Number(str(opt.round)));
        out(`${r.id} ${r.title} 페이지를 다시 만들었습니다 (지난 차례, 버튼 잠금): ${r.file}\n${r.url ? `그 차례의 주소 ${r.url}에 다시 게시합니다 (새 주소를 만들지 않음)` : "그 차례의 주소가 원장에 없습니다. 게시한 주소를 4dd review --url <주소> --id " + r.id + "로 먼저 남깁니다"}`);
        return 0;
      }
      if (opt.learn) {
        const r = buildLearnReview(root);
        out(`${r.id} 승격 검토 페이지를 만들었습니다: ${r.file}\n제목: ${r.title} · 해시 ${r.hash.slice(0, 12)}\n아티팩트로 게시한 뒤 4dd review --url <주소> --id ${r.id}로 주소를 남기고, PO가 승인하면 4dd human approve --review ${r.id} --quote "<PO의 말>"로 옮깁니다. 일부만 따르면 4dd learn retire|keep <L…> --review ${r.id} --reason "<PO의 말>"`);
        return 0;
      }
      const r = buildReview(root);
      const answer = loadNodes().nodes[r.node]?.answer;
      const how = answer
        ? `PO의 답은 4dd feedback --review ${r.id} --quote "<PO의 말>"로 하나씩 옮깁니다 (「의견 없음」도 답, PO가 확인 조건을 채웠다고 하면 --fill P3). 이해관계자의 말은 --by stakeholder --who <이름>`
        : `PO의 답은 4dd human approve|reject --review ${r.id} --quote "<PO의 말>"로 옮깁니다`;
      out(`${r.id} ${answer ? "스프린트 리뷰" : "검토"} 페이지를 만들었습니다: ${r.file}\n제목: ${r.title} · ${r.node} · 해시 ${r.hash.slice(0, 12)}\n${r.round ? `시안 ${r.round}차는 새 아티팩트로 게시합니다(앞 차례 주소에 덮어쓰지 않음). 게시한 뒤 4dd review --url <주소>로 주소를 남기고${r.round > 1 ? `, 4dd review --round ${r.round - 1}로 앞 차례 페이지를 다시 만들어 그 주소에 다시 게시합니다(버튼 잠금, 이 차례 주소로 이음)` : ""}. ` : "아티팩트로 게시한 뒤 4dd review --url <주소>로 주소를 남기고, "}${how}`);
      return 0;
    }
    if (cmd === "feedback") {
      const { pos, opt } = parseArgs(rest);
      const reviewId = str(opt.review);
      const quote = str(opt.quote) ?? pos.join(" ");
      // 표본 카드의 답 (조각 5 6단계): --sample SM3 --answer keep|fix, 또는 버튼 글 「표본 SM3 RV7 · <글>」
      if (reviewId && quote && (str(opt.sample) || /^\s*표본\s+SM\d+/.test(quote))) {
        const answer = str(opt.answer);
        if (answer && !["keep", "fix"].includes(answer)) {
          err("--answer는 keep(그대로)이나 fix(고칠 점)입니다");
          return 1;
        }
        out(answerSample(resolve(str(opt.root) ?? "."), reviewId, str(opt.sample) ?? null, quote, { ...speaker(opt), ...(answer ? { answer: answer as "keep" | "fix" } : {}) }));
        return 0;
      }
      if (!reviewId || !quote) {
        err('사용법: 4dd feedback --review <RV…> --quote "<말>" [--by po|stakeholder|script] [--who <이름>] [--on <카드 ID>] [--fill P3,P4] [--channel chat|terminal]');
        return 1;
      }
      const by = str(opt.by);
      if (by && !["po", "stakeholder", "script"].includes(by)) {
        err("--by는 po, stakeholder, script 가운데 하나입니다");
        return 1;
      }
      const channel = str(opt.channel);
      if (channel && !["chat", "terminal", "page"].includes(channel)) {
        err("--channel은 chat, terminal, page 가운데 하나입니다");
        return 1;
      }
      const fills = str(opt.fill)?.split(",").map((x) => x.trim()).filter(Boolean);
      out(
        recordFeedback(resolve(str(opt.root) ?? "."), reviewId, quote, {
          ...(by ? { by: by as "po" | "stakeholder" | "script" } : {}),
          ...(channel ? { channel: channel as "chat" | "terminal" | "page" } : {}),
          ...(str(opt.who) ? { who: str(opt.who) } : {}),
          ...(str(opt.comment) ? { comment: str(opt.comment) } : {}),
          ...(str(opt.on) ? { on: str(opt.on) } : {}),
          ...(fills?.length ? { fills } : {}),
        }),
      );
      return 0;
    }
    if (cmd === "human" && str(parseArgs(rest).opt.review)) {
      const { pos, opt } = parseArgs(rest);
      const root = resolve(str(opt.root) ?? ".");
      const reviewId = str(opt.review)!;
      const quote = str(opt.quote) ?? pos.slice(1).join(" ");
      if (pos[0] === "approve") {
        out(approveReview(root, reviewId, quote, speaker(opt)));
        return 0;
      }
      if (pos[0] === "opinion") {
        out(recordOpinion(root, reviewId, quote, { ...speaker(opt), ...(str(opt.on) ? { on: str(opt.on) } : {}) }));
        return 0;
      }
      if (pos[0] === "reject") {
        const cause = str(opt.cause);
        if (cause && !(CAUSES as readonly string[]).includes(cause)) {
          err(`실패 원인은 ${CAUSES.join(", ")} 가운데 하나입니다`);
          return 1;
        }
        out(rejectReview(root, reviewId, quote, { ...speaker(opt), ...(cause ? { cause: cause as Cause } : {}), ...(str(opt.to) ? { to: str(opt.to) } : {}), ...(str(opt.feature) ? { feature: str(opt.feature) } : {}) }));
        return 0;
      }
      err("검토 답은 4dd human approve|reject|opinion --review <RV…> --quote \"<PO의 말>\" 꼴입니다");
      return 1;
    }
    if (cmd === "human") {
      const { pos, opt } = parseArgs(rest);
      const kind = pos[0] as HumanKind;
      if (!["approve", "hint", "reclassify", "hold"].includes(kind)) {
        err(USAGE);
        return 1;
      }
      const minutes = str(opt.minutes);
      const who = speaker(opt);
      if (who.channel === "page") {
        err("버튼 답은 검토 페이지의 답(--review)으로만 받습니다");
        return 1;
      }
      out(humanAction(resolve(str(opt.root) ?? "."), kind, pos.slice(1).join(" ") || undefined, minutes ? Number(minutes) : undefined, { ...(who.by ? { by: who.by } : {}), ...(who.channel ? { channel: who.channel as "chat" | "terminal" } : {}), ...(str(opt.to) ? { to: str(opt.to) } : {}) }));
      return 0;
    }
    if (cmd === "report") {
      const { opt } = parseArgs(rest);
      const root = resolve(str(opt.root) ?? ".");
      const nodes = loadNodes();
      // 조각 5 9단계: --compare <다른 프로젝트>면 두 프로젝트의 작업당 되돌림과 사람 개입을 견준 칸을 더한다
      const other = str(opt.compare);
      const compare = other ? renderProjectCompare(projectSide(resolve(other), nodes), projectSide(root, nodes)) : "";
      const r = writeReport(root, nodes, (events) => [renderSprintReport(root, events, nodes), renderReplayReport(events), renderLearningReport(events, nodes), renderLearningFlow(root), renderSampleReport(events, nodes, loadConfig(root)), renderProfileReport(events, (t) => featureOfTask(root, t)), renderDesignReport(root, events), compare].filter(Boolean).join("\n"));
      const sprint = str(opt.sprint);
      if (sprint) {
        // 조각 4: 그 스프린트의 회고 패킷 (하네스가 원장으로 만듦, 회고 노드가 시작하기 전까지의 기록)
        const p = writeRetroPacket(root, readEvents(root).events, nodes, sprint, true);
        out(`${p.text}\n(${p.file}에 썼습니다. 전체 보고서는 ${r.file})`);
        return 0;
      }
      out(`${r.text}\n(${r.file}에도 썼습니다)`);
      return 0;
    }
    if (cmd === "replay") {
      // 조각 4: 시험 세트
      const { pos, opt } = parseArgs(rest);
      const root = resolve(str(opt.root) ?? ".");
      if (pos[0] === "list") {
        out(describeReplaySet(root));
        return 0;
      }
      const set = str(opt.set);
      const base = str(opt.base);
      const candidate = str(opt.candidate);
      const agent = str(opt.agent);
      if ((set !== "small" && set !== "large") || !base || !candidate || (agent && agent !== "claude" && agent !== "codex")) {
        err("사용법: 4dd replay --set small|large --base <하네스 커밋> --candidate <하네스 커밋> [--agent claude|codex] [--tasks T3,T5] [--timeout-min 120] [--reuse-base] [--keep] [--root 폴더]");
        return 1;
      }
      const r = runReplay({
        root,
        set: set as ReplaySet,
        base,
        candidate,
        ...(agent ? { agent: agent as Agent } : {}),
        ...(str(opt.tasks) ? { tasks: str(opt.tasks)!.split(",").map((x) => x.trim()).filter(Boolean) } : {}),
        ...(str(opt["timeout-min"]) ? { timeoutMin: Number(str(opt["timeout-min"])) } : {}),
        keep: opt.keep === true,
        reuseBase: opt["reuse-base"] === true,
        log: (line) => out(`[4DD] ${line}`),
      });
      (r.code === 0 ? out : err)(r.file ? `${r.text}\n(${r.file}에 썼습니다)` : r.text);
      return r.code;
    }
    if (cmd === "sprint") {
      // 조각 4: 지금 스프린트, 묶인 기능, 스테이지, 완성 조건 진행도
      const { pos, opt } = parseArgs(rest);
      const root = resolve(str(opt.root) ?? pos[0] ?? ".");
      if (!existsSync(join(root, DIR))) {
        out(`아직 시작하지 않았습니다 (${DIR} 폴더 없음)`);
        return 0;
      }
      const { state: s } = loadState(root);
      const { events } = readEvents(root);
      const nodes = loadNodes();
      const order = sprintOrder(events);
      const stage = s.sprint ? (s.node && nodes.nodes[s.node] ? nodes.nodes[s.node].stage : s.sprint_planned ? 2 : 1) : null;
      const lines = [s.sprint ? `지금 스프린트: ${s.sprint} · 기능 ${s.sprint_features.join(", ") || "-"} · Stage ${stage}` : `지금 열린 스프린트가 없습니다${s.project_done ? " (서비스 완성)" : ""}`];
      const product = readProduct(root);
      for (const id of order) {
        const p = sprintProgress(events, id);
        const feats = events.find((e) => e.type === "sprint" && e.action === "start" && e.id === id);
        lines.push(`- ${id}: ${feats?.type === "sprint" ? feats.features.join(", ") : "-"} · 완성 조건 ${p ? `${p.filled.length} / ${p.total}${p.open_bugs ? ` · 열린 버그 ${p.open_bugs}` : ""}` : "아직 안 잼"}`);
      }
      if (product) lines.push(`완성 조건: ${product.conditions.map((c) => `${c.id} ${c.text}`).join(" · ")}`);
      out(lines.join("\n"));
      return 0;
    }
    if (cmd === "init") return init(rest);
    if (cmd === "setup" && rest[0] === "codex") {
      const r = setupCodexHooks(str(parseArgs(rest.slice(1)).opt["codex-home"]));
      out(`${r.changed ? "4DD 훅을 넣었습니다" : "4DD 훅이 이미 있습니다"}: ${r.file}\n이제 codex를 열고 /hooks에서 4DD 훅을 신뢰해 주세요. 하네스가 띄운 세션에서만 동작하고 다른 Codex 세션에서는 아무것도 하지 않습니다`);
      return 0;
    }
    if (cmd === "status") {
      // PO 창구 스킬은 모든 명령에 --root를 붙인다. 폴더를 위치 인자로 줘도 된다
      const { pos, opt } = parseArgs(rest);
      return status(str(opt.root) ?? pos[0]);
    }
    if (cmd === "figma" && rest[0] === "usage") {
      // Figma 하루 상한 (조각 6 8단계): 원장만 읽어 오늘 쓴 호출 수를 보여 준다 (Figma는 부르지 않음)
      const { opt } = parseArgs(rest.slice(1));
      const root = resolve(str(opt.root) ?? ".");
      const config = existsSync(join(root, "4dd.config.yaml")) ? loadConfig(root) : undefined;
      const u = figmaUsage(root, config);
      out(`${usageLine(u)}${u.ledgers.length > 1 ? `\n함께 센 원장: ${u.ledgers.join(", ")}` : ""}\nUTC 날짜가 바뀌는 때 ${u.nextUtc} · 미국 서부 날짜가 바뀌는 때 ${u.nextPacific}`);
      return u.left > 0 ? 0 : 3;
    }
    if (cmd === "figma" && rest[0] === "check") {
      const { opt } = parseArgs(rest.slice(1));
      const root = resolve(str(opt.root) ?? ".");
      const config = existsSync(join(root, "4dd.config.yaml")) ? loadConfig(root) : undefined;
      // 작업 도구마다 등록·로그인이 따로다 (Claude는 claude mcp, Codex는 codex mcp)
      const agent = str(opt.agent) ?? config?.agent ?? "claude";
      if (agent !== "claude" && agent !== "codex") {
        err(`--agent는 claude나 codex입니다: ${agent}`);
        return 1;
      }
      const r = figmaCheck(root, config, adapterFor(agent));
      const cost = r.costUsd !== undefined ? ` (표시 가격 $${r.costUsd.toFixed(2)})` : "";
      if (r.ok) {
        out(`Figma에 연결됩니다 (${agent}): ${r.handle ?? "?"} · ${(r.plans ?? []).join(", ")}${cost}\n${usageLine(figmaUsage(root, config))}`);
        return 0;
      }
      err(`Figma에 연결하지 못했습니다 (${agent}): ${r.error ?? "이유 모름"}${cost}\n${figmaSetupHint(agent, figmaAccess(config, "read"))}`);
      return 2;
    }
    if (cmd === "device") {
      const { pos, opt } = parseArgs(rest);
      const root = resolve(str(opt.root) ?? ".");
      const config = existsSync(join(root, "4dd.config.yaml")) ? loadConfig(root) : undefined;
      const d = deviceSettings(config);
      const H = loadNodes().version;
      try {
        if (pos[0] === "up") {
          const r = deviceUp(root, d, H);
          out(r.already ? `가상 기기 ${d.avd}가 이미 떠 있습니다 (${r.serial})` : `가상 기기 ${d.avd}를 띄웠습니다 (${r.serial}, 부팅 ${r.bootSeconds}초)`);
          return 0;
        }
        if (pos[0] === "down") {
          const n = deviceDown(root, d, H);
          out(n ? `가상 기기 ${n}대를 껐습니다` : "떠 있는 가상 기기가 없습니다");
          return 0;
        }
        if (pos[0] === "status") {
          const s = bootedSerial(d);
          out(s ? `가상 기기 ${d.avd}: 떠 있음 (${s})` : `가상 기기 ${d.avd}: 꺼져 있음`);
          return 0;
        }
        err("사용법: 4dd device <up|down|status> [--root 폴더]");
        return 1;
      } catch (e) {
        if (e instanceof DeviceError) {
          err(e.message);
          return 2;
        }
        throw e;
      }
    }
    if (cmd === "ids") {
      const { pos, opt } = parseArgs(rest);
      const n = nextIds(resolve(str(opt.root) ?? pos[0] ?? "."));
      out(opt.json ? JSON.stringify(n) : `다음 ID: R${n.R} · S${n.S} · T${n.T}`);
      return 0;
    }
    if (cmd === "retro" && rest[0] === "again") {
      // 조각 5 9단계: 끝난 마지막 스프린트의 회고(N44)를 지금 하네스로 다시 함 (개발자)
      const { opt } = parseArgs(rest.slice(1));
      const root = resolve(str(opt.root) ?? ".");
      const nodes = loadNodes();
      const { state: s } = loadState(root);
      try {
        out(retroAgain(root, readEvents(root).events, nodes, s, str(opt.sprint), (e) => appendEvent(root, nodes.version, e), str(opt.reason) ?? ""));
        loadState(root);
        return 0;
      } catch (e) {
        err((e as Error).message);
        return 1;
      }
    }
    if (cmd === "learn" && rest[0] === "list") {
      const { opt } = parseArgs(rest.slice(1));
      out(describeLearnings(resolve(str(opt.root) ?? ".")));
      return 0;
    }
    if (cmd === "learn" && rest[0] === "trial") {
      const { pos, opt } = parseArgs(rest.slice(1));
      const root = resolve(str(opt.root) ?? ".");
      const agent = str(opt.agent);
      if (agent && agent !== "claude" && agent !== "codex") {
        err(USAGE);
        return 1;
      }
      const config = loadConfig(root);
      const sprint = loadState(root).state.sprint;
      const t = runTrials({
        root,
        config,
        ids: pos.filter((x) => /^LC?\d+$/.test(x)),
        sprint,
        ...(agent ? { agent: agent as Agent } : {}),
        ...(str(opt["max-usd"]) ? { maxUsd: Number(str(opt["max-usd"])) } : {}),
        ...(str(opt["timeout-min"]) ? { timeoutMin: Number(str(opt["timeout-min"])) } : {}),
        log: (l) => err(l),
      });
      out(t.text);
      // 승격 차례 (조각 5 4단계): 나아진 줄은 승격 리뷰(L1), 퇴역·다시 시험은 사람에게 제안. 결과는 학습 항목에 (커밋은 다음 노드 커밋에 함께)
      const p = runPromotion({ root, adapter: adapterFor((agent as Agent | undefined) ?? config.agent), sprint, log: (l) => err(l) });
      out(p.text);
      return t.code;
    }
    if (cmd === "learn" && (rest[0] === "retire" || rest[0] === "keep" || rest[0] === "common")) {
      const { pos, opt } = parseArgs(rest.slice(1));
      const root = resolve(str(opt.root) ?? ".");
      const ids = pos.filter((x) => /^LC?\d+$/.test(x));
      const reason = str(opt.reason) ?? str(opt.quote) ?? "";
      out(decideLearnings(root, rest[0], ids, reason, { ...speaker(opt), ...(str(opt.review) ? { review: str(opt.review) } : {}) }));
      return 0;
    }
    if (cmd === "check") return check(rest[0], rest.slice(1));
    if (cmd === "gate") return gate(rest);
    if (cmd === "drafts") {
      // 조각 6 시안: PO가 제품 목표 검토 페이지에서 「새 시안 3개 다시」나 「이 시안 다듬기」를 고름 (PO 창구)
      const { pos, opt } = parseArgs(rest);
      const action = pos[0];
      const reviewId = str(opt.review);
      const quote = str(opt.quote) ?? "";
      if (!reviewId || (action !== "again" && action !== "refine") || (action === "refine" && !str(opt.draft) && opt.channel !== "page")) {
        err('사용법: 4dd drafts again --review RV… --quote "<PO의 말>"   |   4dd drafts refine --review RV… --draft <A|B|C> --quote "<PO의 말>"');
        return 1;
      }
      out(requestDrafts(resolve(str(opt.root) ?? "."), reviewId, quote, speaker(opt)));
      return 0;
    }
    if (cmd === "color") {
      // 조각 6: 주 색 하나에서 Material 3 색 역할과 대비 (디자인 세션이 부름, 네트워크 없이)
      const { opt } = parseArgs(rest);
      const seed = str(opt.seed);
      if (!seed) {
        err(`사용법: 4dd color --seed <#RRGGBB> [--variant ${COLOR_VARIANTS.join("|")}] [--primary <#RRGGBB>] [--surface <#RRGGBB>]`);
        return 1;
      }
      out(colorReport(seed, (str(opt.variant) ?? "tonal_spot") as ColorVariant, { ...(str(opt.primary) ? { primary: str(opt.primary)! } : {}), ...(str(opt.surface) ? { surface: str(opt.surface)! } : {}) }));
      return 0;
    }
    if (cmd === "font") {
      // 조각 6 글꼴: 하네스 글꼴 목록의 글꼴 파일을 받아 해시를 확인하고 앱 폴더에 둔다 (디자인 시스템 세션이 부름)
      const { pos, opt } = parseArgs(rest);
      if (pos[0] === "list") {
        out(fontCatalog().fonts.map((f) => `${f.id}  ${f.family} (${f.kind}, ${f.license}) 굵기 ${f.app.map((a) => a.weight).join("·")}`).join("\n"));
        return 0;
      }
      const id = str(opt.id);
      if (pos[0] !== "fetch" || !id) {
        err("사용법: 4dd font fetch --id <글꼴 id> [--out mobile/assets/fonts] [--root 폴더]   |   4dd font list");
        return 1;
      }
      try {
        out(fontReport(fetchFont(resolve(str(opt.root) ?? "."), id, str(opt.out) ?? FONT_DIR)));
      } catch (e) {
        err((e as Error).message);
        return 1;
      }
      return 0;
    }
    if (cmd === "measure") {
      // 조각 6 레퍼런스 분석 카드: 레퍼런스 화면 이미지(PNG, JPEG)에서 잴 수 있는 값 (레퍼런스 차례 세션이 부름, 네트워크 없이)
      const { opt } = parseArgs(rest);
      const image = str(opt.image);
      if (!image) {
        err("사용법: 4dd measure --image <PNG나 JPEG 파일>");
        return 1;
      }
      try {
        const abs = resolve(image);
        const m = measureFile(abs);
        // 이름 끝이 형식과 다르면 관문이 막으므로 여기서 먼저 알린다 (JPEG를 .png로 받은 것 등)
        const ext = imageExt(readFileSync(abs).subarray(0, 16));
        if (ext && !nameFitsFormat(abs, ext)) {
          err(`파일 이름이 형식과 다릅니다 (${image}는 ${ext === "jpg" ? "JPEG" : ext.toUpperCase()}). 끝을 .${ext}로 다시 받습니다`);
          return 1;
        }
        out(measureReport(m));
      } catch (e) {
        err((e as Error).message);
        return 1;
      }
      return 0;
    }
    if (cmd === "blind") {
      // 조각 6: 가린 전후 비교 페이지. 열쇠 파일(어느 쪽이 새것인가)은 페이지와 따로 둔다
      const { pos, opt } = parseArgs(rest);
      const decode = str(opt.decode);
      if (decode) {
        const key = JSON.parse(readFileSync(resolve(decode), "utf8")) as BlindKey;
        // --root가 있으면 그 프로젝트 원장에 오너의 답을 남긴다 (조각 6, 2026-12-05)
        if (str(opt.root)) out(recordBlind(resolve(str(opt.root)!), key, pos.join(" "), speaker(opt)));
        const r = decodeBlind(key, pos.join(" "));
        const pct = r.newShare === null ? "-" : `${Math.round(r.newShare * 100)}%`;
        out([`비교 ${key.id}: 새 하네스 쪽을 고른 화면 ${r.picks.filter((p) => p.picked === "new").length}/${r.picks.filter((p) => p.picked).length} (${pct}) · 전체: ${r.overall === "ready" ? "완성 선언해도 됨" : r.overall === "not_yet" ? "아직" : "답 없음"}`, ...r.picks.map((p) => `- ${p.n} ${p.title}: ${p.picked === "new" ? "새 하네스" : p.picked === "old" ? "지금 하네스" : "고르지 않음"}`), ...(r.comment ? [`한마디: ${r.comment}`] : [])].join("\n"));
        return 0;
      }
      const oldRoot = str(opt.old);
      const newRoot = str(opt.new);
      const pairsFile = str(opt.pairs);
      const id = str(opt.id) ?? "CMP1";
      const outDir = str(opt.out);
      const feature = str(opt.feature);
      if (!oldRoot || !newRoot || !pairsFile || !outDir || !(feature || (str(opt["feature-old"]) && str(opt["feature-new"])))) {
        err('사용법: 4dd blind --old <지금 하네스 프로젝트> --new <새 하네스 프로젝트> --feature <기능> --pairs <짝.json> --out <폴더> [--id CMP1] [--story "<스토리 이름>"]\n       4dd blind --decode <열쇠.json> "<오너의 답>" [--root <프로젝트> --channel page --who <보낸 사람> --comment <댓글 ID>]');
        return 1;
      }
      const harnessOf = (root: string) => readEvents(resolve(root)).events.filter((e) => e.type === "node_end" && e.node === "N03F").at(-1)?.harness ?? "-";
      const side = (root: string, f: string) => ({ root: resolve(root), feature: f, harness: harnessOf(root) });
      const built = buildBlind({
        id,
        old: side(oldRoot, str(opt["feature-old"]) ?? feature!),
        new: side(newRoot, str(opt["feature-new"]) ?? feature!),
        pairs: parsePairs(readFileSync(resolve(pairsFile), "utf8")),
        ...(str(opt.seed) ? { seed: str(opt.seed) } : {}),
        ...(str(opt.story) ? { story: str(opt.story) } : {}),
      });
      mkdirSync(resolve(outDir), { recursive: true });
      const page = join(resolve(outDir), `${id}.html`);
      const keyFile = join(resolve(outDir), `${id}.key.json`);
      writeFileSync(page, built.html, "utf8");
      writeFileSync(keyFile, JSON.stringify(built.key, null, 2) + "\n", "utf8");
      out(`가린 비교 페이지: ${page}\n열쇠 (게시하지 않음): ${keyFile}\n화면 ${built.key.pairs.length}개 · 지금 하네스 ${built.key.old.harness} · 새 하네스 ${built.key.new.harness}`);
      return 0;
    }
    if (cmd === "critique") {
      // 조각 6: 디자인 노드의 리뷰만 지금 파일에 돌린다 (전후 프레임을 같은 루브릭으로 잼). 원장과 흐름은 그대로
      const { opt } = parseArgs(rest);
      const root = resolve(str(opt.root) ?? ".");
      const nodeId = str(opt.node) ?? "N03F";
      const feature = str(opt.feature);
      if (!feature) {
        err("사용법: 4dd critique --feature <기능> [--node N03F|N00F|N03W] [--agent claude|codex] [--figma] [--root <폴더>]");
        return 1;
      }
      const config = loadConfig(root);
      const agent = (str(opt.agent) ?? config.agent) as Agent;
      const r = runCritique({ root, config, nodes: loadNodes(), nodeId, feature, adapter: adapterFor(agent), figma: !!opt.figma });
      out(`${r.summary}\n결과: ${r.file}`);
      return r.verdict ? 0 : 1;
    }
    if (cmd === "context") return context(rest);
    if (cmd === "turn") return turn(rest);
  } catch (e) {
    err(`[4DD] ${(e as Error).message}`);
    return 1;
  }
  err(USAGE);
  return 1;
}

process.exitCode = main(process.argv.slice(2));
