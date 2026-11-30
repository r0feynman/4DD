// 검토 페이지 (조각 2 명세 「검토 페이지」)
//
// PO가 휴대폰에서 읽고 채팅으로 승인할 한 장짜리 HTML을 파일에서 바로 만든다(토큰이 들지 않음).
// 아티팩트 규칙: 두세 단어 제목, 밝은·어두운 화면의 색, 휴대폰 폭에서 가로로 넘치지 않음, 바깥 스크립트 없음.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { marked } from "marked";
import { FRAMES_DIR, parseStates } from "./design.ts";
import { GATE_DIR, SPEC_CONFLICT } from "./gate.ts";
import { DIR, type LedgerEvent } from "./ledger.ts";
import type { NodeDef } from "./nodes.ts";
import { DESIGN_SECTIONS, featureFiles, featurePath, listItems, openQuestions, readSprint, readText, sections, type FileHash } from "./plan.ts";
import { checkFeatureDir, parseSpec, parseTasks, scenariosForTask } from "./trace.ts";
import { allRequirements, conditionLinks, hasProduct, NO_CONDITION, readProduct, requirementTags, stripTags } from "./product.ts";

export interface ReviewPageInput {
  root: string;
  node: NodeDef;
  /** 제품 목표의 검토(N00)면 null (조각 4) */
  feature: string | null;
  /** 스프린트의 검토(N15)면 스프린트와 그 기능 모두 (조각 4) */
  sprint?: string;
  features?: string[];
  id: string;
  hash: string;
  files: FileHash[];
  events: LedgerEvent[];
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const md = (s: string) => marked.parse(s, { async: false }) as string;
/** 문장 안의 R4, S5, T6, P1을 칩으로 */
const chips = (s: string) => esc(s).replace(/\b([RSTP])(\d+)\b/g, '<span class="id id-$1">$1$2</span>');
const idChip = (id: string) => (id === NO_CONDITION ? '<span class="id id-none" title="어느 완성 조건에도 들지 않음">P-</span>' : `<span class="id id-${id[0]}">${esc(id)}</span>`);

/** 기능의 이름: 스펙 제목(「# 요구사항 스펙: 비밀번호 재설정 (N02)」)에서, 없으면 폴더 이름 */
export function featureTitle(root: string, feature: string): string {
  const spec = readText(root, featurePath(feature, "spec.md")) ?? "";
  const m = /^#\s+[^:\n]*:\s*(.+?)\s*(\(N\d+\))?\s*$/m.exec(spec);
  return m ? m[1] : feature;
}

interface ScenarioView {
  id: string;
  reqs: string[];
  title: string;
  steps: { kw: string; text: string }[];
  table: string[][];
}

const STEP = /^\s*(조건|만일|그러면|그리고|하지만|Given|When|Then|And|But)\s+(.*)$/;
const SCEN = /^\s*(시나리오 개요|시나리오|Scenario Outline|Scenario|Example)\s*:\s*(.*)$/;

/** .feature를 화면용으로 읽는다 (배경은 첫 시나리오 앞에 따로) */
function readScenarios(text: string): { background: { kw: string; text: string }[]; scenarios: ScenarioView[] } {
  const background: { kw: string; text: string }[] = [];
  const scenarios: ScenarioView[] = [];
  let tags: string[] = [];
  let featureTags: string[] = [];
  let cur: ScenarioView | null = null;
  let inBackground = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("@")) {
      tags.push(...line.split(/\s+/).filter((t) => t.startsWith("@")).map((t) => t.slice(1)));
      continue;
    }
    if (/^(기능|Feature)\s*:/.test(line)) {
      featureTags = tags;
      tags = [];
      continue;
    }
    if (/^(배경|Background)\s*:/.test(line)) {
      inBackground = true;
      continue;
    }
    const s = SCEN.exec(line);
    if (s) {
      inBackground = false;
      const all = [...featureTags.filter((t) => /^R\d+$/.test(t)), ...tags];
      cur = { id: all.find((t) => /^S\d+$/.test(t)) ?? "?", reqs: [...new Set(all.filter((t) => /^R\d+$/.test(t)))], title: s[2], steps: [], table: [] };
      scenarios.push(cur);
      tags = [];
      continue;
    }
    const st = STEP.exec(line);
    if (st) {
      (inBackground ? background : (cur?.steps ?? background)).push({ kw: st[1], text: st[2] });
      continue;
    }
    if (line.startsWith("|") && cur) cur.table.push(line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
  }
  return { background, scenarios };
}

