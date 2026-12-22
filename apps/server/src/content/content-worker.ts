import { serveWorker } from "../lib/worker-host.js"
import { fitPng } from "./fit-png.js"
import { readHtml } from "./html.js"
import type { ContentJobs } from "./jobs.js"
import { matchLines } from "./match-lines.js"
import { readPdfText } from "./pdf.js"

serveWorker<ContentJobs>({ html: readHtml, match: matchLines, pdf: readPdfText, png: fitPng })
