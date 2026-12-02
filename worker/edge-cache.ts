// Edge-shell cache — the invariant, the gate, and the put/get for caching
// server-rendered cast-page shells at the edge (Workers Cache API).
//
// THE INVARIANT (decided Oct 2026, before rollout): a cached shell must be
// byte-indistinguishable from the cold server render a link-preview bot
// would immortalize. Concretely, only a FOUND render with canonical body
// text may enter the cache — link-only (fail-open) pages, 404 consensus
// misses, 503s, text-blind wins (mention-stripped raw text; a body can't
// self-heal) and JSON variants pass through fresh, every time. Negative
// caching would rebuild the SPOF in disguise: under collective parity a
// miss is exactly what a pending fleet leg might rescue. And since OG meta
// derives only from the found cast, every cached shell is preview-identical
// to a cold render — bots warm the cache with the preview they would have
// cached anyway.
//
// The second half of the gate is the REQUEST side: only personalization-
// free requests participate. A request carrying the fc_client cookie gets
// the server-rendered personalized page (badge / auto-open / pill order)
// exactly as before — today that means a pass-through; when personalization
// moves client-side, cookie-holders join the cache with their badge
// applied after paint. TTL: 12h (s-maxage=43200) for casts and for the
// profile shell (identity-only). The casts-and-replies list surface sits
// at 10 min — it renders mutable casts again. Cast content is immutable,
// so the cast TTL is a hit-rate knob (global click tails run on timezone
// offsets), not a freshness knob. Profile shells used to sit at 10 min
// for freshness; scraper-dominated re-crawls made that a shim re-fill
// tax, so the identity-only shell shares the cast TTL. The casts page
// kept the 10 min freshness knob when the list came back (Nov 2026) —
// its scraper re-fill tax is the cost of serving the list. SHELL_SALT
// remains the manual purge when a deploy fixes a render/script bug that
// cached shells must pick up (asset URLs in the shell are static paths
// and self-heal on deploy; inline scripts do not).

/** Edge TTL for a cast shell: 12h — covers the global, timezone-staggered
 * click tail of a share. The only knob, since casts are immutable. */
export const SHELL_TTL_SECONDS = 43_200;

/** Edge TTL for profile-family shells (the identity-only profile page).
 * Same 12h as casts.
 *
 * History: 10 min was a freshness knob (bio/pfp/signed flip; owners check
 * their own pages). Traffic is now scraper-dominated — AE shows a steady
 * ~100 cast-resolves/min on forkcaster.xyz walking mostly bot profiles —
 * and a 10 min TTL meant every re-crawl re-filled through shim. With the
 * profile surface identity-only and cookie-blind (personalization is
 * client-side), the shared Workers Cache key can sit for the cast TTL
 * without baking per-visitor bytes. Freshness for real owners is the
 * tradeoff; SHELL_SALT remains the manual purge when a deploy must drop
 * every shell at once. Unique-URL sprays still cold-miss once per colo
 * per URL; repeats within the window never reach shim. */
export const PROFILE_SHELL_TTL_SECONDS = SHELL_TTL_SECONDS;

/** Edge TTL for the casts-and-replies list shell: 10 min — the pre-12h
 * freshness knob, restored with the 10-cast list (Nov 2026). The page
 * shows mutable casts (and mutable authorship context), so a 12h shell
 * would freeze a feed for half a day; the list surface accepts the
 * re-fill tax that pushed the identity-only profile shell to 12h. */
export const CASTS_SHELL_TTL_SECONDS = 600;

/** Cache-key salt — the invalidation tool. Bump to drop every shell at
 * once (there is no global purge for the Workers Cache API). v2: purges
 * shells cached from text-blind raw-node wins, whose body text was missing
 * mention names (the race now holds those wins until canonical text is
 * available — and never caches them). v3: purges shells cached from the
 * pre-sheet UI — the bare pill row + the on-page auto-open chip; the
 * sheet-era markup and scripts differ. v4: purges shells carrying the
 * old sheet CSS — the exit transition ran unconditionally, and on WebKit
 * (no `overlay` support) a closed sheet could linger rendered over the
 * bottom action rows, eating their taps; the @supports-gated choreography
 * must reach cached shells. v5: purges shells from the pre-primary sheet
 * UX — kind-aware copy ("Open this cast in…"), the "Open automatically
 * next time" toggle label, the connected unsigned-notice line, and the
 * single-offer bare-row shape; the resolution-first primary is a
 * client-side rewrite and needs no purge itself. v6: purges quote-blind
 * partial shells carrying the broken QUOTE_FILL selector — the script
 * queried .farcaster-embed, a class no element carries (the library's
 * tokens are all compounds), so the heal silently no-oped on every
 * partial page since it shipped; the container-targeting script must
 * reach cached shells. v7: the display waterfall (displayNameOf) —
 * toCastData author.displayName falls through to username/fname (a
 * no-displayName author's card name was an empty <p>), and profile
 * h1/og:title fallbacks flip to username-first for no-displayName,
 * fname≠username authors; cached shells carry the old empty-name and
 * fname-first-fallback bytes. v8: warpcats.com chrome — the wordmark
 * follows the host, and a floor FarCat chip rides the header. Shells
 * cached on that host still say forkcaster; the header CSS lives in
 * every shell. v9: that chip moves to a banner under the footer, on
 * every shell page. v10: the banner shows the highest ask at 168px,
 * not the floor at pfp size. v11: the cat is no longer baked into the
 * shell; the page fills #farcat-mount from /farcat.json. v12: the
 * casts-and-replies list returned (the ONE list surface) — shells from
 * the identity-only feed-waypoint era were stored at 12h with the
 * no-list page, and a zone-cache purge cannot reach this layer. v13:
 * per-host favicon link in the shell head (fork vs cat). */
