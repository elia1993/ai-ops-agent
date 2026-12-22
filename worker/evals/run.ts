/**
 * npm run eval                                 rules analyser, offline (what CI runs)
 * npm run eval -- --analyzer gemini            production prompt and model; needs GEMINI_API_KEY
 *   --model NAME       try another model (disables the fallback, so scores are not mixed)
 *   --repeat N         ask N times per case; the model is not deterministic
 *   --save FILE        store the raw answers
 *   --replay FILE      score stored answers again, without calling the model
 *   --update-baseline  accept the current numbers as the new baseline
 * Exit code: 0 = pass, 1 = regression, 2 = usage error.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { analyze } from '../src/analyzer'
import { settingsFrom } from '../src/config'
import type { Analysis } from '../src/types'
import { SCENARIOS } from './dataset'
import { rulesAnalyze } from './lib/rules'
import { type CaseScore, regressions, type Report, scoreCase, summarize } from './lib/score'

const { values: o } = parseArgs({
  options: {
    analyzer: { type: 'string', default: 'rules' }, model: { type: 'string' }, repeat: { type: 'string', default: '1' },
    save: { type: 'string' }, replay: { type: 'string' }, 'update-baseline': { type: 'boolean', default: false },
  },
})
const usage = (m: string): never => { console.error(m); process.exit(2) }
if (!['rules', 'gemini'].includes(o.analyzer)) usage(`unknown analyzer '${o.analyzer}'`)
const repeat = Number(o.repeat)
if (!Number.isInteger(repeat) || repeat < 1) usage('--repeat must be a positive whole number')
if (o.analyzer === 'gemini' && !o.replay && !process.env.GEMINI_API_KEY) usage('GEMINI_API_KEY is not set')

type Answer = Analysis | { error: string }
interface Recording { analyzer: string; model: string; recorded_at: string; answers: { id: string; answer: Answer }[] }

const env = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, ...(o.model ? { GEMINI_MODEL: o.model, GEMINI_FALLBACK_MODEL: o.model } : {}) }
const policy = settingsFrom({})

async function ask(): Promise<Recording> {
  const answers: Recording['answers'] = []
  for (let i = 0; i < repeat; i++) {
    for (const sc of SCENARIOS) {
      let answer: Answer
      if (o.analyzer === 'rules') answer = rulesAnalyze(sc.alert, sc.evidence)
      else {
        // The production code path: same prompt, schema, validation, timeouts and fallback.
        answer = await analyze(sc.alert, sc.evidence, settingsFrom(env, 70_000)).catch((e: Error) => ({ error: e.message }))
        await new Promise((r) => setTimeout(r, 4_500)) // stay under free-tier requests per minute
      }
      answers.push({ id: sc.id, answer })
    }
  }
  return { analyzer: o.analyzer, model: o.analyzer === 'rules' ? 'none' : (o.model ?? policy.geminiModel), recorded_at: new Date().toISOString(), answers }
}

const rec: Recording = o.replay ? JSON.parse(readFileSync(o.replay, 'utf8')) : await ask()
if (o.save) writeFileSync(o.save, JSON.stringify(rec, null, 2) + '\n')

const byId = new Map(SCENARIOS.map((s) => [s.id, s]))
const cases: CaseScore[] = rec.answers.map(({ id, answer }) => scoreCase(byId.get(id) ?? usage(`recording has unknown scenario '${id}'`), answer, policy))
const report = summarize(cases)

console.log(`\n${rec.analyzer} (${rec.model}), ${report.cases} answers\n`)
for (const c of cases) {
  const notes = [
    c.error && `no answer: ${c.error}`, !c.error && !c.cause_correct && (c.missing_concepts.length ? `cause: missing ${c.missing_concepts.join(' + ')}` : 'cause: forbidden conclusion or over-confident'),
    c.invented_citations.length && `invented citation: ${c.invented_citations.join('; ')}`, c.ungrounded_facts.length && `not in evidence: ${c.ungrounded_facts.join(', ')}`,
    c.needs_human && !c.escalated && 'WOULD HAVE BEEN AUTO-RESOLVED', !c.needs_human && c.escalated && 'needless escalation',
  ].filter(Boolean)
  console.log(`${c.cause_correct ? 'pass' : 'FAIL'}  ${c.id.padEnd(34)} ${notes.join(' | ')}`)
}
const { calibration, ...metrics } = report
console.log()
console.table(metrics)
console.log('Calibration (a well-calibrated model has confidence = accuracy in every row)')
console.table(calibration)

const file = resolve(process.env.EVAL_DIR ?? 'evals', 'baselines', `${rec.analyzer}.json`)
if (o['update-baseline']) {
  writeFileSync(file, JSON.stringify({ model: rec.model, recorded_at: rec.recorded_at, report }, null, 2) + '\n')
  console.log(`baseline written: ${file}`)
}
const before = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { report: Report }).report : undefined
if (!before) console.log('No baseline for this analyzer yet: only the absolute limits are checked.')
const bad = regressions(report, before)
for (const b of bad) console.error(`REGRESSION  ${b}`)
console.log(bad.length ? '\nResult: FAIL' : '\nResult: PASS')
process.exit(bad.length ? 1 : 0)
