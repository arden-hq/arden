export const DMG = "https://downloads.fromarden.com/mac/latest/Arden-latest-arm64.dmg"
const bot = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|curl|wget|headless/i

export function createDownloadHandler({ url, key, fetch: request = fetch }) {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Location", DMG)
    const agent = String(req.headers["user-agent"] ?? "")
    if (req.method === "GET" && url && key && agent && !bot.test(agent)) {
      const country = String(req.headers["x-vercel-ip-country"] ?? "")
      try {
        await request(`${url}/rest/v1/downloads`, {
          method: "POST",
          headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=minimal" },
          body: JSON.stringify({ country: /^[A-Z]{2}$/.test(country) ? country : null }),
          signal: AbortSignal.timeout(3000)
        })
      } catch {}
    }
    res.statusCode = 302
    res.end()
  }
}

export default createDownloadHandler({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY })
