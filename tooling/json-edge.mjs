import { readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"

export const parseJson = (text, source) => {
  try {
    return JSON.parse(text)
  } catch (cause) {
    const label = source ?? `(${text.slice(0, 80)})`
    throw new Error(`Not valid JSON in ${label}`, { cause })
  }
}

export const readJsonFileSync = (file) => parseJson(readFileSync(file, "utf8"), file)

export const readJsonFile = async (file) => parseJson(await readFile(file, "utf8"), file)

export const responseJson = (response) => response.json()