export const SHELL_SALT = "v13";

/** Request-side gate: only HTML requests may read or fill the shell
 * cache. JSON variants bypass entirely. (Personalization is client-side
 * on cast pages, so cookies no longer affect eligibility.) */
export function shellRequestEligible(facts: { wantsJson: boolean }): boolean {
	return !facts.wantsJson;
}

export type ShellOutcome = {
	status: number;
	kind: "found" | "not-found" | "unreachable";
	partial: boolean;
	/**
	 * False marks a text-blind win (body text possibly missing mention
	 * names). Absent/true ⇒ canonical. The cast race sets it; the profile
	 * family (shim-only) is canonical by construction and omits it.
	 */
	textCanonical?: boolean;
};

/** Response-side gate — THE INVARIANT: only a found render whose body text
 * is canonical is worth immortalizing. Quote-blind partials are safe to
 * cache because their OG meta is complete (meta never depends on quotes)
 * and their bodies self-heal per view (QUOTE_FILL_SCRIPT re-fetches the
 * fresh no-store fragment on every page view) — nothing stale is ever
 * shown. Text-blind wins are NOT: their body text may be missing mention
 * names and nothing can heal a body, so they pass through fresh every
 * time. Link-only (fail-open), consensus misses, outages and JSON variants
 * never enter the cache, so a stale or empty preview can never be served
 * from it. */
export function shellWorthCaching(outcome: ShellOutcome): boolean {
	return (
		outcome.status === 200 &&
		outcome.kind === "found" &&
		outcome.textCanonical !== false
	);
}

/**
 * The cache key: salted and query-free. Incoming queries (fbclid, tgWeb*,
 * ?format=json, …) never fork keys — a link shared through any parameter-
 * adding surface hits the one shell. The salt rides as a query so distinct
 * salt eras never collide.
 */
export function shellCacheKey(url: URL): Request {
	return new Request(`${url.origin}${url.pathname}?shell=${SHELL_SALT}`);
}

type EdgeCache = Cache;

/** Resolved lazily — the Workers runtime has it always; tests install a
 * mock on globalThis.caches after import, and environments without any
 * (bun's bare test globals) make every get/put a no-op. */
const edgeCache = (): EdgeCache | undefined =>
	(globalThis as unknown as { caches?: { default: EdgeCache } }).caches?.default;

/**
 * Serve a cached shell, or undefined. Hit responses are rewritten
 * `cache-control: no-store` — the edge already did the caching; browsers
 * must pass every click through so cookie-holders' next personalized
 * render (and any fresh shell) is what they see.
 */
export async function getShell(key: Request): Promise<Response | undefined> {
	const cache = edgeCache();
	if (!cache) return undefined; // no Cache API (tests) — pass through
	try {
		const hit = await cache.match(key);
		if (!hit) return undefined;
		const headers = new Headers(hit.headers);
		headers.set("cache-control", "no-store");
		headers.set("x-forkcaster-shell", "hit");
		return new Response(hit.body, { status: hit.status, headers });
	} catch {
		return undefined; // the cache is an optimization, never a dependency
	}
}

/**
 * Store a shell (the caller has already passed BOTH gates and clones the
 * response — the visitor's copy is untouched). Best-effort by contract:
 * any failure is swallowed, because a cache miss only costs a render.
 */
export async function putShell(
	key: Request,
	response: Response,
	ttlSeconds: number = SHELL_TTL_SECONDS,
): Promise<void> {
	const cache = edgeCache();
	if (!cache) return;
	try {
		const headers = new Headers(response.headers);
		// The CDN directive governs the zone's Cache Rule, not this layer
		// — layer 2 is governed solely by ttlSeconds below. Strip it so
		// the stored copy keeps today's exact semantics.
		headers.delete("cdn-cache-control");
		headers.set("cache-control", `public, s-maxage=${ttlSeconds}`);
		headers.set("x-forkcaster-shell", "fill");
		await cache.put(
			key,
			new Response(response.body, { status: response.status, headers }),
		);
	} catch {
		// Cache is best-effort — a failed put is invisible to the visitor.
	}
}
