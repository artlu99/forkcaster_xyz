import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import {
	getShell,
	CASTS_SHELL_TTL_SECONDS,
	PROFILE_SHELL_TTL_SECONDS,
	shellCacheKey,
	shellRequestEligible,
	shellWorthCaching,
	putShell,
} from "./edge-cache.ts";
import { warmShimIndexForCast } from "./shim.ts";
import {
	renderChannelHtml,
	renderChannelJson,
	resolveChannel,
} from "./channel-page.tsx";
import {
	renderCastHtml,
	renderCastJson,
	renderQuotesFragment,
	resolveCast,
} from "./cast-page.tsx";
import {
	isAutoDelay,
	LAST_CLIENT_COOKIE,
	LAST_CLIENT_MAX_AGE,
	mergeClientCookie,
} from "./clients.ts";
import { getRankSnapshot, getRankSnapshotSoon } from "./client-rank-store.ts";
import { mcpLandingHtml, mcpHandlerFor } from "./mcp.ts";
import { MCP_BODY_PREFIX, noteMcpUse, readBodyPrefix } from "./mcp-use.ts";
import {
	renderCastsHtml,
	renderProfileHtml,
	renderProfileJson,
	resolveConversationAlias,
	resolveProfile,
	resolveProfileFid,
	resolveProfileFidAlias,
} from "./profile-page.tsx";
import { getRaceStatsSnapshot } from "./race-stats-store.ts";
import { getFidRaceSnapshot } from "./fid-race-store.ts";
import { fetchNextNode, fetchNextNodes, NEXT_MAX_N } from "./next.ts";
import { renderNextHtml } from "./next-page.tsx";
import { numericFidCandidate } from "./shim.ts";
import { parseTrackEvent, writeTrackEvent } from "./track.ts";
import { renderTransparencyHtml, transparencyJson } from "./transparency.tsx";
import { loadFarcatPreview } from "./farcat.ts";
import { siteNameForHost, type SiteChrome } from "./site-chrome.ts";

export const app = new Hono<{ Bindings: Env }>();

/**
 * Shared JSON negotiation for every SSR+JSON twin route (cast, profile,
 * channel, transparency, next): ?format=json is the explicit agent
 * switch and wins over Accept; only a strict application/json Accept
 * also negotiates JSON — a wildcard Accept stays HTML. One expression,
 * five routes: the /api/ index advertises them as siblings, so they
 * must negotiate identically.
 *
 * The format value is normalized (surrounding quotes/whitespace
 * stripped, lowercased) before comparison: agents copy these URLs out
 * of prose and code snippets, and a pasted `?format=json"` (the
 * snippet's closing quote linkified into the URL) must not silently
 * flip an agent to the human page.
 */
