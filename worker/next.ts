// /~/next — "We Got Next": ONE node per call, served off the shim
// fleet's piggybacking contract. Upstream is shim's GET /hypersnap/next
// (OpenAPI: {node: string}, Cache-Control: no-store): each call advances
// that shim's own cursor and hands out ONE node base URL — consumers
// append /v1/... or /v2/... and call the node directly, with their own
// failover.
//
// The owner call (Nov 28 2026): the answer is a single node — never a
// menu. No consumer can choose intelligently between raw node bases
// (paradox of choice, insufficient context), so the endpoint answers
// exactly one question: "which node is up next?" The load balancing is
// not the consumer's problem: every call races ALL fleet members'
// cursors simultaneously — one cursor slot per member — and network
// jitter decides which member's handout lands first. Successive calls
// land on different members' pools; no node gets slammed, no member
// over-burned. This IS the consumption mode shim's README prescribes
// for racing consumers ("burn one cursor slot each and even out on
// wrap — the jitter-randomization racing consumers get for free").
//
// The wire shape is shim's own {"node": string} — a fleet-wide superset
// of shim's discovery endpoint: anything coded against one host's
// /hypersnap/next works unchanged against ours, with failover for free.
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

/** Loose env shape so tests and the route both fit (Env has the var). */
export type NextEnv = { SHIM_POTATO_BASE?: string | null };

/** The consumer contract — shim's own discovery shape, byte-compatible. */
export type NextNodeJson = { node: string };
/** The loud verdicts: an outage, or a round where every handout was junk. */
export type NextErrorJson = { error: string };
export type NextJson = NextNodeJson | NextErrorJson;

export type NextVerdict = {
	status: 200 | 502 | 503;
	body: NextJson;
};

/** The contract shape of one handout (shim OpenAPI: {node: string}). */
function handoutNode(body: unknown): string | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const node = (body as { node?: unknown }).node;
	return typeof node === "string" ? node : undefined;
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

type Handout =
	| { kind: "handout"; node: string }
	| { kind: "fail"; error: string };

/** One GET of /hypersnap/next. Never throws — every outcome is a value. */
async function fetchHandout(
	base: string,
	timeoutMs: number,
): Promise<Handout> {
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
			const r = await fetchHandout(base, timeoutMs);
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

