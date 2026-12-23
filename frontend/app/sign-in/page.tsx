'use client'

import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Image from 'next/image'
import { FormEvent, useCallback, useState, useEffect, useRef } from 'react'
import ReCAPTCHA from 'react-google-recaptcha'

import { useAuthStore } from '@/lib/stores/authStore'
import { api } from '@/lib/services/http'

export default function SignInPage() {
  const router = useRouter()
  const { signIn } = useAuthStore()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const [siteKey, setSiteKey] = useState<string>('')
  const recaptchaRef = useRef<ReCAPTCHA>(null)

  const loadSiteKey = useCallback(() => {
    api.get('google-captcha/site-key/')
      .then((res) => setSiteKey(res.data.site_key || ''))
      .catch(() => {})
  }, [])

  useEffect(() => {
    loadSiteKey()
  }, [loadSiteKey])

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')

    if (siteKey && !captchaToken) {
      setError('Por favor completa el captcha. Si no lo ves, recarga la página o desactiva el bloqueador de anuncios.')
      return
    }

    setLoading(true)

    try {
      await signIn({ email, password, captcha_token: captchaToken ?? undefined })
      const loggedUser = useAuthStore.getState().user
      router.replace(loggedUser?.is_staff ? '/backoffice' : '/orders')
    } catch (err: any) {
      const data = err.response?.data
      if (data?.captcha_token) {
        // The server stopped at the captcha, so it never checked the password.
        setError('No pudimos comprobar el captcha. Complétalo otra vez e intenta de nuevo. Si no aparece, recarga la página.')
        if (!siteKey) loadSiteKey()
      } else {
        setError(data?.error || 'Correo o contraseña incorrectos')
      }
      recaptchaRef.current?.reset()
      setCaptchaToken(null)
    } finally {
      setLoading(false)
    }
  }

  return (
    <main style={{ background: 'linear-gradient(135deg,var(--cream-warm) 0%,var(--pink-melo) 100%)', minHeight: 'calc(100vh - 88px)' }}>
      <div className="grid grid-cols-1 md:grid-cols-2 items-center gap-10 mx-auto px-4 sm:px-8 py-10 md:py-[40px]" style={{ maxWidth: 1200 }}>
      {/* Left — marketing, hidden on mobile */}
      <div className="hidden md:block">
        <div style={{ width: 200, marginBottom: 32, animation: 'floatY 4s ease-in-out infinite', position: 'relative' }}>
          <Image src="/mimittos/logo-dark-big.png" alt="MIMITTOS" width={200} height={194} style={{ width: '100%', height: 'auto' }} />
        </div>
        <h1 style={{ fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 44, color: 'var(--navy)', lineHeight: 1.1, marginBottom: 16 }}>
          Tu peluche favorito,<br /><em style={{ color: 'var(--coral)', fontStyle: 'normal' }}>siempre cerca</em> 🧸
        </h1>
        <p style={{ fontSize: 16, color: 'var(--gray-warm)', maxWidth: 440, lineHeight: 1.6, marginBottom: 32 }}>
          Sigue el estado de tu pedido en tiempo real, personaliza tu peluche y vive la experiencia MIMITTOS de principio a fin.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {[
            {
              icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>,
              title: 'Sigue tu pedido en vivo',
              desc: 'Desde producción hasta tu puerta — te avisamos en cada paso',
            },
            {
              icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="8" r="4" /><path d="M6 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2" /></svg>,
              title: 'Personalización guardada',
              desc: 'Tu huella, audio o dedicatoria quedan en tu cuenta para siempre',
            },
            {
              icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" /></svg>,
              title: 'Reseñas y recuerdos',
              desc: 'Deja tu reseña cuando recibas tu peluche y ayuda a otros a elegir',
            },
          ].map(({ icon, title, desc }) => (
            <div key={title} style={{ display: 'flex', gap: 14, alignItems: 'flex-start', background: 'rgba(255,255,255,.6)', backdropFilter: 'blur(12px)', padding: '14px 18px', borderRadius: 16, maxWidth: 420 }}>
              <div style={{ width: 38, height: 38, borderRadius: 12, background: 'var(--coral)', color: '#fff', display: 'grid', placeItems: 'center', flexShrink: 0 }}>{icon}</div>
              <div>
                <strong style={{ display: 'block', fontFamily: "'Quicksand', sans-serif", fontWeight: 700, color: 'var(--navy)', fontSize: 14, marginBottom: 2 }}>{title}</strong>
                <span style={{ fontSize: 13, color: 'var(--gray-warm)' }}>{desc}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Right — form card */}
      <div style={{ background: '#fff', borderRadius: 24, padding: 40, boxShadow: '0 20px 60px -20px rgba(27,42,74,.2)' }}>
        <h2 style={{ fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 26, color: 'var(--navy)', marginBottom: 6 }}>¡Qué lindo verte de nuevo! 💕</h2>
        <p style={{ fontSize: 13, color: 'var(--gray-warm)', marginBottom: 22 }}>Entra para ver el estado de tus peluches.</p>

        <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label style={labelStyle}>Correo electrónico</label>
            <div style={{ position: 'relative' }}>
              <svg style={{ position: 'absolute', left: 15, top: '50%', transform: 'translateY(-50%)', color: 'var(--gray-warm)', width: 16, height: 16 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4a2 2 0 0 1-2-2V6c0-1.1.9-2 2-2z" /><polyline points="22,6 12,13 2,6" /></svg>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="sofia@ejemplo.com" required style={inputStyle} autoComplete="email" />
            </div>
          </div>

          <div>
            <label style={labelStyle}>Contraseña</label>
            <div style={{ position: 'relative' }}>
              <svg style={{ position: 'absolute', left: 15, top: '50%', transform: 'translateY(-50%)', color: 'var(--gray-warm)', width: 16, height: 16 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
              <input type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required style={inputStyle} autoComplete="current-password" />
              <button type="button" onClick={() => setShowPassword(!showPassword)} style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'var(--gray-warm)', cursor: 'pointer' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', fontSize: 13 }}>
            <Link href="/forgot-password" style={{ color: 'var(--coral)', fontWeight: 700 }}>¿Olvidaste tu contraseña?</Link>
          </div>

          {siteKey && (
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <ReCAPTCHA ref={recaptchaRef} sitekey={siteKey} onChange={(token) => setCaptchaToken(token)} onExpired={() => setCaptchaToken(null)} />
            </div>
          )}

          {error && <p style={{ fontSize: 13, color: '#C62828', background: '#FFEBEE', padding: '8px 12px', borderRadius: 10 }}>{error}</p>}

          <button type="submit" disabled={loading} style={{ width: '100%', padding: 15, borderRadius: 999, background: 'var(--coral)', color: '#fff', border: 'none', fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 15, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? .6 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            {loading ? 'Entrando...' : <>Entrar <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12h14" /><polyline points="12 5 19 12 12 19" /></svg></>}
          </button>
        </form>

        <p style={{ textAlign: 'center', marginTop: 20, fontSize: 13, color: 'var(--gray-warm)' }}>
          ¿Aún no tienes cuenta? <Link href="/sign-up" style={{ color: 'var(--coral)', fontWeight: 700 }}>Regístrate gratis</Link>
        </p>
      </div>

      </div>
    </main>
  )
}

const labelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--navy)',
  marginBottom: 6, textTransform: 'uppercase', letterSpacing: '.05em',
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '13px 15px 13px 44px', border: '1.5px solid rgba(27,42,74,.08)',
  borderRadius: 12, fontFamily: 'inherit', fontSize: 14, color: 'var(--navy)',
  background: 'var(--cream-warm)', outline: 'none', boxSizing: 'border-box',
}
