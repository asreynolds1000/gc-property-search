import { execFile } from 'child_process'
import { mkdtemp, writeFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

const INSTALL_HINT = 'Install poppler: brew install poppler (macOS) or apt install poppler-utils (Linux).'

/**
 * Extract text from a PDF with poppler's pdftotext.
 * - 'layout' keeps the page's spacing (good for reading minutes).
 * - 'tsv' gives one row per word with its position (good for tables).
 */
export async function pdfToText(pdf: Buffer, mode: 'layout' | 'tsv', signal?: AbortSignal): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'gc-pdftext-'))
  const pdfPath = join(dir, 'in.pdf')
  try {
    await writeFile(pdfPath, pdf)
    const flag = mode === 'tsv' ? '-tsv' : '-layout'
    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        'pdftotext',
        [flag, '-enc', 'UTF-8', pdfPath, '-'],
        { maxBuffer: 64 * 1024 * 1024, signal },
        (error, stdout, stderr) => {
          if (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
              reject(new Error(`pdftotext not found. ${INSTALL_HINT}`))
              return
            }
            if (mode === 'tsv' && /tsv/i.test(String(stderr))) {
              reject(new Error(`This pdftotext does not support -tsv (needs a recent poppler). ${INSTALL_HINT}`))
              return
            }
            reject(new Error(`pdftotext failed: ${String(stderr).trim() || error.message}`))
            return
          }
          resolve(stdout)
        },
      )
    })
    if (mode === 'tsv' && !output.startsWith('level\tpage_num')) {
      throw new Error(`pdftotext -tsv returned an unexpected format. ${INSTALL_HINT}`)
    }
    return output
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