function negotiatesJson(c: Context<{ Bindings: Env }>): boolean {
	const format = (c.req.query("format") ?? "")
		.trim()
		.replace(/^["']+|["']+$/g, "")
		.toLowerCase();
	return (
		format === "json" ||
		(c.req.header("Accept") ?? "").includes("application/json")
	);
}

// warpcats.com only. forkcaster.xyz (and localhost, tests) stays the
// default chrome — undefined so renderers keep today's bytes. The cat
// itself is not rendered here; the page fetches /farcat.json.
function chromeFor(hostname: string): Promise<SiteChrome | undefined> {
	if (siteNameForHost(hostname) !== "warpcats") return Promise.resolve(undefined);
	return Promise.resolve({ site: "warpcats", farcat: null });
}

// Auto-open preference write. Server `Set-Cookie` (not document.cookie)
// keeps the preference exempt from Safari ITP's ~7-day cap on
// script-set cookies. Dumb: validate → Set-Cookie → 204.
app.post("/prefs", async (c) => {
	const body = (await c.req.json().catch(() => undefined)) as
		| { auto?: unknown; delay?: unknown }
		| undefined;
	const auto = body?.auto;
	const delay = body?.delay;
	const hasAuto = auto === "on" || auto === "off";
	const hasDelay = isAutoDelay(delay);
	if ((auto !== undefined && !hasAuto) || (delay !== undefined && !hasDelay)) {
		return c.body(null, 400);
	}
	if (!hasAuto && !hasDelay) return c.body(null, 400);
	const value = mergeClientCookie(getCookie(c, LAST_CLIENT_COOKIE), {
		...(hasAuto ? { auto } : {}),
		...(hasDelay ? { delay } : {}),
	});
	setCookie(c, LAST_CLIENT_COOKIE, value, {
		path: "/",
		maxAge: LAST_CLIENT_MAX_AGE,
		sameSite: "Lax",
		// HTTPS-only in prod; localhost dev is a secure context.
		secure: true,
	});
	return c.body(null, 204);
});

// Client click-through telemetry: one allow-listed, anonymous
// event per client selection — slug, kind (pill / auto / go-now),
// transport, coarse device class, host. No cookies are read here (the
// first/switch flag is computed client-side BEFORE the click rewrites
// the cookie); no cast ids, IPs, or identifiers of any kind — the
// negative list is the privacy design and /transparency declares it.
// Invalid bodies are indistinguishable from valid ones: 204 either way,
// no error side-channel.
app.post("/t", async (c) => {
	const event = parseTrackEvent(await c.req.text().catch(() => ""));
	if (event) {
		try {
			const dataset = c.env.CLICK_STATS;
			if (dataset) {
				c.executionCtx.waitUntil(
					Promise.resolve(
						writeTrackEvent(dataset, event, new URL(c.req.url).hostname),
					),
				);
			}
		} catch {
			// No executionCtx (tests) — telemetry is best-effort.
		}
	}
	return c.body(null, 204);
});

// Reserved single-segment paths (/api/, /transparency, /prefs, /t,
// /race-stats.json, /mcp) are exact-match and registered before the
// parametric cast route; cast URLs are always two-segment, so a Farcaster
// user literally named "transparency" is unaffected (/transparency/0x…
// still routes to the cast handler).
app.post("/mcp", (c) => {
	// Clone before the handler reads the body. The prefix is only used to
	// tell a get_cast_link call from a handshake; arguments are not kept.
	const raw = c.req.raw;
	let prefix: Promise<string> = Promise.resolve("");
	try {
		// Skip the clone when the binding is absent (tests, bare deploys).
		if (c.env?.MCP_USE) prefix = readBodyPrefix(raw.clone(), MCP_BODY_PREFIX);
	} catch {
		prefix = Promise.resolve("");
	}
	noteMcpUse(c, "POST", prefix);
	return mcpHandlerFor((c.env as Env | undefined)?.SHIM_POTATO_BASE).fetch(
		raw,
	);
});
app.get("/mcp", async (c) => {
	// MCP clients probe GET for a server-initiated SSE stream (explicit
	// text/event-stream accept) — answer with protocol semantics. Browsers
	// and link crawlers get a shareable OG-tagged server card instead.
	// Both shapes are a `no` on the use counter (a page view is not a
	// tool call). The write is best-effort and does not change the answer.
	if ((c.req.header("Accept") ?? "").includes("text/event-stream")) {
		noteMcpUse(c, "GET", "");
		return c.body(null, 405, { Allow: "POST" });
	}
	noteMcpUse(c, "GET", "");
	const chrome = await chromeFor(new URL(c.req.url).hostname);
	return c.html(mcpLandingHtml(chrome));
});

// /transparency — edge-cached SSR. The three store reads (parallel: a
// fan-out of concurrent lmdis GETs costs the same as one — the server's
// reads don't queue, measured 2026-10) plus the HTML render run at most
// once per colo per TTL window; every other visitor is served from the
// edge cache. A cold isolate can no longer stall a visitor, and cached
// hits trigger zero lmdis reads — the cache LOWERS upstream volume. The
// Accept-only JSON variant bypasses the shared cache: caching it under
// the bare URL would poison every browser hit (?format=json keeps its
// own URL-scoped key).
// caches.default is the Workers Cache API — the DOM lib's CacheStorage
// type lacks `default`, so a structural alias keeps both lib worlds happy.
type EdgeCache = {
	match(key: Request): Promise<Response | undefined>;
	put(key: Request, response: Response): Promise<void>;
};
const edgeCache = (): EdgeCache | undefined =>
	(globalThis as unknown as { caches?: { default: EdgeCache } }).caches?.default;

const TRANSPARENCY_S_MAXAGE = 60;

app.get("/transparency", async (c) => {
	const wantsJson = negotiatesJson(c);
	const acceptOnlyJson = wantsJson && c.req.query("format") !== "json";
	const shared = acceptOnlyJson ? undefined : edgeCache();
	const cacheKey = new Request(c.req.url);
	const hit = shared ? await shared.match(cacheKey) : undefined;
	if (hit) return hit;
	// One fan-out of the three per-isolate-TTL'd stores; absent/unreachable
	// snapshots → dashes/coming-soon (each read caps a cold lmdis at 2s).
	const [snapshot, rank, fid, chrome] = await Promise.all([
		getRaceStatsSnapshot(c.env),
		getRankSnapshot(c.env),
		getFidRaceSnapshot(c.env),
		wantsJson
			? Promise.resolve(undefined)
			: chromeFor(new URL(c.req.url).hostname),
	]);
	const res: Response = wantsJson
		? c.json(transparencyJson(snapshot, rank, fid))
		: c.html(
				renderTransparencyHtml({
					canonicalUrl: (c.env as Env | undefined)?.PRIMARY_ORIGIN
						? `${(c.env as Env | undefined)?.PRIMARY_ORIGIN}/transparency`
						: undefined,
					snapshot,
					rank,
					fid,
					chrome,
				}),
			);
	res.headers.set("Cache-Control", `public, s-maxage=${TRANSPARENCY_S_MAXAGE}`);
	if (shared) {
		try {
			c.executionCtx.waitUntil(shared.put(cacheKey, res.clone()));
		} catch {
			// no execution context (bun tests) — response still returns
		}
	}
	return res;
});

// Raw agent-facing snapshot — the same cached read the transparency page
// uses, no rendering. 404 when there is no snapshot to serve. Edge-cached
// like the transparency page (200s only — a missing snapshot keeps
// 404ing fresh), so agent polling doesn't punch through to lmdis.
app.get("/race-stats.json", async (c) => {
	const shared = edgeCache();
	const cacheKey = new Request(c.req.url);
	const hit = shared ? await shared.match(cacheKey) : undefined;
	if (hit) return hit;
	const snapshot = await getRaceStatsSnapshot(c.env);
	if (snapshot === null) return c.body(null, 404);
	const res = c.json(snapshot, 200, {
		"cache-control": "public, s-maxage=300, max-age=21600",
	});
	if (shared) {
		try {
			c.executionCtx.waitUntil(shared.put(cacheKey, res.clone()));
		} catch {
			// no execution context (bun tests) — response still returns
		}
	}
	return res;
});

// Highest FarCat listing for the warpcats landing. Same isolate cache as
// the banner. Registered before /:username so "farcat.json" is not a profile.
app.get("/farcat.json", async (c) => {
	const farcat = await loadFarcatPreview();
	if (!farcat) return c.body(null, 404);
	return c.json(farcat, 200, {
		"cache-control": "public, max-age=60, s-maxage=300",
	});
});

// /~/next — "We Got Next": Hypersnap node discovery (next.ts). The
// SSR+JSON twin pattern: ?format=json / Accept: application/json serves
// the machine shape, everything else the retro landing page. The route
// lives in the ~/ reserved namespace (the same law as /~/channel,
// /~/profiles, /~/conversations): a username can never contain a slash,
// so NO user is ever shadowed — the trade /transparency makes does not
// exist here. Registered with the other literal surfaces.
//
// JSON half, the owner calls (Nov 28-29 2026): the no-n call is ONE
// node — shim's own {"node": string} contract, fleet-sourced,
// byte-for-byte. ?n=K (strict digits, 2..NEXT_MAX_N) is the plural
// {"nodes": [...]}: ONE /hypersnap/next?n=K GET per fleet member
// (shim's native plural, pass-through raced like singular), never
// padded. No menu either way — the racing cursors are the load
// balancer; the consumer picks nothing. Junk/0/negative/over-cap n
// is a loud 400 BEFORE any fleet fetch (a computed want-minus-have
// deficit must never silently become "everything"); wrong NAMES
// (?count=, ?limit=) stay unknown-param noise. The HTML twin stays
// query-blind: n lives on the JSON half only. no-store, ALWAYS:
// upstream hands out cursor slots one GET at a time precisely so
// racing consumers spread; caching would pin every caller to the
// same node for the TTL.
//
// HTML half: static bytes, zero upstream fetches (the live "on the
// floor" block hydrates client-side from the JSON twin), edge-cached
// like /transparency — plus an RFC 8288 Link header so an agent that
// only reads headers still finds ?format=json (the <link rel=alternate>
// twin in head carries the same fact for crawlers).
app.get("/~/next", async (c) => {
	if (negotiatesJson(c)) {
		// The n gate: strict digits, NO repair (charset-gate law — a
		// repaired ask is a mutated ask). Absent → 1; n=1 routes to the
		// UNTOUCHED singular path (byte-compat with shim is per-arity);
		// 2..NEXT_MAX_N is the plural pass-through (?n=K forwarded to
		// every fleet member); junk/0/over-cap is a loud 400 that fires
		// before a single cursor slot is burned, echoing the ask so the
		// rule teaches in one round trip. Empty string (?n=) is junk
		// too — naming the param means asking for a number.
		const raw = c.req.query("n");
		const n =
			raw === undefined ? 1 : /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
		if (Number.isNaN(n) || n < 1 || n > NEXT_MAX_N) {
			return c.json(
				{
					error: `n must be an integer between 1 and ${NEXT_MAX_N} (got "${raw}")`,
				},
				400,
				{ "cache-control": "no-store" },
			);
		}
		const verdict =
			n === 1
				? await fetchNextNode(c.env)
				: await fetchNextNodes(c.env, n);
		return c.json(verdict.body, verdict.status, {
			"cache-control": "no-store",
		});
	}
	const shared = edgeCache();
	const cacheKey = new Request(c.req.url);
	const hit = shared ? await shared.match(cacheKey) : undefined;
	if (hit) return hit;
	const env = c.env as Env | undefined;
	const chrome = await chromeFor(new URL(c.req.url).hostname);
	const res: Response = c.html(
		renderNextHtml({
			canonicalUrl: env?.PRIMARY_ORIGIN ? `${env.PRIMARY_ORIGIN}/~/next` : undefined,
			chrome,
		}),
	);
	res.headers.set("Cache-Control", "public, s-maxage=60");
	res.headers.set("Link", '</~/next?format=json>; rel="alternate"');
	if (shared) {
		try {
			c.executionCtx.waitUntil(shared.put(cacheKey, res.clone()));
		} catch {
			// no execution context (bun tests) — response still returns
		}
	}
	return res;
});

// The ~/ trailing-slash law (the /~/channel one): 301 to the canonical
// non-slash URL, search preserved.
app.get("/~/next/", (c) => {
	const search = new URL(c.req.url).search;
	return c.redirect(`/~/next${search}`, 301);
});

// Agent-facing index: the JSON surfaces this worker serves.
app.get("/api/", (c) =>
	c.json({
		cast: "/{username}/{hash}?format=json",
		profile: "/{username}?format=json",
		channel: "/~/channel/{id}?format=json",
		raceStats: "/race-stats.json",
		transparency: "/transparency?format=json",
		next: "/~/next?format=json",
		// the plural ask — paste-verbatim example, not a placeholder:
		// the 400's range-naming body and this line are the whole manual
		nextMany: "/~/next?format=json&n=10",
	}),
);

// Channel landing pages. The literal `~/channel` prefix is
// registered BEFORE the two-segment cast route: Hono matches in
// registration order, so even a hash-shaped id (/~/channel/0xabc…) routes
// here rather than to the cast handler. The bare /channel/{id} alias is
// gone (owner call): plain ids 404 outright, and /channel/0x… hashes fall
// through to the cast route — which un-shadows casts belonging to a
// Farcaster user literally named "channel" (the tradeoff /transparency
// still carries). Waypoint law, identity-only: the recent-casts
// skeleton is deferred until a cheap feed exists (shim's channel feed
// measured 8–15s+ cold); one stateless script (the trio's DEEPLINK_SCRIPT), zero
// cookies, zero telemetry. The charset gate
// 404s garbage with zero upstream fetches; ids lowercase before lookup.
const CHANNEL_ID_PATTERN = /^[a-zA-Z0-9._-]{1,30}$/;

/** Shared channel-surface gate: charset, lowercased. null ⇒ 404. */
function gateChannelId(raw: string): string | null {
	if (!CHANNEL_ID_PATTERN.test(raw)) return null;
	return raw.toLowerCase();
}

async function channelLanding(c: Context<{ Bindings: Env }>) {
	const id = gateChannelId(c.req.param().id);
	if (id === null) {
		return c.body(null, 404);
	}
	// Resolve once, render twice — same negotiation as the cast/profile
	// routes: ?format=json wins over Accept; only strict application/json
	// Accept also negotiates JSON.
	const wantsJson = negotiatesJson(c);
	const chromeP = wantsJson
		? undefined
		: chromeFor(new URL(c.req.url).hostname);
	const resolved = await resolveChannel(id);
	if (wantsJson) {
		const { status, body, retryAfter } = renderChannelJson(resolved, id);
		return c.json(
			body,
			status,
			retryAfter ? { "retry-after": retryAfter } : undefined,
		);
	}
	const { status, html } = renderChannelHtml(
		resolved,
		id,
		(c.env as Env | undefined)?.PRIMARY_ORIGIN,
		await chromeP,
	);
	// Retry-After rides the 503 in both variants (identity has no fail-open
	// source — unlike casts, there is nothing to render without the API).
	return c.html(
		html,
		status,
		status === 503 ? { "retry-after": "60" } : undefined,
	);
}

// The /~/channel/{id} form is farcaster.xyz's own channel URL shape and
// the only one served — canonical + og:url carry it too.
app.get("/~/channel/:id{[a-zA-Z0-9._-]{1,30}}", channelLanding);

// Trailing slashes ride the site-wide 301 policy (same shape, minus the
// slash, search preserved) — without this, /~/channel/{id}/ 404s because
// the profile trailing-slash routes only match single segments.
app.get("/~/channel/:id{[a-zA-Z0-9._-]{1,30}}/", (c) => {
	const id = gateChannelId(c.req.param().id);
	if (id === null) {
		return c.body(null, 404);
	}
	const search = new URL(c.req.url).search;
	return c.redirect(`/~/channel/${id}${search}`, 301);
});

// /@username/0x… is the cast shape some clients emit (Terminus:
// /@{username}/0x+40-hex). The canonical waypoint has no @. Syntactic
// and permanent — 301, query preserved, zero upstream fetches — same
// law as the trailing-slash redirects. The remainder must be a
// profile-shaped username; anything else 404s here so "@…" is never
// looked up as a fname.
const AT_CAST_USERNAME = /^@[a-zA-Z0-9._-]{1,20}$/;

app.get("/:username/:hash{0x[0-9a-fA-F]+}", async (c) => {
	const { username, hash } = c.req.param();
	if (username.startsWith("@")) {
		if (!AT_CAST_USERNAME.test(username)) return c.body(null, 404);
		const search = new URL(c.req.url).search;
		return c.redirect(`/${username.slice(1)}/${hash}${search}`, 301);
	}
	// SSR fragment for the quote fill-in script (partial, quote-blind wins).
	// Our own script is the only intended consumer; responses are no-store.
	if (c.req.query("embeds") === "quotes") {
		const fragment = await renderQuotesFragment(
			username,
			hash,
			(c.env as Env | undefined)?.SHIM_POTATO_BASE,
		);
		return c.html(fragment.html, fragment.status, {
			"cache-control": "no-store",
		});
	}
	// Resolve once, render twice: one fetch pipeline serves both variants.
	// ?format=json is the explicit agent switch and wins over Accept; only a
	// strict application/json Accept also negotiates JSON — browsers and
	// curl send */*, which stays HTML. HTML races the provider roster with
	// a 700ms completeness box (cast-source.ts); JSON rides the complete-leg
	// fleet roster (shim + potatos) with strict statuses.
	const wantsJson = negotiatesJson(c);
	// The shell gate (worker/edge-cache.ts): every HTML request — cookie or
	// not — may serve a cached found-complete shell. Personalization is
	// CLIENT-side here (SHELL_SCRIPT reads fc_client locally and applies
	// badge + auto-open into the mount), so the server is cookie-blind on
	// this route: no cookie read, no per-visitor bytes, which is exactly
	// what makes the page cacheable. Only found-complete shells ever enter
	// the cache (the invariant), so a cached response is byte-identical to
	// the cold render a previewer would immortalize. ?noredirect=1 is
	// honored client-side and cache-eligible; JSON bypasses.
	const shellKey = shellRequestEligible({ wantsJson })
		? shellCacheKey(new URL(c.req.url))
		: undefined;
	if (shellKey) {
		const hit = await getShell(shellKey);
		if (hit) return hit;
	}
	// Overlaps the cast race. Cache hits returned above, so a warm shell
	// never fetches a FarCat. JSON never does either.
	const chromeP = wantsJson
		? undefined
		: chromeFor(new URL(c.req.url).hostname);
	const resolved = await resolveCast(username, hash, c.env, {
		boxMs: wantsJson ? null : 700,
	});
	// Cross-fleet warm: the winning host is warm by definition —
	// refresh every OTHER shim-shaped host's index so the next visitor's
	// read is warm there too. Fills only (hits never reach here);
	// non-blocking, best-effort — same guard as the telemetry above.
	try {
		if (resolved.kind === "found") {
			const fid = resolved.cast.fid ?? resolved.cast.user?.fid;
			if (fid !== undefined) {
				const warm = warmShimIndexForCast(
					fid,
					resolved.provider,
					(c.env as Env | undefined)?.SHIM_POTATO_BASE,
				);
				if (c.executionCtx.waitUntil) c.executionCtx.waitUntil(warm);
			}
		}
	} catch {
		// No executionCtx (tests) — the warm skips; every leg swallows its
		// own failures anyway.
	}
	// Non-blocking race telemetry: one Analytics Engine datapoint per
	// resolve (index = winner/kind; doubles = total ms, box, partial flag;
	// blob = per-provider outcomes). Guarded: tests and other callers
	// without an executionCtx or the binding simply skip it.
	try {
		const dataset = c.env.RACE_STATS;
		if (dataset) {
			c.executionCtx.waitUntil(
				Promise.resolve(
					dataset.writeDataPoint({
						indexes: [
							resolved.kind === "found" ? resolved.provider : resolved.kind,
						],
						blobs: [
							resolved.timings
								.map((t) => `${t.provider}:${t.kind}:${t.ms}`)
								.join(","),
							wantsJson ? "json" : "html",
							// Dual-serve: attribute the datapoint to the host.
							new URL(c.req.url).hostname,
						],
						doubles: [
							resolved.elapsedMs,
							wantsJson ? -1 : 700,
							resolved.kind === "found" && resolved.partial ? 1 : 0,
						],
					}),
				),
			);
		}
	} catch {
		// No executionCtx (tests) — telemetry is best-effort.
	}
	// Fid-source telemetry (cast-source.ts resolveFid): one datapoint per
	// raw-node leg whose identity race settled — index = winning source
	// (shim /f vs the node's own proof route), blob1 = the leg, blob2 =
	// host, double = the winner's ms. Declared on /transparency ("Author
	// id races"); no cast IDs, no identifiers. Best-effort, like above.
	try {
		const fidDataset = c.env.FID_RACE;
		if (fidDataset) {
			for (const t of resolved.timings) {
				if (t.fid === undefined) continue;
				c.executionCtx.waitUntil(
					Promise.resolve(
						fidDataset.writeDataPoint({
							indexes: [t.fid.winner],
							blobs: [t.provider, new URL(c.req.url).hostname],
							doubles: [t.fid.ms],
						}),
					),
				);
			}
		}
	} catch {
		// No executionCtx (tests) — telemetry is best-effort.
	}
	if (wantsJson) {
		const { status, body, retryAfter } = renderCastJson(
			resolved,
			username,
			hash,
			new URL(c.req.url).origin,
		);
		return c.json(
			body,
			status,
			retryAfter ? { "retry-after": retryAfter } : undefined,
		);
	}
	const [rank, chrome] = await Promise.all([
		getRankSnapshotSoon(c.env, 400),
		chromeP ?? Promise.resolve(undefined),
	]);
	const { status, html } = await renderCastHtml(
		resolved,
		username,
		hash,
		(c.env as Env | undefined)?.PRIMARY_ORIGIN,
		rank,
		chrome,
	);
	const res = c.html(html, status);
	// The invariant gate: only found shells with canonical body text enter
	// the cache — link-only (fail-open) pages, consensus 404s, outages and
	// text-blind wins (mention-stripped raw text; nothing heals a body)
	// pass through fresh, so a stale or empty preview can never be served
	// from it. Quote-blind partials still cache (OG complete, QUOTE_FILL
	// self-heals per view). The fill is non-blocking (tests without an
	// executionCtx fill inline).
	if (
		shellKey &&
		shellWorthCaching({
			status,
			kind: resolved.kind,
			partial: resolved.kind === "found" && resolved.partial,
			textCanonical: resolved.kind === "found" ? resolved.textCanonical : true,
		})
	) {
		res.headers.set("x-forkcaster-shell", "fill");
		const put = putShell(shellKey, res.clone());
		try {
			c.executionCtx.waitUntil(put);
		} catch {
			await put;
		}
	}
	return res;
});

// Profile landing pages — the FIRST parametric single-segment route,
// registered LAST: Hono matches in registration order, so every exact
// reserved route above and the two-segment cast route keep winning (a
// Farcaster user literally named "transparency" is shadowed — the same
// accepted tradeoff the cast route documents). Waypoint law: identity card
// + the stateful client layer (menu, badge, auto-open). The
// charset gate and bot-path denylist 404 garbage with zero upstream fetches —
// every shim call costs a lookup, so noise never leaves the worker.
const PROFILE_BOT_PATHS = new Set([
	"favicon.ico",
	"robots.txt",
	"sitemap.xml",
	"apple-touch-icon.png",
	"manifest.json",
	"humans.txt",
]);
const PROFILE_USERNAME_PATTERN = /^[a-zA-Z0-9._-]{1,20}$/;

/** Shared profile-surface gate: bot paths + charset, lowercased. null ⇒ 404. */
function gateProfileUsername(raw: string): string | null {
	// A blanket extension ban would be wrong (usernames can contain dots) —
	// the denylist is exact-match on the paths that actually get probed.
	if (PROFILE_BOT_PATHS.has(raw.toLowerCase())) return null;
	if (!PROFILE_USERNAME_PATTERN.test(raw)) return null;
	// People type capitals; Farcaster fnames are lowercase.
	return raw.toLowerCase();
}

// Trailing-slash normalization (owner ask): the parametric patterns above
// are exact, so /{username}/ and /{username}/casts-and-replies/ would
// otherwise 404. 301 to the canonical non-slash forms — syntactic and
// permanent, so the redirect is safely cacheable — with the query string
// riding along (?format=json survives). Zero upstream fetches: the gate
// runs, the redirect answers.
app.get("/:username{[a-zA-Z0-9._-]{1,20}}/", (c) => {
	const username = gateProfileUsername(c.req.param().username);
	if (username === null) {
		return c.body(null, 404);
	}
	const search = new URL(c.req.url).search;
	return c.redirect(`/${username}${search}`, 301);
});
app.get("/:username{[a-zA-Z0-9._-]{1,20}}/casts-and-replies/", (c) => {
	const username = gateProfileUsername(c.req.param().username);
	if (username === null) {
		return c.body(null, 404);
	}
	const search = new URL(c.req.url).search;
	return c.redirect(`/${username}/casts-and-replies${search}`, 301);
});

/**
 * Origin-side edge-cache veto, paired with the zone Cache Rule (Caching →
 * Cache Rules): cacheable responses publish their edge TTL via
 * CDN-Cache-Control while the browser copy stays no-store (visitors pass
 * every click through); everything the shell gate rejects — 404/503/JSON
 * — sends no-store on both channels so respect-origin edge caching can
 * never hold it, and negative caching stays impossible at either layer.
 * The rule's expression also excludes JSON variants by query and Accept;
 * these headers are the origin-side backstop if a rule ever mis-scopes.
 */
const NO_EDGE_CACHE = {
	"cache-control": "no-store",
	"cdn-cache-control": "no-store",
} as const;

app.get("/:username{[a-zA-Z0-9._-]{1,20}}", async (c) => {
	const username = gateProfileUsername(c.req.param().username);
	if (username === null) {
		return c.body(null, 404, NO_EDGE_CACHE);
	}
	// Resolve once, render twice — same negotiation as the cast route:
	// ?format=json wins over Accept; only strict application/json Accept
	// also negotiates JSON. Identity-only on both variants — no timeline.
	// Personalization is CLIENT-side (SHELL_SCRIPT, kind-aware) — the
	// server is cookie-blind, which makes the found shell edge-cacheable
	// at the cast TTL (PROFILE_SHELL_TTL_SECONDS = 12h). Scrapers dominate
	// this route; a short TTL re-filled shim on every re-crawl. Identity
	// mutability is the freshness tradeoff — SHELL_SALT purges on deploy.
	const wantsJson = negotiatesJson(c);
	const shellKey = shellRequestEligible({ wantsJson })
		? shellCacheKey(new URL(c.req.url))
		: undefined;
	if (shellKey) {
		const hit = await getShell(shellKey);
		if (hit) return hit;
	}
	const chromeP = wantsJson
		? undefined
		: chromeFor(new URL(c.req.url).hostname);
	let resolved = await resolveProfile(username, {
		// The ban signal gates the way out: unsigned ⇒ Quorum/Quilcast pills.
		signed: true,
		potatoBases: (c.env as Env | undefined)?.SHIM_POTATO_BASE,
	});
	// Post-hardfork (HyperSnap) waterfall: after an authoritative /f miss,
	// a numeric segment above the gate is a post-fork fid — Warpcast mints
	// /{fid} URLs for accounts that hold no username yet, and no username
	// exists to redirect to, so the fid URL renders in place
	// (resolveProfileFid). An fid-leg miss or outage changes nothing: the
	// /f verdict stands (404 render below, same bytes as before).
	if (resolved.kind === "not-found") {
		const fid = numericFidCandidate(username);
		if (fid !== undefined) {
			const viaFid = await resolveProfileFid(fid, {
				signed: true,
				potatoBases: (c.env as Env | undefined)?.SHIM_POTATO_BASE,
			});
			if (viaFid.kind === "found") resolved = viaFid;
		}
	}
	if (wantsJson) {
		const { status, body, retryAfter } = renderProfileJson(
			resolved,
			username,
		);
		return c.json(
			body,
			status,
			{
				...NO_EDGE_CACHE,
				...(retryAfter ? { "retry-after": retryAfter } : undefined),
			},
		);
	}
	// Pill order rides the rank snapshot through a per-isolate TTL store.
	const [rank, chrome] = await Promise.all([
		getRankSnapshotSoon(c.env, 400),
		chromeP ?? Promise.resolve(undefined),
	]);
	const { status, html } = renderProfileHtml(
		resolved,
		username,
		(c.env as Env | undefined)?.PRIMARY_ORIGIN,
		rank,
		chrome,
	);
	// Retry-After rides the 503 in both variants (identity has no fail-open
	// source — unlike casts, there is nothing to render without shim).
	const res = c.html(
		html,
		status,
		status === 503 ? { "retry-after": "60" } : undefined,
	);
	// The gate: found profiles only — 404/503 pass through uncached
	// (negative caching would rebuild the SPOF in disguise). 12h TTL —
	// same as casts; see PROFILE_SHELL_TTL_SECONDS.
	//
	// Edge channels: the fill publishes its CDN TTL (the zone Cache Rule
	// is respect-origin, so this header IS the edge cacheability verdict)
	// while the browser copy stays no-store — the same contract the
	// Workers-Cache hit path enforces in getShell, now explicit at the
	// origin. putShell strips the CDN directive from the layer-2 copy.
	if (shellKey && shellWorthCaching({ status, kind: resolved.kind, partial: false })) {
		res.headers.set("x-forkcaster-shell", "fill");
		res.headers.set("Cache-Control", NO_EDGE_CACHE["cache-control"]);
		res.headers.set(
			"CDN-Cache-Control",
			`public, s-maxage=${PROFILE_SHELL_TTL_SECONDS}`,
		);
		const put = putShell(shellKey, res.clone(), PROFILE_SHELL_TTL_SECONDS);
		try {
			c.executionCtx.waitUntil(put);
		} catch {
			await put;
		}
	} else {
		res.headers.set("Cache-Control", NO_EDGE_CACHE["cache-control"]);
		res.headers.set("CDN-Cache-Control", NO_EDGE_CACHE["cdn-cache-control"]);
	}
	return res;
});

// The casts page (/{username}/casts-and-replies): the ONE list surface —
// every cast rendered in full through the individual cast page's pipeline
// (embed SSR + unfurl + quote hydration + per-card live-stats slot), with
// the profile's OG preview. Article chains: the head renders as the
// article's front page and the intermediates (1 of N and up) are filtered
// out of the list (they keep their own cast pages and OG previews — deep
// links into a part still resolve). The profile + its JSON twin stay
// identity-only. Patterns are disjoint from the 0x-hashed cast route
// above; the /f verdict and fail-soft timeline match the profile.
app.get("/:username/casts-and-replies", async (c) => {
	const username = gateProfileUsername(c.req.param().username);
	if (username === null) {
		return c.body(null, 404, NO_EDGE_CACHE);
	}
	// The heaviest render in the family (embed SSR + unfurl + quote
	// hydration per card) — the biggest shell-cache win. Personalization
	// is CLIENT-side (SHELL_SCRIPT, kind "feed"); the server is
	// cookie-blind. 10 min TTL (CASTS_SHELL_TTL_SECONDS) — this page shows
	// mutable casts again, unlike the identity-only profile shell; the
	// scraper-amplifier re-fill tax is the cost of serving the list.
	const shellKey = shellRequestEligible({ wantsJson: false })
		? shellCacheKey(new URL(c.req.url))
		: undefined;
	if (shellKey) {
		const hit = await getShell(shellKey);
		if (hit) return hit;
	}
	const chromeP = chromeFor(new URL(c.req.url).hostname);
	let resolved = await resolveProfile(username, {
		// Same ban-signal fork as the profile page: the head's way out
		// follows the signed state. The list rides the timeline call
		// (TIMELINE_LIMIT = 10), raced across the fleet with /f.
		timeline: true,
		signed: true,
		// Every shim read races the shim-potato fleet when it's configured.
		potatoBases: (c.env as Env | undefined)?.SHIM_POTATO_BASE,
	});
	// Post-hardfork waterfall, same contract as the profile route: the
	// timeline is username-keyed, so the fid leg renders the identity head
	// over an honest "unavailable" list — never a fake empty feed.
	if (resolved.kind === "not-found") {
		const fid = numericFidCandidate(username);
		if (fid !== undefined) {
			const viaFid = await resolveProfileFid(fid, {
				timeline: true,
				signed: true,
				potatoBases: (c.env as Env | undefined)?.SHIM_POTATO_BASE,
			});
			if (viaFid.kind === "found") resolved = viaFid;
		}
	}
	const [rank, chrome] = await Promise.all([
		getRankSnapshotSoon(c.env, 400),
		chromeP,
	]);
	const { status, html } = await renderCastsHtml(
		resolved,
		username,
		(c.env as Env | undefined)?.PRIMARY_ORIGIN,
		c.env,
		rank,
		chrome,
	);
	const res = c.html(
		html,
		status,
		status === 503 ? { "retry-after": "60" } : undefined,
	);
	if (shellKey && shellWorthCaching({ status, kind: resolved.kind, partial: false })) {
		res.headers.set("x-forkcaster-shell", "fill");
		res.headers.set("Cache-Control", NO_EDGE_CACHE["cache-control"]);
		res.headers.set(
			"CDN-Cache-Control",
			`public, s-maxage=${CASTS_SHELL_TTL_SECONDS}`,
		);
		const put = putShell(shellKey, res.clone(), CASTS_SHELL_TTL_SECONDS);
		try {
			c.executionCtx.waitUntil(put);
		} catch {
			await put;
		}
	} else {
		res.headers.set("Cache-Control", NO_EDGE_CACHE["cache-control"]);
		res.headers.set("CDN-Cache-Control", NO_EDGE_CACHE["cdn-cache-control"]);
	}
	return res;
});

// Hash-only cast aliases: resolve via shim /h (misses answer HTTP 200
// {"success":false}; short hashes miss too — measured); a miss falls to the
// farcaster.tv hash-only rescue (shim's index is partial — cold hashes miss
// while the cast exists), which also warms shim fire-and-forget. 302 — NOT
// 301, so the mapping stays cache-free — to the canonical
// /{username}/{fullHash} cast waypoint. Relative Location keeps dual-serve
// hosts self-contained. Three URL shapes share this path:
//   • /~/conversations/0x… — Warpcast legacy thread shape
//   • /c/{40 bare hex}     — quilcast-style hash-only (no 0x). The 0x form
//     /c/0x… stays the ordinary /{username}/{hash} cast route (fname `c`).
//   • /cast/{40 bare hex}  — linkcast-style hash-only (no 0x). Same
//     disambiguation: /cast/0x… stays username+hash (fname `cast`).
async function hashOnlyCastAlias(
	c: Context<{ Bindings: Env }>,
	hash: string,
) {
	const resolved = await resolveConversationAlias(hash, {
		// The rescue's shim warm is fire-and-forget; callers without an
		// executionCtx (tests) just let the promise float — same guard as
		// the telemetry writes above.
		waitUntil: (p) => {
			try {
				c.executionCtx.waitUntil(p);
			} catch {
				// No executionCtx — best-effort.
			}
		},
		// The /h lookup races the shim-potato fleet when it's configured;
		// the warm then covers every index.
		potatoBases: (c.env as Env | undefined)?.SHIM_POTATO_BASE,
	});
	if (resolved.kind === "unreachable") {
		return c.body(null, 503, { "retry-after": "60" });
	}
	if (resolved.kind === "not-found") {
		return c.body(null, 404);
	}
	return c.redirect(
		`/${encodeURIComponent(resolved.username)}/${resolved.fullHash}`,
		302,
	);
}

app.get("/~/conversations/:hash{0x[0-9a-fA-F]+}", async (c) =>
	hashOnlyCastAlias(c, c.req.param().hash),
);

// Quilcast-style /c/{40 bare hex}: hash-only alias (prepend 0x). Must NOT
// match /c/0x… — that pattern requires a leading 0x and is served by the
// username+hash cast route with fname `c`.
app.get("/c/:hash{[0-9a-fA-F]{40}}", async (c) =>
	hashOnlyCastAlias(c, `0x${c.req.param().hash}`),
);

// Linkcast-style /cast/{40 bare hex}: same hash-only alias as /c/. Must NOT
// match /cast/0x… — that stays the username+hash cast route with fname `cast`.
app.get("/cast/:hash{[0-9a-fA-F]{40}}", async (c) =>
	hashOnlyCastAlias(c, `0x${c.req.param().hash}`),
);

// Farcaster's fid-profile shape (/~/profiles/{fid} — farcaster.xyz renders
// the profile right there; the /~/profiles/{username} shape answers too).
// Our waypoint law keeps ONE canonical surface per account, so this alias is
// a redirect, not a second page. Username shape: canonicalizes with zero
// fetches (the profile charset gate + lowercase do the rest downstream).
// Fid shape: shim /u/{fid} — the conversations alias's own /u tail — then
// 302 — never 301, the mapping stays cache-free — with a RELATIVE Location
// to /{username}. A usernameless fid (post-hardfork HyperSnap accounts mint
// before claiming a username — /u answers with no username) 302s to the fid
// surface itself, which renders in place. /u semantics mirror the profile
// family: non-2xx/throw ⇒
// 503 + Retry-After (identity has no fail-open source), HTTP-200 miss ⇒ 404.
app.get("/~/profiles/:id{[a-zA-Z0-9._-]{1,20}}", async (c) => {
	const id = c.req.param().id;
	// The all-digits shape is a fid; anything else is the username shape.
	if (/^[0-9]+$/.test(id)) {
		const fid = Number(id);
		// Past Number.MAX_SAFE_INTEGER the digits are a lie — 404 without
		// querying (real fids are nowhere near the precision cliff).
		if (!Number.isSafeInteger(fid)) return c.body(null, 404);
		const resolved = await resolveProfileFidAlias(
			fid,
			(c.env as Env | undefined)?.SHIM_POTATO_BASE,
		);
		if (resolved.kind === "unreachable") {
			return c.body(null, 503, { "retry-after": "60" });
		}
		if (resolved.kind === "not-found") {
			// No username behind the fid: post-hardfork (HyperSnap) accounts
			// mint before claiming one, so there is no username waypoint to
			// redirect to — the fid surface (/{fid}) renders in place now.
			// Only post-fork-shaped fids (numericFidCandidate) take that
			// fallback: a pre-fork fid without a username is an unknown fid,
			// and the fid surface would 404 anyway. Still 302 (never 301):
			// a claimed username changes the mapping.
			if (numericFidCandidate(id) === undefined) return c.body(null, 404);
			return c.redirect(`/${id}`, 302);
		}
		return c.redirect(`/${encodeURIComponent(resolved.username)}`, 302);
	}
	return c.redirect(`/${encodeURIComponent(id.toLowerCase())}`, 302);
});

// Trailing slash rides the site-wide 301 policy (same shape, minus the
// slash, search preserved) — see /~/channel above.
app.get("/~/profiles/:id{[a-zA-Z0-9._-]{1,20}}/", (c) => {
	const id = c.req.param().id;
	const search = new URL(c.req.url).search;
	return c.redirect(`/~/profiles/${id}${search}`, 301);
});

export default {
	fetch: app.fetch,
} satisfies ExportedHandler<Env>;
