// /~/next — "We Got Next": Hypersnap node discovery, served off the
// shim fleet's piggybacking contract. Upstream is shim's GET
// /hypersnap/next (Cache-Control: no-store): each call advances that
// shim's own cursor and hands out node base URL(s) — consumers append
// /v1/... or /v2/... and call the node directly, with their own
// failover.
//
// The owner call (Nov 28 2026): the singular answer is a single node —
// never a menu. No consumer can choose intelligently between raw node
// bases (paradox of choice, insufficient context), so the no-n call
// answers exactly one question: "which node is up next?" The load
// balancing is not the consumer's problem: every call races ALL fleet
// members' cursors simultaneously — one GET per member — and network
// jitter decides which member's handout lands first. Successive calls
// land on different members' pools; no node gets slammed, no member
// over-burned. This IS the consumption mode shim's README prescribes
// for racing consumers ("burn one cursor slot each and even out on
// wrap — the jitter-randomization racing consumers get for free").
//
// The wire shape is shim's own discovery contract — a fleet-wide
// failover wrapper: anything coded against one host's /hypersnap/next
// works unchanged against ours. Singular: {"node": string}. Plural
// (shim's native ?n=K, owner call Nov 29 2026, max_n=10): {"nodes":
// [...]}. Grammar is strict digits, NO repair (charset-gate law):
// absent or n=1 is the singular contract byte-for-byte; 2..NEXT_MAX_N
// is plural; anything else (junk, 0, negative, over-cap) is a loud 400
// BEFORE any fleet fetch — a computed want-minus-have deficit must
// never silently become "everything"; the dangerous direction is the
// loud direction.
//
// Plural POLA (rewired once shim grew native ?n=): ONE
// /hypersnap/next?n=K GET per fleet member, raced — the same decide-
// early structure as singular. The K-slot round-robin burn was the
// polyfill when shim only had singular; with native plural that path
// crossed independent cursors and returned short arrays. Pass-through
// restores "asking the cap sees the whole distinct list." Verdicts
// stay the singular's: zero answered ⇒ 503, answered-but-all-junk ⇒
// 502, else 200. nodes is the winning handout's truth after per-base
// validation, NEVER padded; wrap client-side (nodes[i % nodes.length])
// if you need more attempts. Arrival order only — never sorted, never
// rotated, no cross-call stability promise.
//
// House law (each earned by live probing, Nov 28 2026):
//  - the floor is the fleet: every SHIM_POTATO_BASE member is asked
//    under its own seat id. No single host decides.
//  - nobody holds the clock: per-GET timeout, raced in parallel. A hung
//    source sits down; it never sets the endpoint's latency.
//  - junk don't count: a member without the endpoint (404, plain-text
//    bodies, Cloudflare 502 pages), a malformed body, or a junk node
//    value is per-source vocabulary — a junk handout is a MISS another
//    member's valid answer can rescue, never a verdict.
//  - clean the ball: the winning handout is validated like shim
//    validates its own pool — http(s) bases only (IP:port and plain
//    http are the real shape), trailing slashes stripped,
//    query/fragment rejected.
//  - no stashing the rock: upstream is no-store BY DESIGN (the cursor
//    exists to spread callers), so our JSON answers no-store too.

import { collectiveRace, type RaceLeg } from "./race.ts";
import { fleetBases, SHIM_DEFAULT_BASE } from "./shim.ts";

/** Per-GET timeout. Sized to keep the fleet's slowest member from
 * setting the endpoint's latency (the lead once hung 8s on this route). */
export const NEXT_SOURCE_TIMEOUT_MS = 3_500;

/** The plural ask's cap (mirrors shim's: start at 10, matching the
 * pool of ten validators — asking the cap sees the whole distinct
 * list in one call). The 400 that names it is the rule's statement,
 * never a silent clamp. Raising it later only widens the promise
 * (over-cap 400s become 200s); the shapes never move. */
export const NEXT_MAX_N = 10;

