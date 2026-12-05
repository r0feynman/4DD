// 검토 페이지 (조각 2 명세 「검토 페이지」)
//
// PO가 휴대폰에서 읽고 채팅으로 승인할 한 장짜리 HTML을 파일에서 바로 만든다(토큰이 들지 않음).
// 아티팩트 규칙: 두세 단어 제목, 밝은·어두운 화면의 색, 휴대폰 폭에서 가로로 넘치지 않음, 바깥 스크립트 없음.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { marked } from "marked";
import { PNG } from "pngjs";
import { FRAMES_DIR, parseStates, RATIONALE_FILE, SAMPLE_FILE } from "./design.ts";
import { downscale, imageExt, type Brand } from "./designref.ts";
import { approvedScreenFeatures } from "./design.ts";
import { chosenDraft } from "./draftplan.ts";
import { draftPalette, draftRoundPages, draftsForPage, FEEL_WORD, loadFonts, type Analysis, type Draft, type DraftReference, type DraftReview } from "./drafts.ts";
import type { ReviewScores, Severity } from "./turn.ts";
import { GATE_DIR, SPEC_CONFLICT } from "./gate.ts";
import { DIR, type LedgerEvent } from "./ledger.ts";
import type { NodeDef } from "./nodes.ts";
import { DESIGN_SECTIONS, featureFiles, featurePath, listItems, openQuestions, readSprint, readText, sections, type FileHash } from "./plan.ts";
import { checkFeatureDir, checkProject as checkProject_, parseSpec, parseTasks, scenariosForTask } from "./trace.ts";
import { allRequirements, conditionLinks, hasProduct, NO_CONDITION, readProduct, requirementTags, stripTags } from "./product.ts";
import { latestVerdicts, poFills, readDemo, readSide, readVerify, sprintProgress, type DemoItem } from "./sprintreview.ts";
import { IMPROVEMENTS, parseImprovements, readRetro, RETRO_SECTIONS, sprintOrder } from "./retro.ts";
import { learnReviewBody } from "./promote.ts";
import { featureProfile } from "./profile.ts";
import { git } from "./git.ts";
import { sampleCards, sampleRate, sampleSettings, type SampleCard } from "./sample.ts";
import { loadConfig } from "./config.ts";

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
  /** 승격 검토 페이지 (조각 5 4단계, N44 회고 뒤 사람이 정할 학습 항목) */
  page?: "learn";
  /** 지난 시안 차례의 페이지를 다시 만듦 (2026-12-04 오너 지시: 차례마다 새 아티팩트). 버튼을 잠그고 다음 차례 주소를 보임 */
  draftRound?: number;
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
  /** 이 프레임에 리뷰가 남긴 지적 (조각 6: 등급 칩) */
  notes?: ReviewNote[];
}

function screenBlock(v: ScreenView | undefined): string {
  if (!v) return "";
  if (v.noScreen !== undefined) return `<p class="muted">화면 없음: ${esc(v.noScreen)}</p>`;
  const img = v.frame ? `<figure class="frame"><img src="${v.frame}" alt="완성 화면"><figcaption>승인하면 이 화면이 구현과 화면 비교의 기준이 됩니다</figcaption></figure>` : '<p class="warn">완성 화면 이미지가 없습니다</p>';
  const st = v.states?.length
    ? `<div class="states">${v.states.map((x) => `<span class="st ${/^해당 없음/.test(x.value) ? "na" : ""}" title="${esc(x.value)}">${esc(x.name)}</span>`).join("")}</div>`
    : "";
  return img + st + notesBlock(v.notes ?? []);
}

// ---------------------------------------------------------------- 조각 6: 디자인 레퍼런스와 리뷰 등급 (검토 페이지)

/** 리뷰가 남긴 지적 한 줄 (관문 요약의 「- [P2] design/frames/S15.png …」) */
export interface ReviewNote {
  severity: Severity;
  file: string;
  why: string;
}

const SEV_WORD: Record<Severity, string> = { P0: "막힘", P1: "큰 문제", P2: "작은 문제", P3: "다듬기" };
const sevChip = (s: Severity) => `<span class="sev sev-${s.toLowerCase()}" title="${SEV_WORD[s]}">${s}</span>`;

function notesBlock(notes: ReviewNote[]): string {
  if (!notes.length) return "";
  return `<ul class="notes">${notes.map((n) => `<li>${sevChip(n.severity)} ${esc(n.why)}</li>`).join("")}</ul>`;
}

/**
 * 디자인 노드(N00F, N03F)의 마지막 리뷰: 원장의 등급과 점수, 관문 요약의 지적. 통과한 차례가 있으면 그 차례를, 없으면 마지막 차례를 본다
 */
export function designReviewOf(root: string, events: LedgerEvent[], node: string, feature: string | null): { scores?: ReviewScores; notes: ReviewNote[]; result?: string } {
  const ends = events.filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end" && e.node === node && !e.part && (feature === null || e.feature === feature));
  const end = ends.filter((e) => e.result === "pass").at(-1) ?? ends.at(-1);
  if (!end) return { notes: [] };
  const file = join(root, GATE_DIR, `${end.id}.summary.md`);
  const notes = existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .map((l) => /^- \[(P[0-3])\] (\S+?)(?::\d+)? (.+)$/.exec(l.trim()))
        .filter((m): m is RegExpExecArray => !!m)
        .map((m) => ({ severity: m[1] as Severity, file: m[2], why: m[3] }))
    : [];
  return { ...(end.review_scores ? { scores: end.review_scores } : {}), notes, result: end.result };
}

/** 등급과 점수 칩 한 줄 */
function scoreChips(s: ReviewScores): string {
  const sev = (["P0", "P1", "P2", "P3"] as const).map((k) => `<span class="sevn">${sevChip(k)} ${s[k.toLowerCase() as "p0" | "p1" | "p2" | "p3"]}</span>`).join("");
  const heur = s.applicable ? `<span class="score" title="닐슨 휴리스틱 ${s.applicable}개, 4점이 정말 뛰어남">사용성 점수 <b>${s.heuristics ?? 0}</b>/${s.applicable * 4}</span>` : "";
  const gen = s.generic === undefined ? "" : `<span class="score ${s.generic ? "bad" : "good"}">${s.generic ? "다른 앱이 그대로 써도 될 디자인" : "이 제품만의 디자인"}</span>`;
  return `<div class="scorebar">${sev}${heur}${gen}</div>`;
}

/** 페이지에 넣을 이미지. PNG는 긴 변 edge로 줄여 페이지를 가볍게, JPEG·WebP는 그대로 */
export function imageUri(root: string, rel: string, edge = 1080): string | null {
  const abs = join(root, rel);
  if (!existsSync(abs)) return null;
  const buf = readFileSync(abs);
  const ext = imageExt(buf);
  if (!ext) return null;
  if (ext !== "png") return `data:image/${ext === "jpg" ? "jpeg" : "webp"};base64,${buf.toString("base64")}`;
  try {
    const png = PNG.sync.read(buf);
    const out = Math.max(png.width, png.height) > edge ? PNG.sync.write(downscale(png, edge)) : buf;
    return `data:image/png;base64,${out.toString("base64")}`;
  } catch {
    return `data:image/png;base64,${buf.toString("base64")}`;
  }
}

/** 시안 카드의 팔레트에 보일 색 역할 (주 색에서 계산) */
const PALETTE_ROLES = ["primary", "onPrimary", "primaryContainer", "secondaryContainer", "surface", "surfaceContainerHigh", "onSurface", "onSurfaceVariant", "outline", "error"] as const;

/** 레퍼런스의 분석 카드 (이미지가 있는 차례 폴더의 analysis/<ID>.json) */
function analysisOf(root: string, r: DraftReference): Analysis | null {
  if (!r.id || !r.image) return null;
  const m = /^(design\/drafts\/r\d+)\/refs\//.exec(r.image);
  if (!m) return null;
  const text = readText(root, `${m[1]}/analysis/${r.id}.json`);
  if (!text) return null;
  try {
    return JSON.parse(text) as Analysis;
  } catch {
    return null;
  }
}

const swatch = (hex: string) => `<i class="chipsw" style="background:${esc(hex)}"></i>`;

/** 시안의 디자인 값 칩 (어느 레퍼런스에서 왔나) */
function valuesRow(d: Draft): string {
  const v = d.values!;
  const from = (k: string) => (v.from[k] ? `<small>← ${esc(v.from[k])}</small>` : "");
  const font = loadFonts().find((f) => f.id === v.font);
  const chips = [
    `<span class="vchip">${swatch(v.background)}바탕 ${esc(v.background)}${from("background")}</span>`,
    `<span class="vchip">${swatch(v.primary)}주 색 ${esc(v.primary)} · ${esc(v.primary_use)}${v.primary_ratio !== null ? ` ${Math.round(v.primary_ratio * 100)}%` : ""}${from("primary")}</span>`,
    v.radius_dp !== null ? `<span class="vchip">둥글기 ${v.radius_dp}dp${from("radius_dp")}</span>` : "",
    v.side_margin_dp !== null ? `<span class="vchip">좌우 여백 ${v.side_margin_dp}dp${from("side_margin_dp")}</span>` : "",
    v.type_scale.length ? `<span class="vchip">글자 ${v.type_scale.join("/")}${from("type_scale")}</span>` : "",
    `<span class="vchip">글꼴 ${esc(font?.family ?? v.font)}${from("font")}</span>`,
  ].filter(Boolean);
  return `<div class="vrow"><b>시안 값</b><div class="vchips">${chips.join("")}</div></div>${v.adjust ? `<p class="muted">톤을 바꾼 까닭: ${esc(v.adjust)}</p>` : ""}`;
}

/** 리뷰의 닮음 대조 요약 (주된 레퍼런스 항목이 시안에 몇 개 보이나) */
function resemblanceLine(d: Draft, review: DraftReview | null): string {
  const rows = (review?.resemblance ?? []).filter((x) => x.draft === d.id);
  if (!rows.length) return "";
  const main = rows.filter((x) => x.ref === d.main);
  const base = main.length ? main : rows;
  const seen = base.filter((x) => x.seen).length;
  return `<p class="resem">리뷰의 닮음 대조: ${esc(d.main ?? "레퍼런스")} 항목 ${seen}/${base.length}개가 시안에 보임</p>`;
}

