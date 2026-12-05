// 4dd context: 세션에 보낼 지시문과 「이번 작업」을 모은다 (하네스 설계 ② 「에이전트가 노드 하나를 처리하는 순서」).
//
// 파일 전체가 아니라 ID로 찾은 조각만 넣는다. 원장에는 넣은 지시문의 ID와 해시만 남긴다(loaded).

import { createHash } from "node:crypto";
import { notesFor, notesSection } from "./notes.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { CODE_CONNECT_FILE, FRAMES_DIR, THEME_FILE, TOKENS_FILE } from "./design.ts";
import { taskPlatforms, taskStartRef, GATE_DIR } from "./gate.ts";
import { COLOR_COMMAND, FONT_COMMAND } from "./adapters.ts";
import { COLOR_VARIANTS } from "./color.ts";
import { chosenDraft } from "./draftplan.ts";
import { git } from "./git.ts";
import { globsText } from "./glob.ts";
import { DIR, readEvents, type LedgerEvent } from "./ledger.ts";
import { featureProfile, LITE_NOTE } from "./profile.ts";
import { getNode, instructionPath, resolveWrites, type NodeDef, type NodeSet } from "./nodes.ts";
import { e2eFile, featureFiles, featureIds, featurePath, readSprint, readText, sections, SPRINT_FILE } from "./plan.ts";
import { checkProject, featureNames, nextIds, parseSpec, parseTasks, scenariosForTask, type FeatureTrace } from "./trace.ts";
import { PRODUCT_FILE, projectHasScreens, readProduct } from "./product.ts";
import { BRAND_ID, BRAND_SECTION, matchPatterns, parseBrand, PRINCIPLES_FILE, PRINCIPLES_ID, RATIONALE_FILE, REFS_DIR, refFiles, RUBRIC_FILE, RUBRIC_ID, imageLoaded, passImages, sessionImage } from "./designref.ts";
import { verifyBrief } from "./sprintreview.ts";
import { feedbackBrief, KIND_WORD, readQuote, reopening, reopenIndex } from "./feedback.ts";
import { loadState } from "./state.ts";
import { retroFile, writeRetroPacket } from "./retro.ts";

export const HUMAN_DIR = `${DIR}/human`;

export interface Loaded {
  kind: "instruction" | "skill" | "learning" | "file";
  id: string;
  hash?: string;
  /** 넣으려다 넣지 않은 이미지의 까닭 (조각 6: 이미지가 아님, 해독하지 못함, 너무 큼) */
  skipped?: string;
}

export interface BuiltContext {
  prompt: string;
  loaded: Loaded[];
  /** 세션이 볼 이미지 (조각 6: 좋은 화면 예, 하네스가 줄인 사본의 절대 경로). Codex는 붙여 넘기고 Claude는 지시문의 경로를 Read로 엶 */
  images: string[];
}

const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

function featureOf(root: string, task: string): FeatureTrace | undefined {
  return checkProject(root).find((t) => t.tasks.some((x) => x.id === task));
}

/** .feature에서 배경과 시나리오 블록(위의 태그 줄 포함)을 잘라 낸다. */
export function scenarioBlocks(text: string, ids: string[]): string {
  const lines = text.split(/\r?\n/);
  const isTag = (l: string) => l.trim().startsWith("@");
  const isScenario = (l: string) => /^\s*(시나리오 개요|시나리오|Scenario Outline|Scenario Template|Scenario|Example)\s*:/.test(l);
  const starts: { start: number; id: string | null }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isScenario(lines[i])) continue;
    let s = i;
    while (s > 0 && (isTag(lines[s - 1]) || lines[s - 1].trim().startsWith("#"))) s--;
    const tags = lines.slice(s, i).join(" ");
    const m = /@(S\d+)\b/.exec(tags);
    starts.push({ start: s, id: m ? m[1] : null });
  }
  const out: string[] = [];
  const bg = lines.findIndex((l) => /^\s*(배경|Background)\s*:/.test(l));
  if (bg >= 0) {
    const end = starts.find((x) => x.start > bg)?.start ?? lines.length;
    out.push(lines.slice(bg, end).join("\n").trimEnd());
  }
  starts.forEach((x, k) => {
    if (x.id && ids.includes(x.id)) {
      const end = starts[k + 1]?.start ?? lines.length;
      out.push(lines.slice(x.start, end).join("\n").trimEnd());
    }
  });
  return out.join("\n\n");
}

function lastFor<T extends LedgerEvent["type"]>(events: LedgerEvent[], type: T, pred: (e: Extract<LedgerEvent, { type: T }>) => boolean) {
  return events.filter((e): e is Extract<LedgerEvent, { type: T }> => e.type === type && pred(e as Extract<LedgerEvent, { type: T }>)).at(-1);
}

export interface ContextOptions {
  root: string;
  nodes: NodeSet;
  nodeId: string;
  /** Stage 2의 작업. Stage 0·1에서는 null (Stage 2에서 돌아온 경우에는 원래 작업) */
  task: string | null;
  /** 지금 기능 폴더 이름 (조각 2) */
  feature?: string | null;
  /** 지시문 대신 쓸 파일 (nodes.yaml 기준 경로): 관문의 리뷰 세션 (N13, N14) */
  instruction?: string;
  /** 읽기 전용 리뷰 세션 */
  readOnly?: boolean;
}