/** Loose env shape so tests and the route both fit (Env has the var). */
export type NextEnv = { SHIM_POTATO_BASE?: string | null };

/** The consumer contract — shim's own discovery shape, byte-compatible. */
export type NextNodeJson = { node: string };
/** The plural ask: the one-key plural lift — {"node"} → {"nodes"}. */
export type NextNodesJson = { nodes: string[] };
/** The loud verdicts: an outage, or a round where every handout was junk. */
export type NextErrorJson = { error: string };
export type NextJson = NextNodeJson | NextNodesJson | NextErrorJson;

export type NextVerdict = {
	status: 200 | 502 | 503;
	body: NextJson;
};

/** The contract shape of one singular handout (shim: {node: string}). */
function handoutNode(body: unknown): string | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const node = (body as { node?: unknown }).node;
	return typeof node === "string" ? node : undefined;
}

/** The contract shape of one plural handout (shim: {nodes: string[]}). */
function handoutNodes(body: unknown): string[] | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const nodes = (body as { nodes?: unknown }).nodes;
	if (!Array.isArray(nodes)) return undefined;
	if (!nodes.every((n) => typeof n === "string")) return undefined;
	return nodes as string[];
}

/**
 * Validate + normalize a handout the way shim validates its own pool:
 * http(s) only, query/fragment rejected (the pool composes paths by
 * concatenation — a query would swallow the path), trailing slashes
 * stripped, host present. Undefined = junk.
 */
export function validNodeBase(raw: string): string | undefined {
	const trimmed = raw.trim().replace(/\/+$/, "");
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return undefined;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	if (url.search !== "" || url.hash !== "" || url.host === "") return undefined;
	return trimmed;
}

/** Keep order, drop junk + duplicates — the pool's truth for one handout. */
function validatedDistinct(raw: string[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		const node = validNodeBase(entry);
		if (node !== undefined && !seen.has(node)) {
			seen.add(node);
			out.push(node);
		}
	}
	return out;
}

type SingularHandout =
	| { kind: "handout"; node: string }
	| { kind: "fail"; error: string };

type PluralHandout =
	| { kind: "handout"; nodes: string[] }
	| { kind: "fail"; error: string };

