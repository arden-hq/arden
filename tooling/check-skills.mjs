import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "..")
const folder = path.join(root, ".agents/skills")
const REPO_PATH = /`((?:apps|libs|tooling|docs)\/[^`\s*]+)`/g
const FRONTMATTER = /^---\nname:\s*([a-z0-9-]+)\ndescription:\s*.+\n---\n/

const faults = readdirSync(folder, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((entry) => {
    const file = `.agents/skills/${entry.name}/SKILL.md`
    const full = path.join(root, file)
    if (!existsSync(full)) return [`${file} is missing`]
    const text = readFileSync(full, "utf8")
    const issues = []
    const match = FRONTMATTER.exec(text)
    if (match === null) issues.push(`${file} must start with YAML frontmatter (name + description)`)
    else if (match[1] !== entry.name) issues.push(`${file} frontmatter name "${match[1]}" does not match folder "${entry.name}"`)
    for (const named of new Set([...text.matchAll(REPO_PATH)].map((item) => item[1]))) {
      if (!existsSync(path.join(root, named))) {
        issues.push(`${file} names ${named}, which does not exist`)
      }
    }
    return issues
  })

if (faults.length > 0) {
  console.error(faults.join("\n"))
  process.exit(1)
}
