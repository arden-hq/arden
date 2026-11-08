const accessName = "__Host-arden-access"
const refreshName = "__Host-arden-refresh"
const cookie = (name, value, age) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`
const readCookie = (req, name) => String(req.headers.cookie ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1)

export function createOwnerAuth({ url, key, ownerEmail, fetch: request = fetch }) {
  const allowed = (user) => typeof user?.email === "string" && user.email.toLowerCase() === ownerEmail.toLowerCase() && Boolean(user.email_confirmed_at)
  const call = (path, body, token = key) => request(`${url}/auth/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { apikey: key, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000)
  })
  const setSession = (res, session) => {
    res.setHeader("Set-Cookie", [cookie(accessName, session.access_token, 3600), cookie(refreshName, session.refresh_token, 7 * 86400), cookie("__Host-arden-admin", "", 0)])
  }
  const clear = (res) => res.setHeader("Set-Cookie", [cookie(accessName, "", 0), cookie(refreshName, "", 0), cookie("__Host-arden-admin", "", 0)])
  return {
    async handle(req, res, body) {
      if (req.method === "POST") {
        if (body?.action === "email") {
          if (typeof body.email !== "string" || body.email.trim().toLowerCase() !== ownerEmail.toLowerCase()) return res.status(403).json({ error: "This inbox is restricted to its owner." })
          const redirect = `https://${req.headers.host}/admin/feedback`
          const result = await call(`/otp?redirect_to=${encodeURIComponent(redirect)}`, { email: ownerEmail, create_user: true })
          if (!result.ok) return res.status(result.status === 429 ? 429 : 503).json({ error: "Couldn't send the sign-in email. Wait a minute and try again." })
          return res.status(200).json({ ok: true })
        }
        if (body?.action === "session" && typeof body.accessToken === "string" && typeof body.refreshToken === "string" && /^[A-Za-z0-9._-]{20,8192}$/.test(body.accessToken) && /^[A-Za-z0-9._-]{8,8192}$/.test(body.refreshToken)) {
          const result = await call("/user", undefined, body.accessToken)
          if (!result.ok || !allowed(await result.json())) return res.status(403).json({ error: "This account cannot access the inbox." })
          setSession(res, { access_token: body.accessToken, refresh_token: body.refreshToken })
          return res.status(200).json({ ok: true })
        }
        return res.status(400).json({ error: "Invalid sign-in request." })
      }
      let token = readCookie(req, accessName)
      if (token) {
        const result = await call("/user", undefined, token)
        if (result.ok && allowed(await result.json())) {
          if (req.method !== "DELETE") return true
          const logout = await call("/logout?scope=local", {}, token)
          if (!logout.ok) return res.status(503).json({ error: "Couldn't sign out. Try again." })
          clear(res); return res.status(200).json({ ok: true })
        }
      }
      const refresh = readCookie(req, refreshName)
      if (refresh && req.method !== "DELETE") {
        const result = await call("/token?grant_type=refresh_token", { refresh_token: refresh })
        if (result.ok) {
          const session = await result.json()
          if (allowed(session.user) && typeof session.access_token === "string" && typeof session.refresh_token === "string") { setSession(res, session); return true }
        }
      }
      clear(res)
      if (req.method === "DELETE") return res.status(200).json({ ok: true })
      return res.status(401).json({ error: "Sign in to view feedback." })
    }
  }
}