/** One GET of /hypersnap/next (singular). Never throws — every outcome is a value. */
async function fetchSingularHandout(
	base: string,
	timeoutMs: number,
): Promise<SingularHandout> {
	try {
		const res = await fetch(`${base}/hypersnap/next`, {
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok) {
			return { kind: "fail", error: `HTTP ${res.status}` };
		}
		const body = (await res.json().catch(() => undefined)) as unknown;
		const node = handoutNode(body);
		if (node === undefined) {
			// 200 with a non-JSON or shapeless body — plain-text
			// NOT_FOUND pages and Cloudflare error pages land here.
			return { kind: "fail", error: "malformed" };
		}
		return { kind: "handout", node };
	} catch (error) {
		// AbortSignal.timeout surfaces as AbortError/TimeoutError.
		return /abort|timeout/i.test(String(error))
			? { kind: "fail", error: "timeout" }
			: { kind: "fail", error: "network" };
	}
}

/** One GET of /hypersnap/next?n=K (shim's native plural). Never throws. */
async function fetchPluralHandout(
	base: string,
	n: number,
	timeoutMs: number,
): Promise<PluralHandout> {
	try {
		const res = await fetch(`${base}/hypersnap/next?n=${n}`, {
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok) {
			return { kind: "fail", error: `HTTP ${res.status}` };
		}
		const body = (await res.json().catch(() => undefined)) as unknown;
		const nodes = handoutNodes(body);
		if (nodes === undefined) {
			return { kind: "fail", error: "malformed" };
		}
		return { kind: "handout", nodes };
	} catch (error) {
		return /abort|timeout/i.test(String(error))
			? { kind: "fail", error: "timeout" }
			: { kind: "fail", error: "network" };
	}
}

function fleetTargets(env: NextEnv | undefined): string[] {
	const bases = fleetBases(env?.SHIM_POTATO_BASE ?? null);
	// No var: the legacy single-host roster (dev/test scaffolding — the
	// same convention raceShimProbe keeps for every other shim read).
	return bases.length > 0 ? bases : [SHIM_DEFAULT_BASE];
}

/**
 * THE consumer call: one node, up next. Races every fleet member's
 * /hypersnap/next simultaneously — one cursor slot per member — and the
 * first VALID handout settles. A junk handout (answers but fails
 * validation) is a miss another member rescues; every member errored is
 * a 503 (an outage, loud); answered-but-all-junk is a 502. Verdict:
 *  - 200 {"node": base} — shim's own contract;
 *  - 503 {"error": ...} — every source failed without answering;
 *  - 502 {"error": ...} — sources answered, zero valid nodes survived.
 */
export async function fetchNextNode(
	env: NextEnv | undefined,
	opts: { timeoutMs?: number } = {},
): Promise<NextVerdict> {
	const timeoutMs = opts.timeoutMs ?? NEXT_SOURCE_TIMEOUT_MS;
	const targets = fleetTargets(env);

	const result = await collectiveRace({
		// All-zero delays: every cursor burns its slot at once — the
		// simultaneous race is the jitter that spreads the load.
		delays: targets.map(() => 0),
		legs: targets.map((base) => async (): Promise<RaceLeg<string>> => {
			const r = await fetchSingularHandout(base, timeoutMs);
			if (r.kind === "fail") return { kind: "error", fallback: undefined };
			const node = validNodeBase(r.node);
			return node !== undefined
				? { kind: "found", value: node }
				: // answered in shape, junk in content — a rescuable miss.
					{ kind: "miss", fallback: undefined };
		}),
	});

	if (result.kind === "found") {
		return { status: 200, body: { node: result.value } };
	}
	if (result.kind === "miss") {
		return {
			status: 502,
			body: { error: "sources answered but no valid node in any handout" },
		};
	}
	return {
		status: 503,
		body: { error: "every fleet source failed without answering" },
	};
}

/**
 * THE plural ask: K nodes, one response. ONE /hypersnap/next?n=K GET
 * per fleet member — shim's native plural, raced exactly like the
 * singular (first valid handout settles; junk/malformed is a
 * rescuable miss). Per-leg classes match the singular's (fetch fail /
 * malformed 200 = failed-without-answering; shape-valid handout =
 * answered, even if every entry is junk after validation):
 *  - 200 {"nodes": [...]} — the winning handout's validated distinct
 *    bases, shim order, NEVER padded (a short array is that member's
 *    pool truth, not a defect);
 *  - 503 {"error": ...} — every member failed without answering;
 *  - 502 {"error": ...} — members answered, zero valid nodes survived.
 */
export async function fetchNextNodes(
	env: NextEnv | undefined,
	n: number,
	opts: { timeoutMs?: number } = {},
): Promise<NextVerdict> {
	const timeoutMs = opts.timeoutMs ?? NEXT_SOURCE_TIMEOUT_MS;
	const targets = fleetTargets(env);

	const result = await collectiveRace({
		delays: targets.map(() => 0),
		legs: targets.map((base) => async (): Promise<RaceLeg<string[]>> => {
			const r = await fetchPluralHandout(base, n, timeoutMs);
			if (r.kind === "fail") return { kind: "error", fallback: undefined };
			const nodes = validatedDistinct(r.nodes);
			return nodes.length > 0
				? { kind: "found", value: nodes }
				: { kind: "miss", fallback: undefined };
		}),
	});

	if (result.kind === "found") {
		return { status: 200, body: { nodes: result.value } };
	}
	if (result.kind === "miss") {
		return {
			status: 502,
			body: { error: "sources answered but no valid node in any handout" },
		};
	}
	return {
		status: 503,
		body: { error: "every fleet source failed without answering" },
	};
}
