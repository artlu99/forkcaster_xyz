/**
 * /~/next — "We Got Next": ONE Hypersnap node per call, off the shim
 * fleet's /hypersnap/next piggybacking contract. The wire shape is
 * shim's own {"node": string} — a fleet-wide superset of a single
 * host's discovery endpoint. Engine tests stub fetch with a URL route
 * map (the same discipline shim-potato-canary.test.ts set); route
 * tests import ./index.ts and cover the twin negotiation, the no-store
 * law, and the agent-facing Link header. Handouts are played back from
 * the Nov 28 2026 live probe: IP:port http nodes, hostname https nodes,
 * plain-text 404s, Cloudflare 502 pages, and one 8s-hung lead.
 *
 * Stub law: map values are FACTORIES — a Response body reads once, and
 * the fleet fires parallel GETs at the same URL, so every call needs a
 * fresh body. The stubs accept init and honor init.signal: the real
 * fetch wires AbortSignal.timeout internally; a stub that ignores it
 * would hang past the timeout instead of sitting down on it.
 */
import { afterEach, expect, mock, test } from "bun:test";

import { fetchNextNode, fetchNextNodes, validNodeBase, type NextEnv } from "./next.ts";

mock.module("server-only", () => ({}));
// CJS deps (linkify-react) call require("react"); sync preact/compat works.
mock.module("react", () => require("preact/compat"));
mock.module("react-dom", () => require("preact/compat"));
mock.module("react/jsx-runtime", () => require("preact/jsx-runtime"));
mock.module("react/jsx-dev-runtime", () => require("preact/jsx-runtime"));

const { app } = await import("./index.ts");

const realFetch = globalThis.fetch;
const FLEET: NextEnv = {
	SHIM_POTATO_BASE: "https://shim-a.test, https://shim-b.test",
};

// Restore real fetch after every test even on failure — a leaked stub
// would poison every later test file in the same bun run.
afterEach(() => {
	globalThis.fetch = realFetch;
});

type Stub = () => Response;

/** Route-map stub: exact URL → fresh-Response factory. Unmapped URLs
 * throw (a stub that lies loudly beats one that silently hangs or,
 * worse, really dials out). */
function route(map: Map<string, Stub>) {
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const value = map.get(String(input));
		if (value === undefined) throw new Error(`unexpected fetch ${String(input)}`);
		return value();
	}) as typeof fetch;
}

const handout = (node: string): Stub => () =>
	new Response(JSON.stringify({ node }), { status: 200 });
const text404 = (): Stub => () => new Response("NOT_FOUND", { status: 404 });
const cf502 = (): Stub => () => new Response("error code: 502", { status: 502 });
const malformed = (): Stub => () => new Response("NOT_FOUND", { status: 200 });

/** Deal handouts round-robin from a literal pool — fresh bodies per
 * call (the fleet fires parallel GETs at one URL), a distinct run per
 * dealer instance. The fallback never fires: pools are non-empty
 * literals, it just satisfies the index type without `!`. */
const dealFrom = (pool: string[]): Stub => {
	let deal = 0;
	return () => {
		const node = pool[deal % pool.length] || pool[0] || "";
		deal++;
		return handout(node)();
	};
};

// --- handout validation ----------------------------------------------------

test("validNodeBase: the real shapes pass — IP:port http, hostname https", () => {
	expect(validNodeBase("http://162.19.240.67:3381")).toBe("http://162.19.240.67:3381");
	expect(validNodeBase("https://sizzle.onchain.cooking")).toBe("https://sizzle.onchain.cooking");
});

test("validNodeBase: trailing slash stripped, junk rejected", () => {
	expect(validNodeBase("https://sizzle.onchain.cooking/")).toBe("https://sizzle.onchain.cooking");
	expect(validNodeBase("http://x.test//")).toBe("http://x.test");
	expect(validNodeBase("ftp://x.test")).toBeUndefined();
	expect(validNodeBase("http://x.test/?q=1")).toBeUndefined();
	expect(validNodeBase("http://x.test/#frag")).toBeUndefined();
	expect(validNodeBase("garbage")).toBeUndefined();
	expect(validNodeBase("")).toBeUndefined();
});

// --- the consumer call: one node, up next ----------------------------------

test("200: shim's own shape — one node, no menu", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", handout("http://162.19.240.67:3381")],
			["https://shim-b.test/hypersnap/next", handout("https://sizzle.onchain.cooking")],
		]),
	);
	const verdict = await fetchNextNode(FLEET);
	expect(verdict.status).toBe(200);
	// the wire shape is shim's own contract — a single key
	expect(Object.keys(verdict.body).sort()).toEqual(["node"]);
	const node = (verdict.body as { node?: string }).node ?? "";
	expect(["http://162.19.240.67:3381", "https://sizzle.onchain.cooking"]).toContain(node);
});

