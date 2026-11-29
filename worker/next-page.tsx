// /~/next — the human cut: the retro "We Got Next" landing page for the
// Hypersnap node discovery endpoint (the JSON twin lives at
// /~/next?format=json — engine in next.ts). Static by server-side design:
// the render makes zero upstream fetches, so the page edge-caches
// cleanly, and the only live element ("on the floor now") hydrates
// client-side from the JSON twin — the same discipline as the farcat
// mount (allowlisted fields, textContent only, constant HTML shell).
//
// An homage to the WNBA's 1997 "We Got Next" campaign (Leslie, Lobo,
// Swoopes in black leather: the voice-over is playground law — you
// don't ask the winner for a game, you call next). Not affiliated
// with or endorsed by the WNBA. The metaphor IS the contract: shim's
// cursor is the court queue, every GET calls next, a node checks in.

import { shell } from "./shell.tsx";
import type { SiteChrome } from "./site-chrome.ts";

const YT_1997 = "https://www.youtube.com/watch?v=CMopdmb4y9E";
const REPO = "https://github.com/artlu99/forkcaster_xyz";

/** The visible agent notice — the same two honored request forms the
 * /api/ index and the Link header advertise. Kept one-screen simple:
 * curl-able, copy-able, and identical in words to what the server
 * actually negotiates (negotiatesJson in index.ts). */
const AGENT_NOTICE = `
<div class="wn-agents">
  <strong>Agents:</strong> this page is the human cut. The machine shape is the
  same URL — <code>GET /~/next?format=json</code> (one node) or
  <code>?format=json&amp;n=10</code> (up to ten) — or send
  <code>Accept: application/json</code>. Honored on every request.
  <a href="/~/next?format=json">Take the JSON →</a>
</div>`;

const SAMPLE_JSON = `{
  "node": "https://sizzle.onchain.cooking"
}`;

/** The live mount + hydration script. The HTML is constant (cacheable),
 * the floor fills from /next?format=json. Every rendered value passes an
 * allowlist and lands via textContent — never innerHTML. */
function floorMountHtml(): string {
	return `<div id="wn-floor" class="wn-floor"></div>
<script>
(function () {
  var mount = document.getElementById("wn-floor");
  if (!mount || mount.firstChild) return;
  fetch("/~/next?format=json").then(function (res) {
    return res.ok ? res.json() : null;
  }).then(function (data) {
    if (!mount) return;
    var raw = data && typeof data.node === "string" ? data.node : "";
    var url;
    try { url = new URL(raw); } catch (e) { url = null; }
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.search || url.hash) {
      mount.textContent = "Nobody on the floor right now — every handout missed. Call again.";
      return;
    }
    var head = document.createElement("p");
    head.className = "wn-floor-head";
    head.textContent = "Up next, straight from the fleet's cursors:";
    mount.appendChild(head);
    var code = document.createElement("code");
    code.textContent = raw;
    mount.appendChild(code);
    if (typeof data.generatedAt === "string") {
      var meta = document.createElement("p");
      meta.className = "wn-floor-meta";
      meta.textContent = "Handed out at " + data.generatedAt + " · fresh every request (no-store)";
      mount.appendChild(meta);
    }
  }).catch(function () {});
})();
</script>`;
}

