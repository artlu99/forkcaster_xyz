import { useEffect, useState } from 'preact/hooks'
import { siGithub, siGithubsponsors, siModelcontextprotocol, siOpenaccess } from 'simple-icons'
import { iconMark } from '../shared/icon-mark.ts'
// Dependency-free — same parser the worker uses for the cookie, and the
// registry's read-only per-kind summary line.
import { LAST_CLIENT_COOKIE, parseClientCookie } from '../worker/clients.ts'
import { kindSummary } from '../worker/client-registry.ts'
import { siteNameForHost, type FarcatPreview } from '../worker/site-chrome.ts'
import './App.css'

function readCookiePrefs() {
  const m = document.cookie.match(
    new RegExp(`(?:^|; )${LAST_CLIENT_COOKIE}=([^;]*)`),
  )
  // Cookie values may be percent-encoded (server Set-Cookie encodes
  // "|" as %7C).
  let v = ''
  try {
    v = m ? decodeURIComponent(m[1]) : ''
  } catch {
    v = m ? m[1] : ''
  }
  return parseClientCookie(v)
}

function delayNote(delay: number): string {
  if (delay === 0) return 'casts redirect immediately to your last-used app'
  const unit = delay === 1 ? 'second' : 'seconds'
  return `casts redirect to your last-used app after ${delay} ${unit}`
}

function delayValueText(delay: number): string {
  if (delay === 0) return 'immediately'
  return delay === 1 ? '1 second' : `${delay} seconds`
}

function AutoToggle() {
  const [auto, setAuto] = useState<'on' | 'off' | undefined>(undefined)
  const [delay, setDelay] = useState(5)
  useEffect(() => {
    const prefs = readCookiePrefs()
    if (prefs.auto) setAuto(prefs.auto)
    if (prefs.delay !== undefined) setDelay(prefs.delay)
  }, [])
  const save = (body: { auto?: 'on' | 'off'; delay?: number }) => {
    fetch('/prefs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {})
  }
  const set = (next: 'on' | 'off') => {
    setAuto(next)
    save({ auto: next, delay })
  }
  const commitDelay = (next: number) => {
    setDelay(next)
    save(auto ? { auto, delay: next } : { delay: next })
  }
  return (
    <div className="auto-prefs">
      <p className="auto-toggle">
        <span className="auto-label">auto-open</span>
        <button type="button" aria-pressed={auto === 'on'} onClick={() => set('on')}>On</button>
        <button type="button" aria-pressed={auto === 'off'} onClick={() => set('off')}>Off</button>
      </p>
      <label className="auto-delay">
        <span className="auto-label">delay</span>
        <input
          type="range"
          min={0}
          max={5}
          step={1}
          value={delay}
          aria-valuetext={delayValueText(delay)}
          style={{ '--fill': `${(delay / 5) * 100}%` }}
          onInput={(e) => setDelay(Number(e.currentTarget.value))}
          onChange={(e) => commitDelay(Number(e.currentTarget.value))}
        />
        <span className="auto-delay-value" aria-hidden="true">{delay}s</span>
      </label>
      <p className="auto-note">{delayNote(delay)}</p>
    </div>
  )
}

function KindSummary() {
  // Read-only per-kind line: what the cookie remembers per
  // surface — "Casts: Quorum · Profiles: inherits casts → Quorum".
  // Nothing without a cookie; nothing here writes.
  const [line, setLine] = useState<string | undefined>(undefined)
  useEffect(() => setLine(kindSummary(readCookiePrefs())), [])
  if (!line) return null
  return <p className="kind-summary">{line}</p>
}

function isFarcatPreview(value: unknown): value is FarcatPreview {
  if (!value || typeof value !== 'object') return false
  const cat = value as FarcatPreview
  return (
    typeof cat.name === 'string' &&
    typeof cat.href === 'string' &&
    cat.href.startsWith(
      'https://opensea.io/item/ethereum/0x9340204616750cb61e56437befc95172c6ff6606/',
    ) &&
    typeof cat.imageUrl === 'string' &&
    cat.imageUrl.startsWith('https://i2c.seadn.io/')
  )
}

function App() {
  // The landing is client-only, so the host is known on the first paint.
  const site = siteNameForHost(location.hostname)
  const [cat, setCat] = useState<FarcatPreview | null>(null)
  useEffect(() => {
    if (site !== 'warpcats') return
    document.title = 'warpcats — Farcaster casts, unfurled'
    const icon = document.querySelector('link[rel="icon"]')
    if (icon) icon.setAttribute('href', '/favicon-warpcats.svg')
    let cancelled = false
    fetch('/farcat.json')
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!cancelled && isFarcatPreview(body)) setCat(body)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [site])
  return (
    <>
      <section id="center">
        <p className="eyebrow">Farcaster, unfurled</p>
        <h1>{site}</h1>
        {cat ? (
          <a
            className="farcat-preview"
            href={cat.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            <img src={cat.imageUrl} alt={cat.name} width={168} height={168} />
            <span className="farcat-name">{cat.name}</span>
            {cat.priceLabel ? (
              <span className="farcat-price">{cat.priceLabel}</span>
            ) : null}
          </a>
        ) : null}
        <p className="lede">
          Every Farcaster cast, one clean link away — rendered straight from
          the chain. No app, no login.
        </p>
        <div className="examples">
          <a className="example" href="/darrylyeo/0xa7c5f470">
            <span className="path">/darrylyeo/0xa7c5f470</span>
            <span className="caption">signed author</span>
          </a>
          <a className="example" href="/cassie/0x934d79f6">
            <span className="path">/cassie/0x934d79f6</span>
            <span className="caption">unsigned author</span>
          </a>
        </div>
        <p className="lede footnote">
          Pages link to various Farcaster clients. Authors who haven't signed
          Farcaster's social smart contract are read-only in some of them,
          so their pages skip any app that requires signing.
        </p>
        <AutoToggle />
        <KindSummary />
        <p className="repo-link">
          <a href="https://github.com/artlu99/forkcaster_xyz">
            <span
              className="repo-mark"
              dangerouslySetInnerHTML={{ __html: iconMark(siGithub.svg) }}
            />
            MIT license
          </a>{' '}
          <span aria-hidden="true">·</span>{' '}
          <a href="https://github.com/artlu99/forkcaster_xyz/tree/main?tab=contributing-ov-file">
            <span
              className="repo-mark"
              dangerouslySetInnerHTML={{
                __html: iconMark(siGithubsponsors.svg),
              }}
            />
            Contributing
          </a>{' '}
          <span aria-hidden="true">·</span>{' '}
          <a href="/transparency">
            <span
              className="repo-mark"
              dangerouslySetInnerHTML={{
                __html: iconMark(siOpenaccess.svg),
              }}
            />
            Transparency
          </a>{' '}
          <span aria-hidden="true">·</span>{' '}
          <a href="/mcp" title="MCP server — get_cast_link">
            <span
              className="repo-mark"
              dangerouslySetInnerHTML={{
                __html: iconMark(siModelcontextprotocol.svg),
              }}
            />
            MCP
          </a>
        </p>
      </section>
      <div className="ticks"></div>
    </>
  )
}

export default App