test("a junk handout is a miss another member's valid answer rescues", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", handout("ftp://nope")],
			["https://shim-b.test/hypersnap/next", handout("http://real.test:3381")],
		]),
	);
	const verdict = await fetchNextNode(FLEET);
	expect(verdict.status).toBe(200);
	expect((verdict.body as { node?: string }).node).toBe("http://real.test:3381");
});

test("a member without the endpoint never decides — the other member answers", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", text404()],
			["https://shim-b.test/hypersnap/next", handout("http://x.test:3381")],
		]),
	);
	const verdict = await fetchNextNode(FLEET);
	expect(verdict.status).toBe(200);
	expect((verdict.body as { node?: string }).node).toBe("http://x.test:3381");
});

test("malformed 200 bodies (plain-text pages) are rescuable too", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", malformed()],
			["https://shim-b.test/hypersnap/next", handout("http://x.test:3381")],
		]),
	);
	const verdict = await fetchNextNode(FLEET);
	expect(verdict.status).toBe(200);
	expect((verdict.body as { node?: string }).node).toBe("http://x.test:3381");
});

test("a hung source sits down on timeout; the fleet answers anyway", async () => {
	// The lead's observed 8s hang, compressed: a fetch that accepts and
	// never answers — but honors init.signal like the real fetch does.
	// Single healthy member alongside it answers the call.
	const urls = new Set(["https://shim-a.test/hypersnap/next"]);
	globalThis.fetch = (async (
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		if (urls.has(String(input))) {
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
			});
		}
		return handout("http://x.test:3381")();
	}) as typeof fetch;
	const started = Date.now();
	const verdict = await fetchNextNode(
		{ SHIM_POTATO_BASE: "https://shim-a.test,https://shim-b.test" },
		{ timeoutMs: 25 },
	);
	expect(verdict.status).toBe(200);
	expect((verdict.body as { node?: string }).node).toBe("http://x.test:3381");
	expect(Date.now() - started).toBeLessThan(2_000);
});

test("every source failed ⇒ 503 (an outage, loud — never a false node)", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", text404()],
			["https://shim-b.test/hypersnap/next", cf502()],
		]),
	);
	const verdict = await fetchNextNode(FLEET);
	expect(verdict.status).toBe(503);
	expect(verdict.body).toEqual({
		error: "every fleet source failed without answering",
	});
});

test("answered but all junk ⇒ 502", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", handout("garbage")],
			["https://shim-b.test/hypersnap/next", handout("ftp://nope")],
		]),
	);
	const verdict = await fetchNextNode(FLEET);
	expect(verdict.status).toBe(502);
	expect((verdict.body as { error?: string }).error).toContain("no valid node");
});

test("no var ⇒ the legacy single-host roster (the default base)", async () => {
	const asked: string[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		asked.push(String(input));
		return handout("http://x.test:3381")();
	}) as typeof fetch;
	const verdict = await fetchNextNode({ SHIM_POTATO_BASE: "" });
	expect(asked).toEqual(["https://shim.artlu.xyz/hypersnap/next"]);
	expect(verdict.status).toBe(200);
});

// --- the plural ask: K nodes, one wave (owner call Nov 29 2026) ------------

test("plural wave: exactly K slots, round-robin over the fleet in var order", async () => {
	const asked: string[] = [];
	const dealt = [
		"http://n1.test:3381",
		"http://n2.test:3381",
		"http://n3.test:3381",
		"http://n4.test:3381",
	];
	const deal = dealFrom(dealt);
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		asked.push(String(input));
		return deal();
	}) as typeof fetch;
	const verdict = await fetchNextNodes(FLEET, 7);
	// leg i asks member i % m: 7 legs over 2 members = [4, 3] — the same
	// total slots 7 serial calls burn, inside one wave
	expect(asked.filter((u) => u === "https://shim-a.test/hypersnap/next")).toHaveLength(4);
	expect(asked.filter((u) => u === "https://shim-b.test/hypersnap/next")).toHaveLength(3);
	expect(verdict.status).toBe(200);
	// the pool only held 4 distinct — a short array is the pool's truth
	expect((verdict.body as { nodes?: string[] }).nodes).toHaveLength(4);
});

test("plural 200: one key, distinct bases, junk handouts contribute nothing", async () => {
	// 5 legs over 2 members: a deals 3, b deals 2 — a's third deal is the
	// junk handout, ANSWERED alongside the valid ones, so the rescue
	// filter is exercised for real (the singular's junk law, per-leg)
	const aHand = ["http://x.test:1", "http://y.test:2", "ftp://junk"];
	const bHand = ["http://x.test:1", "http://z.test:3"];
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", dealFrom(aHand)],
			["https://shim-b.test/hypersnap/next", dealFrom(bHand)],
		]),
	);
	const verdict = await fetchNextNodes(FLEET, 5);
	expect(verdict.status).toBe(200);
	expect(Object.keys(verdict.body).sort()).toEqual(["nodes"]);
	expect(new Set((verdict.body as { nodes?: string[] }).nodes)).toEqual(
		new Set(["http://x.test:1", "http://y.test:2", "http://z.test:3"]),
	);
});

