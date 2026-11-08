/** The latest release's version, for the Download button. The bucket's
 *  update feed has it but sends no CORS header, so the page asks here. */
export default async function latest(_req, res) {
  res.setHeader("Content-Type", "application/json")
  try {
    const feed = await fetch("https://downloads.fromarden.com/mac/latest/latest-mac.yml", {
      signal: AbortSignal.timeout(3000)
    })
    const version = feed.ok ? /^version:\s*([\w.+-]+)\s*$/m.exec(await feed.text())?.[1] : undefined
    if (version === undefined) throw Error("no version in the feed")
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=86400")
    res.statusCode = 200
    res.end(JSON.stringify({ version }))
  } catch {
    res.setHeader("Cache-Control", "no-store")
    res.statusCode = 502
    res.end(JSON.stringify({ version: null }))
  }
}