export function buildContext(opts: ContextOptions): BuiltContext {
  const { root, nodes, nodeId, task } = opts;
  const feature = opts.feature ?? null;
  const node = getNode(nodes, nodeId);
  const loaded: Loaded[] = [];
  const images: string[] = [];
  const parts: string[] = [];

  // 스프린트에 한 번 도는 노드(N11, N15)는 기능 없이 스프린트로, 제품 목표(N00)는 프로젝트로 (조각 4)
  const sprintLevel = !task && node.unit === "sprint";
  const productLevel = !task && node.approve?.packet === "product";
  const unit = task ? `작업 ${task}` : sprintLevel ? `스프린트 ${loadState(root).state.sprint ?? "-"}` : productLevel ? "제품 목표" : `기능 ${feature ?? "-"}`;
  parts.push(`# 4DD 하네스 · ${node.id} ${node.name}${opts.readOnly ? " (리뷰)" : ""} · ${unit}`);
  const resolved = resolveWrites(node, feature);
  const writes = !opts.readOnly && resolved.length ? globsText(resolved) : "없음 (읽기 전용)";
  parts.push(
    [
      "당신은 4DD 하네스가 띄운 세션입니다. 이번 차례에는 아래 노드 하나만 처리하고 끝냅니다.",
      "- 다음 노드로 넘어가거나 관문을 판정하지 않습니다. 끝나면 하네스가 관문을 돌립니다.",
      `- 이 노드에서 고칠 수 있는 곳: ${writes}. 다른 곳을 고치려 하면 막히고, 고쳐도 하네스가 되돌립니다.`,
      "- 커밋하지 않습니다. 하네스가 합니다.",
      ...(opts.readOnly ? ["- 지적(why)은 한국어로 씁니다. PO가 검토 페이지에서, 사람이 회고에서 읽습니다."] : []),
      ...(node.stage >= 2 && node.stage < 4 ? ["- 테스트는 `npx vitest run <파일>`로 직접 돌려 봐도 됩니다."] : ["- 사람 명령(4dd human, story, review)은 쓰지 않습니다. 승인은 PO가 합니다."]),
    ].join("\n"),
  );

  const ipath = opts.instruction ? join(nodes.dir, opts.instruction) : instructionPath(nodes, nodeId);
  if (ipath) {
    const text = readFileSync(ipath, "utf8");
    parts.push(text.trim());
    loaded.push({ kind: "instruction", id: opts.instruction ? `${nodeId}.review` : nodeId, hash: shortHash(text) });
    // 승격된 주의점 (조각 5): 그 노드의 지시문 뒤에. 관문·확인 리뷰(다른 지시문)에는 넣지 않는다
    const notes = opts.instruction ? [] : notesFor(nodeId, process.env, root, nodes);
    if (notes.length) {
      parts.push(notesSection(notes));
      for (const n of notes) loaded.push({ kind: "learning", id: n.id, hash: shortHash(n.line) });
    }
    // 조각 6: 디자인 노드의 리뷰 세션은 리뷰 루브릭(등급 P0~P3, 휴리스틱 점수)을 지시문 바로 뒤에 받는다
    if (opts.readOnly && opts.instruction && node.reads.includes("design_principles") && existsSync(RUBRIC_FILE)) {
      const rubric = readFileSync(RUBRIC_FILE, "utf8");
      parts.push(rubric.trim());
      loaded.push({ kind: "file", id: RUBRIC_ID, hash: shortHash(rubric) });
    }
  }

  if (productLevel) {
    parts.push(productWork(root, node, loaded, images).join("\n\n"));
    return { prompt: parts.join("\n\n") + "\n", loaded, images };
  }
  // 스프린트에 한 번 도는 노드 (Stage 1의 N11·N15, Stage 3의 N32)
  if (sprintLevel) {
    parts.push(sprintWork(root, node, nodes).join("\n\n"));
    return { prompt: parts.join("\n\n") + "\n", loaded, images };
  }
  if (node.stage < 2) {
    if (!feature) throw new Error(`${nodeId}: 어느 기능의 노드인지 모릅니다`);
    parts.push(planWork(root, node, feature, task, nodes, loaded, images).join("\n\n"));
    // 조각 6: N03F 리뷰는 Figma 스크린샷 대신 받아 둔 프레임 이미지를 본다 (Figma 하루 읽기 한도를 아낌)
    if (opts.readOnly && node.id === "N03F") parts.push(frameImages(root, feature, loaded, images));
    return { prompt: parts.join("\n\n") + "\n", loaded, images };
  }
  if (!task) throw new Error(`${nodeId}: 작업 없이 Stage 2 노드의 맥락을 만들 수 없습니다`);

  const trace = featureOf(root, task);
  const t = trace?.tasks.find((x) => x.id === task);
  const work: string[] = ["## 이번 작업"];
  if (trace && t) {
    const scen = scenariosForTask(trace, task);
    const reqIds = [...new Set([...t.reqs, ...scen.flatMap((s) => s.reqs)])];
    if (node.reads.includes("task")) {
      work.push(`### 작업 (${trace.dir}/tasks.md)\n- ${t.id} ${t.title} (${t.reqs.join(", ")})`);
      work.push(scen.length ? `이 작업에서 통과시킬 시나리오: ${scen.map((s) => `@${s.id}`).join(", ")}` : "이 작업에서 통과시킬 시나리오는 없습니다 (같은 요구사항의 뒤 작업에서 확인합니다).");
    }
    if (node.reads.includes("requirements")) {
      const reqs = trace.requirements.filter((r) => reqIds.includes(r.id)).map((r) => `- ${r.id} ${r.text}`);
      work.push(`### 요구사항 (${trace.dir}/spec.md)\n${reqs.join("\n")}`);
    }
    if (node.reads.includes("scenarios") && scen.length) {
      const files = [...new Set(scen.map((s) => s.file))];
      const blocks = files.map((f) => scenarioBlocks(readFileSync(join(root, f), "utf8"), scen.map((s) => s.id))).join("\n\n");
      work.push(`### 시나리오 (${files.join(", ")})\n\`\`\`gherkin\n${blocks}\n\`\`\``);
    }
    if (node.reads.includes("design")) {
      const design = join(root, trace.dir, "design.md");
      if (existsSync(design)) work.push(`### 설계 (${trace.dir}/design.md)\n${readFileSync(design, "utf8").trim()}`);
    }
    if (node.reads.includes("screens")) {
      const screens = screenWork(root, trace, task, node.id);
      if (screens) work.push(screens);
    }
    // 프로필 lite (조각 5 7단계): 프레임 없이 디자인 시스템 부품만. 화면 비교(N26F)를 하지 않으므로 리뷰가 부품만 썼는지 본다
    if (featureProfile(readEvents(root).events, trace.dir.split("/").pop() ?? null) === "lite") work.push(LITE_NOTE);
  }

  const { events } = readEvents(root);
  if (node.reads.includes("diff")) {
    const ref = taskStartRef(events, task);
    // 화면 작업의 앱 코드(mobile/)도 함께. 잠금 파일은 길기만 하므로 뺀다 (조각 3)
    const diff = git(root, ["diff", `${ref}..HEAD`, "--", "src", "tests", "mobile", ":(exclude)mobile/package-lock.json"]).trim();
    work.push(`### 이 작업의 변경분 (git diff ${ref.slice(0, 7)}..HEAD -- src tests mobile)\n\`\`\`diff\n${diff || "(변경 없음)"}\n\`\`\``);
    // 이미 충족된 작업: 구현을 바꾸지 않고 넘어왔으므로, 인수 테스트가 시나리오를 제대로 확인하는지가 유일한 안전장치다.
    const met = events.some((e) => e.type === "node_end" && e.task === task && e.already_met);
    if (met && trace && t) {
      const scen = scenariosForTask(trace, task);
      const files = [...new Set(scen.map((s) => s.file))];
      const blocks = files.map((f) => scenarioBlocks(readFileSync(join(root, f), "utf8"), scen.map((s) => s.id))).join("\n\n");
      const tests = scen
        .map((s) => `tests/acceptance/${s.id}.test.ts`)
        .filter((f) => existsSync(join(root, f)))
        .map((f) => `#### ${f}\n\`\`\`ts\n${readFileSync(join(root, f), "utf8").trim()}\n\`\`\``)
        .join("\n\n");
      work.push(
        [
          "### 이미 충족된 작업",
          "이 작업의 시나리오는 앞 작업의 구현으로 이미 통과해서, 구현을 바꾸지 않고 N23~N25를 건너뛰었습니다.",
          "설계 대조와 함께, 아래 인수 테스트가 시나리오의 조건, 만일, 그러면을 실제로 확인하는지 봅니다. 확인하지 않는 테스트(항상 통과하는 테스트, 단계를 빼먹은 테스트)면 code_bug로 실패시키고 지적에 그 내용을 적습니다.",
          `\`\`\`gherkin\n${blocks}\n\`\`\``,
          tests || "(인수 테스트 파일을 찾지 못했습니다)",
        ].join("\n\n"),
      );
    }
  }
  if (node.reads.includes("last_gate")) {
    const lastEnd = lastFor(events, "node_end", (e) => e.task === task);
    // 마지막 노드가 실패했을 때만 붙인다 (이미 지나간 실패는 넣지 않는다). 관문 요약이나 리뷰 지적, 그리고 실패한 명령의 출력 끝부분.
    if (lastEnd && lastEnd.result === "fail") {
      const summary = join(root, GATE_DIR, `${lastEnd.id}.summary.md`);
      const failed = lastFor(events, "gate_run", (e) => e.run === lastEnd.id && e.result === "fail");
      const log = failed ? join(root, GATE_DIR, `${failed.id}.log`) : "";
      const tail = log && existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(-60).join("\n").trim() : "";
      const body = [existsSync(summary) ? readFileSync(summary, "utf8").trim() : "", tail ? `출력 끝부분:\n\`\`\`\n${tail}\n\`\`\`` : ""].filter(Boolean).join("\n\n");
      if (body) work.push(`### 지난 관문 결과 (${lastEnd.node}${failed ? `, ${failed.id}` : ""})\n${body}`);
    }
  }
  if (node.reads.includes("hint")) {
    const hint = lastFor(events, "human", (e) => e.task === task && e.kind === "hint");
    const file = hint ? join(root, HUMAN_DIR, `${hint.id}.md`) : "";
    if (hint && existsSync(file)) work.push(`### 사람이 준 힌트 (${hint.id})\n${readFileSync(file, "utf8").trim()}`);
  }

  parts.push(work.join("\n\n"));
  return { prompt: parts.join("\n\n") + "\n", loaded, images };
}

