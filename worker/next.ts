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
// The plural mode (owner call Nov 29 2026, max_n=10): ?n=K on
// the JSON twin asks for K nodes in ONE response — {"nodes": [...]},
// the one-key plural lift of shim's contract. Grammar is strict digits,
// NO repair (charset-gate law): absent or n=1 is the singular contract
// byte-for-byte; 2..NEXT_MAX_N is plural; anything else (junk, 0,
// negative, over-cap) is a loud 400 BEFORE any fleet fetch — a computed
// want-minus-have deficit must never silently become "everything"; the
// dangerous direction is the loud direction. K legs fire round-robin
// over the fleet (leg i asks member i % m): exactly K cursor slots —
// the same total K serial calls burn — inside one bounded wave,
// early-settling once K distinct handouts have landed. The verdicts
// are the singular's, over K slots: zero answered ⇒ 503,
// answered-but-all-junk ⇒ 502, else 200. nodes is the pool's truth,
// NEVER padded: a short array means the fleet held fewer distinct
// valid nodes — the answer is complete, not defective; wrap client-side
// (nodes[i % nodes.length]) if you need more attempts, the same
// even-out-on-wrap the singular prescribes. Arrival order only —
// nodes[0] is the answer the singular call would have given that wave;
// never sorted, never rotated, no cross-call stability promise.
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

/** The plural ask's cap (owner call Nov 29 2026: start at 10, matching
 * shim's pool of ten validators — asking the cap sees the whole
 * distinct list in one call). Burn
 * scales with n — leg i asks member i % m — so the cap IS the
 * flood-control, and the 400 that names it is the rule's statement,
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

/**
 * THE plural ask: K nodes, one response. K legs fire round-robin over
 * the fleet (leg i asks member i % m) — exactly K cursor slots, the
 * same total K serial one-node calls burn — inside ONE bounded wave,
 * zero stagger. Verdicts are the singular's over K slots, with the
 * singular's exact per-leg classes inherited (fetchHandout fail,
 * malformed 200 included = failed-without-answering; shape-valid
 * handout = answered, even if its content is junk):
 *  - 200 {"nodes": [...]} — 1..K DISTINCT validated bases, arrival
 *    order, NEVER padded (a short array is the pool's truth, not a
 *    defect; early-settled once K distinct have landed);
 *  - 503 {"error": ...} — every leg failed without answering;
 *  - 502 {"error": ...} — legs answered, zero distinct valid survived.
 */
export async function fetchNextNodes(
	env: NextEnv | undefined,
	n: number,
	opts: { timeoutMs?: number } = {},
): Promise<NextVerdict> {
	const timeoutMs = opts.timeoutMs ?? NEXT_SOURCE_TIMEOUT_MS;
	const targets = fleetTargets(env);
	// Exactly n cursor slots, round-robin in var order. `?? targets[0]`
	// is unreachable (fleetTargets is never empty) — it just satisfies
	// the index type without a non-null assertion.
	const member = (i: number): string =>
		targets[i % targets.length] ?? targets[0] ?? SHIM_DEFAULT_BASE;
	const legs = Array.from({ length: n }, (_, i) =>
		fetchHandout(member(i), timeoutMs),
	);

	const distinct: string[] = [];
	const seen = new Set<string>();
	let answered = 0;
	let settled = 0;

	return new Promise<NextVerdict>((resolve) => {
		const onLeg = (handout: Handout): void => {
			settled++;
			if (handout.kind === "handout") {
				answered++;
				const node = validNodeBase(handout.node);
				if (node !== undefined && !seen.has(node)) {
					seen.add(node);
					distinct.push(node);
				}
			}
			// Early settle once the ask is met — stragglers are discarded
			// (their slots were already burned; their answers just don't
			// matter). Same decide-early structure collectiveRace runs.
			if (distinct.length >= n || settled === legs.length) {
				if (distinct.length > 0) {
					resolve({ status: 200, body: { nodes: distinct } });
				} else if (answered > 0) {
					resolve({
						status: 502,
						body: { error: "sources answered but no valid node in any handout" },
					});
				} else {
					resolve({
						status: 503,
						body: { error: "every fleet source failed without answering" },
					});
				}
			}
		};
		for (const leg of legs) void leg.then(onLeg);
	});
}

