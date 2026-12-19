import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useNavigate, Navigate } from 'react-router-dom'
import { Eye, EyeOff, Lock, LogIn, Mail, ShieldAlert } from 'lucide-react'
import { useAuth } from '@/auth/AuthContext'
import { consumeIdleSignoutNotice } from '@/auth/idle'

/**
 * Credential login. Accounts are created by an administrator — there is no sign-up.
 * Left: the fleet at the mine at dusk, the logo on a white plate so its navy
 * lettering reads, and a mono "terminal" line over the headline. Right: sign-in.
 */
const MONO = 'ui-monospace, "JetBrains Mono", "Cascadia Mono", Consolas, monospace'

export default function LoginPage() {
  const { user, login } = useAuth()
  const navigate = useNavigate()
  const navy = false // a navy right side is kept as an option; the white one is in use
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [caps, setCaps] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [idleNotice, setIdleNotice] = useState(false)

  useEffect(() => { if (consumeIdleSignoutNotice()) setIdleNotice(true) }, [])

  if (user) return <Navigate to="/" replace />

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(''); setIdleNotice(false)
    // A password manager can fill the boxes without firing onChange; use what the boxes show.
    const form = e.currentTarget
    const domEmail = (form.elements.namedItem('email') as HTMLInputElement | null)?.value ?? ''
    const domPassword = (form.elements.namedItem('password') as HTMLInputElement | null)?.value ?? ''
    setLoading(true)
    const res = await login(email || domEmail, password || domPassword)
    if (res.ok) navigate(res.landing || '/')
    else { setError(res.reason || 'Sign-in failed.'); setLoading(false) }
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.('CapsLock') ?? false)

  // Right-side palette: the current white sign-in, or the navy one from the mockup.
  const t = navy
    ? { bg: 'bg-navy', h: 'text-white', sub: 'text-white/65', label: 'text-white/85', input: 'border-white/15 bg-white/[0.04] text-white placeholder-white/35', icon: 'text-white/45', note: 'border-white/10 bg-white/[0.04] text-white/55', foot: 'text-white/40', kicker: 'text-white/75' }
    : { bg: 'bg-canvas', h: 'text-navy', sub: 'text-status-neutral', label: 'text-navy', input: 'border-navy/15 bg-white text-navy', icon: 'text-status-neutral', note: 'border-navy/10 bg-navy/[0.04] text-status-neutral', foot: 'text-status-neutral/70', kicker: 'text-navy/70' }
  const inputCls = `h-12 w-full rounded-[10px] border-[1.5px] pl-11 text-sm outline-none transition focus:border-brand focus:shadow-[0_0_0_3px_rgba(209,107,33,0.15)] ${t.input}`

  return (
    <div className="flex h-screen w-screen overflow-hidden font-sans">
      {/* LEFT: the photo */}
      <div className="relative hidden overflow-hidden bg-navy md:block md:basis-[56%]">
        <img src="/login-fleet.webp" alt="" className="absolute inset-0 h-full w-full object-cover object-[50%_55%]" />
        {/* Shade the top for the logo and the bottom for the type */}
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(10,16,34,0.55)_0%,rgba(10,16,34,0)_22%,rgba(10,16,34,0)_50%,rgba(10,16,34,0.88)_100%)]" />
        <div className="pointer-events-none absolute inset-0 opacity-[0.04] [background-image:repeating-linear-gradient(0deg,#fff_0,#fff_1px,transparent_1px,transparent_3px)]" />

        {/* Logo on a white plate so it always shows */}
        <div className="absolute left-8 top-8 z-10 flex items-center gap-4 lg:left-11 lg:top-10">
          <div className="rounded-xl bg-white/95 px-3.5 py-2 shadow-[0_8px_30px_rgba(0,0,0,0.35)]">
            <img src="/logo.png" alt="INZU MCS" className="block h-11 object-contain" />
          </div>
          <span className="h-8 w-px bg-[#FF8A3D]" />
          <div>
            <div className="font-display text-[19px] font-bold tracking-tight text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.6)]">INZU MCS Limited</div>
            <div className="text-xs text-white/70">Transport · Safety · Compliance</div>
          </div>
        </div>

        {/* Headline: bold sans, with a neon mono "terminal" line */}
        <div className="absolute bottom-0 left-0 z-10 w-full p-8 lg:p-11">
          <div className="mb-3 flex items-center gap-2 text-[12px] uppercase tracking-[0.28em] text-[#FF8A3D] drop-shadow-[0_0_8px_rgba(255,122,47,0.7)]" style={{ fontFamily: MONO }}>
            <span className="h-[3px] w-8 rounded bg-[#FF8A3D] shadow-[0_0_10px_#FF8A3D]" />
            &gt; Fleet.online_<span className="animate-pulse">█</span>
          </div>
          <p className="m-0 font-display text-[clamp(30px,3.4vw,50px)] font-bold leading-[1.02] tracking-tight text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.6)]">
            Fleet, safety <span className="text-transparent [-webkit-text-stroke:1.5px_#FF8A3D] drop-shadow-[0_0_12px_rgba(255,106,61,0.55)]">&amp;</span> compliance.
          </p>
          <p className="m-0 mt-2 text-sm text-white/75">Solwezi (Kansanshi) &amp; Kalumbila (Trident), Zambia</p>
        </div>
      </div>

      {/* RIGHT: the sign-in, as today */}
      <div className={`relative flex flex-1 flex-col items-center justify-center overflow-auto px-6 py-8 sm:px-12 ${t.bg}`}>
        {/* Orange corner accents from the mockup */}
        <span aria-hidden className="pointer-events-none absolute right-0 top-0 hidden h-12 w-40 border-b-2 border-[#FF8A3D]/80 md:block [clip-path:polygon(25%_0,100%_0,100%_100%,0_100%)]" />
        <span aria-hidden className="pointer-events-none absolute bottom-0 right-0 hidden h-14 w-56 border-t-2 border-[#FF8A3D]/80 md:block [clip-path:polygon(25%_0,100%_0,100%_100%,0_100%)]" />

        <div className="w-full max-w-[420px]">
          {/* Phones: the photo and logo as a header card */}
          <div className="relative mb-7 h-40 overflow-hidden rounded-2xl md:hidden">
            <img src="/login-fleet.webp" alt="" className="absolute inset-0 h-full w-full object-cover object-[50%_60%]" />
            <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(10,16,34,0)_30%,rgba(10,16,34,0.8)_100%)]" />
            <div className="absolute left-3 top-3 rounded-lg bg-white/95 px-2.5 py-1.5"><img src="/logo.png" alt="INZU MCS" className="block h-8 object-contain" /></div>
            <div className="absolute bottom-3 left-3 text-[11px] uppercase tracking-[0.25em] text-[#FF8A3D]" style={{ fontFamily: MONO }}>&gt; Fleet.online_</div>
          </div>

          <div className="mb-7">
            <div className={`mb-2 text-[12px] font-semibold uppercase tracking-[0.35em] ${t.kicker}`}>INZU Workstation</div>
            <div className="mb-4 h-[3px] w-10 rounded bg-brand" />
            <h1 className={`m-0 mb-1.5 font-display text-[34px] font-bold tracking-tight ${t.h}`}>Sign in</h1>
            <p className={`m-0 text-sm ${t.sub}`}>Use the credentials issued by your administrator.</p>
          </div>

          {idleNotice && (
            <div className={`mb-4 flex items-start gap-2 rounded-lg border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm ${navy ? 'text-white' : 'text-navy'}`}>
              <ShieldAlert size={16} className="mt-0.5 shrink-0 text-status-warning" />
              <span>For your security, you were signed out after 2 hours of inactivity. Please sign in again.</span>
            </div>
          )}
          {error && <div role="alert" className="mb-4 rounded-lg border border-status-critical/30 bg-status-critical/5 px-3 py-2 text-sm text-status-critical">{error}</div>}

          <form onSubmit={submit} className="space-y-4">
            <label className="block">
              <span className={`mb-1.5 block text-xs font-medium ${t.label}`}>Email</span>
              <div className="relative">
                <Mail size={17} className={`pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 ${t.icon}`} />
                <input type="email" name="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus autoComplete="username"
                  className={`${inputCls} pr-3.5`} placeholder="you@inzumcs.com" />
              </div>
            </label>
            <label className="block">
              <span className={`mb-1.5 flex items-center justify-between text-xs font-medium ${t.label}`}>
                Password {caps && <span className="font-normal text-status-warning">Caps Lock is on</span>}
              </span>
              <div className="relative">
                <Lock size={17} className={`pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 ${t.icon}`} />
                <input type={show ? 'text' : 'password'} name="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyUp={onKey} onKeyDown={onKey}
                  autoComplete="current-password" placeholder="Enter password" className={`${inputCls} pr-11`} />
                <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}
                  className={`absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1.5 hover:text-brand ${t.icon}`}>
                  {show ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </label>
            <button type="submit" disabled={loading}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-[10px] bg-[linear-gradient(90deg,#F07A22,#F0523A)] font-display text-[15px] font-semibold tracking-wide text-white shadow-[0_8px_24px_rgba(240,90,50,0.35)] transition hover:brightness-110 disabled:opacity-70">
              <LogIn size={17} /> {loading ? 'Signing in…' : 'Enter Workstation'}
            </button>
          </form>

          <div className={`mt-6 rounded-lg border px-3.5 py-3 ${t.note}`}>
            <p className="m-0 text-[12px] leading-relaxed">Accounts are issued by the administrator. For access, contact your system administrator.</p>
          </div>
          <p className={`mt-4 text-[11px] ${t.foot}`}>© {new Date().getFullYear()} INZU MCS Limited · Confidential</p>
        </div>
      </div>
    </div>
  )
}
