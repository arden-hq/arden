// Says whether the site's database answers. The daily Landing health job calls it: the request is
// database activity, which keeps the free Supabase project from pausing, and a 503 fails the job.
export function createHealthHandler({ url, key, fetch: request = fetch }) {
  return async (_req, res) => {
    let ok = false
    if (url && key) {
      try {
        const result = await request(`${url}/rest/v1/downloads?select=country&limit=1`, {
          headers: { apikey: key, Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(5000)
        })
        ok = result.ok
      } catch {}
    }
    res.statusCode = ok ? 200 : 503
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ database: ok ? "ok" : "down" }))
  }
}

export default createHealthHandler({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY })
