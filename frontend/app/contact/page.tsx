import Link from 'next/link'

import ContactForm from '@/components/contact/ContactForm'

export default function ContactPage() {
  return (
    <main>
      {/* Breadcrumb */}
      <div className="mx-auto px-4 sm:px-8 lg:px-10 py-5 flex items-center gap-2" style={{ maxWidth: 1360, fontSize: 13, color: 'var(--gray-warm)' }}>
        <Link href="/" style={{ color: 'var(--gray-warm)' }}>Inicio</Link>
        <span style={{ opacity: .5 }}>/</span>
        <b style={{ color: 'var(--navy)', fontWeight: 700 }}>Contacto</b>
      </div>

      {/* Page title */}
      <div className="mx-auto px-4 sm:px-8 lg:px-10 pt-2 pb-10" style={{ maxWidth: 1360 }}>
        <div style={eyebrowStyle}>Estamos aquí para ti</div>
        <h1 style={{ fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 56, color: 'var(--navy)', letterSpacing: '-.02em', lineHeight: 1.08, maxWidth: 700 }}>
          Escríbenos — nos encanta escucharte.
        </h1>
        <p style={{ color: 'var(--gray-warm)', fontSize: 17, marginTop: 14, maxWidth: 580, lineHeight: 1.6 }}>
          ¿Tienes una pregunta, una idea especial o quieres saber más de tus peluches? Aquí estamos.
        </p>
      </div>

      {/* Content */}
      <div className="mx-auto px-4 sm:px-8 lg:px-10 pb-16 grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-10" style={{ maxWidth: 1360 }}>
        {/* Form */}
        <div style={{ background: '#fff', borderRadius: 'var(--radius-lg)', padding: 40, boxShadow: 'var(--shadow-sm)' }}>
          <h2 style={{ fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 26, color: 'var(--navy)', marginBottom: 24 }}>Envíanos un mensaje</h2>
          <ContactForm />
        </div>

        {/* Info */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          {/* WhatsApp */}
          <a href="https://wa.me/573244790777" target="_blank" rel="noopener noreferrer" style={{ background: '#25D366', borderRadius: 'var(--radius-lg)', padding: 28, display: 'flex', gap: 20, alignItems: 'center', color: '#fff', textDecoration: 'none', boxShadow: '0 10px 30px rgba(37,211,102,.3)' }}>
            <div className="anim-floatA" style={{ flexShrink: 0, width: 60, height: 60, borderRadius: '50%', background: 'rgba(255,255,255,.2)', display: 'grid', placeItems: 'center' }}>
              <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.5 15.2L2 22l4.9-1.5A10 10 0 1 0 12 2z" /></svg>
            </div>
            <div>
              <strong style={{ display: 'block', fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 20 }}>WhatsApp — respuesta rápida</strong>
              <span style={{ fontSize: 14, opacity: .9 }}>+57 3244790777 · Lunes a viernes 8am–7pm</span>
            </div>
          </a>

          {/* Email */}
          <div style={{ background: '#fff', borderRadius: 'var(--radius-lg)', padding: 28, boxShadow: 'var(--shadow-sm)', display: 'flex', gap: 20, alignItems: 'center' }}>
            <div className="anim-floatB" style={{ flexShrink: 0, width: 52, height: 52, borderRadius: 16, background: 'var(--pink-melo)', color: 'var(--coral)', display: 'grid', placeItems: 'center' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m2 7 10 6 10-6" /></svg>
            </div>
            <div>
              <strong style={{ display: 'block', fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 16, color: 'var(--navy)' }}>Correo electrónico</strong>
              <a href="mailto:hola@mimittos.com" style={{ color: 'var(--coral)', fontSize: 14, fontWeight: 600 }}>hola@mimittos.com</a>
              <span style={{ display: 'block', fontSize: 13, color: 'var(--gray-warm)' }}>Respondemos en menos de 24 horas</span>
            </div>
          </div>

          {/* Location */}
          <div style={{ background: '#fff', borderRadius: 'var(--radius-lg)', padding: 28, boxShadow: 'var(--shadow-sm)', display: 'flex', gap: 20, alignItems: 'center' }}>
            <div className="anim-floatA" style={{ animationDelay: '1.5s', flexShrink: 0, width: 52, height: 52, borderRadius: 16, background: 'var(--pink-melo)', color: 'var(--coral)', display: 'grid', placeItems: 'center' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" /><circle cx="12" cy="9" r="2.5" /></svg>
            </div>
            <div>
              <strong style={{ display: 'block', fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 16, color: 'var(--navy)' }}>Nuestro taller</strong>
              <span style={{ fontSize: 14, color: 'var(--gray-warm)' }}>Bogotá · Localidad Rafael Uribe Uribe</span>
              <span style={{ display: 'block', fontSize: 13, color: 'var(--gray-warm)' }}>Calle 49 B Sur #5B-93</span>
            </div>
          </div>

          {/* FAQ link */}
          <div style={{ background: 'linear-gradient(135deg,var(--cream-peach),var(--pink-melo))', borderRadius: 'var(--radius-lg)', padding: 28 }}>
            <strong style={{ display: 'block', fontFamily: "'Quicksand', sans-serif", fontWeight: 700, fontSize: 18, color: 'var(--navy)', marginBottom: 8 }}>¿Tienes una pregunta frecuente?</strong>
            <p style={{ fontSize: 14, color: 'var(--gray-warm)', lineHeight: 1.6, marginBottom: 14 }}>
              Puede que ya tengamos la respuesta en nuestra sección de preguntas frecuentes.
            </p>
            <Link href="/#faq" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 20px', borderRadius: 999, fontWeight: 600, fontSize: 14, background: 'var(--coral)', color: '#fff' }}>
              Ver preguntas frecuentes →
            </Link>
          </div>
        </div>
      </div>
    </main>
  )
}

const eyebrowStyle: React.CSSProperties = {
  color: 'var(--coral)', fontFamily: "'Quicksand', sans-serif",
  fontWeight: 600, fontSize: 13, letterSpacing: '.16em', textTransform: 'uppercase', marginBottom: 8,
}