/** 레퍼런스 한 장: 이미지 → 뽑은 값 칩 → 시안에서 적용한 곳 (2026-12-04 오너 결정) */
function refLink(r: DraftReference, uri: string | null, a: Analysis | null, d: Draft, review: DraftReview | null): string {
  const m = a?.measured;
  const est = a?.estimated;
  const chips = [
    m ? `<span class="vchip">${swatch(m.background)}바탕 ${esc(m.background)}</span>` : "",
    m?.primary ? `<span class="vchip">${swatch(m.primary.hex)}주 색 ${esc(m.primary.hex)} · ${esc(m.primary.use)} ${Math.round(m.primary.ratio * 100)}%</span>` : m ? `<span class="vchip">채도 있는 색 없음</span>` : "",
    m ? `<span class="vchip">색 계열 ${m.chromatic}</span>` : "",
    m?.side_margin_dp ? `<span class="vchip">좌우 여백 ${m.side_margin_dp.left}dp</span>` : "",
    m ? `<span class="vchip">내용 띠 ${m.content.bands}</span>` : "",
    est?.radius_dp !== null && est?.radius_dp !== undefined ? `<span class="vchip">둥글기 ~${est.radius_dp}dp</span>` : "",
    est?.font_kind ? `<span class="vchip">글꼴 ${esc(est.font_kind)}</span>` : "",
    est?.type_scale?.length ? `<span class="vchip">글자 ~${est.type_scale.join("/")}</span>` : "",
  ].filter(Boolean);
  const feel = a ? (["color", "type", "density", "voice"] as const).map((k) => (a.feel[k] ? `<li><b>${FEEL_WORD[k]}</b> ${esc(a.feel[k])}</li>` : "")).join("") : "";
  const applied = (d.applied ?? []).filter((x) => x.ref === r.id);
  const checks = (review?.resemblance ?? []).filter((x) => x.draft === d.id && x.ref === r.id);
  const appliedList = applied.length ? `<ul class="applied">${applied.map((x) => `<li><span>${esc(x.what)}</span><span class="to">→</span><span>${esc(x.where)}</span></li>`).join("")}</ul>` : "";
  const checkList = checks.length ? `<p class="checks">${checks.map((x) => `<span class="ck ${x.seen ? "yes" : "no"}" title="${esc(x.where)}">${x.seen ? "✓" : "✗"} ${esc(FEEL_WORD[x.item] ?? x.item)}</span>`).join("")}</p>` : "";
  return `<li class="rlink${r.main || r.id === d.main ? " main" : ""}">${uri ? `<img src="${uri}" alt="${esc(r.name)}">` : ""}<div><span class="rid">${esc(r.id ?? "")}${r.main || r.id === d.main ? " · 주된 방향" : ""}</span><a href="${esc(r.link)}">${esc(r.name)}</a>${r.screen ? `<small>${esc(r.screen)} 화면</small>` : ""}
<div class="vchips">${chips.join("")}</div>${feel ? `<ul class="rfeel">${feel}</ul>` : ""}${appliedList ? `<b class="k">시안에 적용</b>${appliedList}` : ""}${checkList}<small>출처 ${esc(r.link)}</small></div></li>`;
}

/**
 * 시안 고르기 (조각 6, 2026-12-04 오너 결정): 제품 목표 검토 페이지에 지금 차례의 시안을 카드로 나란히.
 * 카드마다 브랜드 방향, 무드보드(계산한 팔레트, 글자 견본, 부품 견본, 레퍼런스 이미지와 출처), 화면 구성 예시 2장, 하네스 추천,
 * 「이 시안으로 승인」·「이 시안 다듬기」, 아래에 「새 시안 3개 다시」. 차례와 비용을 보인다. 레퍼런스 이미지는 비공개 검토 페이지에만
 */
