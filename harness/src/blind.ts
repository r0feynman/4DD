// 조각 6: 가린 전후 비교 페이지 (명세 「잘 됐는지 보는 법」, 구현 4단계).
//
// 같은 스토리를 지금 하네스와 새 하네스로 그린 두 시험 프로젝트의 끝 화면을 화면마다 나란히 놓는다. 어느 쪽이 새것인지는 가리고(A·B),
// 좌우는 화면마다 섞는다. 짝(어느 시나리오끼리 같은 화면인가)은 사람이 정한 짝 파일로 받는다: 두 실행의 시나리오 ID와 수가 다를 수 있기 때문이다.
// 어느 쪽이 새것인지는 페이지에 넣지 않고 따로 둔 열쇠 파일에만 남긴다. 오너의 답(버튼 글이나 채팅)을 열쇠로 풀어 새 하네스 쪽을 고른 비율을 낸다.

import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { FRAMES_DIR } from "./design.ts";
import { imageUri } from "./review.ts";

/** 짝 하나: 같은 화면을 그린 두 프로젝트의 시나리오 ID */
export interface BlindPair {
  title: string;
  old: string;
  new: string;
}

export interface BlindSide {
  root: string;
  feature: string;
  harness: string;
}

/** 열쇠 파일: 화면마다 A가 어느 쪽인지 (페이지에는 넣지 않음) */
export interface BlindKey {
  id: string;
  created: string;
  old: BlindSide;
  new: BlindSide;
  pairs: { n: number; title: string; a: "old" | "new"; old: string; new: string }[];
}

export class BlindError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlindError";
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** 짝 파일을 읽는다: [{"title": "로그인 화면 (처음)", "old": "S15", "new": "S16"}, …] */
export function parsePairs(text: string): BlindPair[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new BlindError(`짝 파일을 JSON으로 읽지 못했습니다: ${(e as Error).message}`);
  }
  if (!Array.isArray(raw) || !raw.length) throw new BlindError("짝 파일은 [{title, old, new}] 목록이어야 합니다");
  return raw.map((p, i) => {
    const o = p as Record<string, unknown>;
    if (typeof o.title !== "string" || typeof o.old !== "string" || typeof o.new !== "string" || !/^S\d+$/.test(o.old) || !/^S\d+$/.test(o.new)) {
      throw new BlindError(`짝 ${i + 1}: {"title": "<화면>", "old": "S15", "new": "S16"} 꼴이어야 합니다`);
    }
    return { title: o.title, old: o.old, new: o.new };
  });
}

/** 화면마다 A가 어느 쪽인지 (씨앗으로 정해 다시 만들어도 같음) */
function sideOf(seed: string, n: number): "old" | "new" {
  return createHash("sha256").update(`${seed}:${n}`).digest()[0] % 2 === 0 ? "old" : "new";
}

export interface BlindBuilt {
  html: string;
  key: BlindKey;
}

