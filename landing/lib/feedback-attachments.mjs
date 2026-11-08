
export const reportId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

export async function signAttachments({ id, paths, url, call }) {
  const list = Array.isArray(paths) ? paths : []
  return await Promise.all(list.map(async (path, index) => {
    if (index > 2 || typeof path !== "string" || !new RegExp(`^${id}(?:/[0-2])?\\.jpg$`).test(path)) throw Error("Invalid attachment")
    const signed = await call(`/storage/v1/object/sign/feedback-attachments/${path}`, { method: "POST", body: JSON.stringify({ expiresIn: 900 }) })
    if (!signed.ok) throw Error("attachment")
    const value = await signed.json()
    if (typeof value.signedURL !== "string" || !value.signedURL.startsWith("/object/sign/")) throw Error("attachment URL")
    return `${url}/storage/v1${value.signedURL}`
  }))
}