test("plural 200 partial: never padded — one node from every leg is one entry", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", handout("http://only.test:3381")],
			["https://shim-b.test/hypersnap/next", handout("http://only.test:3381")],
		]),
	);
	const verdict = await fetchNextNodes(FLEET, 5);
	expect(verdict.status).toBe(200);
	expect(verdict.body).toEqual({ nodes: ["http://only.test:3381"] });
});

test("plural 503: every leg failed without answering — the singular bytes", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", text404()],
			["https://shim-b.test/hypersnap/next", cf502()],
		]),
	);
	const verdict = await fetchNextNodes(FLEET, 3);
	expect(verdict.status).toBe(503);
	expect(verdict.body).toEqual({
		error: "every fleet source failed without answering",
	});
});

test("plural 502: answered but all junk — the singular bytes", async () => {
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", handout("garbage")],
			["https://shim-b.test/hypersnap/next", handout("ftp://nope")],
		]),
	);
	const verdict = await fetchNextNodes(FLEET, 3);
	expect(verdict.status).toBe(502);
	expect(verdict.body).toEqual({
		error: "sources answered but no valid node in any handout",
	});
});

test("plural wave: a hung member sits down on the timeout, bounded as ever", async () => {
	const urls = new Set(["https://shim-a.test/hypersnap/next"]);
	globalThis.fetch = (async (
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		if (urls.has(String(input))) {
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
			});
		}
		return handout("http://x.test:3381")();
	}) as typeof fetch;
	const started = Date.now();
	const verdict = await fetchNextNodes(
		{ SHIM_POTATO_BASE: "https://shim-a.test,https://shim-b.test" },
		2,
		{ timeoutMs: 25 },
	);
	expect(verdict.status).toBe(200);
	expect(verdict.body).toEqual({ nodes: ["http://x.test:3381"] });
	expect(Date.now() - started).toBeLessThan(2_000);
});

// --- the verbose surface is GONE (owner call Nov 28 2026). The modes
// --- are: the singular contract (no n, or n=1) and the plural ask
// --- (?n=2..7, owner call Nov 29 2026). Every other param — and every
// --- other NAME (?count=, ?limit=) — is still unknown-param noise;
// --- only the exact name n carries meaning, and a wrong VALUE on it
// --- 400s loudly before any fleet fetch.

// --- the route -------------------------------------------------------------

test("HTML twin: the retro landing page, edge-cacheable, agent-signed", async () => {
	const res = await app.request("/~/next", undefined, {});
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toContain("text/html");
	expect(res.headers.get("cache-control")).toBe("public, s-maxage=60");
	// agents that only read headers still find the JSON twin
	expect(res.headers.get("link")).toBe('</~/next?format=json>; rel="alternate"');
	const html = await res.text();
	expect(html).toContain("We <span class=\"wn-got\">Got</span> Next");
	// the visible agent notice — the honored request forms, in words
	expect(html).toContain("?format=json");
	expect(html).toContain("Accept: application/json");
	expect(html).toContain('id="wn-floor"');
	// the machine-discoverable twin, for crawlers
	expect(html).toContain('rel="alternate" type="application/json"');
});

test("JSON twin: 200 + no-store + shim's own singular shape", async () => {
	route(new Map([["https://shim-a.test/hypersnap/next", handout("http://x.test:3381")]]));
	const res = await app.request("/~/next?format=json", undefined, FLEET);
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toContain("application/json");
	expect(res.headers.get("cache-control")).toBe("no-store");
	const body = (await res.json()) as Record<string, unknown>;
	expect(Object.keys(body).sort()).toEqual(["node"]);
	expect(body.node).toBe("http://x.test:3381");
});

test("JSON twin: unknown params are noise — ?verbose=1 is the singular shape", async () => {
	route(new Map([["https://shim-a.test/hypersnap/next", handout("http://x.test:3381")]]));
	const res = await app.request("/~/next?format=json&verbose=1", undefined, FLEET);
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toBe("no-store");
	const body = (await res.json()) as Record<string, unknown>;
	// the diagnostic surface was removed (owner call Nov 28 2026) — no
	// param re-opens the rich round; the answer is always one node
	expect(Object.keys(body).sort()).toEqual(["node"]);
});