const KW_CLASS: Record<string, string> = { 조건: "given", Given: "given", 만일: "when", When: "when", 그러면: "then", Then: "then" };

/** 화면 기능의 시나리오 카드에 붙는 것 (조각 3): 고정될 프레임 이미지와 다섯 상태 */
interface ScreenView {
  frame?: string;
  states?: { name: string; value: string }[];
  noScreen?: string;
}

function screenBlock(v: ScreenView | undefined): string {
  if (!v) return "";
  if (v.noScreen !== undefined) return `<p class="muted">화면 없음: ${esc(v.noScreen)}</p>`;
  const img = v.frame ? `<figure class="frame"><img src="${v.frame}" alt="완성 화면"><figcaption>승인하면 이 화면이 구현과 화면 비교의 기준이 됩니다</figcaption></figure>` : '<p class="warn">완성 화면 이미지가 없습니다</p>';
  const st = v.states?.length
    ? `<div class="states">${v.states.map((x) => `<span class="st ${/^해당 없음/.test(x.value) ? "na" : ""}" title="${esc(x.value)}">${esc(x.name)}</span>`).join("")}</div>`
    : "";
  return img + st;
}

function scenarioCard(s: ScenarioView, screen?: ScreenView): string {
  const steps = s.steps.map((x) => `<li><b class="kw ${KW_CLASS[x.kw] ?? "and"}">${esc(x.kw)}</b> ${esc(x.text)}</li>`).join("");
  const table = s.table.length
    ? `<div class="tbl"><table>${s.table.map((r, i) => `<tr>${r.map((c) => (i === 0 ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join("")}</tr>`).join("")}</table></div>`
    : "";
  return `<article class="card scen"><header>${idChip(s.id)}${s.reqs.map(idChip).join("")}<b>${esc(s.title)}</b></header><ol class="steps">${steps}</ol>${table}${screenBlock(screen)}</article>`;
}

/** 이 기능에서 디자인 시스템을 처음 만들었으면 보여 줄 칸 (조각 3: 오너는 첫 N04에서 화면과 함께 봄) */
function designSystemBlock(root: string): string {
  const tokens = (() => {
    try {
      return JSON.parse(readText(root, "design/tokens.json") ?? "null") as Record<string, Record<string, unknown>> | null;
    } catch {
      return null;
    }
  })();
  if (!tokens) return "";
  const colors = Object.entries(tokens.color ?? {}).map(([k, v]) => `<span class="sw"><i style="background:${esc(String(v))}"></i>${esc(k)}<small>${esc(String(v))}</small></span>`).join("");
  const kv = (g: string) => Object.entries(tokens[g] ?? {}).map(([k, v]) => `<span class="chip">${esc(k)} <b>${esc(typeof v === "object" ? JSON.stringify(v) : String(v))}</b></span>`).join("");
  let comps = "";
  try {
    const list = JSON.parse(readText(root, "design/code-connect.json") ?? "[]") as { component?: string; figma?: string; code?: string }[];
    comps = list.map((c) => `<span class="chip"><b>${esc(String(c.component))}</b> Figma ${esc(String(c.figma))} ↔ <code>${esc(String(c.code))}</code></span>`).join("");
  } catch {
    comps = "";
  }
  return `<section class="ds"><h2>디자인 시스템 (처음 한 번)</h2><p class="muted">이 프로젝트의 모든 화면이 이 색·간격·글꼴과 부품 넷만 씁니다. 리뷰 세션이 Figma와 같은지 확인했습니다.</p>
<div class="swatches">${colors}</div><h3>간격</h3><div class="chips">${kv("space")}</div><h3>글꼴</h3><div class="chips">${kv("font")}</div><h3>모서리</h3><div class="chips">${kv("radius")}</div><h3>부품 (Code Connect)</h3><div class="chips">${comps}</div></section>`;
}

function n04Body(root: string, feature: string, events: LedgerEvent[] = []): string {
  // 머리(# 스토리)와 작업 유형 줄은 빼고 PO의 말만
  const story = (readText(root, featurePath(feature, "story.md")) ?? "").replace(/^#.*\n+/, "").replace(/^작업 유형:.*\n+/m, "").trim();
  const statesMap = parseStates(readText(root, featurePath(feature, "states.md")) ?? "");
  const screens = (id: string): ScreenView | undefined => {
    const st = statesMap.get(id);
    const png = join(root, FRAMES_DIR, `${id}.png`);
    const frame = existsSync(png) ? `data:image/png;base64,${readFileSync(png).toString("base64")}` : undefined;
    if (!st && !frame) return undefined;
    if (st?.noScreen !== undefined) return { noScreen: st.noScreen };
    return { ...(frame ? { frame } : {}), states: st ? [...st.states].map(([name, value]) => ({ name, value })) : [] };
  };
  const firstDesign = events.some((e) => e.type === "node_end" && e.node === "N00F" && e.result === "pass" && e.feature === feature);
  const specText = readText(root, featurePath(feature, "spec.md")) ?? "";
  const sec = sections(specText);
  const reqs = parseSpec(specText, "spec.md").requirements;
  const questions = openQuestions(specText);
  const scen = featureFiles(root, feature).map((f) => readScenarios(readText(root, f) ?? ""));
  const all = scen.flatMap((x) => x.scenarios);
  const background = scen.flatMap((x) => x.background);
  // 조각 4: 요구사항마다 채우는 완성 조건 칩. 어느 조건에도 들지 않는 요구사항(P-)은 아래 칸에 따로 모은다
  const product = hasProduct(root);
  const tagsOf = (r: { text: string }) => requirementTags(r.text) ?? [];
  const unlinked = product ? reqs.filter((r) => tagsOf(r).includes(NO_CONDITION) || tagsOf(r).length === 0) : [];
  const reqCards = reqs
    .map((r) => {
      const ss = all.filter((s) => s.reqs.includes(r.id));
      const ps = tagsOf(r).filter((t) => t !== NO_CONDITION);
      return `<article class="card req${unlinked.includes(r) ? " loose" : ""}"><header>${idChip(r.id)}${ps.map(idChip).join("")}${product && !ps.length ? idChip(NO_CONDITION) : ""}</header><p>${chips(stripTags(r.text))}</p><footer>${ss.length ? `시나리오 ${ss.map((s) => idChip(s.id)).join("")}` : '<span class="warn">이 요구사항을 확인하는 시나리오가 없습니다</span>'}</footer></article>`;
    })
    .join("");
  const looseBlock = unlinked.length
    ? `<section class="loose-box"><h2>어느 완성 조건에도 들지 않는 요구사항 ${unlinked.length}개</h2><p>제품 목표의 완성 조건과 이어지지 않습니다. 꼭 필요한지 봐 주세요. 필요 없으면 「빼 주세요」라고 적어 주세요.</p><ul>${unlinked.map((r) => `<li>${idChip(r.id)} ${chips(stripTags(r.text))}</li>`).join("")}</ul></section>`
    : "";
  return `
<section class="story"><span class="k">PO의 스토리</span><p>${esc(story)}</p></section>
${questions.length ? `<section class="ask"><h2>답이 필요한 것 ${questions.length}개</h2><p>이 질문에 답해 주셔야 승인할 수 있습니다. 답을 받으면 스펙을 고쳐 다시 보여 드립니다.</p><ol>${questions.map((q) => `<li>${chips(q)}</li>`).join("")}</ol></section>` : ""}
<section><h2>목적</h2><p class="lead">${esc(sec.get("목적") ?? "")}</p></section>
<section><h2>요구사항 ${reqs.length}개</h2>${product ? '<p class="muted">요구사항 옆의 보라색 칩은 이 요구사항이 채우는 제품의 완성 조건입니다.</p>' : ""}<div class="grid">${reqCards}</div></section>
${looseBlock}
<section><h2>시나리오 ${all.length}개</h2>
${background.length ? `<div class="bg"><span class="k">모든 시나리오의 시작</span><ol class="steps">${background.map((x) => `<li><b class="kw ${KW_CLASS[x.kw] ?? "and"}">${esc(x.kw)}</b> ${esc(x.text)}</li>`).join("")}</ol></div>` : ""}
<div class="grid">${all.map((s) => scenarioCard(s, screens(s.id))).join("")}</div></section>
${firstDesign ? designSystemBlock(root) : ""}
<section class="two"><div><h2>하지 않는 것</h2><ul>${listItems(sec.get("범위 밖")).map((x) => `<li>${chips(x)}</li>`).join("") || "<li>없음</li>"}</ul></div>
<div><h2>지켜야 할 것</h2><ul>${listItems(sec.get("제약")).map((x) => `<li>${chips(x)}</li>`).join("") || "<li>없음</li>"}</ul></div></section>
<section class="how"><h2>답하는 법</h2><p>채팅에 <b>「승인」</b>이라고 적어 주세요. 고칠 점이나 물을 것의 답이 있으면 그대로 적어 주세요. 에이전트가 스펙과 시나리오를 고쳐 새 검토 페이지를 보여 드립니다.</p></section>`;
}

/** 제품 목표의 검토 페이지 (N00, 조각 4): 목표, 완성 조건 카드, 이미 있는 기능의 요구사항이 어느 조건에 이어졌는지 */
function productBody(root: string, events: LedgerEvent[]): string {
  const p = readProduct(root) ?? { goal: "", conditions: [], links: [], outOfScope: [], questions: [], problems: [] };
  const asked = events.filter((e): e is Extract<LedgerEvent, { type: "human" }> => e.type === "human" && e.kind === "product").at(-1);
  const words = asked ? readText(root, `${DIR}/human/${asked.id}.md`) : null;
  const links = conditionLinks(root, p);
  const all = allRequirements(root);
  const linkedTo = (pid: string) => all.filter((x) => (links.get(x.req.id) ?? []).includes(pid));
  const byReq = p.conditions.filter((c) => c.method === "요구사항").length;
  const condCards = p.conditions
    .map((c) => {
      const rs = linkedTo(c.id);
      const foot = c.method === "PO" ? "PO가 스프린트 리뷰에서 써 보고 「채움」을 정합니다" : rs.length ? `이미 있는 요구사항 ${rs.map((x) => idChip(x.req.id)).join("")}` : "앞으로 받을 스토리가 채울 조건입니다";
      return `<article class="card cond ${c.method === "PO" ? "by-po" : "by-req"}"><header>${idChip(c.id)}<span class="method">${c.method === "PO" ? "PO가 확인" : "요구사항으로 확인"}</span></header><p>${esc(c.text)}</p><footer>${foot}</footer></article>`;
    })
    .join("");
  const features = [...new Set(all.map((x) => x.feature))];
  const existing = features
    .map((f) => {
      const rows = all
        .filter((x) => x.feature === f)
        .map((x) => {
          const ps = links.get(x.req.id) ?? [];
          return `<li>${idChip(x.req.id)} ${chips(stripTags(x.req.text))} ${ps.length ? ps.map(idChip).join("") : '<span class="warn">이어지지 않음</span>'}</li>`;
        })
        .join("");
      return `<article class="card"><header><span class="feat">${esc(f)}</span><b>${esc(featureTitle(root, f))}</b></header><ul class="reqs">${rows}</ul></article>`;
    })
    .join("");
  const linkedCount = all.filter((x) => (links.get(x.req.id) ?? []).some((t) => t !== NO_CONDITION)).length;
  return `
${words ? `<section class="story"><span class="k">PO가 말한 만들 서비스</span><p>${esc(words.trim())}</p></section>` : ""}
${p.questions.length ? `<section class="ask"><h2>답이 필요한 것 ${p.questions.length}개</h2><p>이 질문에 답해 주셔야 승인할 수 있습니다. 답을 받으면 제품 목표를 고쳐 다시 보여 드립니다.</p><ol>${p.questions.map((q) => `<li>${chips(q)}</li>`).join("")}</ol></section>` : ""}
<section class="goal"><span class="k">제품 목표</span><p>${esc(p.goal)}</p></section>
<section class="stats"><div><b>${p.conditions.length}</b><span>완성 조건</span></div><div><b>${byReq}</b><span>요구사항으로 확인</span></div><div><b>${p.conditions.length - byReq}</b><span>PO가 확인</span></div><div><b>${linkedCount}</b><span>이미 채울 요구사항</span></div></section>
<section><h2>완성 조건 ${p.conditions.length}개</h2><p class="muted">이 조건을 모두 채우면 하네스가 개발을 멈추고 서비스 완성 승인을 받습니다. 「요구사항으로 확인」은 이어진 요구사항이 모두 검증되면 채운 것이고, 「PO가 확인」은 스프린트 리뷰에서 직접 정합니다.</p><div class="grid">${condCards}</div></section>
${features.length ? `<section><h2>이미 있는 기능</h2><p class="muted">이미 만든 기능의 요구사항이 어느 완성 조건을 채우는지입니다. ${idChip(NO_CONDITION)}는 어느 조건에도 들지 않는 요구사항입니다.</p><div class="grid">${existing}</div></section>` : ""}
<section class="two"><div><h2>하지 않는 것</h2><ul>${p.outOfScope.map((x) => `<li>${chips(x)}</li>`).join("") || "<li>없음</li>"}</ul></div></section>
<section class="how"><h2>답하는 법</h2><p>채팅에 <b>「승인」</b>이라고 적어 주세요. 조건을 더하거나 빼거나 고칠 점이 있으면 그대로 적어 주세요. 에이전트가 제품 목표를 고쳐 새 검토 페이지를 보여 드립니다. 승인하면 이 조건이 개발을 멈추는 기준이 됩니다.</p></section>`;
}

/**
 * 통과한 리뷰 세션이 찾은 「스펙·시나리오 모순」 지적. 통과했어도 PO에게 보인다
 * (2026-11-26 실제 실행: 승인된 아이디 규칙과 시나리오의 예시 아이디가 부딪쳐 개발 중에 멈춤).
 */
export function specConflicts(root: string, runId: string | null): string[] {
  const file = runId ? join(root, GATE_DIR, `${runId}.summary.md`) : "";
  if (!file || !existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.includes(SPEC_CONFLICT))
    .map((l) => l.replace(/^-\s*/, "").trim());
}

function reviewResults(root: string, feature: string, events: LedgerEvent[]): string {
  const rows: string[] = [];
  for (const node of ["N13", "N14"]) {
    const ends = events.filter((e) => e.type === "node_end" && e.node === node && e.feature === feature);
    const fails = ends.filter((e) => e.type === "node_end" && e.result === "fail");
    const lastPass = ends.filter((e) => e.type === "node_end" && e.result === "pass").at(-1);
    const lastFail = fails.at(-1);
    const finding = lastFail?.type === "node_end" && existsSync(join(root, GATE_DIR, `${lastFail.id}.summary.md`)) ? readFileSync(join(root, GATE_DIR, `${lastFail.id}.summary.md`), "utf8").trim() : "";
    const label = node === "N13" ? "설계 리뷰" : "작업 나누기 리뷰";
    const conflicts = specConflicts(root, lastPass?.type === "node_end" ? lastPass.id : null);
    rows.push(
      `<article class="card rv ${lastPass && !conflicts.length ? "ok" : "no"}"><header><b>${node} ${label}</b><span class="badge">${lastPass ? "통과" : "아직 통과 못 함"}</span></header>` +
        `<p>${fails.length ? `리뷰가 ${fails.length}번 고치게 한 뒤 통과했습니다.` : "첫 차례에 통과했습니다."}</p>` +
        (conflicts.length ? `<p class="warn">앞서 승인한 스펙과 시나리오가 서로 맞지 않는 곳을 리뷰가 찾았습니다. 그대로 두면 개발 중에 멈춥니다.</p><ul>${conflicts.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "") +
        (finding ? `<details><summary>마지막으로 고치게 한 지적</summary><pre>${esc(finding.slice(0, 1500))}</pre></details>` : "") +
        "</article>",
    );
  }
  return rows.join("");
}

function n15Body(root: string, features: string[], events: LedgerEvent[]): string {
  const sprint = readSprint(root) ?? { id: null, goal: "", features: [], backlog: [] };
  // 스프린트의 기능 모두에서 작업과 시나리오를 찾는다 (조각 4: 스토리 여러 개를 한 스프린트에)
  const owned = features.map((f) => ({ f, trace: checkFeatureDir(join(root, "specs", f), root, "full"), tasks: parseTasks(readText(root, featurePath(f, "tasks.md")) ?? "", "tasks.md").tasks }));
  const many = features.length > 1;
  const lane = sprint.backlog
    .map((id, i) => {
      const o = owned.find((x) => x.tasks.some((t) => t.id === id));
      const t = o?.tasks.find((x) => x.id === id);
      const ss = t && o ? scenariosForTask(o.trace, t.id).map((s) => s.id) : [];
      return `${i ? '<span class="arrow" aria-hidden="true">→</span>' : ""}<article class="card task"><header>${idChip(id)}${t ? t.reqs.map(idChip).join("") : ""}${many && o ? `<span class="feat">${esc(o.f)}</span>` : ""}</header><p>${esc(t?.title ?? "(작업 목록에 없음)")}</p><footer>${ss.length ? `통과시킬 시나리오 ${ss.map(idChip).join("")}` : '<span class="muted">시나리오는 같은 요구사항의 뒤 작업이 확인</span>'}</footer></article>`;
    })
    .join("");
  const designHtml = (f: string) => {
    const dsec = sections(readText(root, featurePath(f, "design.md")) ?? "");
    return DESIGN_SECTIONS.map((name) => `<article class="card dsec${name === "기존 기능에 주는 영향" ? " impact" : ""}"><h3>${esc(name)}</h3><div class="md">${md(dsec.get(name) ?? "(비어 있음)")}</div></article>`).join("");
  };
  const perFeature = features
    .map((f) => `${many ? `<h3 class="fhead"><span class="feat">${esc(f)}</span> ${esc(featureTitle(root, f))}</h3>` : ""}<div class="grid">${designHtml(f)}</div>`)
    .join("");
  const reviews = features.map((f) => `${many ? `<h3 class="fhead"><span class="feat">${esc(f)}</span></h3>` : ""}<div class="grid">${reviewResults(root, f, events)}</div>`).join("");
  return `
<section class="goal"><span class="k">이번 스프린트의 목표${sprint.id ? ` · ${esc(sprint.id)}` : ""}</span><p>${esc(sprint.goal)}</p><div>${sprint.features.map((f) => `<span class="feat">${esc(f)}</span>`).join("")}</div></section>
<section><h2>할 순서 (백로그 ${sprint.backlog.length}개)</h2><div class="lane">${lane}</div></section>
<section><h2>설계 요약</h2><p class="muted">개발자가 아니어도 「기존 기능에 주는 영향」만은 확인해 주세요. 이미 쓰는 기능이 어떻게 바뀌는지 적혀 있습니다.</p>${perFeature}</section>
<section><h2>리뷰 세션의 확인</h2>${reviews}</section>
<section class="how"><h2>답하는 법</h2><p>채팅에 <b>「승인」</b>이라고 적어 주세요. 고칠 곳이 있으면 목표·백로그, 설계, 작업 나누기 가운데 어디인지와 무엇을 바꿀지 적어 주세요. 승인하면 개발(Stage 2)이 시작됩니다.</p></section>`;
}

const CSS = `
:root { --bg:#f6f7f9; --surface:#fff; --fg:#17202b; --muted:#5b6675; --line:#dde2e8; --accent:#2f5fb3; --human:#9a5b00; --human-bg:#fbefdc; --ok:#1f7a4d; --warn:#b3261e; --R:#2f5fb3; --S:#1f7a4d; --T:#b35c00; --P:#6b47b8; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#11161d; --surface:#19212b; --fg:#e7edf4; --muted:#9aa7b6; --line:#2c3846; --accent:#7ea6f0; --human:#f2b55c; --human-bg:#3a2a12; --ok:#5fc795; --warn:#ff8a80; --R:#7ea6f0; --S:#5fc795; --T:#f0a35c; --P:#b79cf2; } }
:root[data-theme="dark"] { --bg:#11161d; --surface:#19212b; --fg:#e7edf4; --muted:#9aa7b6; --line:#2c3846; --accent:#7ea6f0; --human:#f2b55c; --human-bg:#3a2a12; --ok:#5fc795; --warn:#ff8a80; --R:#7ea6f0; --S:#5fc795; --T:#f0a35c; --P:#b79cf2; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font: 15px/1.6 system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; word-break: keep-all; overflow-wrap: anywhere; }
.wrap { max-width: 980px; margin: 0 auto; padding: 20px 16px 48px; }
h1 { font-size: 24px; margin: 6px 0 4px; } h2 { font-size: 18px; margin: 28px 0 10px; } h3 { font-size: 15px; margin: 0 0 6px; }
.meta { display:flex; flex-wrap:wrap; gap:6px; color:var(--muted); font-size:13px; }
.meta span { border:1px solid var(--line); border-radius:999px; padding:1px 10px; background:var(--surface); }
.k { display:block; font-size:12px; font-weight:700; color:var(--muted); }
.story, .goal { background:var(--surface); border:1px solid var(--line); border-left:4px solid var(--accent); border-radius:10px; padding:14px 16px; margin-top:16px; }
.story p, .goal p { margin:6px 0 0; font-size:16px; }
.ask { background:var(--human-bg); border:1.5px solid var(--human); border-radius:12px; padding:14px 16px; margin-top:16px; }
.ask h2 { margin:0 0 4px; color:var(--human); } .ask p { margin:0 0 8px; }
.lead { font-size:16px; margin:0; }
.grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr)); gap:10px; }
.card { background:var(--surface); border:1px solid var(--line); border-radius:10px; padding:12px 14px; min-width:0; display:flex; flex-direction:column; gap:6px; }
.card header { display:flex; flex-wrap:wrap; gap:6px; align-items:center; } .card p { margin:0; } .card footer { font-size:13px; color:var(--muted); display:flex; flex-wrap:wrap; gap:4px; align-items:center; }
.id { font: 700 12px/1 ui-monospace, Menlo, monospace; border-radius:5px; padding:3px 6px; border:1px solid currentColor; }
.id-R { color:var(--R); } .id-S { color:var(--S); } .id-T { color:var(--T); } .id-P { color:var(--P); } .id-none { color:var(--muted); border-style:dashed; }
.cond .method { font-size:12px; font-weight:700; border-radius:999px; padding:1px 9px; } .cond.by-req .method { color:var(--R); border:1px solid var(--R); } .cond.by-po .method { color:var(--human); border:1px solid var(--human); background:var(--human-bg); }
.cond { border-top:3px solid var(--P); } .reqs { margin:0; padding-left:18px; } .reqs li { margin:3px 0; }
.stats { display:grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 120px), 1fr)); gap:8px; margin-top:12px; } .stats div { background:var(--surface); border:1px solid var(--line); border-radius:10px; padding:10px 12px; } .stats b { display:block; font-size:26px; line-height:1.1; color:var(--P); } .stats span { font-size:12.5px; color:var(--muted); }
.req.loose { border-style:dashed; } .loose-box { background:var(--surface); border:1.5px dashed var(--muted); border-radius:12px; padding:12px 16px; margin-top:16px; } .loose-box h2 { margin-top:0; }
.steps { margin:0; padding-left:18px; } .steps li { margin:2px 0; }
.kw { font-weight:700; } .kw.given { color:var(--muted); } .kw.when { color:var(--accent); } .kw.then { color:var(--S); }
.bg { background:var(--surface); border:1px dashed var(--line); border-radius:10px; padding:10px 14px; margin-bottom:10px; }
.tbl { overflow-x:auto; } table { border-collapse:collapse; font-size:13px; margin-top:4px; } th, td { border:1px solid var(--line); padding:3px 8px; text-align:left; }
.two { display:grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap:12px; }
.two ul { margin:0; padding-left:18px; }
.frame { margin:6px 0 0; } .frame img { width:100%; max-width:220px; border:1px solid var(--line); border-radius:14px; display:block; } .frame figcaption { font-size:12px; color:var(--muted); margin-top:4px; }
.states { display:flex; flex-wrap:wrap; gap:4px; } .states .st { font-size:12px; border:1px solid var(--fig, #b02f78); color:var(--fig, #b02f78); border-radius:999px; padding:1px 8px; } .states .st.na { border-style:dashed; opacity:.6; }
.ds .swatches { display:flex; flex-wrap:wrap; gap:8px; } .sw { display:flex; flex-direction:column; align-items:center; font-size:12px; gap:2px; } .sw i { width:44px; height:44px; border-radius:10px; border:1px solid var(--line); } .sw small { color:var(--muted); }
.chips { display:flex; flex-wrap:wrap; gap:6px; } .chip { font-size:12.5px; border:1px solid var(--line); border-radius:8px; padding:2px 8px; background:var(--surface); }
.lane { display:flex; flex-wrap:wrap; gap:8px; align-items:stretch; } .lane .card { flex: 1 1 200px; } .arrow { align-self:center; color:var(--muted); font-size:18px; }
.feat { display:inline-block; margin-top:8px; font:600 12px/1 ui-monospace, Menlo, monospace; border:1px solid var(--line); border-radius:5px; padding:4px 7px; }
.fhead { margin:18px 0 8px; font-size:15px; display:flex; gap:8px; align-items:center; } .fhead .feat { margin-top:0; }
.dsec.impact { border:1.5px solid var(--human); }
.md :is(p, ul, ol, pre) { margin: 4px 0; } .md pre, pre { white-space: pre-wrap; font-size:12.5px; background:var(--bg); border-radius:6px; padding:8px; }
.rv header { justify-content:space-between; } .badge { font-size:12px; font-weight:700; border-radius:999px; padding:1px 9px; }
.rv.ok .badge { color:var(--ok); border:1px solid var(--ok); } .rv.no .badge { color:var(--warn); border:1px solid var(--warn); }
.how { background:var(--surface); border:1.5px solid var(--fg); border-radius:12px; padding:14px 16px; margin-top:28px; } .how h2 { margin-top:0; }
.warn { color:var(--warn); } .muted { color:var(--muted); font-size:13px; }
details.src { margin-top:28px; } details.src pre { max-height: 420px; overflow:auto; }
footer.stamp { margin-top:28px; color:var(--muted); font-size:12px; }
@media (max-width: 560px) { .lane { flex-direction:column; } .lane .card { flex-basis:auto; } .arrow { transform: rotate(90deg); } }
`;

export function renderReviewPage(input: ReviewPageInput): string {
  const { root, node, feature, id, hash, files, events } = input;
  const isProduct = node.approve?.packet === "product" || feature === null;
  const name = input.sprint ? `${input.sprint} 스프린트` : feature === null ? "제품 목표" : featureTitle(root, feature);
  const title = `${name} 검토`;
  const isPlan = node.approve?.packet === "1-2";
  const body = isProduct ? productBody(root, events) : isPlan ? n15Body(root, input.features ?? [feature!], events) : n04Body(root, feature!, events);
  // 원문 칸에는 글 파일만 (프레임 이미지는 시나리오 카드에 그림으로 들어감)
  const sources = files
    .filter((f) => !f.path.endsWith(".png"))
    .map((f) => `<details class="src"><summary>원문 · <code>${esc(f.path)}</code></summary><pre>${esc(readText(root, f.path) ?? "(없음)")}</pre></details>`)
    .join("");
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<div class="meta"><span>${isProduct ? "Stage 0 · N00 제품 목표와 완성 조건 승인" : isPlan ? "Stage 1 · N15 목표와 백로그 승인" : "Stage 0 · N04 스펙과 시나리오 승인"}</span><span>검토 ${esc(id)}</span><span>해시 ${esc(hash.slice(0, 8))}</span></div>
<h1>${esc(name)}</h1>
${body}
${sources}
<footer class="stamp">이 페이지는 하네스가 파일에서 바로 만들었습니다 (${esc(node.id)} · ${esc(id)} · ${esc(hash.slice(0, 12))}). 승인은 이 해시의 파일에만 적용됩니다.</footer>
</div>
</body>
</html>
`;
}