/** 가린 비교 페이지와 열쇠를 만든다 */
export function buildBlind(o: { id: string; old: BlindSide; new: BlindSide; pairs: BlindPair[]; seed?: string; story?: string }): BlindBuilt {
  const seed = o.seed ?? randomBytes(8).toString("hex");
  const frame = (side: BlindSide, s: string) => {
    const rel = `${FRAMES_DIR}/${s}.png`;
    if (!existsSync(join(side.root, rel))) throw new BlindError(`프레임이 없습니다: ${join(side.root, rel)}`);
    return imageUri(side.root, rel, 1200)!;
  };
  const pairs = o.pairs.map((p, i) => ({ n: i + 1, title: p.title, a: sideOf(seed, i + 1), old: p.old, new: p.new }));
  const cards = pairs
    .map((p) => {
      const left = frame(p.a === "old" ? o.old : o.new, p.a === "old" ? p.old : p.new);
      const right = frame(p.a === "old" ? o.new : o.old, p.a === "old" ? p.new : p.old);
      return `<article class="pair" data-n="${p.n}"><header><span class="n">${p.n}</span><b>${esc(p.title)}</b></header>
<div class="two"><figure><span class="side">A</span><img src="${left}" alt="${p.n}번 A"></figure><figure><span class="side">B</span><img src="${right}" alt="${p.n}번 B"></figure></div>
<div class="pick" role="radiogroup" aria-label="${p.n}번에서 더 나은 쪽"><button type="button" data-pick="A">A가 낫다</button><button type="button" data-pick="B">B가 낫다</button></div></article>`;
    })
    .join("\n");
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>화면 견주기 ${esc(o.id)}</title>
<style>
:root { --bg:#f6f7f9; --surface:#fff; --fg:#17202b; --muted:#5b6675; --line:#dde2e8; --accent:#6b47b8; --ok:#1f7a4d; --warn:#b3261e; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#11161d; --surface:#19212b; --fg:#e7edf4; --muted:#9aa7b6; --line:#2c3846; --accent:#b79cf2; --ok:#5fc795; --warn:#ff8a80; } }
:root[data-theme="dark"] { --bg:#11161d; --surface:#19212b; --fg:#e7edf4; --muted:#9aa7b6; --line:#2c3846; --accent:#b79cf2; --ok:#5fc795; --warn:#ff8a80; }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.6 system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; word-break:keep-all; overflow-wrap:anywhere; }
.wrap { max-width:980px; margin:0 auto; padding:20px 16px 48px; display:flex; flex-direction:column; gap:16px; }
h1 { font-size:24px; margin:0; } .lead { margin:0; } .muted { color:var(--muted); font-size:13px; margin:0; }
.progress { position:sticky; top:0; z-index:2; background:var(--bg); padding:8px 0; display:flex; gap:8px; align-items:center; font-weight:700; }
.dots { display:flex; gap:4px; flex-wrap:wrap; } .dot { width:12px; height:12px; border-radius:50%; border:1.5px solid var(--accent); } .dot.on { background:var(--accent); }
.pair { background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:12px; display:flex; flex-direction:column; gap:10px; }
.pair header { display:flex; gap:8px; align-items:center; } .pair .n { font:700 13px/1 ui-monospace, Menlo, monospace; border:1.5px solid var(--accent); color:var(--accent); border-radius:6px; padding:3px 7px; }
.two { display:grid; grid-template-columns:1fr 1fr; gap:8px; } figure { margin:0; position:relative; } figure img { width:100%; display:block; border:1px solid var(--line); border-radius:10px; cursor:zoom-in; }
.pair.zoom .two { grid-template-columns:1fr; } .pair.zoom figure img { cursor:zoom-out; }
.side { position:absolute; top:6px; left:6px; background:var(--fg); color:var(--bg); font-weight:700; border-radius:6px; padding:0 8px; }
.pick { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
button { font:inherit; min-height:44px; border-radius:10px; border:1.5px solid var(--accent); background:var(--surface); color:var(--accent); padding:8px 12px; cursor:pointer; }
button.on { background:var(--accent); color:var(--surface); font-weight:700; } button:disabled { opacity:.45; cursor:default; }
.answer { background:var(--surface); border:1.5px solid var(--accent); border-radius:12px; padding:14px 16px; display:flex; flex-direction:column; gap:10px; } .answer h2 { margin:0; font-size:18px; }
.overall { display:grid; grid-template-columns:1fr 1fr; gap:8px; } textarea { font:inherit; width:100%; border:1px solid var(--line); border-radius:10px; padding:8px 10px; background:var(--bg); color:var(--fg); }
.send { background:var(--accent); color:var(--surface); font-weight:700; } [data-state] { font-size:13px; color:var(--muted); }
</style>
</head>
<body>
<div class="wrap">
<h1>화면 견주기</h1>
<p class="lead">${o.story ? `같은 스토리 「${esc(o.story)}」의 화면을` : "같은 스토리의 화면을"} 두 방식으로 그렸습니다. 어느 쪽이 어느 방식인지는 가렸고, 화면마다 좌우를 섞었습니다.</p>
<p class="muted">화면마다 더 나은 쪽을 고르고, 맨 아래에서 전체 평가를 골라 보내 주세요. 그림을 누르면 크게 봅니다. 비교 ${esc(o.id)} · 화면 ${pairs.length}개</p>
<div class="progress"><span data-count>0/${pairs.length}</span><div class="dots">${pairs.map((p) => `<span class="dot" data-dot="${p.n}"></span>`).join("")}</div></div>
${cards}
<section class="answer" id="answer" data-id="${esc(o.id)}" data-total="${pairs.length}">
<h2>전체 평가</h2>
<p class="muted">더 나은 쪽 화면들로 하네스를 「완성」이라고 불러도 될 수준인가요?</p>
<div class="overall"><button type="button" data-overall="완성 선언해도 됨">완성 선언해도 됨</button><button type="button" data-overall="아직">아직</button></div>
<label class="muted" for="cmt">한마디 (고르지 않아도 됨)</label>
<textarea id="cmt" rows="2" maxlength="600" placeholder="좋았던 점, 아쉬운 점"></textarea>
<button type="button" class="send" data-send disabled>보내기</button>
<p data-state>버튼을 준비하는 중입니다. 쓸 수 없으면 채팅으로 「1A 2B 3A …, 전체 아직」처럼 보내 주세요.</p>
</section>
</div>
<script>
(() => {
  const box = document.getElementById("answer");
  const total = Number(box.dataset.total);
  const picks = {};
  let overall = "";
  const state = box.querySelector("[data-state]");
  const send = box.querySelector("[data-send]");
  const say = (t) => { state.textContent = t; };
  const refresh = () => {
    const n = Object.keys(picks).length;
    document.querySelector("[data-count]").textContent = n + "/" + total;
    document.querySelectorAll("[data-dot]").forEach((d) => d.classList.toggle("on", !!picks[d.dataset.dot]));
  };
  document.querySelectorAll(".pair").forEach((pair) => {
    pair.querySelectorAll("img").forEach((img) => img.addEventListener("click", () => pair.classList.toggle("zoom")));
    pair.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => {
      picks[pair.dataset.n] = b.dataset.pick;
      pair.querySelectorAll("[data-pick]").forEach((x) => x.classList.toggle("on", x === b));
      refresh();
    }));
  });
  box.querySelectorAll("[data-overall]").forEach((b) => b.addEventListener("click", () => {
    overall = b.dataset.overall;
    box.querySelectorAll("[data-overall]").forEach((x) => x.classList.toggle("on", x === b));
  }));
  const text = () => {
    const list = Object.keys(picks).sort((a, b) => a - b).map((n) => n + picks[n]).join(" ");
    const cmt = box.querySelector("textarea").value.trim();
    return "비교 " + box.dataset.id + " · " + list + " · 전체: " + overall + (cmt ? " · 한마디: " + cmt : "");
  };
  const use = window.claude && typeof window.claude.use === "function" ? window.claude.use("comments") : Promise.resolve(null);
  Promise.resolve(use).then(async (c) => {
    if (!c) { say("이 화면에서는 버튼을 쓸 수 없습니다. 채팅으로 「1A 2B 3A …, 전체 아직」처럼 보내 주세요."); return; }
    const can = await c.canSendToClaude().catch(() => "off");
    if (can !== "available") { say("버튼으로 보낼 수 없습니다. 채팅으로 「1A 2B 3A …, 전체 아직」처럼 보내 주세요."); return; }
    send.disabled = false;
    say("모두 고른 뒤 보내기를 누르면 창구 세션으로 보냅니다.");
    send.addEventListener("click", async () => {
      if (Object.keys(picks).length < total) { say("고르지 않은 화면이 있습니다 (" + Object.keys(picks).length + "/" + total + ")."); return; }
      if (!overall) { say("전체 평가를 골라 주세요."); return; }
      send.disabled = true;
      try {
        const anchor = await c.anchorFor(send);
        await c.sendToClaude({ anchor, text: text() });
        say("보냈습니다. 고맙습니다.");
      } catch (e) {
        send.disabled = false;
        say("보내지 못했습니다. 채팅으로 보내 주세요: " + text());
      }
    });
  });
})();
</script>
</body>
</html>
`;
  const key: BlindKey = { id: o.id, created: new Date().toISOString(), old: o.old, new: o.new, pairs };
  return { html, key };
}

export interface BlindResult {
  picks: { n: number; title: string; picked: "old" | "new" | null }[];
  /** 고른 화면 가운데 새 하네스 쪽 비율 (0~1) */
  newShare: number | null;
  overall: "ready" | "not_yet" | null;
  comment: string;
}

/** 오너의 답(버튼 글 「비교 CMP1 · 1A 2B … · 전체: 아직」이나 채팅 「1A 2B, 전체 아직」)을 열쇠로 푼다 */
export function decodeBlind(key: BlindKey, text: string): BlindResult {
  const body = text.replace(/^비교\s+\S+\s*·\s*/, "");
  const [pickPart, ...rest] = body.split(/전체\s*[:：]?/);
  const found = new Map<number, "A" | "B">();
  for (const m of pickPart.matchAll(/(\d+)\s*[:：.]?\s*([ABab])\b/g)) found.set(Number(m[1]), m[2].toUpperCase() as "A" | "B");
  const picks = key.pairs.map((p) => {
    const ab = found.get(p.n);
    const picked = !ab ? null : ab === "A" ? p.a : p.a === "old" ? "new" : "old";
    return { n: p.n, title: p.title, picked };
  });
  const chosen = picks.filter((p) => p.picked);
  const tail = rest.join(" ");
  const overall = /완성\s*선언\s*해도\s*됨/.test(tail) ? "ready" : /아직/.test(tail) ? "not_yet" : null;
  const comment = (/한마디\s*[:：]\s*(.+)$/.exec(tail)?.[1] ?? "").trim();
  return { picks, newShare: chosen.length ? chosen.filter((p) => p.picked === "new").length / chosen.length : null, overall, comment };
}