function draftsSection(root: string, events: LedgerEvent[], round?: number): string {
  const page = draftsForPage(root, events, round);
  // 지난 차례 페이지: 이미 답이 온 차례라 버튼을 잠그고 다음 차례 주소를 보인다 (2026-12-04 오너 지시)
  const current = draftsForPage(root, events);
  // 이 차례에서 시안을 골라 승인했으면 그 차례 페이지도 잠근다 (「승인됨: 시안 A」)
  const chosen = chosenDraft(events);
  const chosenHere = !!page && !!chosen && chosen.startsWith(`r${page.round}/`) ? chosen.split("/")[1] : null;
  const closed = !!page && round !== undefined && (!current || round < current.round || !!chosenHere);
  const pages = draftRoundPages(events);
  const order = (n: number) => `${n}차`;
  if (!page) return `<section class="brand"><span class="k">브랜드 방향</span><p class="muted">시안을 만드는 중입니다. 시안 3개가 나오면 이 페이지에서 고릅니다.</p></section>`;
  const pick = page.review?.pick ?? null;
  const fonts = loadFonts();
  // 지난 차례의 버튼은 스크립트가 켜지 않게 다른 속성 이름으로 둔다 (자리는 같게: 그 버튼에 달린 댓글이 제자리에 남음)
  const send = closed ? "data-draft-closed" : "data-draft-send";
  const closedWhy = !closed ? "" : chosenHere ? `승인됨: 시안 ${chosenHere}. 이 차례(${order(round!)})에서 시안 ${chosenHere}를 골라 제품 목표와 함께 승인했습니다. 이 시안으로 디자인 시스템과 화면을 만듭니다.` : `이 차례(${order(round!)})는 끝났습니다. 오너의 답을 받아 다음 차례를 그렸습니다.`;
  const families = [...new Set(page.drafts.map((d) => fonts.find((f) => f.id === d.values?.font)).filter((f): f is NonNullable<typeof f> => !!f).map((f) => `family=${f.family.replace(/ /g, "+")}${f.weights.length > 1 ? `:wght@${f.weights.join(";")}` : ""}`))];
  const fontLink = families.length ? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${families.join("&")}&display=swap">` : "";
  const cards = page.drafts
    .map((d) => {
      const scheme = draftPalette(d);
      const palette = scheme ? PALETTE_ROLES.map((r) => `<span class="sw"><i style="background:${esc(scheme[r])}"></i>${esc(r)}<small>${esc(scheme[r])}</small></span>`).join("") : "";
      const font = d.values ? fonts.find((f) => f.id === d.values!.font) : undefined;
      const family = font ? `font-family:'${esc(font.family)}',sans-serif;` : "";
      const sizes = d.values?.type_scale.length ? d.values.type_scale.slice(0, 4) : [28, 22, 16, 14];
      const typeset = `${font ? `<p class="fontname">글꼴 ${esc(font.family)} · ${esc(font.kind)} · OFL</p>` : ""}<div class="typebox" style="background:${esc(scheme?.surface ?? "transparent")}">${sizes.map((size, i) => `<div style="${family}font-size:${size}px;font-weight:${i < 2 && (font?.weights.includes(700) ?? true) ? 700 : 400};line-height:1.35;color:${esc(scheme?.onSurface ?? "inherit")}">${i === 0 ? esc(d.name) : i === 1 ? "제목 글자 크기" : i === 2 ? "본문 글자: 가나다 ABC 123" : "라벨 글자"} <small>${size}</small></div>`).join("")}</div>`;
      const valueChips = d.values ? valuesRow(d) : "";
      const img = (rel: string, edge: number) => imageUri(root, rel, edge);
      const parts = img(d.parts, 900);
      const screens = d.screens.map((s) => {
        const u = img(s.image, 900);
        return `<figure>${u ? `<img src="${u}" alt="${esc(s.title)}">` : '<p class="warn">이미지 없음</p>'}<figcaption>${esc(s.title)}</figcaption></figure>`;
      }).join("");
      const refs = d.references
        .map((r) => {
          const u = r.image ? img(r.image, 500) : null;
          const a = analysisOf(root, r);
          if (!a && r.borrow) return `<li>${u ? `<img src="${u}" alt="${esc(r.name)}">` : ""}<div><a href="${esc(r.link)}">${esc(r.name)}</a><span>빌린 점: ${esc(r.borrow)}</span><small>출처 ${esc(r.link)}</small></div></li>`;
          return refLink(r, u, a, d, page.review);
        })
        .join("");
      const recommended = pick === d.id;
      return `<article class="card draft${recommended ? " picked" : ""}" data-card="DRAFT-${esc(d.id)}" data-draft-box>
<header><span class="dl">${esc(d.id)}</span><b>${esc(d.name)}</b>${chosenHere === d.id ? '<span class="pickbadge chosen">오너가 고름</span>' : ""}${recommended ? '<span class="pickbadge">하네스 추천</span>' : ""}</header>
<div class="feels">${d.brand.feel.map((f) => `<span class="feel">${esc(f)}</span>`).join("")}</div>
<div class="brow"><b>주 색</b><span>${esc(d.brand.color)} <code>${esc(d.values?.primary ?? d.seed)}</code></span></div><div class="brow"><b>글꼴 성격</b><span>${esc(d.brand.font)}</span></div><div class="brow"><b>피할 것</b><span>${esc(d.brand.avoid)}</span></div>
${valueChips}${resemblanceLine(d, page.review)}
<p class="why">${esc(d.why)}</p>
${recommended && page.review?.pick_why ? `<p class="pickwhy">추천 까닭: ${esc(page.review.pick_why)}</p>` : ""}
<div class="screens">${screens}</div>
<details class="mood"${d.values ? " open" : ""}><summary>무드보드 (레퍼런스 ${d.references.length}장 → 뽑은 값 → 적용한 곳, 팔레트, 글자, 부품)</summary>
<ul class="drefs">${refs}</ul><p class="muted">레퍼런스는 하네스가 공개 자료에서 모은 같은 종류의 실제 앱 화면입니다. 색 조합·배치·여백 같은 스타일은 따르고, 로고·일러스트·문구·아이콘은 옮기지 않습니다. 칩의 색과 비율, 여백은 하네스가 이미지에서 잰 값이고, 둥글기·글꼴 성격은 어림값입니다.</p>
<div class="swatches">${palette}</div><div class="typeset">${typeset}</div>
${parts ? `<figure class="frame"><img src="${parts}" alt="부품 견본"><figcaption>부품 견본</figcaption></figure>` : ""}</details>
<label class="nlabel">시안 ${esc(d.id)}에 대한 의견 (좋은 점, 다듬을 점)</label>
<textarea rows="2" maxlength="600" ${closed ? "disabled" : `data-note="${esc(d.id)}"`} placeholder="예: 주 색을 조금 더 밝게"></textarea>
<div class="btns"><button type="button" class="primary" ${send}="approve" data-draft="${esc(d.id)}" disabled>이 시안으로 승인</button><button type="button" ${send}="refine" data-draft="${esc(d.id)}" disabled>이 시안 다듬기</button></div>
<p class="lockwhy" data-lockwhy${closed ? "" : " hidden"}>${closed ? esc(closedWhy) : ""}</p>
</article>`;
    })
    .join("");
  const nth = ["첫", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉", "열"][page.round - 1] ?? `${page.round}`;
  const link = (n: number) => {
    const p = pages.get(n);
    return p?.url ? `<a href="${esc(p.url)}">${order(n)} 시안 페이지</a>` : `${order(n)} 시안 페이지(아직 게시 전)`;
  };
  const before = [...pages.keys()].filter((n) => n < page.round).sort((a, b) => a - b);
  const after = [...pages.keys()].filter((n) => n > page.round).sort((a, b) => a - b);
  const nav = before.length || after.length || closed ? `<nav class="rounds">${before.map((n) => `<span>← ${link(n)}</span>`).join("")}<b>${order(page.round)} (이 페이지)</b>${after.map((n) => `<span>${link(n)} →</span>`).join("")}${closed && !after.length ? `<span>${order(page.round + 1)} 시안을 그리는 중 →</span>` : ""}</nav>` : "";
  const banner = closed ? `<p class="closed">${esc(closedWhy)}${after.length ? ` ${link(after[0])}에서 고릅니다.` : ""}</p>` : "";
  return `${fontLink}<section class="drafts"><h2>시안 고르기 · ${order(page.round)}</h2>${nav}${banner}
<p class="muted">하네스가 레퍼런스를 모아 브랜드 방향과 레퍼런스가 서로 다른 시안을 그렸습니다. 하나를 골라 제품 목표와 함께 승인하거나, 마음에 들 때까지 다시 요청할 수 있습니다. 고른 시안이 브랜드 방향이 되고, 그 시안으로 디자인 시스템과 화면을 만듭니다.</p>
<div class="stats"><div><b>${page.round}</b><span>${nth} 번째 차례${page.kind === "refine" ? " (다듬기)" : ""}</span></div><div><b>$${page.cost.toFixed(2)}</b><span>이 차례 비용</span></div><div><b>$${page.total.toFixed(2)}</b><span>지금까지 시안 비용</span></div></div>
<div class="grid drafts-grid">${cards}</div>
<div class="again" data-draft-box><label>전체 의견 (시안 모두에 대한 말, 비워도 됨)</label><textarea rows="2" maxlength="600" ${closed ? "disabled" : 'data-note="all"'} placeholder="예: 더 밝고 친근하게, 초록은 빼고"></textarea><div class="btns"><button type="button" ${send}="again" disabled>새 시안 3개 다시</button></div><p class="lockwhy" data-lockwhy${closed ? "" : " hidden"}>${closed ? esc(closedWhy) : ""}</p>
<p class="muted">어느 버튼을 누르든 카드마다 적은 의견과 전체 의견이 함께 갑니다. 적던 글은 이 기기에 잠시 남아 새로 고쳐도 지워지지 않습니다.</p></div>
<div class="sent" data-sent hidden><b>보낸 글</b><pre></pre><p class="muted"></p></div>
</section>`;
}

/**
 * 브랜드 방향 카드와 좋은 화면 예 (조각 6). N00 검토 페이지는 크게, N04는 접어서.
 * 좋은 화면 예 이미지는 PO가 고른 남의 앱 화면이라 비공개 검토 페이지에만 넣는다 (공개 저장소·공유 페이지에는 두지 않음)
 */
function brandBlock(root: string, brand: Brand | null, compact: boolean): string {
  if (!brand) return "";
  if (brand.none) return `<section class="brand"><span class="k">브랜드 방향</span><p class="muted">화면이 없는 서비스라 브랜드 방향이 없습니다.</p></section>`;
  const feel = brand.feel.map((f) => `<span class="feel">${esc(f)}</span>`).join("");
  const row = (k: string, v: string | null) => (v ? `<div class="brow"><b>${esc(k)}</b><span>${esc(v)}</span></div>` : "");
  const refs = brand.refs
    .map((r, i) => {
      const img = r.link ? null : imageUri(root, r.target, 900);
      const media = img ? `<img src="${img}" alt="좋은 화면 예 ${i + 1}">` : r.link ? `<a href="${esc(r.target)}">${esc(r.target)}</a>` : `<p class="warn">파일이 없습니다: ${esc(r.target)}</p>`;
      return `<figure class="ref${r.main ? " main" : ""}" data-card="REF${i + 1}">${r.main ? '<span class="mainbadge">주된 방향</span>' : `<span class="refno">예 ${i + 1}</span>`}${media}<figcaption><b>따라 할 점</b> ${esc(r.note)}</figcaption></figure>`;
    })
    .join("");
  const body = `<div class="feels">${feel}</div>${row("주 색", brand.color)}${row("글꼴 성격", brand.font)}${row("피할 것", brand.avoid)}
${refs ? `<div class="refs">${refs}</div><p class="muted">사진은 앱을 그대로 베끼지 않고 배치와 느낌(따라 할 점)만 참고합니다. 로고, 문구, 색 조합은 옮기지 않습니다.</p>` : '<p class="muted">좋은 화면 예가 없습니다. 디자인 원칙과 브랜드 방향으로만 그립니다.</p>'}`;
  return compact
    ? `<details class="brand"><summary><span class="k">브랜드 방향 (제품 목표에서 승인)</span> ${feel}</summary>${body}</details>`
    : `<section class="brand"><h2>브랜드 방향</h2><p class="muted">디자인이 따라 그릴 이 제품의 느낌입니다. 승인하면 디자인 시스템과 화면이 이것을 따릅니다. 바꿀 점이 있으면 그대로 적어 주세요.</p>${body}</section>`;
}

function scenarioCard(s: ScenarioView, screen?: ScreenView): string {
  const steps = s.steps.map((x) => `<li><b class="kw ${KW_CLASS[x.kw] ?? "and"}">${esc(x.kw)}</b> ${esc(x.text)}</li>`).join("");
  const table = s.table.length
    ? `<div class="tbl"><table>${s.table.map((r, i) => `<tr>${r.map((c) => (i === 0 ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join("")}</tr>`).join("")}</table></div>`
    : "";
  return `<article class="card scen" data-card="${esc(s.id)}"><header>${idChip(s.id)}${s.reqs.map(idChip).join("")}<b>${esc(s.title)}</b></header><ol class="steps">${steps}</ol>${table}${screenBlock(screen)}</article>`;
}

/** 이 기능에서 디자인 시스템을 처음 만들었으면 보여 줄 칸 (조각 3: 오너는 첫 N04에서 화면과 함께 봄) */
function designSystemBlock(root: string, events: LedgerEvent[] = []): string {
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
  // 조각 6: 견본 프레임, 디자인 근거 기록(주된 방향과 흔한 기본값 점검), 디자인 시스템 리뷰의 등급
  const sample = imageUri(root, SAMPLE_FILE, 1080);
  const rsec = sections(readText(root, RATIONALE_FILE) ?? "");
  const why = (["주된 방향", "흔한 기본값 점검", "하지 않을 것"] as const)
    .filter((k) => listItems(rsec.get(k)).length)
    .map((k) => `<div class="brow"><b>${k}</b><span>${listItems(rsec.get(k)).map(esc).join(" · ")}</span></div>`)
    .join("");
  const review = designReviewOf(root, events, "N00F", null);
  return `<section class="ds"><h2>디자인 시스템 (처음 한 번)</h2><p class="muted">이 프로젝트의 모든 화면이 이 색·간격·글꼴과 부품만 씁니다. 리뷰 세션이 Figma와 같은지, 브랜드 방향대로 이 제품만을 위해 만들었는지 확인했습니다.</p>
${review.scores ? scoreChips(review.scores) : ""}${why ? `<div class="why"><span class="k">디자인 근거 기록</span>${why}</div>` : ""}
${sample ? `<figure class="frame sample"><img src="${sample}" alt="디자인 시스템 견본"><figcaption>견본 화면: 부품을 모아 그린 예시입니다 (시나리오 화면이 아님)</figcaption></figure>` : ""}
<div class="swatches">${colors}</div><h3>간격</h3><div class="chips">${kv("space")}</div><h3>글꼴</h3><div class="chips">${kv("font")}</div><h3>모서리</h3><div class="chips">${kv("radius")}</div><h3>부품 (Code Connect)</h3><div class="chips">${comps}</div>${notesBlock(review.notes)}</section>`;
}

/**
 * 스토리 칸. 스프린트 리뷰의 피드백으로 다시 연 기능(「## 다시 연 스토리」)이나 피드백에서 온 새 기능(「- FB1 · …」 줄)은
 * 피드백 줄을 따로 모아 보인다 (조각 4)
 */
function storyBlock(story: string): string {
  const [orig, ...reopens] = `\n${story}`.split(/\n(?=## 다시 연 스토리)/);
  const fbLines = (text: string) => text.split("\n").filter((l) => /^-\s+FB\d+/.test(l.trim())).map((l) => `<li>${chips(l.trim().replace(/^-\s+/, "")).replace(/\b(FB\d+)\b/g, '<span class="id id-F">$1</span>')}</li>`);
  const head = orig.trim();
  const fromFeedback = head && head.split("\n").every((l) => !l.trim() || /^-\s+FB\d+/.test(l.trim()));
  const parts: string[] = [];
  if (head && !fromFeedback) parts.push(`<section class="story"><span class="k">PO의 스토리</span><p>${esc(head)}</p></section>`);
  if (fromFeedback) parts.push(`<section class="reopen"><span class="k">스프린트 리뷰의 피드백에서 온 새 기능</span><ul>${fbLines(head).join("")}</ul></section>`);
  for (const r of reopens) {
    const title = /^## (.+)$/m.exec(r)?.[1] ?? "다시 연 스토리";
    parts.push(`<section class="reopen"><span class="k">${esc(title)}: 이미 만든 기능을 고칩니다</span><ul>${fbLines(r).join("")}</ul><p class="muted">이미 있는 요구사항은 지키고, 피드백이 말한 곳만 고쳤습니다. 피드백이 고칠 것이 아니면 「보류」라고 적어 주세요.</p></section>`);
  }
  return parts.join("\n");
}

function n04Body(root: string, feature: string, events: LedgerEvent[] = []): string {
  // 머리(# 스토리)와 작업 유형 줄은 빼고 PO의 말만
  const story = (readText(root, featurePath(feature, "story.md")) ?? "").replace(/^#.*\n+/, "").replace(/^작업 유형:.*\n+/m, "").replace(/^프로필:.*\n+/m, "").trim();
  const lite = featureProfile(events, feature) === "lite";
  const statesMap = parseStates(readText(root, featurePath(feature, "states.md")) ?? "");
  // 조각 6: 완성 화면 리뷰(N03F)의 등급과 점수. 지적은 프레임(시나리오 ID)마다 카드에 붙이고, 어느 프레임도 아닌 지적은 위에 모은다
  const frameReview = designReviewOf(root, events, "N03F", feature);
  const ofScenario = (id: string) => frameReview.notes.filter((n) => new RegExp(`\\b${id}\\b`).test(n.file));
  const screens = (id: string): ScreenView | undefined => {
    const st = statesMap.get(id);
    const png = join(root, FRAMES_DIR, `${id}.png`);
    const frame = existsSync(png) ? `data:image/png;base64,${readFileSync(png).toString("base64")}` : undefined;
    if (!st && !frame) return undefined;
    if (st?.noScreen !== undefined) return { noScreen: st.noScreen };
    return { ...(frame ? { frame } : {}), states: st ? [...st.states].map(([name, value]) => ({ name, value })) : [], notes: ofScenario(id) };
  };
  const firstDesign = events.some((e) => e.type === "node_end" && e.node === "N00F" && e.result === "pass" && e.feature === feature);
  // 조각 6: 화면 기능이면 브랜드 방향(접어서)과 「디자인 시스템부터」 안내 (아직 N04를 통과한 화면 기능이 없을 때만)
  const isScreen = statesMap.size > 0 || events.some((e) => e.type === "node_end" && (e.node === "N03W" || e.node === "N03F") && e.feature === feature);
  const brandOf = isScreen ? (readProduct(root)?.brand ?? null) : null;
  const redo = isScreen && firstDesign && !approvedScreenFeatures(root, events).length;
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
      return `<article class="card req${unlinked.includes(r) ? " loose" : ""}" data-card="${esc(r.id)}"><header>${idChip(r.id)}${ps.map(idChip).join("")}${product && !ps.length ? idChip(NO_CONDITION) : ""}</header><p>${chips(stripTags(r.text))}</p><footer>${ss.length ? `시나리오 ${ss.map((s) => idChip(s.id)).join("")}` : '<span class="warn">이 요구사항을 확인하는 시나리오가 없습니다</span>'}</footer></article>`;
    })
    .join("");
  const looseBlock = unlinked.length
    ? `<section class="loose-box"><h2>어느 완성 조건에도 들지 않는 요구사항 ${unlinked.length}개</h2><p>제품 목표의 완성 조건과 이어지지 않습니다. 꼭 필요한지 봐 주세요. 필요 없으면 「빼 주세요」라고 적어 주세요.</p><ul>${unlinked.map((r) => `<li>${idChip(r.id)} ${chips(stripTags(r.text))}</li>`).join("")}</ul></section>`
    : "";
  return `
${storyBlock(story)}
${lite ? '<section class="reopen"><span class="k">프로필 lite</span><p>와이어프레임과 Figma 화면을 그리지 않습니다. 화면은 이미 있는 디자인 시스템 부품만 써서 만들고, 화면 비교 대신 리뷰가 부품만 썼는지 봅니다.</p></section>' : ""}
${questions.length ? `<section class="ask"><h2>답이 필요한 것 ${questions.length}개</h2><p>이 질문에 답해 주셔야 승인할 수 있습니다. 답을 받으면 스펙을 고쳐 다시 보여 드립니다.</p><ol>${questions.map((q) => `<li>${chips(q)}</li>`).join("")}</ol></section>` : ""}
<section><h2>목적</h2><p class="lead">${esc(sec.get("목적") ?? "")}</p></section>
<section><h2>요구사항 ${reqs.length}개</h2>${product ? '<p class="muted">요구사항 옆의 보라색 칩은 이 요구사항이 채우는 제품의 완성 조건입니다.</p>' : ""}<div class="grid">${reqCards}</div></section>
${looseBlock}
${frameReview.scores || brandOf ? designHead(root, brandOf, frameReview, all.map((x) => x.id)) : ""}
<section><h2>시나리오 ${all.length}개</h2>
${background.length ? `<div class="bg"><span class="k">모든 시나리오의 시작</span><ol class="steps">${background.map((x) => `<li><b class="kw ${KW_CLASS[x.kw] ?? "and"}">${esc(x.kw)}</b> ${esc(x.text)}</li>`).join("")}</ol></div>` : ""}
<div class="grid">${all.map((s) => scenarioCard(s, screens(s.id))).join("")}</div></section>
${firstDesign ? designSystemBlock(root, events) : ""}
<section class="two"><div><h2>하지 않는 것</h2><ul>${listItems(sec.get("범위 밖")).map((x) => `<li>${chips(x)}</li>`).join("") || "<li>없음</li>"}</ul></div>
<div><h2>지켜야 할 것</h2><ul>${listItems(sec.get("제약")).map((x) => `<li>${chips(x)}</li>`).join("") || "<li>없음</li>"}</ul></div></section>
<section class="how"><h2>답하는 법</h2><p>채팅에 <b>「승인」</b>이라고 적어 주세요. 고칠 점이나 물을 것의 답이 있으면 그대로 적어 주세요. 에이전트가 스펙과 시나리오를 고쳐 새 검토 페이지를 보여 드립니다.</p>${isScreen ? "<p>화면이 마음에 들지 않으면 어느 화면의 무엇인지 적어 주세요. 화면만 다시 그립니다.</p>" : ""}${redo ? "<p>색·글꼴·부품 같은 <b>디자인 시스템부터</b> 바꾸고 싶으면 「디자인 시스템부터 다시」와 바꿀 점을 적어 주세요. 아직 승인한 화면이 없어 지금만 고를 수 있습니다.</p>" : ""}</section>`;
}

/** N04의 디자인 머리: 브랜드 방향(접어서), 완성 화면 리뷰의 등급과 점수, 어느 프레임도 아닌 지적 (조각 6) */
function designHead(root: string, brand: Brand | null, review: ReturnType<typeof designReviewOf>, ids: string[]): string {
  const general = review.notes.filter((n) => !ids.some((id) => new RegExp(`\\b${id}\\b`).test(n.file)));
  const scores = review.scores
    ? `<section class="dreview"><h2>화면 리뷰 (리뷰 세션)</h2><p class="muted">P0·P1(막힘, 큰 문제)이 없어야 통과합니다. P2·P3는 참고로 남긴 작은 문제와 다듬기입니다. 화면마다의 지적은 시나리오 카드에 있습니다.</p>${scoreChips(review.scores)}${notesBlock(general)}</section>`
    : "";
  return `${brandBlock(root, brand, true)}${scores}`;
}

/** 제품 목표의 검토 페이지 (N00, 조각 4): 목표, 완성 조건 카드, 이미 있는 기능의 요구사항이 어느 조건에 이어졌는지 */
function productBody(root: string, events: LedgerEvent[], draftRound?: number): string {
  const p = readProduct(root) ?? { goal: "", conditions: [], links: [], brand: null, outOfScope: [], questions: [], problems: [] };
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
      return `<article class="card cond ${c.method === "PO" ? "by-po" : "by-req"}" data-card="${esc(c.id)}"><header>${idChip(c.id)}<span class="method">${c.method === "PO" ? "PO가 확인" : "요구사항으로 확인"}</span></header><p>${esc(c.text)}</p><footer>${foot}</footer></article>`;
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
${p.brand?.pending || draftRound !== undefined ? draftsSection(root, events, draftRound) : brandBlock(root, p.brand, false)}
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
      return `${i ? '<span class="arrow" aria-hidden="true">→</span>' : ""}<article class="card task" data-card="${esc(id)}"><header>${idChip(id)}${t ? t.reqs.map(idChip).join("") : ""}${many && o ? `<span class="feat">${esc(o.f)}</span>` : ""}</header><p>${esc(t?.title ?? "(작업 목록에 없음)")}</p><footer>${ss.length ? `통과시킬 시나리오 ${ss.map(idChip).join("")}` : '<span class="muted">시나리오는 같은 요구사항의 뒤 작업이 확인</span>'}</footer></article>`;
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


/** 이미지 파일을 페이지에 넣는다 (아티팩트는 한 장짜리라 바깥 파일을 부를 수 없음) */
const dataUri = (root: string, rel: string | null | undefined) => (rel && existsSync(join(root, rel)) ? `data:image/png;base64,${readFileSync(join(root, rel)).toString("base64")}` : null);
const PLACE_WORD: Record<string, string> = { backend: "백엔드", android: "Android", web: "웹" };
const RESULT_WORD: Record<DemoItem["result"], string> = { pass: "통과", fail: "실패", missing: "테스트 없음" };

/**
 * 스프린트 리뷰 페이지 (N33, 조각 4): 완성 조건 진행도, 요구사항 검증(N32), 시연(N31)과 나란히 비교(N31F), PO가 확인할 조건.
 * PO는 이 페이지를 보고 채팅으로 답한다(「의견 없음」도 답). 카드마다 data-card를 달아 둔다 (7단계: 카드 댓글)
 */
function sprintReviewBody(root: string, sprint: string, features: string[], events: LedgerEvent[]): string {
  const product = readProduct(root);
  const conds = product?.conditions ?? [];
  const progress = events.filter((e): e is Extract<LedgerEvent, { type: "progress" }> => e.type === "progress");
  const mine = progress.filter((p) => p.sprint === sprint).at(-1);
  const everFilled = new Set(progress.filter((p) => p.sprint !== sprint).flatMap((p) => p.filled));
  const latest = latestVerdicts(events);
  const links = conditionLinks(root);
  const reqText = new Map(allRequirements(root).map((x) => [x.req.id, { text: stripTags(x.req.text), feature: x.feature }]));
  const verify = readVerify(root, sprint);
  const demo = readDemo(root, sprint);
  const side = readSide(root, sprint);
  const sp = readSprint(root);
  const filledNow = new Set(mine?.filled ?? []);
  const fills = new Set(poFills(events));
  const linkedTo = (pid: string) => [...links].filter(([, ps]) => ps.includes(pid)).map(([r]) => r).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const reqChip = (r: string) => {
    const v = latest.get(r);
    return `<span class="id id-R ${v === true ? "v-ok" : v === false ? "v-no" : "v-none"}" title="${v === true ? "검증됨" : v === false ? "안 됨" : "아직 판정 없음"}">${esc(r)}${v === true ? " ✓" : v === false ? " ✗" : ""}</span>`;
  };

  // 완성 조건 카드
  const condCards = conds
    .map((c) => {
      const rs = linkedTo(c.id);
      const filled = filledNow.has(c.id);
      const state = filled ? ["ok", "채움"] : c.method === "PO" ? ["po", fills.has(c.id) ? "채움" : "PO 확인을 기다림"] : everFilled.has(c.id) ? ["lost", "다시 못 채움"] : ["no", "아직 못 채움"];
      const foot = c.method === "PO" ? "PO가 써 보고 정합니다" : rs.length ? `이어진 요구사항 ${rs.map(reqChip).join("")}` : '<span class="warn">이어진 요구사항이 아직 없습니다</span>';
      return `<article class="card cond ${c.method === "PO" ? "by-po" : "by-req"} st-${state[0]}" data-card="${esc(c.id)}"><header>${idChip(c.id)}<span class="method">${c.method === "PO" ? "PO가 확인" : "요구사항으로 확인"}</span><span class="state">${state[1]}</span></header><p>${esc(c.text)}</p><footer>${foot}</footer></article>`;
    })
    .join("");
  const dots = conds.map((c) => `<i class="${filledNow.has(c.id) ? "on" : ""}" title="${esc(c.id)}"></i>`).join("");

  // 요구사항 검증 (N32)
  const verdicts = verify?.verdicts ?? [];
  const ok = verdicts.filter((v) => v.verified).length;
  const verdictCards = verdicts
    .map((v) => {
      const ps = (links.get(v.req) ?? []).filter((x) => x !== NO_CONDITION);
      const t = reqText.get(v.req);
      const ev = v.evidence.filter((e) => /^S\d+$/.test(e));
      return `<article class="card verdict ${v.verified ? "v-ok" : "v-no"}" data-card="${esc(v.req)}"><header>${idChip(v.req)}${ps.map(idChip).join("")}<span class="feat">${esc(v.feature)}</span><span class="badge">${v.verified ? "검증됨" : "안 됨"}</span></header><p>${chips(t?.text ?? "")}</p><p class="why">${chips(v.why)}</p>${ev.length ? `<footer>근거 ${ev.map(idChip).join("")}</footer>` : ""}</article>`;
    })
    .join("");
  const judged = new Set(verdicts.map((v) => v.req));
  const carried = [...links].filter(([r, ps]) => !judged.has(r) && ps.some((p) => p !== NO_CONDITION) && latest.has(r)).map(([r]) => r).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

  // 시연 (N31)과 나란히 비교 (N31F)
  const items = demo?.items ?? [];
  const scenarioIds = [...new Set(items.map((d) => d.scenario))];
  const passedAll = scenarioIds.filter((id) => items.filter((d) => d.scenario === id).every((d) => d.result === "pass")).length;
  const demoCards = scenarioIds
    .map((id) => {
      const mineItems = items.filter((d) => d.scenario === id);
      const first = mineItems[0];
      const places = mineItems.map((d) => `<span class="place r-${d.result}">${PLACE_WORD[d.place] ?? d.place} ${RESULT_WORD[d.result]}</span>`).join("");
      const sd = side?.items.find((x) => x.scenario === id);
      const sideImg = dataUri(root, sd?.image);
      const shots = sideImg ? [] : mineItems.map((d) => ({ place: d.place, uri: dataUri(root, d.shot) })).filter((x) => x.uri);
      const diffs = sd?.diffs.length ? `<p class="muted">Figma 프레임과 차이: ${sd.diffs.map((d) => `${PLACE_WORD[d.platform]} ${d.percent ?? "?"}%`).join(" · ")}</p>` : "";
      const img = sideImg
        ? `<figure class="side"><img src="${sideImg}" alt="${esc(id)} 나란히 비교"><figcaption>왼쪽부터 ${sd?.frame ? "Figma 프레임, " : ""}${mineItems.filter((d) => d.shot).map((d) => PLACE_WORD[d.place]).join(", ")} 화면</figcaption></figure>${diffs}`
        : shots.map((x) => `<figure class="frame"><img src="${x.uri}" alt="${esc(id)} ${esc(PLACE_WORD[x.place] ?? x.place)} 끝 화면"><figcaption>${esc(PLACE_WORD[x.place] ?? x.place)} 끝 화면</figcaption></figure>`).join("");
      return `<article class="card demo ${mineItems.every((d) => d.result === "pass") ? "v-ok" : "v-no"}" data-card="${esc(id)}"><header>${idChip(id)}${first.reqs.map(idChip).join("")}<b>${esc(first.title)}</b></header><div class="places">${places}</div>${img}</article>`;
    })
    .join("");

  const poWaiting = conds.filter((c) => c.method === "PO" && !filledNow.has(c.id) && !fills.has(c.id));
  const featTags = features.map((f) => `<span class="feat">${esc(f)}</span> ${esc(featureTitle(root, f))}`).join(" · ");
  return `
<section class="goal"><span class="k">이번 스프린트의 목표 · ${esc(sprint)}</span><p>${esc(sp?.id === sprint ? sp.goal : "")}</p><div>${featTags}</div></section>
<section class="stats"><div><b>${filledNow.size} / ${conds.length}</b><span>완성 조건을 채움</span><span class="dots">${dots}</span></div><div><b>${ok}</b><span>요구사항 검증됨</span></div><div><b class="${verdicts.length - ok ? "warn" : ""}">${verdicts.length - ok}</b><span>요구사항 안 됨</span></div><div><b>${passedAll} / ${scenarioIds.length}</b><span>시연한 시나리오 통과</span></div>${mine?.open_bugs ? `<div><b class="warn">${mine.open_bugs}</b><span>열린 버그</span></div>` : ""}</section>
${poWaiting.length ? `<section class="ask"><h2>PO가 확인할 완성 조건 ${poWaiting.length}개</h2><p>써 보시고 채웠다고 보시면 「${poWaiting.map((c) => c.id).join(", ")} 채움」처럼 적어 주세요. 아직이면 적지 않아도 됩니다.</p><ol>${poWaiting.map((c) => `<li>${idChip(c.id)} ${esc(c.text)}</li>`).join("")}</ol></section>` : ""}
<section><h2>완성 조건 진행도</h2><p class="muted">모두 채우면 하네스가 개발을 멈추고 서비스 완성 승인을 받습니다. 요구사항 칩의 ✓는 검증됨, ✗는 안 됨입니다.</p><div class="grid">${condCards}</div></section>
<section><h2>요구사항 검증 ${verdicts.length}개</h2><p class="muted">리뷰 세션이 시연 결과를 스펙과 맞대어 판정했습니다. 판정이 다르다고 보시면 그 요구사항에 대해 적어 주세요.</p><div class="grid">${verdictCards || '<p class="muted">판정한 요구사항이 없습니다.</p>'}</div>${carried.length ? `<p class="muted">앞 스프린트에서 검증되어 이어 가는 요구사항: ${carried.map(reqChip).join(" ")}</p>` : ""}</section>
<section><h2>시연 ${scenarioIds.length}개</h2><p class="muted">${demo?.reused ? "마지막 전체 회귀의 결과를 썼습니다 (그 뒤로 코드가 그대로)." : "이번 스프린트 리뷰에서 시나리오마다 돌린 결과입니다."}</p><div class="grid">${demoCards || '<p class="muted">시연한 시나리오가 없습니다.</p>'}</div></section>
<section class="how"><h2>답하는 법</h2><p>채팅에 고칠 점, 새로 바라는 것, 잘못 동작하는 것을 그대로 적어 주세요. 여럿이면 한 번에 적어도 됩니다. 할 말이 없으면 <b>「의견 없음」</b>이라고 적어 주세요. 다른 분의 의견을 전하실 때는 누구의 말인지 함께 적어 주세요.</p><p>적어 주신 말은 에이전트가 새 요구, 화면 수정, 버그, 의견으로 나눠 다음 스프린트의 스토리로 만듭니다. 다시 적으실 필요는 없고, 다음 스프린트의 검토 페이지에서 승인하거나 보류하시면 됩니다.</p></section>`;
}

/**
 * 서비스 완성 검토 페이지 (N44, 조각 4): 완성 조건을 모두 채웠고 열린 버그가 없을 때만 만든다.
 * 제품 목표, 완성 조건마다 채운 근거, 지나온 스프린트, 이번 회고와 개선 후보. PO가 승인하면 개발을 멈춘다
 */
function doneBody(root: string, sprint: string, events: LedgerEvent[]): string {
  const product = readProduct(root);
  const conds = product?.conditions ?? [];
  const p = sprintProgress(events, sprint);
  const latest = latestVerdicts(events);
  const links = conditionLinks(root);
  const fills = new Set(poFills(events));
  const sprints = sprintOrder(events);
  const filled = new Set(p?.filled ?? []);
  const reqChip = (r: string) => `<span class="id id-R ${latest.get(r) === true ? "v-ok" : latest.get(r) === false ? "v-no" : "v-none"}">${esc(r)}${latest.get(r) === true ? " ✓" : latest.get(r) === false ? " ✗" : ""}</span>`;
  const condCards = conds
    .map((c) => {
      const rs = [...links].filter(([, ps]) => ps.includes(c.id)).map(([r]) => r).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
      const ok = filled.has(c.id);
      const foot = c.method === "PO" ? (fills.has(c.id) ? "PO가 스프린트 리뷰에서 「채움」이라고 했습니다" : "PO 확인을 기다림") : `이어진 요구사항 ${rs.map(reqChip).join("")}`;
      return `<article class="card cond ${c.method === "PO" ? "by-po" : "by-req"} st-${ok ? "ok" : "no"}" data-card="${esc(c.id)}"><header>${idChip(c.id)}<span class="method">${c.method === "PO" ? "PO가 확인" : "요구사항으로 확인"}</span><span class="state">${ok ? "채움" : "못 채움"}</span></header><p>${esc(c.text)}</p><footer>${foot}</footer></article>`;
    })
    .join("");
  const dots = conds.map((c) => `<i class="${filled.has(c.id) ? "on" : ""}" title="${esc(c.id)}"></i>`).join("");
  const lane = sprints
    .map((id, i) => {
      const sp = sprintProgress(events, id);
      return `${i ? '<span class="arrow" aria-hidden="true">→</span>' : ""}<article class="card"><header><b>${esc(id)}</b></header><p>${sp ? `완성 조건 ${sp.filled.length} / ${sp.total}` : "진행도 없음"}</p></article>`;
    })
    .join("");
  const retro = readRetro(root, sprint);
  const evid = (s: string) => esc(s).replace(/\b((?:NR|GR|HR|HU|FB|RV|PK)\d+)\b/g, '<span class="id id-none">$1</span>').replace(/\b([RSTP])(\d+)\b/g, '<span class="id id-$1">$1$2</span>');
  const retroBlocks = RETRO_SECTIONS.filter((x) => x !== IMPROVEMENTS)
    .map((name) => {
      const items = listItems(retro?.get(name));
      return `<div class="card"><h3>${esc(name)}</h3><ul class="reqs">${items.map((l) => `<li>${evid(l)}</li>`).join("") || '<li class="muted">없음</li>'}</ul></div>`;
    })
    .join("");
  const imp = parseImprovements(retro?.get(IMPROVEMENTS));
  const impCards = imp.items.map((i) => `<article class="card"><header><span class="chip">${esc(i.kind)}</span><span class="chip">지표 ${esc(i.metric)}</span></header><p>${esc(i.change)}</p><footer>근거 ${i.evidence.map((x) => `<span class="id id-none">${esc(x)}</span>`).join("")}</footer></article>`).join("");
  return `
<section class="goal"><span class="k">제품 목표</span><p>${esc(product?.goal ?? "")}</p></section>
<section class="stats"><div><b>${filled.size} / ${conds.length}</b><span>완성 조건을 채움</span><span class="dots">${dots}</span></div><div><b>${p?.open_bugs ?? 0}</b><span>열린 버그</span></div><div><b>${sprints.length}</b><span>스프린트</span></div></section>
<section class="ask"><h2>서비스를 완성할까요?</h2><p>완성 조건을 모두 채웠고 열린 버그가 없습니다. 승인하시면 개발을 멈추고 서비스 완성으로 남깁니다. 아직이라고 보시면 무엇이 남았는지 적어 주세요. 다음 스프린트의 스토리로 이어 갑니다.</p></section>
<section><h2>완성 조건 ${conds.length}개</h2><div class="grid">${condCards}</div></section>
<section><h2>지나온 스프린트</h2><div class="lane">${lane}</div></section>
<section><h2>${esc(sprint)} 회고</h2><p class="muted">회고 세션이 하네스가 뽑은 기록(회고 패킷)으로 쓴 것입니다. 회색 칩은 근거 기록의 ID입니다.</p><div class="two">${retroBlocks}</div></section>
<section><h2>개선 후보 ${imp.items.length}개</h2><p class="muted">하네스를 고칠 후보로만 쌓였습니다. 시험을 거친 뒤에만 규칙이 됩니다 (개발 세션은 읽지 않음).</p><div class="grid">${impCards || '<p class="muted">이번 회고의 개선 후보가 없습니다.</p>'}</div></section>
<section class="how"><h2>답하는 법</h2><p>채팅에 <b>「승인」</b>이라고 적어 주시면 서비스 완성입니다. 아직이면 남은 것을 그대로 적어 주세요.</p></section>`;
}

// ---------------------------------------------------------------- 사람 표본 카드 (조각 5 6단계)

/** 표본 카드의 답 칸: 답했으면 답, 아니면 「그대로」와 「고칠 점」 버튼 (아티팩트에서만 켜짐) */
function sampleAnswer(c: SampleCard): string {
  if (c.answer) return `<p class="sample-done">${c.answer.answer === "keep" ? "답: 그대로" : `답: 고칠 점${c.answer.feedback ? ` → 버그 피드백 ${esc(c.answer.feedback)}` : ""}`}</p>`;
  const sm = esc(c.draw.id);
  return `<div class="sample-ans" data-sample="${sm}"><div class="btns"><button type="button" data-sample-send="keep" disabled>그대로</button></div><textarea rows="2" maxlength="1000" placeholder="고칠 점이 있으면 적어 주세요"></textarea><div class="btns"><button type="button" data-sample-send="fix" disabled>고칠 점 보내기</button></div></div>`;
}

/** 표본 자리 N12: 준비 확인을 통과한 기능 (요구사항, 시나리오, 추적 검사, N04 승인 때와 같은지) */
function n12SampleCard(root: string, events: LedgerEvent[], c: SampleCard): string {
  const f = c.draw.target;
  const trace = checkFeatureDir(join(root, "specs", f), root, "auto");
  const pk = events.filter((e): e is Extract<LedgerEvent, { type: "packet" }> => e.type === "packet" && e.boundary === "0-1" && e.feature === f).at(-1);
  const reqs = trace.requirements.map((r) => `<li>${idChip(r.id)} ${chips(stripTags(r.text))}</li>`).join("");
  const errors = trace.issues.filter((i) => i.level === "error").length;
  return `<article class="card sample" data-card="${esc(c.draw.id)}"><header><span class="id id-none">${esc(c.draw.id)}</span><span class="feat">${esc(f)}</span><b>${esc(featureTitle(root, f))}</b>${c.draw.forced ? '<span class="badge always">늘 봄: 기준 변경</span>' : ""}</header><ul class="reqs">${reqs || '<li class="muted">요구사항이 없습니다</li>'}</ul><footer>시나리오 ${trace.scenarios.map((x) => idChip(x.id)).join("") || "없음"}</footer><footer>${errors ? `<span class="warn">추적 검사 오류 ${errors}개</span>` : "추적 검사 통과"} · ${pk ? `N04 승인 때(${esc(pk.id)})와 같음` : "N04 승인 패킷 없음"}</footer>${sampleAnswer(c)}</article>`;
}

/** 작업의 시작(N21)과 완료(N29) 커밋 */
function taskCommits(events: LedgerEvent[], task: string): { from: string | null; to: string | null } {
  const commits = events.filter((e): e is Extract<LedgerEvent, { type: "commit" }> => e.type === "commit" && e.task === task);
  return { from: commits.find((c) => c.node === "N21")?.sha ?? null, to: commits.filter((c) => c.node === "N29").at(-1)?.sha ?? null };
}

const CODE_ONLY = [".", ":(exclude).4dd", ":(exclude)specs"];

/** 표본 자리 N29: 끝낸 작업 (제목, 바뀐 파일·줄, 시나리오 결과, N27 판정, 바뀐 코드) */
function n29SampleCard(root: string, events: LedgerEvent[], sprint: string, c: SampleCard): string {
  const task = c.draw.target;
  const trace = checkProject_(root).find((t) => t.tasks.some((x) => x.id === task));
  const t = trace?.tasks.find((x) => x.id === task);
  const scen = trace ? scenariosForTask(trace, task).map((x) => x.id) : [];
  const demo = (readDemo(root, sprint)?.items ?? []).filter((d) => scen.includes(d.scenario));
  const results = scen.map((id) => {
    const mine = demo.filter((d) => d.scenario === id);
    const ok = mine.length > 0 && mine.every((d) => d.result === "pass");
    return `<span class="id ${ok ? "id-S v-ok" : mine.length ? "v-no" : "id-none"}">${esc(id)}${ok ? " ✓" : mine.length ? " ✗" : ""}</span>`;
  });
  const n27 = events.filter((e): e is Extract<LedgerEvent, { type: "node_end" }> => e.type === "node_end" && e.node === "N27" && e.task === task);
  const n27Word = n27.length ? `N27 리뷰 ${n27.at(-1)!.result === "pass" ? "통과" : "실패"}${n27.length > 1 ? ` (${n27.length}번째 차례)` : ""}` : "N27 리뷰 없음";
  const { from, to } = taskCommits(events, task);
  let stat = "";
  let diff = "";
  if (from && to) {
    try {
      stat = git(root, ["diff", "--shortstat", from, to, "--", ...CODE_ONLY]).trim();
      const full = git(root, ["diff", from, to, "--", ...CODE_ONLY]).split("\n");
      diff = full.slice(0, 300).join("\n") + (full.length > 300 ? `\n… (${full.length - 300}줄 더)` : "");
    } catch {
      stat = "";
    }
  }
  const m = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(stat);
  const statWord = m ? `바뀐 파일 ${m[1]}개 · +${m[2] ?? 0} −${m[3] ?? 0}줄` : "바뀐 코드 없음";
  return `<article class="card sample" data-card="${esc(c.draw.id)}"><header><span class="id id-none">${esc(c.draw.id)}</span>${idChip(task)}${(t?.reqs ?? []).map(idChip).join("")}${c.draw.forced ? '<span class="badge always">늘 봄: 기준 변경</span>' : ""}</header><p>${esc(t?.title ?? task)}</p><footer>${statWord} · ${n27Word}</footer><footer>시나리오 ${results.join("") || "없음"}</footer>${diff ? `<details class="code"><summary>바뀐 코드 보기</summary><pre>${esc(diff)}</pre></details>` : ""}${sampleAnswer(c)}</article>`;
}

/** 표본 칸: 그 페이지에 붙는 표본 자리(N15 ← N12, N33 ← N29)의 카드 */
function sampleSection(root: string, events: LedgerEvent[], sprint: string, page: "N15" | "N33"): string {
  const point = page === "N15" ? "N12" : "N29";
  const cards = sampleCards(events, sprint, point);
  if (!cards.length) return "";
  let rate = 0.5;
  let dev = false;
  try {
    const config = loadConfig(root);
    rate = sampleRate(events, point, sampleSettings(config));
    dev = !!config.dev;
  } catch {
    // 설정을 못 읽어도 카드는 보인다
  }
  const body = cards.map((c) => (point === "N12" ? n12SampleCard(root, events, c) : n29SampleCard(root, events, sprint, c))).join("");
  const what = point === "N12" ? "준비 확인 (N12)" : "작업 완료";
  const lead =
    point === "N12"
      ? "하네스가 추적 검사로 준비를 확인한 기능 가운데 비율로 뽑은 것입니다. 승인과 따로, 카드마다 「그대로」나 「고칠 점」으로 답해 주세요. 고칠 점은 버그가 되어 다음 스프린트에서 그 기능을 다시 엽니다."
      : `CI와 리뷰 세션이 확인하고 끝낸 작업 가운데 비율로 뽑은 것입니다${dev ? " (개발자 칸: 코드가 보여 설정의 개발자도 답할 수 있습니다)" : ""}. 카드마다 「그대로」나 「고칠 점」으로 답해 주세요. 고칠 점은 버그가 되어 다음 스프린트의 스토리가 됩니다.`;
  return `
<section class="samples${dev && point === "N29" ? " dev" : ""}"><h2>${dev && point === "N29" ? "개발자 칸 · " : ""}표본 ${cards.length}개 · ${esc(what)}</h2><p class="muted">${lead} 지금 비율은 ${Math.round(rate * 100)}%이고, 사람이 고친 비율에 따라 바뀝니다. 답하지 않아도 개발은 멈추지 않습니다.</p><div class="grid">${body}</div></section>`;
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
.id-R { color:var(--R); } .id-S { color:var(--S); } .id-T { color:var(--T); } .id-P { color:var(--P); } .id-L { color:var(--accent); } .id-none { color:var(--muted); border-style:dashed; }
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
.ds .swatches, .draft .swatches { display:flex; flex-wrap:wrap; gap:8px; } .draft .sw { width:64px; overflow-wrap:anywhere; text-align:center; font-size:11px; } .sw { display:flex; flex-direction:column; align-items:center; font-size:12px; gap:2px; } .sw i { width:44px; height:44px; border-radius:10px; border:1px solid var(--line); } .sw small { color:var(--muted); }
.chips { display:flex; flex-wrap:wrap; gap:6px; } .chip { font-size:12.5px; border:1px solid var(--line); border-radius:8px; padding:2px 8px; background:var(--surface); }
.lane { display:flex; flex-wrap:wrap; gap:8px; align-items:stretch; } .lane .card { flex: 1 1 200px; } .arrow { align-self:center; color:var(--muted); font-size:18px; }
.feat { display:inline-block; margin-top:8px; font:600 12px/1 ui-monospace, Menlo, monospace; border:1px solid var(--line); border-radius:5px; padding:4px 7px; }
.fhead { margin:18px 0 8px; font-size:15px; display:flex; gap:8px; align-items:center; } .fhead .feat { margin-top:0; }
.dsec.impact { border:1.5px solid var(--human); }
.reopen { background:var(--surface); border:1px solid var(--line); border-left:4px solid var(--P); border-radius:10px; padding:12px 16px; margin-top:16px; } .reopen ul { margin:6px 0 4px; padding-left:18px; } .reopen li { margin:3px 0; }
.id-F { color:var(--P); }
.v-ok { color:inherit; } .id.v-ok { color:var(--ok); } .id.v-no { color:var(--warn); } .id.v-none { color:var(--muted); border-style:dashed; }
.card.v-ok { border-top:3px solid var(--ok); } .card.v-no { border-top:3px solid var(--warn); }
.verdict header, .cond header { justify-content:flex-start; } .verdict .badge, .cond .state { margin-left:auto; font-size:12px; font-weight:700; border-radius:999px; padding:1px 9px; border:1px solid currentColor; }
.verdict.v-ok .badge, .cond.st-ok .state { color:var(--ok); } .verdict.v-no .badge, .cond.st-no .state, .cond.st-lost .state { color:var(--warn); } .cond.st-po .state { color:var(--human); }
.cond.st-ok { border-top-color:var(--ok); } .cond.st-lost { border-top-color:var(--warn); border-style:dashed; }
.why { font-size:14px; } .verdict .feat { margin-top:0; }
.dots { display:flex; gap:4px; margin-top:6px; } .dots i { width:12px; height:12px; border-radius:50%; border:1.5px solid var(--P); } .dots i.on { background:var(--P); }
.places { display:flex; flex-wrap:wrap; gap:4px; } .place { font-size:12px; font-weight:700; border-radius:999px; padding:1px 9px; border:1px solid currentColor; } .place.r-pass { color:var(--ok); } .place.r-fail { color:var(--warn); } .place.r-missing { color:var(--muted); border-style:dashed; }
.side { margin:6px 0 0; } .side img { width:100%; border:1px solid var(--line); border-radius:10px; display:block; } .side figcaption { font-size:12px; color:var(--muted); margin-top:4px; }
.stats b.warn { color:var(--warn); }
.md :is(p, ul, ol, pre) { margin: 4px 0; } .md pre, pre { white-space: pre-wrap; font-size:12.5px; background:var(--bg); border-radius:6px; padding:8px; }
.rv header { justify-content:space-between; } .badge { font-size:12px; font-weight:700; border-radius:999px; padding:1px 9px; }
.rv.ok .badge { color:var(--ok); border:1px solid var(--ok); } .rv.no .badge { color:var(--warn); border:1px solid var(--warn); }
.how { background:var(--surface); border:1.5px solid var(--fg); border-radius:12px; padding:14px 16px; margin-top:28px; } .how h2 { margin-top:0; }
.warn { color:var(--warn); } .muted { color:var(--muted); font-size:13px; }
details.src { margin-top:28px; } details.src pre { max-height: 420px; overflow:auto; }
footer.stamp { margin-top:28px; color:var(--muted); font-size:12px; }
.answer { background:var(--surface); border:1.5px solid var(--accent); border-radius:12px; padding:14px 16px; margin-top:28px; display:flex; flex-direction:column; gap:8px; } .answer h2 { margin:0; } .answer.off { border-style:dashed; border-color:var(--line); }
.answer .btns { display:flex; flex-wrap:wrap; gap:8px; } .answer button, .card .cmt { font:inherit; border-radius:10px; border:1.5px solid var(--accent); background:var(--surface); color:var(--accent); padding:10px 16px; min-height:44px; cursor:pointer; }
.answer button.primary { background:var(--accent); color:var(--bg); font-weight:700; } .answer button:disabled { opacity:.45; cursor:default; }
.answer textarea { font:inherit; width:100%; border:1px solid var(--line); border-radius:10px; padding:8px 10px; background:var(--bg); color:var(--fg); resize:vertical; } .answer label { font-size:13px; font-weight:700; color:var(--muted); }
.card .cmt { align-self:flex-start; padding:6px 14px; min-height:40px; font-size:13px; border-width:1px; }
.samples { background:var(--surface); border:1.5px dashed var(--human); border-radius:12px; padding:2px 14px 14px; margin-top:20px; } .samples h2 { color:var(--human); }
.card.sample { border-top:3px solid var(--human); } .sample .badge.always { margin-left:auto; color:var(--human); border:1px solid var(--human); }
.sample-ans { display:flex; flex-direction:column; gap:6px; border-top:1px dashed var(--line); padding-top:8px; } .sample-ans button { font:inherit; border-radius:10px; border:1.5px solid var(--human); background:var(--surface); color:var(--human); padding:8px 14px; min-height:44px; cursor:pointer; } .sample-ans button:disabled { opacity:.45; cursor:default; }
.sample-ans textarea { font:inherit; width:100%; border:1px solid var(--line); border-radius:10px; padding:6px 8px; background:var(--bg); color:var(--fg); resize:vertical; } .sample-done { font-weight:700; color:var(--human); }
details.code pre { max-height:320px; overflow:auto; font-size:12px; }
.brand { background:var(--surface); border:1px solid var(--line); border-left:4px solid var(--P); border-radius:10px; padding:12px 16px; margin-top:16px; } .brand h2 { margin-top:0; } details.brand summary { cursor:pointer; display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.feels { display:flex; flex-wrap:wrap; gap:6px; margin:6px 0; } .feel { font-weight:700; color:var(--P); border:1.5px solid var(--P); border-radius:999px; padding:2px 12px; }
.brow { display:grid; grid-template-columns: minmax(0, 6.5em) minmax(0, 1fr); gap:8px; font-size:14px; margin:3px 0; } .brow b { color:var(--muted); font-size:13px; }
.refs { display:grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 150px), 1fr)); gap:10px; margin-top:10px; } .ref { margin:0; position:relative; display:flex; flex-direction:column; gap:4px; } .ref img { width:100%; border:1px solid var(--line); border-radius:10px; display:block; } .ref.main img { border:3px solid var(--P); } .ref figcaption { font-size:12.5px; } .ref figcaption b { color:var(--P); }
.mainbadge, .refno { align-self:flex-start; font-size:12px; font-weight:700; border-radius:999px; padding:1px 9px; } .mainbadge { background:var(--P); color:var(--surface); } .refno { color:var(--muted); border:1px solid var(--line); }
.sev { display:inline-block; font: 700 11.5px/1.4 ui-monospace, Menlo, monospace; border-radius:4px; padding:0 6px; white-space:nowrap; } .sev-p0 { background:var(--warn); color:var(--surface); } .sev-p1 { color:var(--warn); border:1px solid var(--warn); } .sev-p2 { color:var(--human); background:var(--human-bg); } .sev-p3 { color:var(--muted); border:1px solid var(--line); }
.scorebar { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin:8px 0; } .sevn { font-size:13px; } .score { font-size:13px; border:1px solid var(--line); border-radius:999px; padding:2px 10px; } .score b { font-size:16px; } .score.good { color:var(--ok); border-color:var(--ok); } .score.bad { color:var(--warn); border-color:var(--warn); }
.notes { margin:4px 0 0; padding-left:0; list-style:none; display:flex; flex-direction:column; gap:4px; font-size:13px; } .dreview { background:var(--surface); border:1px solid var(--line); border-radius:10px; padding:2px 16px 12px; margin-top:16px; }
.why { background:var(--bg); border-radius:8px; padding:8px 10px; margin:8px 0; } .frame.sample { max-width:280px; }
.drafts-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); } .card.draft { border-top:4px solid var(--P); } .card.draft.picked { border:2px solid var(--P); border-top-width:4px; }
.dl { font: 700 14px/1 ui-monospace, Menlo, monospace; background:var(--P); color:var(--surface); border-radius:6px; padding:4px 8px; } .pickbadge { margin-left:auto; font-size:12px; font-weight:700; color:var(--P); border:1.5px solid var(--P); border-radius:999px; padding:1px 9px; }
.card.draft .why { font-size:14px; } .pickbadge.chosen { background:var(--human-bg); color:var(--human); border-color:var(--human); } .pickwhy { font-size:13px; color:var(--P); margin:0; }
.screens { display:grid; grid-template-columns:1fr 1fr; gap:6px; } .screens figure { margin:0; } .screens img { width:100%; border:1px solid var(--line); border-radius:8px; display:block; } .screens figcaption { font-size:12px; color:var(--muted); }
details.mood summary { cursor:pointer; font-size:13px; font-weight:700; color:var(--P); } .typeset { margin:8px 0; display:flex; flex-direction:column; gap:2px; }
.drefs { list-style:none; padding:0; margin:8px 0 0; display:flex; flex-direction:column; gap:8px; } .drefs li { display:grid; grid-template-columns: 64px minmax(0,1fr); gap:8px; font-size:13px; } .drefs img { width:64px; border:1px solid var(--line); border-radius:6px; } .drefs div { display:flex; flex-direction:column; } .drefs small { color:var(--muted); overflow-wrap:anywhere; }
.again { background:var(--surface); border:1.5px dashed var(--P); border-radius:12px; padding:12px 14px; margin-top:12px; display:flex; flex-direction:column; gap:6px; } .again label { font-size:13px; font-weight:700; color:var(--muted); }
.rounds { display:flex; flex-wrap:wrap; gap:8px 14px; font-size:13.5px; margin:4px 0 8px; } .rounds b { color:var(--P); } .closed { background:var(--human-bg); color:var(--human); border-radius:10px; padding:10px 12px; font-weight:700; margin:0 0 8px; }
.vrow { display:flex; flex-direction:column; gap:4px; } .vrow > b { font-size:12px; color:var(--muted); } .vchips { display:flex; flex-wrap:wrap; gap:6px; } .vchip { display:inline-flex; align-items:center; gap:5px; font-size:12px; border:1px solid var(--line); border-radius:999px; padding:3px 9px; background:var(--bg); } .vchip small { color:var(--P); font-weight:700; } .chipsw { width:14px; height:14px; border-radius:4px; border:1px solid var(--line); display:inline-block; } .resem { font-size:13px; color:var(--S); margin:0; font-weight:700; } .fontname { font-size:12px; color:var(--muted); margin:0 0 4px; } .typebox { border:1px solid var(--line); border-radius:10px; padding:10px 12px; } .typebox small { font-size:11px; color:var(--muted); font-family:inherit; }
.drefs li.rlink { align-items:flex-start; grid-template-columns: 104px minmax(0,1fr); } .drefs li.rlink > img { width:104px; } .drefs .vchips { flex-direction:row; flex-wrap:wrap; } .drefs .rfeel li { display:list-item; } .drefs .applied li { grid-template-columns:1fr auto 1fr; } .drefs li.rlink.main { border-left:3px solid var(--P); padding-left:8px; } .rid { font-size:12px; font-weight:700; color:var(--P); } .drefs .rfeel { margin:4px 0; padding-left:16px; font-size:12.5px; } .drefs .rfeel b { color:var(--muted); font-weight:700; margin-right:4px; } .applied { list-style:none; margin:4px 0; padding:0; display:flex; flex-direction:column; gap:4px; } .applied li { display:grid; grid-template-columns:1fr auto 1fr; gap:6px; font-size:12.5px; background:var(--bg); border-radius:8px; padding:6px 8px; } .applied .to { color:var(--P); font-weight:700; } .checks { display:flex; flex-wrap:wrap; gap:4px; margin:4px 0; } .ck { font-size:11.5px; border-radius:6px; padding:2px 6px; } .ck.yes { background:var(--human-bg); color:var(--S); } .ck.no { background:var(--human-bg); color:var(--warn); } .k { font-size:12px; color:var(--muted); }
.card.draft .nlabel { font-size:13px; font-weight:700; color:var(--muted); } .lockwhy { font-size:13px; color:var(--human); margin:0; } .sent { background:var(--surface); border:2px solid var(--human); border-radius:12px; padding:12px 14px; margin-top:12px; } .sent pre { white-space:pre-wrap; overflow-wrap:anywhere; font:inherit; margin:6px 0; }
.card.draft textarea, .again textarea { font:inherit; width:100%; border:1px solid var(--line); border-radius:10px; padding:6px 8px; background:var(--bg); color:var(--fg); }
.card.draft .btns, .again .btns { display:flex; gap:8px; } .card.draft button, .again button { font:inherit; border-radius:10px; border:1.5px solid var(--P); background:var(--surface); color:var(--P); padding:8px 14px; min-height:44px; cursor:pointer; } .card.draft button.primary { background:var(--P); color:var(--surface); font-weight:700; } .card.draft button:disabled, .again button:disabled { opacity:.45; cursor:default; }
@media (max-width: 560px) { .lane { flex-direction:column; } .lane .card { flex-basis:auto; } .arrow { transform: rotate(90deg); } }
`;

/**
 * 시안 버튼 글 (조각 6, 2026-12-04 고침): 어느 버튼이든 카드마다 적은 의견과 전체 의견을 함께 보낸다.
 * 「승인 RV3 · 해시 · 시안 B · A: … / 전체: …」 · 「다듬기 RV3 · 시안 B · B: … / 전체: …」(의견이 없으면 null) · 「다시 RV3 · A: … / C: …」.
 * 페이지 스크립트에 그대로 들어가고, 시험이 같은 글을 parseButtonText로 되읽는다
 */
export const DRAFT_MESSAGE_JS = `function draftMessage(kind, review, ok, letter, notes) {
    const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
    const parts = [];
    for (const k of Object.keys(notes || {}).filter((k) => k !== "all").sort()) { const v = clean(notes[k]); if (v) parts.push(k + ": " + v); }
    const all = clean((notes || {}).all);
    if (all) parts.push("전체: " + all);
    const body = parts.join(" / ");
    if (kind === "approve") return ok + " · 시안 " + letter + (body ? " · " + body : "");
    if (kind === "refine") return body ? "다듬기 " + review + " · 시안 " + letter + " · " + body : null;
    return "다시 " + review + " · " + body;
  }`;

/**
 * 버튼으로 답하기 (조각 4 7단계). 페이지 맨 아래의 「승인」(스프린트 리뷰는 「의견 없음」) 버튼과 「고칠 점 보내기」 칸이
 * 아티팩트 댓글의 「Claude에게 보내기」로 창구 세션에 글을 보낸다: `승인 RV7 · 해시 8자` · `고칠 점 RV7 · <글>` · `피드백 RV7 · <글>`.
 * 카드마다 「댓글」 버튼은 셸의 댓글 칸을 그 카드에 연다. 창구가 아티팩트를 comments 기능과 함께 게시해야 쓸 수 있고,
 * 쓸 수 없으면(편집 권한 없음, 창구 세션 꺼짐, 아티팩트 밖) 버튼을 끄고 채팅으로 답하라고 알린다
 */
function answerBox(id: string, hash: string, sprintReview: boolean, drafts = false): string {
  const ok = sprintReview ? `피드백 ${id} · 의견 없음` : `승인 ${id} · ${hash.slice(0, 8)}`;
  const fix = sprintReview ? `피드백 ${id} · ` : `고칠 점 ${id} · `;
  return `
<section class="answer" id="answer" data-ok="${esc(ok)}" data-fix="${esc(fix)}" data-review="${esc(id)}">
<h2>버튼으로 답하기</h2>
<p class="muted" data-state>버튼을 준비하는 중입니다. 쓸 수 없으면 채팅으로 답해 주세요.</p>
${drafts ? '<p class="muted">승인은 위 시안 카드의 「이 시안으로 승인」으로 합니다. 제품 목표(목표, 완성 조건)를 고칠 점은 아래에 적어 주세요.</p>' : `<div class="btns"><button type="button" class="primary" data-send="ok" disabled>${sprintReview ? "의견 없음" : "승인"}</button></div>`}
<label for="fix-text">${sprintReview ? "고칠 점, 새로 바라는 것, 잘못 동작하는 것" : "고칠 점"}</label>
<textarea id="fix-text" rows="3" maxlength="1500" placeholder="${sprintReview ? "여럿이면 한 번에 적어도 됩니다" : "무엇을 어떻게 고칠지 적어 주세요"}"></textarea>
<div class="btns"><button type="button" data-send="fix" disabled>${sprintReview ? "보내기" : "고칠 점 보내기"}</button></div>
<p class="muted">카드마다 「댓글」을 누르면 그 카드에 댓글을 달 수 있습니다. 누가 보냈는지는 아티팩트에 남고, 창구가 확인해 옮깁니다.</p>
</section>
<script>
(() => {
  const box = document.getElementById("answer");
  if (!box) return;
  const state = box.querySelector("[data-state]");
  const say = (t) => { state.textContent = t; };
  const btns = [...box.querySelectorAll("button[data-send]")];
  const text = box.querySelector("textarea");
  // 시안 의견: 이 기기에 잠시 보관 (새로 고쳐도 남게). 저장소를 못 쓰면 그냥 넘어간다
  ${DRAFT_MESSAGE_JS}
  const key = "4dd:" + box.dataset.review + ":" + box.dataset.ok + ":";
  const store = (k, v) => { try { if (v === null) localStorage.removeItem(key + k); else localStorage.setItem(key + k, JSON.stringify(v)); } catch (e) {} };
  const load = (k) => { try { const v = localStorage.getItem(key + k); return v ? JSON.parse(v) : null; } catch (e) { return null; } };
  const noteAreas = [...document.querySelectorAll("textarea[data-note]")];
  const readNotes = () => Object.fromEntries(noteAreas.map((a) => [a.dataset.note, a.value]));
  const draftButtons = [...document.querySelectorAll("button[data-draft-send]")];
  const WHAT = { approve: "「이 시안으로 승인」", refine: "「이 시안 다듬기」", again: "「새 시안 3개 다시」" };
  const showSent = (rec) => {
    const s = document.querySelector("[data-sent]");
    if (s) { s.hidden = false; s.querySelector("pre").textContent = rec.text; s.querySelector("p").textContent = new Date(rec.at).toLocaleString() + " · 누른 버튼: " + (WHAT[rec.kind] || "") + (rec.letter && rec.kind !== "again" ? " (시안 " + rec.letter + ")" : ""); }
    const why = (WHAT[rec.kind] || "답") + " 버튼으로 이미 보냈습니다. 하네스가 받아 다음 페이지를 보여 드립니다. 더 할 말은 카드의 「댓글」이나 채팅으로 보내 주세요.";
    document.querySelectorAll("[data-lockwhy]").forEach((p) => { p.hidden = false; p.textContent = why; });
    draftButtons.forEach((x) => { x.disabled = true; x.title = why; });
  };
  const savedNotes = load("notes");
  if (savedNotes) noteAreas.forEach((a) => { if (typeof savedNotes[a.dataset.note] === "string" && !a.value) a.value = savedNotes[a.dataset.note]; });
  noteAreas.forEach((a) => a.addEventListener("input", () => store("notes", readNotes())));
  const sentBefore = load("sent");
  if (sentBefore) showSent(sentBefore);
  const use = window.claude && typeof window.claude.use === "function" ? window.claude.use("comments") : Promise.resolve(null);
  Promise.resolve(use).then(async (c) => {
    if (!c) { box.classList.add("off"); say("이 화면에서는 버튼을 쓸 수 없습니다. 채팅으로 답해 주세요."); return; }
    document.querySelectorAll("[data-card]").forEach((card) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cmt";
      b.textContent = "댓글";
      b.addEventListener("click", () => { c.openComposer({ element: card }).catch(() => {}); });
      card.appendChild(b);
    });
    const why = {
      writers_only: "편집 권한이 있는 PO만 버튼으로 답할 수 있습니다. 카드에 댓글을 남기거나 채팅으로 답해 주세요.",
      no_session: "창구 세션이 꺼져 있어 버튼 글을 받을 수 없습니다. 채팅으로 답해 주세요.",
      off: "이 화면에서는 버튼을 쓸 수 없습니다. 채팅으로 답해 주세요.",
    };
    const can = await c.canSendToClaude().catch(() => "off");
    if (can !== "available") { say(why[can] || why.off); return; }
    btns.forEach((b) => { b.disabled = false; });
    // 시안 (조각 6): 어느 버튼이든 카드마다 적은 의견과 전체 의견을 함께 보낸다 (draftMessage). 보낸 뒤에는 보낸 글을 보이고 버튼을 까닭과 함께 잠근다
    draftButtons.forEach((b) => {
      b.disabled = !!sentBefore;
      b.addEventListener("click", async () => {
        const kind = b.dataset.draftSend;
        const letter = b.dataset.draft || "";
        const text = draftMessage(kind, box.dataset.review, box.dataset.ok, letter, readNotes());
        if (!text) { say("다듬을 점을 시안 카드나 전체 의견에 적어 주세요."); const a = document.querySelector('textarea[data-note="' + letter + '"]'); a && a.focus(); return; }
        draftButtons.forEach((x) => { x.disabled = true; });
        say("보내는 중입니다…");
        try {
          const anchor = await c.anchorFor(b);
          await c.sendToClaude({ anchor, text });
          const rec = { kind, letter, text, at: new Date().toISOString() };
          store("sent", rec);
          store("notes", null);
          showSent(rec);
          say(kind === "approve" ? "시안 " + letter + "로 승인을 보냈습니다." : "보냈습니다. 하네스가 새 시안을 그려 새 페이지로 보여 드립니다.");
        } catch (e) {
          draftButtons.forEach((x) => { x.disabled = false; });
          const code = e && e.code;
          say((code === "consent_required" ? "보내려면 허락이 필요합니다. 다시 누르면 허락을 묻습니다. " : code === "rate_limited" ? "잠시 뒤에 다시 눌러 주세요. " : "보내지 못했습니다. 적은 글은 그대로 있습니다. ") + "채팅으로 보내도 됩니다: " + text);
        }
      });
    });
    // 표본 카드 (조각 5 6단계): 「표본 SM3 RV7 · 그대로」 · 「표본 SM3 RV7 · <고칠 점>」
    document.querySelectorAll(".sample-ans[data-sample]").forEach((ans) => {
      const sb = [...ans.querySelectorAll("button[data-sample-send]")];
      const st = ans.querySelector("textarea");
      sb.forEach((b) => { b.disabled = false; b.addEventListener("click", async () => {
        const fix = b.dataset.sampleSend === "fix";
        const body = fix ? st.value.trim() : "그대로";
        if (!body) { st.focus(); return; }
        sb.forEach((x) => { x.disabled = true; });
        try {
          const anchor = await c.anchorFor(b);
          await c.sendToClaude({ anchor, text: "표본 " + ans.dataset.sample + " " + box.dataset.review + " · " + body });
          ans.innerHTML = '<p class="sample-done">보냈습니다: ' + (fix ? "고칠 점" : "그대로") + '</p>';
        } catch (e) {
          sb.forEach((x) => { x.disabled = false; });
          say("표본 답을 보내지 못했습니다. 채팅으로 답해 주세요.");
        }
      }); });
    });
    say("버튼을 누르면 창구 세션으로 보냅니다. 창구가 확인하고 이 글타래에 답합니다.");
    btns.forEach((b) => b.addEventListener("click", async () => {
      const fix = b.dataset.send === "fix";
      const body = fix ? text.value.trim() : "";
      if (fix && !body) { say("보낼 글을 적어 주세요."); text.focus(); return; }
      btns.forEach((x) => { x.disabled = true; });
      try {
        const anchor = await c.anchorFor(b);
        await c.sendToClaude({ anchor, text: fix ? box.dataset.fix + body : box.dataset.ok });
        if (fix) text.value = "";
        say("보냈습니다. 창구가 받아 옮기고 이 글타래에 답합니다.");
      } catch (e) {
        const code = e && e.code;
        say(code === "consent_required" ? "보내려면 허락이 필요합니다. 다시 누르면 허락을 묻습니다." : code === "rate_limited" ? "잠시 뒤에 다시 눌러 주세요." : code === "claude_unavailable" || code === "forbidden" ? "창구 세션에 보내지 못했습니다. 채팅으로 답해 주세요." : "보내지 못했습니다. 채팅으로 답해 주세요.");
      } finally {
        btns.forEach((x) => { x.disabled = false; });
      }
    }));
  });
})();
</script>`;
}

/** 카드 댓글의 자리: data-card가 있는 카드에 id(card-R4)와 data-comment-target을 단다 (댓글 위치가 카드 ID로 남게) */
function markCards(html: string): string {
  const seen = new Set<string>();
  return html.replace(/data-card="([^"]+)"/g, (m, id: string) => {
    if (seen.has(id)) return `${m} data-comment-target`;
    seen.add(id);
    return `${m} id="card-${id}" data-comment-target`;
  });
}

export function renderReviewPage(input: ReviewPageInput): string {
  const { root, node, feature, id, hash, files, events } = input;
  // 스프린트 리뷰 페이지 (N33, 조각 4): 승인이 아니라 PO의 답을 받는 페이지
  const isLearn = input.page === "learn" && !!input.sprint;
  const isSprintReview = !isLearn && !!node.answer && !!input.sprint;
  // 서비스 완성 검토 (N44, 조각 4)
  const isDone = !isLearn && node.approve?.packet === "done" && !!input.sprint;
  const isProduct = !isSprintReview && !isDone && (node.approve?.packet === "product" || feature === null);
  const name = isLearn ? `${input.sprint} 승격` : isDone ? "서비스 완성" : input.sprint ? `${input.sprint} 스프린트` : feature === null ? "제품 목표" : featureTitle(root, feature);
  // 시안이 있는 제품 목표 검토는 차례가 보이게 (2026-12-04 오너 지시: 차례마다 새 아티팩트)
  const draftPage = isProduct ? draftsForPage(root, events, input.draftRound) : null;
  const chosenRound = /^r(\d+)\//.exec(chosenDraft(events) ?? "")?.[1];
  const closed = !!draftPage && input.draftRound !== undefined && (draftPage.round < (draftsForPage(root, events)?.round ?? Infinity) || String(draftPage.round) === chosenRound);
  const title = draftPage ? `시안 ${draftPage.round}차 · 제품 목표 검토` : `${name} ${isSprintReview ? "리뷰" : "검토"}`;
  const isPlan = node.approve?.packet === "1-2";
  const body = isLearn
    ? learnReviewBody(root, input.sprint!, files)
    : isDone
    ? doneBody(root, input.sprint!, events)
    : isSprintReview
    ? sprintReviewBody(root, input.sprint!, input.features ?? [], events)
    : isProduct
      ? productBody(root, events, input.draftRound)
      : isPlan
        ? n15Body(root, input.features ?? [feature!], events)
        : n04Body(root, feature!, events);
  // 원문 칸에는 글 파일만 (프레임 이미지는 시나리오 카드에 그림으로 들어감. 스프린트 리뷰의 시연·판정 JSON은 카드로 보임)
  const sources = files
    .filter((f) => !/\.(png|jpe?g|webp|json)$/.test(f.path))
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
<div class="meta"><span>${isLearn ? `Stage 4 · N44 승격 검토 (${esc(input.sprint!)} 회고 뒤, 사람이 정할 학습 항목)` : isDone ? `Stage 4 · N44 서비스 완성 승인 (${esc(input.sprint!)} 회고 뒤)` : isSprintReview ? "Stage 3 · N33 스프린트 리뷰 (피드백)" : isProduct ? "Stage 0 · N00 제품 목표와 완성 조건 승인" : isPlan ? "Stage 1 · N15 목표와 백로그 승인" : "Stage 0 · N04 스펙과 시나리오 승인"}</span><span>검토 ${esc(id)}</span><span>해시 ${esc(hash.slice(0, 8))}</span></div>
<h1>${esc(isSprintReview ? `${name} 리뷰` : name)}</h1>
${markCards(body + (input.sprint && !isLearn && !isDone && (isPlan || isSprintReview) ? sampleSection(root, events, input.sprint, isPlan ? "N15" : "N33") : ""))}
${closed ? `<section class="answer" id="answer"><h2>버튼으로 답하기</h2><p class="muted">이 차례는 끝났습니다. 다음 차례 시안 페이지에서 답해 주세요.</p></section>` : answerBox(id, hash, isSprintReview, isProduct && !!readProduct(root)?.brand?.pending && !!draftsForPage(root, events))}
${sources}
<footer class="stamp">이 페이지는 하네스가 파일에서 바로 만들었습니다 (${esc(node.id)} · ${esc(id)} · ${esc(hash.slice(0, 12))}). ${isLearn ? "승인은 이 해시의 제안에만 적용되고, 다음 스프린트를 열 때부터 맥락에 반영됩니다." : isSprintReview ? "답은 이 스프린트의 리뷰에만 적용됩니다." : "승인은 이 해시의 파일에만 적용됩니다."}</footer>
</div>
</body>
</html>
`;
}
