/** The agent and the collector (k8s/base/collector.yaml) each filter attributes; the lists must not drift apart. */
import { readFileSync } from 'node:fs'
import { ALLOWED_ATTRIBUTES } from '../src/tracing'

it('collector allow-list = agent allow-list + resource attributes', () => {
  const yaml = readFileSync(new URL('../../k8s/base/collector.yaml', import.meta.url), 'utf8')
  const block = /allowed_keys:\n((?:\s+- .+\n)+)/.exec(yaml)![1]
  const keys = [...block.matchAll(/- (\S+)/g)].map((m) => m[1])
  expect(keys.sort()).toEqual([...ALLOWED_ATTRIBUTES, 'service.name', 'service.version', 'deployment.environment.name'].sort())
})