test("JSON twin: paste accidents negotiate JSON, not the human page", async () => {
	route(new Map([["https://shim-a.test/hypersnap/next", handout("http://x.test:3381")]]));
	// a snippet's closing quote linkified into the URL — the observed
	// production paste accident (format=json%22 decodes to json")
	const quoted = await app.request("/~/next?format=json%22", undefined, FLEET);
	expect(quoted.status).toBe(200);
	expect(quoted.headers.get("content-type")).toContain("application/json");
	expect(quoted.headers.get("cache-control")).toBe("no-store");
	const body = (await quoted.json()) as Record<string, unknown>;
	// still the singular contract — the paste accident names no n
	expect(Object.keys(body).sort()).toEqual(["node"]);
	// case artifacts ride the same normalization
	const upper = await app.request("/~/next?format=JSON", undefined, FLEET);
	expect(upper.headers.get("content-type")).toContain("application/json");
});

test("Accept-only JSON negotiates JSON under the bare URL", async () => {
	route(new Map([["https://shim-a.test/hypersnap/next", handout("http://x.test:3381")]]));
	const res = await app.request("/~/next", {
		headers: { Accept: "application/json" },
	}, FLEET);
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toContain("application/json");
	expect(res.headers.get("cache-control")).toBe("no-store");
});

test("~/ trailing-slash law: 301 to the canonical URL, search preserved", async () => {
	const res = await app.request("/~/next/", undefined, {});
	expect(res.status).toBe(301);
	expect(res.headers.get("location")).toBe("/~/next");
	const withQuery = await app.request("/~/next/?format=json", undefined, {});
	expect(withQuery.status).toBe(301);
	expect(withQuery.headers.get("location")).toBe("/~/next?format=json");
});

test("the /api/ index advertises the JSON twin", async () => {
	const res = await app.request("/api/", undefined, {});
	const body = (await res.json()) as Record<string, string>;
	expect(body.next).toBe("/~/next?format=json");
	expect(body.nextMany).toBe("/~/next?format=json&n=10");
});

// --- the plural route: ?n=K on the JSON twin (owner call Nov 29 2026) ------

test("JSON twin: ?n=10 rides the cap — {\"nodes\"}, no-store", async () => {
	const dealt = ["http://x.test:1", "http://y.test:2", "http://z.test:3"];
	route(
		new Map([
			["https://shim-a.test/hypersnap/next", dealFrom(dealt)],
			["https://shim-b.test/hypersnap/next", dealFrom(dealt)],
		]),
	);
	const res = await app.request("/~/next?format=json&n=10", undefined, FLEET);
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toContain("application/json");
	expect(res.headers.get("cache-control")).toBe("no-store");
	const body = (await res.json()) as { nodes?: string[] };
	expect(Object.keys(body).sort()).toEqual(["nodes"]);
	expect((body.nodes ?? []).every((node) => dealt.includes(node))).toBe(true);
});

test("JSON twin: ?n=1 stays on the singular bytes — shape follows the ask", async () => {
	route(new Map([["https://shim-a.test/hypersnap/next", handout("http://x.test:3381")]]));
	const res = await app.request("/~/next?format=json&n=1", undefined, FLEET);
	expect(res.status).toBe(200);
	const body = (await res.json()) as Record<string, unknown>;
	expect(Object.keys(body).sort()).toEqual(["node"]);
	expect(body.node).toBe("http://x.test:3381");
});

test("JSON twin: junk n is a loud 400 before any fleet fetch", async () => {
	// The pin is the 400 itself, not a thrown stub: fetchHandout swallows
	// any fetch rejection into a "network" fail, so a regressed gate would
	// answer 503 like an outage (or hang the NaN-leg asks) — it would
	// never propagate the throw. Only a correct gate answers 400 here.
	route(new Map());
	for (const bad of ["abc", "0", "-1", "1.5", "", "%20", "11"]) {
		const res = await app.request(`/~/next?format=json&n=${bad}`, undefined, FLEET);
		expect(res.status).toBe(400);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const body = (await res.json()) as { error?: string };
		expect(body.error).toContain("between 1 and 10");
	}
	const named = await app.request("/~/next?format=json&n=abc", undefined, FLEET);
	expect(await named.json()).toEqual({
		error: `n must be an integer between 1 and 10 (got "abc")`,
	});
});

test("HTML twin: n is not a mode there — ?n=10 with a browser ask is the page", async () => {
	route(new Map()); // no fleet fetch may happen — the HTML twin is query-blind
	const res = await app.request("/~/next?n=10", undefined, {});
	expect(res.status).toBe(200);
	expect(res.headers.get("content-type")).toContain("text/html");
});

test("~/ trailing-slash law holds for n: 301 preserves the search", async () => {
	const res = await app.request("/~/next/?n=3", undefined, {});
	expect(res.status).toBe(301);
	expect(res.headers.get("location")).toBe("/~/next?n=3");
});