// ---------------------------------------------------------------- 디자인 레퍼런스 (조각 6)

/** 좋은 화면 예를 다룰 때 지킬 것 (명세 「저작권·약관과 모방」) */
const IMITATION_RULE =
  "따라 할 점만 가져옵니다(배치 패턴, 위계를 만드는 법, 간격의 리듬, 상태를 보여 주는 방식). 로고, 그림, 아이콘 모양, 문구, 앱 이름, 색 조합 전체, 배치 치수를 그대로 옮기지 않습니다. 주된 방향 하나를 따르되 그 화면을 그대로 옮기지 않고, 다른 예에서는 특징만 빌립니다(여러 예를 섞어 평균내지 않음).";

/**
 * 디자인 노드(N00F·N03W·N03F)와 그 리뷰, 제품 목표(N00)의 레퍼런스: 디자인 원칙, 브랜드 방향, 좋은 화면 예, 디자인 근거 기록.
 * 넣은 것마다 원장 loaded에 경로와 해시(file 종류)를 남기고, 좋은 화면 예 이미지는 줄인 사본을 images에 담는다.
 * product: N00의 차례 (브랜드 방향 칸을 쓰는 차례라, 좋은 화면 예는 design/references/의 파일 전부)
 */
export function designReferenceWork(root: string, reads: Set<string>, loaded: Loaded[], images: string[], product = false, story = "", spec = ""): string[] {
  const work: string[] = [];
  if (reads.has("design_principles") && existsSync(PRINCIPLES_FILE)) {
    const text = readFileSync(PRINCIPLES_FILE, "utf8");
    work.push(`### 디자인 원칙 (하네스 공통, ${PRINCIPLES_ID})\n${text.replace(/^#.*\n+/, "").trim()}`);
    loaded.push({ kind: "file", id: PRINCIPLES_ID, hash: shortHash(text) });
  }
  // 화면 패턴 (오너 결정 2026-12-04): 이 기능의 스토리·스펙에 맞는 화면 종류의 패턴만
  if (reads.has("screen_patterns")) {
    const hits = matchPatterns(`${story}\n${spec}`);
    for (const p of hits) loaded.push({ kind: "file", id: p.id, hash: shortHash(p.text) });
    work.push(
      hits.length
        ? [`### 화면 패턴 (하네스 공통, 이 기능에 맞는 화면 종류 ${hits.length}개)`, "잘 만든 앱들이 이 종류의 화면에서 공통으로 하는 것과 피할 흔한 기본값입니다. 디자인 원칙과 함께 따르고, 어긋나면 시나리오와 브랜드 방향이 먼저입니다.", ...hits.map((p) => p.text.replace(/^#\s*/, "#### ").trim())].join("\n\n")
        : "### 화면 패턴\n이 기능에 맞는 화면 패턴이 아직 없습니다. 디자인 원칙으로 그립니다.",
    );
  }
  const brandText = sections(readText(root, PRODUCT_FILE) ?? "").get(BRAND_SECTION);
  if (reads.has("brand")) {
    if (brandText !== undefined) {
      const goal = readProduct(root)?.goal;
      work.push([`### 브랜드 방향 (${BRAND_ID}, PO가 승인한 제품 목표의 칸)`, ...(goal ? [`제품 목표: ${goal}`] : []), brandText.trim() || "(빔)"].join("\n"));
      loaded.push({ kind: "file", id: BRAND_ID, hash: shortHash(brandText.trim()) });
    } else {
      work.push("### 브랜드 방향\n제품 목표에 브랜드 방향 칸이 없습니다(브랜드 방향 칸이 생기기 전에 승인한 제품 목표). 디자인 원칙과 제품 목표에 맞게 그리고, 고른 느낌을 디자인 근거 기록에 적습니다.");
    }
  }
  if (reads.has("design_refs")) {
    const brand = brandText !== undefined ? parseBrand(brandText) : null;
    const listed = brand?.refs ?? [];
    // N00은 PO 창구가 넣은 파일 전부(브랜드 방향에 아직 없는 것 포함), 디자인 노드는 PO가 승인한 브랜드 방향의 목록만
    const files = product ? refFiles(root) : listed.filter((r) => !r.link && existsSync(join(root, r.target))).map((r) => r.target);
    const lines: string[] = [];
    for (const file of files) {
      const img = sessionImage(root, file);
      loaded.push(imageLoaded(img));
      const ref = listed.find((r) => r.target === file);
      // 열지 못한 이미지는 넘기지 않고 까닭을 적는다 (원장 loaded에도 남음)
      if (img.skipped) {
        lines.push(`- ${ref?.main ? "주된 방향: " : ""}${file}: 하네스가 넘기지 않음 (${img.skipped})${ref ? ` · 따라 할 점: ${ref.note}` : ""}`);
        continue;
      }
      images.push(img.path);
      lines.push(`- ${ref?.main ? "주된 방향: " : ""}\`${img.path}\`${img.reduced ? ` (원본 ${file}을 줄인 사본)` : ` (${file})`}${ref ? ` · 따라 할 점: ${ref.note}` : " · 브랜드 방향에 아직 없음"}`);
    }
    for (const ref of listed.filter((r) => r.link)) {
      loaded.push({ kind: "file", id: ref.target, hash: shortHash(ref.target) });
      lines.push(`- ${ref.main ? "주된 방향: " : ""}링크 ${ref.target} · 따라 할 점: ${ref.note} (링크는 열 수 없으면 따라 할 점만 따릅니다)`);
    }
    if (product) {
      work.push(
        lines.length
          ? [`### PO가 준 좋은 화면 예 (${REFS_DIR}/)`, "이미지는 아래 경로를 Read 도구로 열어 봅니다(같은 순서로 붙여 넘기기도 합니다). 브랜드 방향의 「좋은 화면 예」 줄에는 원본 경로(`design/references/…`)를 적습니다.", ...lines].join("\n")
          : `### PO가 준 좋은 화면 예\n${REFS_DIR}/에 이미지가 없습니다. PO가 말한 링크만 「좋은 화면 예」 줄에 적고, 없으면 그 줄을 쓰지 않습니다.`,
      );
    } else {
      work.push(
        lines.length
          ? [`### 좋은 화면 예 (PO가 고른 앱 화면, ${lines.length}장)`, "이미지는 아래 경로를 Read 도구로 열어 봅니다(하네스가 긴 변 720으로 줄인 사본, 같은 순서로 붙여 넘기기도 합니다).", IMITATION_RULE, ...lines].join("\n")
          : "### 좋은 화면 예\n없습니다. 디자인 원칙과 브랜드 방향으로만 그립니다.",
      );
    }
  }
  if (reads.has("rationale")) {
    const r = readText(root, RATIONALE_FILE);
    if (r !== null) {
      work.push(`### 디자인 근거 기록 (${RATIONALE_FILE}, N00F가 씀)\n${r.trim()}`);
      loaded.push({ kind: "file", id: RATIONALE_FILE, hash: shortHash(r.trim()) });
    } else work.push(`### 디자인 근거 기록\n${RATIONALE_FILE}이 아직 없습니다 (N00F가 디자인 시스템을 그리기 전에 씁니다).`);
  }
  // 조각 6 시안: PO가 고른 시안 (주 색과 계산 방식, 부품 견본, 화면 구성 예시). 디자인 시스템과 화면이 이 시안을 따른다
  if (reads.has("draft")) {
    const ref = chosenDraft(readEvents(root).events);
    const m = ref ? /^r(\d+)\/([A-Z])$/.exec(ref) : null;
    const rel = m ? `design/drafts/r${m[1]}/${m[2]}.json` : "";
    const text = rel ? readText(root, rel) : null;
    if (text) {
      loaded.push({ kind: "file", id: rel, hash: shortHash(text) });
      let pics: string[] = [];
      try {
        const d = JSON.parse(text) as { parts?: string; screens?: { image?: string }[] };
        pics = [d.parts, ...(d.screens ?? []).map((s) => s.image)].filter((x): x is string => typeof x === "string" && existsSync(join(root, x)));
      } catch {
        pics = [];
      }
      const withImages = reads.has("design_refs");
      const shown = withImages ? passImages(root, pics, loaded) : [];
      images.push(...shown);
      // PO가 고르며 남긴 말 (버튼 글이면 「승인 RV · 해시 · 시안 B」 뒤에 붙은 카드 의견, 채팅이면 그 말)
      const approve = readEvents(root).events.filter((e): e is Extract<LedgerEvent, { type: "human" }> => e.type === "human" && e.kind === "approve" && e.draft === ref).at(-1);
      const quote = approve ? readQuote(root, approve.id) : "";
      const button = /^승인\s+RV\d+\s*·\s*[0-9a-f]{8}\s*·\s*시안\s+[A-Z]\s*(?:·\s*([\s\S]*))?$/.exec(quote);
      const words = (button ? button[1] ?? "" : quote).trim();
      work.push(
        [
          `### 고른 시안 (${ref}, PO가 제품 목표와 함께 승인)`,
          "디자인 시스템과 화면은 이 시안의 주 색·계산 방식(seed, variant), 느낌, 부품 견본과 화면 구성 예시의 모양을 따릅니다. 레퍼런스의 빌린 점도 이 시안의 것입니다.",
          ...(words ? [`PO가 고르며 남긴 말 (먼저 반영): ${words}`] : []),
          `\`\`\`json\n${text.trim()}\n\`\`\``,
          ...(shown.length ? [`부품 견본과 화면 예시 (Read 도구로 엶): ${shown.map((x) => `\`${x}\``).join(", ")}`] : []),
        ].join("\n"),
      );
    }
  }
  return work;
}

/** N03F 리뷰가 볼 프레임 이미지 (줄인 사본). 같은 그림인 프레임은 한 번만 넘긴다 */
function frameImages(root: string, feature: string, loaded: Loaded[], images: string[]): string {
  const ids = featureFiles(root, feature).flatMap((f) => scenarioIdsOf(readText(root, f) ?? ""));
  const lines: string[] = [];
  const byHash = new Map<string, string>();
  for (const id of ids) {
    const file = `${FRAMES_DIR}/${id}.png`;
    if (!existsSync(join(root, file))) continue;
    const img = sessionImage(root, file);
    const same = byHash.get(img.hash);
    if (same) {
      lines.push(`- ${id}: ${same}와 같은 그림`);
      continue;
    }
    byHash.set(img.hash, id);
    loaded.push(imageLoaded(img));
    if (img.skipped) {
      lines.push(`- ${id}: 하네스가 넘기지 않음 (${img.skipped})`);
      continue;
    }
    images.push(img.path);
    lines.push(`- ${id}: \`${img.path}\`${img.reduced ? ` (${file}을 줄인 사본)` : ""}`);
  }
  return lines.length
    ? ["### 프레임 이미지 (N03F가 받아 둔 끝 화면)", "화면은 이 이미지로 봅니다(Read 도구로 엶, 같은 순서로 붙여 넘기기도 합니다). Figma는 노드 이름·크기와 디자인 시스템 확인에만 읽습니다.", ...lines].join("\n")
    : "### 프레임 이미지\n받아 둔 프레임 이미지가 없습니다 (design/frames/).";
}

const scenarioIdsOf = (feature: string) => [...feature.matchAll(/@(S\d+)\b/g)].map((m) => m[1]).filter((id, i, all) => all.indexOf(id) === i);

// ---------------------------------------------------------------- Stage 2의 화면 작업 (조각 3)

/** states.md에서 그 시나리오들의 칸만 */
function stateBlocks(text: string, ids: string[]): string {
  return text
    .split(/^(?=##\s)/m)
    .filter((b) => ids.includes(/^##\s+(S\d+)\b/.exec(b)?.[1] ?? ""))
    .map((b) => b.trim())
    .join("\n\n");
}

/**
 * 화면 기능의 작업이면: 플랫폼, 시나리오마다 기준 화면과 플로우 파일, 화면 상태, 디자인 시스템 부품, 앱 ID.
 * 이미 쓴 플로우 파일은 내용까지 넣는다 (구현이 testID와 글자를 맞추게).
 */
function screenWork(root: string, trace: FeatureTrace, task: string, nodeId: string): string {
  let config;
  try {
    config = loadConfig(root);
  } catch {
    return "";
  }
  const platforms = taskPlatforms(root, config, task);
  if (!platforms.length) return "";
  const ids = scenariosForTask(trace, task).map((s) => s.id);
  const lines = [`### 화면 작업 (플랫폼: ${platforms.join(", ")})`];
  if (!ids.length) {
    lines.push("이 작업에서 통과시킬 화면 시나리오는 없습니다. 플로우 파일과 화면 비교는 같은 요구사항의 뒤 작업에서 합니다.");
  } else {
    lines.push(
      "이 작업의 시나리오는 앱 화면에서 확인합니다. 인수 테스트는 플랫폼마다 한 파일이고, 마지막에 찍은 화면을 N26F가 기준 화면과 비교합니다.",
      "",
      `| 시나리오 | 기준 화면 (N04 승인) | ${platforms.map((p) => (p === "android" ? "Android 플로우 (Maestro)" : "웹 테스트 (Playwright)")).join(" | ")} |`,
      `|---|---|${platforms.map(() => "---|").join("")}`,
      ...ids.map((id) => {
        const frame = existsSync(join(root, FRAMES_DIR, `${id}.png`)) ? `\`${FRAMES_DIR}/${id}.png\`` : "없음 (화면 없음)";
        return `| ${id} | ${frame} | ${platforms.map((p) => `\`${e2eFile(p, id)}\``).join(" | ")} |`;
      }),
      "",
      "- 기준 화면 이미지(1080×2400, 360×800 프레임의 3배)는 Read 도구로 열어 봅니다.",
      `- 찍은 화면: Android는 \`.4dd/shots/android/<S>.png\`(플로우의 \`- takeScreenshot: <S>\`를 하네스 스크립트가 모음), 웹은 \`.4dd/shots/web/<S>.png\`(\`page.screenshot\`의 path).`,
    );
  }
  const states = readText(root, `${trace.dir}/states.md`);
  const blocks = states && ids.length ? stateBlocks(states, ids) : "";
  if (blocks) lines.push("", `#### 화면 상태 (${trace.dir}/states.md, 이 작업의 시나리오)`, blocks);
  let parts: { component?: string; code?: string }[] = [];
  try {
    parts = JSON.parse(readText(root, CODE_CONNECT_FILE) ?? "[]") as typeof parts;
  } catch {
    parts = [];
  }
  lines.push(
    "",
    "#### 디자인 시스템 (이것만 씀)",
    `- 테마: \`${THEME_FILE}\` (값은 \`${TOKENS_FILE}\`에서 옴, 고칠 수 없음). 고정 색·간격·글자 크기를 쓰지 않습니다.`,
    "- 부품 코드는 플랫폼에서 Figma대로 그려지게 고칠 수 있습니다(구현 노드). 값은 늘 테마에서 가져옵니다.",
    ...(parts.length ? [`- 부품: ${parts.map((p) => `${p.component} \`${p.code}\``).join(", ")}`] : []),
  );
  try {
    const app = JSON.parse(readText(root, "mobile/app.json") ?? "{}") as { expo?: { android?: { package?: string } } };
    const id = app.expo?.android?.package;
    if (id && platforms.includes("android")) lines.push(`- Android 앱 ID(Maestro의 \`appId\`): \`${id}\``);
  } catch {
    /* app.json이 없거나 깨졌으면 넘어감 */
  }
  // 구현·정리·리뷰 노드에는 이미 쓴 플로우를 그대로 (testID와 글자를 맞추게)
  if (nodeId !== "N22") {
    const flows = platforms
      .flatMap((p) => ids.map((id) => e2eFile(p, id)))
      .filter((f) => existsSync(join(root, f)))
      .map((f) => `#### ${f}\n\`\`\`${f.endsWith(".yaml") ? "yaml" : "ts"}\n${cap(readText(root, f)?.trim() ?? "", 4000)}\n\`\`\``);
    if (flows.length) lines.push("", ...flows);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- Stage 0·1의 「이번 기능」 (조각 2)

const cap = (text: string, n = 8000) => (text.length > n ? `${text.slice(0, n)}\n… (${text.length - n}자 줄임)` : text);

/** 일감(기능 또는 Stage 2에서 돌아온 작업)의 마지막 노드가 실패했으면 그 관문 요약과 리뷰 지적 */
function lastFailure(root: string, events: LedgerEvent[], match: (e: Extract<LedgerEvent, { type: "node_end" }>) => boolean): string {
  const lastEnd = lastFor(events, "node_end", match);
  if (!lastEnd || lastEnd.result !== "fail") return "";
  const summary = join(root, GATE_DIR, `${lastEnd.id}.summary.md`);
  return existsSync(summary) ? `### 지난 관문 결과 (${lastEnd.node})\n${readFileSync(summary, "utf8").trim()}` : "";
}

/** 마지막 검토 승인 뒤에 남은 사람의 말 (PO의 되돌림 의견, 힌트, 원인을 승인하며 준 답) */
function humanWords(root: string, events: LedgerEvent[], match: (e: Extract<LedgerEvent, { type: "human" }>) => boolean): string[] {
  const mine = events.filter((e): e is Extract<LedgerEvent, { type: "human" }> => e.type === "human" && match(e));
  const after = mine.slice(mine.findLastIndex((e) => e.kind === "approve" && !!e.review) + 1);
  return after
    .filter((e) => ["reject", "hint", "approve"].includes(e.kind) && existsSync(join(root, HUMAN_DIR, `${e.id}.md`)))
    .map((e) => {
      const what = e.kind === "reject" ? `${e.node} 되돌림${e.cause ? ` · ${e.cause}` : ""}${e.to ? ` · ${e.to}부터` : ""}` : e.kind === "hint" ? "힌트" : `${e.node} 승인하며 준 답`;
      return `### PO의 말 (${e.id}, ${what})\n${readFileSync(join(root, HUMAN_DIR, `${e.id}.md`), "utf8").trim()}`;
    });
}

/**
 * 설계(N13)·작업 나누기(N14)가 정하는 파일을 Stage 2에서 누가 고칠 수 있는지 (조각 3, 2026-11-27 Codex 실제 실행:
 * 설계가 잠긴 루트 package.json의 명령을 바꾸고 시험 픽스처를 시나리오 없는 작업의 tests/e2e에 둬, 아무 노드도 만들 수 없었다)
 */
export function stage2Writes(nodes: NodeSet, feature: string | null): string {
  const rows = ["N22", "N23", "N24", "N25"]
    .filter((id) => nodes.nodes[id])
    .map((id) => {
      const n = getNode(nodes, id);
      return `| ${id} ${n.name} | ${globsText(resolveWrites(n, feature))} |`;
    });
  return [
    "### Stage 2에서 고칠 수 있는 곳",
    "설계가 만들거나 바꾸라고 정하는 파일은 모두 아래 노드 가운데 하나가 고칠 수 있는 곳이어야 합니다. 표 밖(루트 `package.json`, `scripts/`, 설정 파일, `specs/`, `design/`)은 Stage 2에서 아무도 고칠 수 없으므로 바꾸라고 정하지 않습니다. 시험을 돌리는 명령과 스크립트는 이미 정해져 있습니다.",
    "앱 코드(`src/`, `mobile/`)는 시험 파일(`tests/`)을 불러오지 않습니다. 인수 테스트의 공용 파일(픽스처, 공용 함수, Maestro가 부르는 스크립트)은 `tests/e2e/android/lib/`, `tests/e2e/web/lib/`, `tests/acceptance/lib/`에 두고 N22가 만듭니다. 플랫폼 폴더 맨 위의 플로우·테스트 파일은 모두 시나리오로 돌기 때문입니다.",
    "",
    "| 노드 | 고칠 수 있는 곳 |",
    "|---|---|",
    ...rows,
  ].join("\n");
}

/** 제품 목표(N00)의 맥락: PO의 말, 지금 파일, 이미 있는 기능의 요구사항 (조각 4), 화면이 있는지와 PO가 준 좋은 화면 예 (조각 6) */
function productWork(root: string, node: NodeDef, loaded: Loaded[], images: string[]): string[] {
  const { events } = readEvents(root);
  const reads = new Set(node.reads);
  const since = events.findLastIndex((e) => e.type === "human" && e.kind === "product");
  const work: string[] = ["## 제품 목표 (프로젝트에 한 번)"];
  if (reads.has("product")) {
    const asked = since >= 0 ? events[since] : undefined;
    const file = asked ? join(root, HUMAN_DIR, `${(asked as { id: string }).id}.md`) : "";
    work.push(file && existsSync(file) ? `### PO가 말한 만들 서비스 (${(asked as { id: string }).id})\n${readFileSync(file, "utf8").trim()}` : "### PO가 말한 만들 서비스\n(없음)");
    // 조각 6: PO가 이 말과 함께 준 사진. 「첫 번째 사진」 같은 말을 파일에 잇게 받은 순서대로
    const photos = asked?.type === "human" ? (asked.photos ?? []) : [];
    if (photos.length) work.push(`### PO가 이 말과 함께 준 사진 (받은 순서)\n${photos.map((p, i) => `${i + 1}. ${p.path}`).join("\n")}`);
    const now = readText(root, PRODUCT_FILE);
    if (now) work.push(`### 지금 제품 목표 (${PRODUCT_FILE})\n이번 차례는 제품 목표를 바꾸는 차례입니다. 이미 있는 조건 ID는 그대로 둡니다.\n${now.trim()}`);
    // 조각 6: 브랜드 방향은 화면이 있는 프로젝트만 쓴다
    const screens = projectHasScreens(root);
    if (screens !== null) {
      let what = "";
      try {
        const c = loadConfig(root);
        what = `작업 유형 ${c.work_type}${c.platforms?.length ? `, 플랫폼 ${c.platforms.join(", ")}` : ""}`;
      } catch {
        what = "";
      }
      work.push(`### 이 프로젝트의 화면\n${screens ? `있음 (${what}). \`## 브랜드 방향\`은 \`- 시안에서 고름\` 한 줄입니다(이미 고른 시안의 줄이 있으면 그대로).` : `없음 (${what}). \`## 브랜드 방향\`은 \`- 없음\` 한 줄입니다.`}`);
    }
  }
  if (reads.has("design_refs")) work.push(...designReferenceWork(root, new Set(["design_refs"]), loaded, images, true));
  if (reads.has("other_specs")) {
    const features = featureNames(root);
    const lines = features.map((f) => {
      const reqs = parseSpec(readText(root, featurePath(f, "spec.md")) ?? "", "spec.md").requirements;
      return `- ${f}: ${reqs.map((r) => `${r.id} ${r.text}`).join(" / ")}`;
    });
    work.push(features.length ? `### 이미 있는 기능의 요구사항 (모두 완성 조건에 잇습니다)\n${lines.join("\n")}` : "### 이미 있는 기능의 요구사항\n없습니다. `## 이미 있는 요구사항`에는 `- 없음`을 씁니다.");
  }
  const mine = (e: { node: string; task: string | null }) => e.node === node.id && e.task === null;
  const after = events.slice(since + 1);
  if (reads.has("last_gate")) {
    const f = lastFailure(root, after, mine);
    if (f) work.push(f);
  }
  if (reads.has("hint")) work.push(...humanWords(root, after, (e) => mine(e) && e.kind !== "product"));
  return work;
}

/** 스프린트에 한 번 도는 노드(N11, N15)의 맥락: 스프린트의 기능마다 스토리·스펙·작업 목록 (조각 4) */
function sprintWork(root: string, node: NodeDef, nodes: NodeSet): string[] {
  const { state } = loadState(root);
  const { events } = readEvents(root);
  const sp = state.sprint;
  if (!sp) throw new Error(`${node.id}: 열린 스프린트가 없습니다`);
  const reads = new Set(node.reads);
  const work: string[] = [`## 이번 스프린트 (${sp})`, [`- 스프린트 ID: ${sp}`, `- 이번 스프린트의 기능: ${state.sprint_features.join(", ")}`].join("\n")];
  for (const f of state.sprint_features) {
    const fp = (file: string) => featurePath(f, file);
    const part: string[] = [`### 기능 ${f}`];
    if (reads.has("story")) {
      const story = readText(root, fp("story.md"));
      if (story) part.push(`#### 스토리 (PO의 말, ${fp("story.md")})\n${story.replace(/^#.*\n+/, "").trim()}`);
    }
    if (reads.has("spec")) {
      const spec = readText(root, fp("spec.md"));
      if (spec) part.push(`#### 스펙 (${fp("spec.md")})\n${spec.replace(/^#.*\n+/, "").trim()}`);
    }
    if (reads.has("tasks")) {
      const t = readText(root, fp("tasks.md"));
      if (t) part.push(`#### 작업 목록 (${fp("tasks.md")})\n${t.replace(/^#.*\n+/, "").trim()}`);
    }
    if (part.length > 1) work.push(part.join("\n\n"));
  }
  if (reads.has("sprint")) {
    const s = readText(root, SPRINT_FILE);
    work.push(s ? `### 스프린트 파일 (${SPRINT_FILE})\n${s.trim()}` : `### 스프린트 파일\n${SPRINT_FILE}이 아직 없습니다.`);
  }
  // 조각 4: 스프린트 리뷰 (N32). 제품의 완성 조건, 판정할 요구사항과 그 시연 증거
  if (reads.has("product")) {
    const p = readProduct(root);
    if (p) work.push([`### 제품의 완성 조건 (${PRODUCT_FILE})`, `제품 목표: ${p.goal}`, ...p.conditions.map((c) => `- ${c.id} [${c.method}] ${c.text}`)].join("\n"));
  }
  if (reads.has("demo")) work.push(verifyBrief(root, sp, state.sprint_features, events));
  // 조각 4: 스프린트 리뷰 피드백 (N33 분류 세션). 분류할 피드백과 프로젝트의 기능 목록
  if (reads.has("feedback")) work.push(feedbackBrief(root, loadConfig(root), sp, state.sprint_features, events));
  // 조각 4: 회고 (N41~N44). 하네스가 원장으로 뽑은 회고 패킷 (원장 대신 읽음)과 지금까지 쓴 회고
  if (reads.has("retro_packet")) {
    const packet = writeRetroPacket(root, events, nodes, sp);
    work.push(`### 회고 패킷 (${packet.file})\n${packet.text.replace(/^#.*\n+/, "").trim()}`);
  }
  if (reads.has("retro")) {
    const r = readText(root, retroFile(sp));
    work.push(r ? `### 지금까지 쓴 회고 (${retroFile(sp)})\n이 파일에 이어 씁니다. 앞 칸은 그대로 둡니다.\n\n${r.trim()}` : `### 회고 파일\n${retroFile(sp)}이 아직 없습니다. 이 차례에 만듭니다. 맨 위 줄은 \`# 회고 · ${sp}\`입니다.`);
  }
  const atSprint = (e: { task: string | null; sprint?: string; feature?: string }) => e.task === null && e.sprint === sp && !e.feature;
  if (reads.has("last_gate")) {
    const f = lastFailure(root, events, atSprint);
    if (f) work.push(f);
  }
  if (reads.has("hint")) work.push(...humanWords(root, events, (e) => e.task === null && e.sprint === sp));
  return work;
}

function planWork(root: string, node: NodeDef, feature: string, task: string | null, nodes: NodeSet, loaded: Loaded[], images: string[]): string[] {
  const all = readEvents(root).events;
  // 다시 연 기능(스프린트 리뷰의 화면 수정·버그)은 다시 연 뒤의 기록만 본다 (앞 스프린트의 되돌림 말이 섞이지 않게)
  const events = task ? all : all.slice(reopenIndex(all, feature) + 1);
  const reads = new Set(node.reads);
  const fp = (file: string) => featurePath(feature, file);
  const others = featureNames(root).filter((f) => f !== feature);
  const work: string[] = [`## 이번 기능 (${feature})`];

  if (task) {
    // Stage 2에서 돌아옴: 그 작업이 처음 실패한 판단 노드의 요약
    const fail = events.filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end" && e.task === task && e.result === "fail" && (e.node === "N26" || e.node === "N27" || e.node === "N28")).at(-1);
    const summary = fail ? join(root, GATE_DIR, `${fail.id}.summary.md`) : "";
    work.push(
      [
        `### Stage 2에서 돌아옴 (작업 ${task}${fail ? `, ${fail.node}에서 ${fail.cause ?? ""}` : ""})`,
        node.id === "N02" ? "개발 중에 스펙의 빈틈이 드러나 PO 승인을 받고 돌아왔습니다. 요구사항을 더하거나 빼지 않고, 있는 요구사항의 문장과 규칙만 고칩니다. 새 요구는 새 스토리로 따로 받습니다." : "개발 중에 드러난 문제를 고치러 PO 승인을 받고 돌아왔습니다. 고친 뒤 다시 승인받으면 원래 작업으로 돌아갑니다.",
        summary && existsSync(summary) ? readFileSync(summary, "utf8").trim() : "",
      ].filter(Boolean).join("\n"),
    );
  }
  if (reads.has("story")) {
    const story = readText(root, fp("story.md"));
    if (story) work.push(`### 스토리 (PO의 말, ${fp("story.md")})\n${story.replace(/^#.*\n+/, "").trim()}`);
  }
  // 조각 4: 스프린트 리뷰의 피드백으로 다시 연 기능 (N04 승인 전까지). 이미 있는 요구사항은 지키고 고칠 곳만 바꾼다
  const re = !task ? reopening(all, feature) : null;
  if (re && node.stage === 0) {
    const kinds = re.kinds.map((k) => KIND_WORD[k]).join("·");
    work.push(
      [
        `### 다시 연 기능 (스프린트 리뷰의 ${kinds}: ${re.feedback.join(", ")})`,
        "이미 만든 기능을 PO와 이해관계자의 피드백으로 다시 열었습니다. 스토리 파일의 「다시 연 스토리」가 이번에 고칠 것입니다.",
        "- 이미 있는 요구사항은 빼지 않고, 이어진 완성 조건 ID도 바꾸지 않습니다. 고칠 곳만 문장과 규칙을 바꾸고, 새로 바라는 동작은 새 ID로 더합니다.",
        ...(re.kinds.includes("bug") ? [`- 버그가 남은 요구사항: ${re.refs.filter((r) => /^R\d+$/.test(r)).join(", ") || "-"}. 시나리오(N03)는 그 잘못을 잡는 새 시나리오를 하나 이상 더합니다(새 시나리오 ID, 그 요구사항 ID를 붙여).`] : []),
        ...re.feedback.map((id) => `- ${id}: 「${readQuote(root, id).replace(/\s+/g, " ")}」`),
      ].join("\n"),
    );
  }
  // 다시 연 기능의 Stage 1 (N04 승인 뒤, 다음 스프린트 계획): 끝난 설계와 작업은 지키고, 바뀐 것을 새 작업으로 더한다
  const ri = !task && node.stage === 1 ? reopenIndex(all, feature) : -1;
  if (ri >= 0 && !all.slice(ri + 1).some((e) => e.type === "packet" && e.boundary === "1-2" && e.feature === feature)) {
    work.push(
      [
        "### 다시 연 기능 (스프린트 리뷰의 피드백)",
        "이미 만든 기능을 스프린트 리뷰의 피드백으로 다시 열었고, 바뀐 스펙과 시나리오를 PO가 승인했습니다. 스토리 파일의 「다시 연 스토리」가 이번에 고칠 것입니다.",
        "- 설계는 이미 있는 내용을 지키고 바뀌는 곳만 고칩니다. 「기존 기능에 주는 영향」에 무엇이 바뀌는지 적습니다.",
        "- 작업 목록의 끝난 작업(`[x]`)은 그대로 둡니다. 고칠 것은 새 작업 ID로 더합니다(문장이 바뀐 요구사항도 새 작업으로). 새 작업이 없으면 다음 스프린트에서 할 일이 없습니다.",
      ].join("\n"),
    );
  }
  if (reads.has("spec")) {
    const spec = readText(root, fp("spec.md"));
    if (spec) work.push(`### 스펙 (${fp("spec.md")})\n${spec.trim()}`);
  }
  if (reads.has("product")) {
    // 조각 4: 제품의 완성 조건. 요구사항 줄 끝에 채우는 조건 ID를 단다
    const p = readProduct(root);
    if (p) work.push([`### 제품의 완성 조건 (${PRODUCT_FILE})`, `제품 목표: ${p.goal}`, ...p.conditions.map((c) => `- ${c.id} [${c.method}] ${c.text}`), "", "요구사항 줄 끝에 그 요구사항이 채우는 조건 ID를 답니다: `(P1)`, 둘 이상이면 `(P1, P2)`, 어느 조건에도 들지 않으면 `(P-)`."].join("\n"));
  }
  if (reads.has("ids")) {
    const own = featureIds(root, feature);
    const ownT = parseTasks(readText(root, fp("tasks.md")) ?? "", "tasks.md").tasks.map((t) => t.id);
    const n = nextIds(root);
    const has = [...own.R, ...own.S, ...ownT];
    work.push(
      [
        "### 이번 기능에서 쓸 ID",
        has.length ? `- 이 기능이 이미 쓰는 ID: ${has.join(", ")} (그대로 둡니다)` : "- 이 기능은 아직 ID가 없습니다.",
        `- 새로 쓰는 ID는 요구사항 R${n.R}, 시나리오 S${n.S}, 작업 T${n.T}부터 이어 씁니다. 다른 기능의 번호는 쓰지 않습니다.`,
      ].join("\n"),
    );
  }
  if (reads.has("other_specs") && others.length) {
    const lines = others.map((f) => {
      const reqs = parseSpec(readText(root, featurePath(f, "spec.md")) ?? "", "spec.md").requirements;
      return `- ${f}: ${reqs.map((r) => `${r.id} ${r.text}`).join(" / ")}`;
    });
    work.push(`### 다른 기능의 요구사항\n${lines.join("\n")}`);
  }
  if (reads.has("scenarios")) {
    const files = featureFiles(root, feature);
    if (files.length) work.push(`### 시나리오 (${files.join(", ")})\n\`\`\`gherkin\n${files.map((f) => readText(root, f) ?? "").join("\n").trim()}\n\`\`\``);
  }
  if (reads.has("design")) {
    const d = readText(root, fp("design.md"));
    if (d) work.push(`### 설계 (${fp("design.md")})\n${d.trim()}`);
  }
  if (reads.has("states")) {
    const s = readText(root, fp("states.md"));
    work.push(s ? `### 화면 상태 (${fp("states.md")})\n${s.trim()}` : `### 화면 상태\n${fp("states.md")}이 아직 없습니다.`);
  }
  // 조각 6: 디자인 레퍼런스 (디자인 원칙, 브랜드 방향, 화면 패턴, 좋은 화면 예, 디자인 근거 기록)
  work.push(...designReferenceWork(root, reads, loaded, images, false, readText(root, fp("story.md")) ?? "", readText(root, fp("spec.md")) ?? ""));
  // 조각 6: 색은 주 색에서 계산 (디자인 시스템을 만드는 노드). 하네스에 든 계산 도구라 네트워크 없이 돈다
  if (node.writes.includes("design/tokens.json")) {
    work.push(
      [
        "### 색 계산 (Material 색 계산 도구, 하네스 명령)",
        `\`${COLOR_COMMAND} --seed <#RRGGBB> [--variant ${COLOR_VARIANTS.join("|")}]\``,
        "주 색 하나를 정해 이 명령을 부르면 Material 3 색 역할(tokens.json의 `color`에 그대로 넣을 JSON)과 글자·바탕 대비가 나옵니다. 색 역할은 이 값을 그대로 쓰고, 근거 기록의 `- color:` 줄에 `seed #RRGGBB <계산 방식>`을 적습니다. 관문이 그 주 색으로 다시 계산해 견줍니다. 고른 시안에 분석 값이 있으면 `--primary <values.primary> --surface <values.background>`를 더하고, 명령이 알려 준 대로 color 줄에 「덮어씀 …」을 적습니다.",
      ].join("\n"),
      [
        "### 글꼴 넣기 (하네스 명령, 글꼴 목록과 해시 확인)",
        `\`${FONT_COMMAND} fetch --id <글꼴 id>\``,
        "하네스 글꼴 목록(`" + FONT_COMMAND + " list`)의 글꼴을 굵기별 파일로 받아 sha256을 확인하고 `mobile/assets/fonts/`에 둡니다(라이선스 파일과 함께). 출력에 expo-font 이름과 Figma 글꼴 이름이 나옵니다.",
      ].join("\n"),
    );
  }
  if (reads.has("design_system")) {
    const tokens = readText(root, "design/tokens.json");
    const cc = readText(root, "design/code-connect.json");
    const fig = readText(root, "design/figma.json");
    if (fig) work.push(`### Figma 파일 (design/figma.json)\n\`\`\`json\n${fig.trim()}\n\`\`\``);
    work.push(
      tokens
        ? `### 디자인 시스템 (design/tokens.json, design/code-connect.json)\n\`\`\`json\n${tokens.trim()}\n\`\`\`\n\`\`\`json\n${(cc ?? "[]").trim()}\n\`\`\``
        : "### 디자인 시스템\n아직 없습니다 (N00F가 처음 화면 기능에서 만듭니다).",
    );
  }
  if (reads.has("other_designs")) {
    for (const f of others) {
      const d = readText(root, featurePath(f, "design.md"));
      if (d) work.push(`### 다른 기능의 설계 (${featurePath(f, "design.md")})\n${cap(d.trim(), 6000)}`);
    }
  }
  if (reads.has("src_map")) {
    // 화면 기능의 앱 코드(mobile/)와 디자인 시스템(design/)도 함께 (조각 3)
    const files = git(root, ["ls-files", "src", "tests", "mobile", "design"]).split("\n").filter((f) => f && !f.endsWith(".gitkeep") && !/^mobile\/assets\//.test(f) && !f.endsWith("package-lock.json"));
    const exportsOf = (f: string) =>
      (readText(root, f) ?? "")
        .split("\n")
        .filter((l) => /^export\s/.test(l))
        .map((l) => `    ${l.replace(/\s*\{\s*$/, "").slice(0, 140)}`)
        .slice(0, 12)
        .join("\n");
    const lines = files.map((f) => (f.startsWith("src/") || /^mobile\/.*\.tsx?$/.test(f) ? `- ${f}\n${exportsOf(f)}`.trimEnd() : `- ${f}`));
    work.push(`### 소스 파일 목록 (src/의 export 줄 포함)\n${lines.join("\n") || "(아직 없음)"}`);
    if (node.stage === 1) work.push(stage2Writes(nodes, feature));
  }
  if (reads.has("tasks")) {
    const t = readText(root, fp("tasks.md"));
    if (t) work.push(`### 작업 목록 (${fp("tasks.md")})\n${t.trim()}`);
  }
  if (reads.has("sprint")) {
    const s = readText(root, SPRINT_FILE);
    work.push(s ? `### 스프린트 (${SPRINT_FILE})\n${s.trim()}` : `### 스프린트\n${SPRINT_FILE}이 아직 없습니다.`);
    if (node.id === "N15") {
      const sprint = readSprint(root);
      for (const f of sprint?.features ?? [feature]) {
        const t = readText(root, featurePath(f, "tasks.md"));
        if (t && f !== feature) work.push(`### 작업 목록 (${featurePath(f, "tasks.md")})\n${t.trim()}`);
      }
    }
  }
  const inUnit = (e: { task: string | null; feature?: string }) => (task ? e.task === task : e.task === null && e.feature === feature);
  if (reads.has("last_gate")) {
    const f = lastFailure(root, events, (e) => inUnit(e));
    if (f) work.push(f);
  }
  if (reads.has("hint")) work.push(...humanWords(root, events, (e) => inUnit(e)));
  return work;
}