export function renderNextHtml(options: {
	canonicalUrl?: string;
	chrome?: SiteChrome;
} = {}): string {
	const body = `
<style>
@import url("https://fonts.googleapis.com/css2?family=Anton&family=IBM+Plex+Mono:wght@400;600&display=swap");
.wn {
  --wn-orange: #f2541b;
  --wn-hot: #ff7a1f;
  --wn-teal: #2fb7a9;
  --wn-gold: #ffd23f;
  --wn-paper: #f2ecdd;
  --wn-dim: #cfc8b4;
  --wn-ink: #0b0b0d;
  --wn-panel: #141417;
  --wn-navy: #1d2a52;
  margin: 0 -20px;
  background:
    repeating-linear-gradient(115deg, transparent 0 26px, rgba(242,84,27,.05) 26px 28px),
    radial-gradient(120% 60% at 50% 0%, #1a1a20 0%, var(--wn-ink) 60%);
  color: var(--wn-paper);
  padding: 0 20px;
  font-family: system-ui, "Segoe UI", Roboto, sans-serif;
}
.wn * { box-sizing: border-box; }
.wn code, .wn pre {
  font-family: "IBM Plex Mono", ui-monospace, monospace;
}
.wn a { color: var(--wn-hot); }

/* ticker */
.wn-ticker {
  margin: 0 -20px; padding: 7px 0;
  background: var(--wn-orange); color: var(--wn-ink);
  font-family: "IBM Plex Mono", ui-monospace, monospace;
  font-size: 12px; font-weight: 600;
  white-space: nowrap; overflow: hidden;
}
.wn-ticker span { display: inline-block; padding-left: 100%; animation: wn-crawl 30s linear infinite; }
@keyframes wn-crawl { to { transform: translateX(-100%); } }
@media (prefers-reduced-motion: reduce) { .wn-ticker span { animation: none; padding-left: 0; } }

/* agent notice — the contract, in words, both ends of the page */
.wn-agents {
  border: 2px solid var(--wn-teal); background: rgba(47,183,169,.12);
  padding: 12px 16px; margin: 26px 0 0;
  font-size: 14px; line-height: 1.6;
}
.wn-agents code { font-size: 13px; background: #000; color: var(--wn-hot); padding: 1px 6px; border: 1px solid #333; }

/* hero */
.wn-hero { text-align: center; padding: 44px 0 52px; }
.wn-eyebrow {
  display: inline-block; transform: rotate(-1.5deg);
  font-family: "IBM Plex Mono", ui-monospace, monospace;
  font-size: 11px; font-weight: 600; letter-spacing: 3px; text-transform: uppercase;
  color: var(--wn-ink); background: var(--wn-teal);
  border: 2px solid #000; box-shadow: 4px 4px 0 #000;
  padding: 5px 12px; margin-bottom: 26px;
}
.wn-h1 {
  margin: 0;
  font-family: Anton, Impact, "Arial Black", sans-serif;
  font-weight: 400; font-size: clamp(56px, 16vw, 120px);
  line-height: .95; letter-spacing: 1px; text-transform: uppercase;
  color: var(--wn-paper);
  text-shadow: 5px 5px 0 var(--wn-orange), 10px 10px 0 rgba(0,0,0,.85);
}
.wn-h1 .wn-got { color: var(--wn-orange); text-shadow: 5px 5px 0 var(--wn-paper), 10px 10px 0 rgba(0,0,0,.85); }
.wn-tagline { max-width: 560px; margin: 28px auto 0; font-size: 17px; font-weight: 600; line-height: 1.55; }
.wn-tagline b { color: var(--wn-hot); }
.wn-ctas { margin-top: 32px; display: flex; gap: 14px; justify-content: center; flex-wrap: wrap; }
.wn-btn {
  display: inline-block; text-decoration: none;
  font-family: Anton, Impact, "Arial Black", sans-serif;
  font-size: 15px; letter-spacing: 1.5px; text-transform: uppercase;
  padding: 12px 20px; border: 3px solid var(--wn-paper);
  box-shadow: 6px 6px 0 #000; transition: transform .12s ease, box-shadow .12s ease;
}
.wn-btn:hover { transform: translate(-2px,-2px); box-shadow: 8px 8px 0 #000; }
.wn-btn:active { transform: translate(4px,4px); box-shadow: 2px 2px 0 #000; }
.wn-btn-orange { background: var(--wn-orange); color: var(--wn-ink); }
.wn-btn-ghost { background: var(--wn-panel); color: var(--wn-paper); }

/* sections */
.wn h2 {
  font-family: Anton, Impact, "Arial Black", sans-serif; font-weight: 400;
  font-size: clamp(30px, 8vw, 44px); line-height: 1; letter-spacing: 1px;
  text-transform: uppercase; margin: 0 0 18px;
}
.wn h2 span { color: var(--wn-orange); }
.wn section { border-top: 3px solid var(--wn-paper); padding: 44px 0; }
.wn .wn-kicker { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11px; font-weight: 600; letter-spacing: 3px; color: var(--wn-teal); text-transform: uppercase; margin: 0 0 10px; }
.wn p { margin: 0 0 10px; font-size: 15px; line-height: 1.65; color: var(--wn-dim); }
.wn p b, .wn strong { color: var(--wn-paper); }
.wn p em { color: var(--wn-hot); font-style: normal; font-weight: 600; }
.wn p code { font-size: .92em; background: #000; color: var(--wn-hot); padding: 1px 6px; border: 1px solid #333; }

/* the spot */
.wn-trio { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 18px; }
.wn-jersey { border: 2px solid var(--wn-paper); background: var(--wn-navy); text-align: center; padding: 12px 6px; box-shadow: 4px 4px 0 #000; }
.wn-jersey .no { font-family: Anton, Impact, sans-serif; font-size: 34px; color: var(--wn-orange); line-height: 1; }
.wn-jersey .who { font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; margin-top: 6px; color: var(--wn-paper); }
.wn-jersey .team { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 10px; color: var(--wn-dim); margin-top: 3px; }
@media (max-width: 560px) { .wn-trio { grid-template-columns: 1fr; } }
.wn-reel {
  border: 3px solid var(--wn-paper); box-shadow: 6px 6px 0 #000;
  background: #000; padding: 12px; margin-top: 20px; position: relative;
}
.wn-reel::before {
  content: "● REC"; position: absolute; top: -12px; right: 12px;
  font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11px; font-weight: 600;
  background: var(--wn-orange); color: var(--wn-ink); border: 2px solid #000; padding: 2px 9px; transform: rotate(2deg);
}
.wn-screen {
  border: 2px solid #333; aspect-ratio: 16 / 9; display: grid; place-items: center;
  text-align: center; padding: 14px; position: relative; overflow: hidden;
  background: linear-gradient(180deg, #16161c 0%, #08080a 100%);
}
.wn-screen::after { content: ""; position: absolute; inset: 0; background: repeating-linear-gradient(0deg, rgba(255,255,255,.05) 0 1px, transparent 1px 4px); pointer-events: none; }
.wn-screen .line { font-family: Anton, Impact, sans-serif; font-size: clamp(20px, 6vw, 30px); color: var(--wn-paper); text-transform: uppercase; }
.wn-screen .sub { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11px; color: var(--wn-dim); margin-top: 8px; line-height: 1.6; position: relative; }

/* the call */
.wn-urlbar {
  display: flex; align-items: center; gap: 10px;
  border: 3px solid var(--wn-paper); box-shadow: 6px 6px 0 #000; background: #000;
  padding: 12px 14px; margin: 22px 0; overflow-x: auto;
}
.wn-verb { font-size: 12px; font-weight: 600; background: var(--wn-teal); color: var(--wn-ink); padding: 3px 9px; border: 2px solid #000; white-space: nowrap; }
.wn-url { font-size: 14px; color: var(--wn-paper); white-space: nowrap; }
.wn-url b { color: var(--wn-hot); }
.wn-code {
  background: #000; border: 3px solid var(--wn-paper); box-shadow: 6px 6px 0 #000;
  padding: 16px 18px; overflow-x: auto; margin: 0 0 14px;
  font-size: 12.5px; line-height: 1.7; color: var(--wn-paper);
}
.wn-code .k { color: var(--wn-teal); }
.wn-code .s { color: var(--wn-hot); }
.wn-code .n { color: var(--wn-gold); }
.wn-code .c { color: #777; }

/* live floor */
.wn-floor {
  border: 2px dashed var(--wn-teal); background: rgba(47,183,169,.07);
  padding: 14px 16px; min-height: 52px;
}
.wn-floor:empty::after { content: "Checking who's on the floor…"; color: var(--wn-dim); font-size: 13px; }
.wn-floor-head { margin: 0 0 8px; font-weight: 700; color: var(--wn-paper); }
.wn-floor ul { margin: 0; padding-left: 4px; list-style: none; }
.wn-floor li { margin: 4px 0; font-size: 13.5px; color: var(--wn-dim); }
.wn-floor code { background: #000; color: var(--wn-hot); padding: 1px 6px; border: 1px solid #333; }
.wn-floor-src { color: var(--wn-teal); font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11.5px; }
.wn-floor-meta { margin: 8px 0 0; font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11px; color: var(--wn-dim); }

/* house rules */
.wn-rules { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 20px; }
@media (max-width: 560px) { .wn-rules { grid-template-columns: 1fr; } }
.wn-rule { border: 3px solid var(--wn-paper); background: var(--wn-panel); box-shadow: 6px 6px 0 #000; padding: 16px; }
.wn-rule .rn {
  display: inline-block; font-family: Anton, Impact, sans-serif; font-size: 20px;
  color: var(--wn-ink); background: var(--wn-orange); padding: 1px 10px;
  border: 2px solid #000; transform: rotate(-2deg); margin-bottom: 10px; box-shadow: 3px 3px 0 #000;
}
.wn-rule h3 { font-family: Anton, Impact, sans-serif; font-weight: 400; font-size: 16px; letter-spacing: 1px; text-transform: uppercase; margin: 0 0 6px; color: var(--wn-paper); }
.wn-rule p { margin: 0; font-size: 13.5px; }
.wn-rule code { font-size: .9em; background: #000; color: var(--wn-hot); padding: 1px 5px; border: 1px solid #333; }

/* roster */
.wn-roster { display: grid; grid-template-columns: 1fr; gap: 16px; margin-top: 20px; }
.wn-card { border: 3px solid var(--wn-paper); box-shadow: 6px 6px 0 #000; background: var(--wn-panel); padding: 16px 18px; transform: rotate(-.5deg); }
.wn-card:nth-child(2) { transform: rotate(.6deg); }
.wn-card:nth-child(3) { transform: rotate(-.4deg); }
.wn-card .seat { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 10px; letter-spacing: 2px; color: var(--wn-teal); text-transform: uppercase; }
.wn-card .host { font-family: Anton, Impact, sans-serif; font-size: 17px; margin: 5px 0 10px; color: var(--wn-paper); word-break: break-all; }
.wn-chip { display: inline-block; font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11px; font-weight: 600; padding: 3px 9px; border: 2px solid #000; letter-spacing: 1px; text-transform: uppercase; }
.wn-chip-ok { background: var(--wn-teal); color: var(--wn-ink); }
.wn-chip-warn { background: var(--wn-gold); color: var(--wn-ink); }
.wn-chip-out { background: var(--wn-orange); color: var(--wn-ink); }
.wn-card .note { margin: 10px 0 0; font-size: 13px; }
.wn-card .obs { margin: 8px 0 0; font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11px; line-height: 1.7; color: var(--wn-dim); }
.wn-card .obs b { color: var(--wn-paper); }

/* scoreboard */
.wn-board { border: 3px solid var(--wn-paper); box-shadow: 6px 6px 0 #000; background: var(--wn-navy); margin-top: 22px; }
.wn-board .head { font-family: Anton, Impact, sans-serif; font-size: 14px; letter-spacing: 2px; text-transform: uppercase; text-align: center; background: #000; color: var(--wn-paper); border-bottom: 3px solid var(--wn-paper); padding: 8px; }
.wn-board table { width: 100%; border-collapse: collapse; }
.wn-board td { padding: 12px 14px; border-bottom: 2px solid rgba(242,236,221,.15); font-size: 13.5px; color: var(--wn-dim); line-height: 1.5; vertical-align: middle; }
.wn-board tr:last-child td { border-bottom: 0; }
.wn-code-chip { font-family: Anton, Impact, sans-serif; font-size: 22px; width: 72px; text-align: center; color: var(--wn-ink); }
.wn-c200 { background: var(--wn-teal); }
.wn-c502 { background: var(--wn-gold); }
.wn-c503 { background: var(--wn-orange); }
.wn-c400 { background: var(--wn-paper); }
.wn-board code { font-size: .9em; background: #000; color: var(--wn-hot); padding: 1px 5px; border: 1px solid #333; }

/* final call */
.wn-final { text-align: center; padding: 52px 0; }
.wn-final h2 { font-size: clamp(38px, 10vw, 64px); }
.wn-bottom-agents { border-top: 3px solid var(--wn-paper); padding: 22px 0 40px; font-size: 13px; color: var(--wn-dim); }
.wn-bottom-agents code { background: #000; color: var(--wn-hot); padding: 1px 6px; border: 1px solid #333; }
</style>
<div class="wn">

<div class="wn-ticker" aria-hidden="true"><span>★ WE GOT NEXT ★ GET /~/NEXT?FORMAT=JSON ★ THE NEXT NODE IS YOURS ★ SHIM FLEET · EVERY SOURCE, EVERY CURSOR ★ CACHE-CONTROL: NO-STORE ★ WINNERS STAY ON — CALLERS CALL NEXT ★ 1997 → 2026 ★ THE COURT NEVER CLOSES ★</span></div>

${AGENT_NOTICE}

<div class="wn-hero">
  <p class="wn-eyebrow">Forkcaster presents · a node discovery jam</p>
  <h1 class="wn-h1">We <span class="wn-got">Got</span> Next</h1>
  <p class="wn-tagline">On the playground, you don't ask the winner for a game — <b>you call next.</b> The Hypersnap nodes are lined up on the sideline. <b>One GET, and the next one's yours.</b></p>
  <div class="wn-ctas">
    <a class="wn-btn wn-btn-orange" href="/~/next?format=json">Call next · /~/next?format=json</a>
    <a class="wn-btn wn-btn-ghost" href="${YT_1997}">▶ The 1997 spot</a>
  </div>
</div>

<section>
  <p class="wn-kicker">The inspiration</p>
  <h2>The <span>Spot</span></h2>
  <p>Spring 1997, on the NBA playoff airwaves: three faces of the inaugural season — <b>Lisa Leslie</b>, <b>Rebecca Lobo</b>, and <b>Sheryl Swoopes</b> — stride down a city street in black leather jackets, and the voice-over drops the league's first slogan: <em>"We Got Next."</em> Playground law: winners stay on; you claim what's coming. Weeks later the WNBA tipped off its first game — June 21, 1997, Liberty at Sparks.</p>
  <p>Our endpoint runs the same law for <b>Hypersnap nodes</b>. A shim's <code>/hypersnap/next</code> cursor is the court queue: every GET calls next, a node checks in, the game goes on. <em>We just keep the lineup.</em></p>
  <div class="wn-trio">
    <div class="wn-jersey"><div class="no">9</div><div class="who">Lisa Leslie</div><div class="team">LA SPARKS · C</div></div>
    <div class="wn-jersey"><div class="no">6</div><div class="who">Rebecca Lobo</div><div class="team">NY LIBERTY · F</div></div>
    <div class="wn-jersey"><div class="no">7</div><div class="who">Sheryl Swoopes</div><div class="team">HOUSTON COMETS · F</div></div>
  </div>
  <div class="wn-reel" role="img" aria-label="Stylized film slate of the 1997 We Got Next commercial">
    <div class="wn-screen">
      <div>
        <div class="line">"We Got Next."</div>
        <p class="sub">1997 · inaugural season launch spot<br />aired on NBA playoff broadcasts<br />black leather jackets · city street · one line</p>
      </div>
    </div>
  </div>
</section>

<section>
  <p class="wn-kicker">The endpoint</p>
  <h2>The <span>Call</span></h2>
  <p><code>GET /~/next?format=json</code> races every shim in the fleet and answers one question: <em>which node is up next?</em> One call, one node — shim's own contract, fleet-sourced. Need a short list for your own failover? Same URL with <code>?n=2..10</code> returns <code>{"nodes":[…]}</code> — one native plural handout per fleet member, first valid wins. Take a base, append <code>/v1/…</code> or <code>/v2/…</code>, run your own offense — discovery here, chain reads on the node. <em>Free agency, not a proxy.</em></p>
  <div class="wn-urlbar"><span class="wn-verb">GET</span><span class="wn-url">https://forkcaster.xyz<b>/~/next?format=json</b></span></div>
  <pre class="wn-code"><span class="c">// one GET, one node — the fleet's cursors are the load balancer</span>
${SAMPLE_JSON}</pre>
  ${floorMountHtml()}
</section>

<section>
  <p class="wn-kicker">Semantics</p>
  <h2>House <span>Rules</span></h2>
  <p>Every rule below was earned the hard way — by the fleet living it.</p>
  <div class="wn-rules">
    <div class="wn-rule"><span class="rn">1</span><h3>The floor is the fleet</h3><p>Every shim in the fleet gets asked — not one host. Each member keeps its own pool and its own cursor, so successive answers rotate across the whole network. No single host decides, and no single node gets slammed.</p></div>
    <div class="wn-rule"><span class="rn">2</span><h3>One call, one node</h3><p>The default ask is singular — no picking from a menu with no context. Every call races all the fleet's cursors at once, one GET each, and network jitter decides whose handout lands. Successive calls land on different pools; <em>the fleet is the load balancer.</em> <code>?n=K</code> is the same race over shim's native plural — a short failover list, not a chooser UI.</p></div>
    <div class="wn-rule"><span class="rn">3</span><h3>Nobody holds the clock</h3><p>Per-GET timeout ~3.5s, all sources raced in parallel. A slow source times out and sits down — it never sets the endpoint's latency for everyone else.</p></div>
    <div class="wn-rule"><span class="rn">4</span><h3>Junk don't count</h3><p>Plain-text <code>NOT_FOUND</code>, a Cloudflare 502 page, non-JSON bodies, pre-endpoint shims: a per-source failure, never a verdict. A member mid-update is fleet vocabulary, not an outage.</p></div>
    <div class="wn-rule"><span class="rn">5</span><h3>Clean the ball</h3><p>Handouts are validated like shim validates its own pool: <code>http(s)://</code> bases only (IP:port and plain http are the real shape), trailing slashes stripped, query/fragment rejected. Plural lists keep order and drop exact duplicate strings after that cleanup — no host-keying, no case-fold.</p></div>
    <div class="wn-rule"><span class="rn">6</span><h3>No stashing the rock</h3><p><code>Cache-Control: no-store</code>, same as upstream. Caching would pin every caller to the same lineup for the TTL — the cursor exists to spread the load. Fresh handouts, every possession.</p></div>
  </div>
</section>

<section>
  <p class="wn-kicker">Starting five — well, three</p>
  <h2>The <span>Roster</span></h2>
  <p>Sources, as observed on probe day (Nov 28 2026). A missing member is a bench stat, never a forfeit — the live floor above is who actually answered on this render's neighbor request.</p>
  <div class="wn-roster">
    <div class="wn-card">
      <div class="seat">Seat · lead</div>
      <div class="host">shim.artlu.xyz</div>
      <span class="wn-chip wn-chip-out">Timeout</span>
      <p class="note">DNP — coach's decision (mid-update at probe time). The 3.5s raced timeout exists because of exactly this row.</p>
      <p class="obs">GET /hypersnap/next → <b>8s hang, twice</b></p>
    </div>
    <div class="wn-card">
      <div class="seat">Seat · wing</div>
      <div class="host">shim-potato.artlu.xyz</div>
      <span class="wn-chip wn-chip-ok">In the game</span>
      <p class="note">The reference source — hands out IP:port and hostname nodes, http and https, rotating every call.</p>
      <p class="obs"><b>http://57.128.192.193:3381</b><br /><b>http://162.19.240.67:3381</b><br /><b>https://sizzle.onchain.cooking</b></p>
    </div>
    <div class="wn-card">
      <div class="seat">Seat · bench</div>
      <div class="host">shim-potato-2.artlu.xyz</div>
      <span class="wn-chip wn-chip-ok">In the game</span>
      <p class="note">Its own re-deploy landed after probe day — the route now answers here with fresh handouts. The plain-text <code>NOT_FOUND</code> and Cloudflare 502 pages of probe morning are history; either way, a member mid-update is fleet vocabulary, never fatal.</p>
      <p class="obs">GET /hypersnap/next → <b>3 asked · 3 answered · 3 distinct</b></p>
    </div>
  </div>
  <div class="wn-board" aria-label="Response code law">
    <div class="head">Scoreboard · the verdicts</div>
    <table>
      <tr><td class="wn-code-chip wn-c200">200</td><td><b>The handout takes the floor</b> — <code>{"node"}</code> or <code>{"nodes"}</code>, validated, shim's own shape.</td></tr>
      <tr><td class="wn-code-chip wn-c400">400</td><td><b>Bad <code>n</code></b> — junk, 0, or over the cap. Loud before any fleet fetch.</td></tr>
      <tr><td class="wn-code-chip wn-c502">502</td><td><b>Sources answered, every handout was junk.</b> The ball came back dirty all game.</td></tr>
      <tr><td class="wn-code-chip wn-c503">503</td><td><b>Every source failed without answering</b> — an outage, loud. Never a false empty.</td></tr>
    </table>
  </div>
</section>

<section class="wn-final">
  <h2>The court is open.</h2>
  <p>One GET, the next node checks in, you run your own offense. The winners stay on — <em>so somebody's always got next.</em></p>
  <div class="wn-ctas">
    <a class="wn-btn wn-btn-orange" href="/~/next?format=json">Call next → /~/next?format=json</a>
    <a class="wn-btn wn-btn-ghost" href="/api/">All JSON surfaces</a>
  </div>
</section>

<div class="wn-bottom-agents">
  Agents: <code>GET /~/next?format=json</code>, <code>?format=json&amp;n=10</code>, or <code>Accept: application/json</code> — honored on every request. Index of JSON surfaces: <a href="/api/">/api/</a> · Source: <a href="${REPO}">github.com/artlu99/forkcaster_xyz</a>.<br />
  An homage to the WNBA's 1997 "We Got Next" campaign — not affiliated with or endorsed by the WNBA. Tip-off: June 21, 1997.
</div>

</div>`;
	return shell(
		"we got next · forkcaster",
		body,
		{
			ogTitle: "We Got Next — Hypersnap node discovery",
			description:
				"GET /~/next?format=json — Hypersnap nodes off the racing shim fleet. One GET, the next one's yours; ?n=K asks for a short failover list.",
			// The OG card: the dark-mode homage to the 1997 spot (three
			// players, black leather jackets, "WE GOT NEXT"). Absolute URL
			// on the serving origin — both custom domains serve the assets.
			image: options.canonicalUrl
				? `${new URL(options.canonicalUrl).origin}/we-got-next-og.png`
				: undefined,
			largeImage: true,
		},
		undefined,
		options.canonicalUrl,
		"article",
		true,
		options.chrome,
	);
}
