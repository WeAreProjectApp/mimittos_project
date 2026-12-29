/** The name that the form of a plush gives to each thing the server can refuse. */
export const NAME_IN_THE_FORM: Record<string, string> = {
  title: 'Título',
  slug: 'Slug (URL)',
  category: 'Categoría',
  badge: 'Badge',
  lead_description: 'Descripción corta',
  description: 'Descripción completa',
  specifications: 'Especificaciones técnicas',
  care_instructions: 'Instrucciones de cuidado',
  discount_pct: 'Descuento (%)',
  display_order: 'Orden de posición en catálogo',
  size_prices_data: 'Tallas y precios',
  available_color_ids: 'Colores disponibles',
  huella_extra_cost: 'Personalizaciones',
  corazon_extra_cost: 'Personalizaciones',
  audio_extra_cost: 'Personalizaciones',
}

type FailedSave = { response?: { status?: number; data?: unknown } }

/** Tell the shop why a plush was not saved. Most answers of the server come in English, field by field. */
export function peluchSaveErrorMessage(error: unknown): string {
  const response = (error as FailedSave).response

  if (response?.status === 400 && response.data && typeof response.data === 'object') {
    const refused = response.data as Record<string, unknown>
    // Two answers are ours, in Spanish, and say what to do: a limit of the shop, and a size that was deleted.
    const sizes = refused.size_prices_data
    const ours = refused.detail ?? (Array.isArray(sizes) ? sizes[0] : undefined)
    if (typeof ours === 'string') return ours

    if (String(refused.slug).includes('already exists')) {
      return 'Ya hay otro peluche con ese slug. Cámbialo en «Slug (URL)» y guarda de nuevo.'
    }
    const names = new Set(Object.keys(refused).map((field) => NAME_IN_THE_FORM[field]).filter(Boolean))
    if (names.size > 0) return `No se pudo guardar. Revisa ${[...names].map((name) => `«${name}»`).join(', ')}.`
  }
  // The session is shared by every tab, so this one can save again after signing in from another.
  if (response?.status === 403) {
    return 'Tu sesión se cerró. Entra de nuevo en otra pestaña y vuelve a guardar en ésta: así no pierdes lo que escribiste.'
  }
  return 'No se pudo guardar el peluche. Intenta de nuevo.'
}
