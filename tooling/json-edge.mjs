import { readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"

const invalid = (source) => new Error(`Not valid JSON in ${source}`)

export const parseJson = (text, source = "the input") => {
  try {
    return JSON.parse(text)
  } catch {
    throw invalid(source)
  }
}

export const readJsonFileSync = (file) => parseJson(readFileSync(file, "utf8"), file)

export const readJsonFile = async (file) => parseJson(await readFile(file, "utf8"), file)

export const responseJson = (response) => response.json()
