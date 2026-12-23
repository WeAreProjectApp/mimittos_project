/** The name that the panel gives to each thing the server can refuse. */
const NAME_IN_THE_FORM: Record<string, string | undefined> = {
  title: 'Título',
  slug: 'Slug (URL)',
  category: 'Categoría',
  badge: 'Badge',
  lead_description: 'Descripción corta',
  description: 'Descripción completa',
  specifications: 'Especificaciones',
  care_instructions: 'Cuidados',
  discount_pct: 'Descuento (%)',
  display_order: 'Orden de posición en catálogo',
  size_prices_data: 'Tallas y precios',
  available_color_ids: 'Colores disponibles',
  huella_extra_cost: 'Personalizaciones',
  corazon_extra_cost: 'Personalizaciones',
  audio_extra_cost: 'Personalizaciones',
}

/** Tell the shop why a plush was not saved. The server answers in English, field by field. */
export function peluchSaveErrorMessage(error: unknown): string {
  const { status, data } = (error as { response?: { status?: number; data?: unknown } }).response ?? {}

  if (status === 400 && data && typeof data === 'object') {
    const refused = data as Record<string, unknown>
    if (String(refused.slug).includes('already exists')) {
      return 'Ya hay otro peluche con ese slug. Cámbialo en «Slug (URL)» y guarda de nuevo.'
    }
    const names = new Set(Object.keys(refused).map((field) => `«${NAME_IN_THE_FORM[field] ?? field}»`))
    return `No se pudo guardar. Revisa ${[...names].join(', ')}.`
  }
  // The session is shared by every tab, so this one can save again after signing in from another.
  if (status === 403) {
    return 'Tu sesión se cerró. Entra de nuevo en otra pestaña y vuelve a guardar en ésta: así no pierdes lo que escribiste.'
  }
  return 'No se pudo guardar el peluche. Intenta de nuevo.'
}
