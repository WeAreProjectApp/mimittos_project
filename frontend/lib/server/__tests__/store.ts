export type Answer = { ok: boolean; status: number; json: () => Promise<unknown> }

export function answer(status: number, body: unknown = null): Answer {
  return { ok: status === 200, status, json: async () => body }
}

/**
 * Stands in for the network: a store that answers at its own address, by the path after /api/peluches/, with a blog
 * that has an entry unless the test says otherwise, and nobody listening anywhere else. The test restores global.fetch.
 */
export function openStore(origin: string, answers: Record<string, Answer>, blogs = answer(200, [{ id: 1 }])): jest.Mock {
  const catalog = `${origin}/api/peluches/`
  const visit = jest.fn(async (url: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted()
    if (url === `${origin}/api/blogs/`) return blogs
    if (!url.startsWith(catalog)) {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    }
    return answers[url.slice(catalog.length)] ?? answer(404)
  })
  global.fetch = visit as unknown as typeof fetch
  return visit
}
