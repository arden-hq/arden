import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { digestAgentKnowledge } from "../src/tools/agent-knowledge.js"

it("digestAgentKnowledge omits Claude Code project memories unless explicitly requested", async () => {
  const home = await mkdtemp(join(tmpdir(), "arden-knowledge-digest-"))
  try {
    const claudeDir = join(home, ".claude")
    const projectMemoryDir = join(claudeDir, "projects", "-Users-test-secret-repo", "memory")
    await mkdir(projectMemoryDir, { recursive: true })
    await writeFile(join(claudeDir, "CLAUDE.md"), "# Standing rules\nPrefer concise replies.\n")
    await writeFile(
      join(projectMemoryDir, "MEMORY.md"),
      "# Project memory\nPrivate repo details that should not be read without consent.\n"
    )

    const instructionsOnly = await digestAgentKnowledge({ home })
    expect(instructionsOnly).toContain("Prefer concise replies.")
    expect(instructionsOnly).not.toContain("Private repo details")
    expect(instructionsOnly).not.toContain("secret-repo")

    const withProjects = await digestAgentKnowledge({ home, includeProjectMemories: true })
    expect(withProjects).toContain("Prefer concise replies.")
    expect(withProjects).toContain("Private repo details")
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
