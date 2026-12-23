'use client'

import type { FormEvent } from 'react'

const STORE_CHAT = 'https://wa.me/573244790777'

/** Hands the message over to the store's WhatsApp, already written: the site itself has nowhere to receive it. */
export default function ContactForm() {
  const openStoreChat = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const read = (field: string) => String(form.get(field) ?? '').trim()
    const email = read('email')
    const message = `Hola, soy ${read('name')}${email ? ` (${email})` : ''}.\nAsunto: ${read('subject')}\n\n${read('message')}`
    window.open(`${STORE_CHAT}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer')
  }

  return (
    <form onSubmit={openStoreChat} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-[14px]">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="contact-name" style={fieldLabelStyle}>Nombre completo</label>
          <input id="contact-name" name="name" required style={fieldInputStyle} placeholder="Tu nombre" />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label htmlFor="contact-email" style={fieldLabelStyle}>Correo electrónico</label>
          <input id="contact-email" name="email" type="email" style={fieldInputStyle} placeholder="tu@correo.com" />
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label htmlFor="contact-subject" style={fieldLabelStyle}>Asunto</label>
        <select id="contact-subject" name="subject" style={fieldInputStyle}>
          <option>Consulta sobre un pedido</option>
          <option>Pedido especial / personalización</option>
          <option>Seguimiento de pedido</option>
          <option>Garantía o reparación</option>
          <option>Otro</option>
        </select>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label htmlFor="contact-message" style={fieldLabelStyle}>Mensaje</label>
        <textarea id="contact-message" name="message" required style={{ ...fieldInputStyle, resize: 'vertical', minHeight: 120 }} placeholder="Cuéntanos en qué podemos ayudarte..." />
      </div>
      <button type="submit" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 10, padding: '16px 28px', borderRadius: 999, fontWeight: 700, fontSize: 15, background: 'var(--coral)', color: '#fff', boxShadow: '0 8px 22px rgba(212,132,138,.35)', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
        Enviar por WhatsApp
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
      </button>
      <p style={{ margin: 0, fontSize: 13, color: 'var(--gray-warm)', textAlign: 'center' }}>
        Se abrirá WhatsApp con tu mensaje listo para enviar.
      </p>
    </form>
  )
}

const fieldLabelStyle: React.CSSProperties = {
  fontSize: 12, fontWeight: 700, color: 'var(--navy)', letterSpacing: '.04em', textTransform: 'uppercase',
}

const fieldInputStyle: React.CSSProperties = {
  background: 'var(--cream-warm)', border: '1.5px solid rgba(27,42,74,.08)', borderRadius: 12,
  padding: '12px 14px', fontFamily: 'inherit', fontSize: 14, color: 'var(--navy)',
  outline: 'none', width: '100%',
}
