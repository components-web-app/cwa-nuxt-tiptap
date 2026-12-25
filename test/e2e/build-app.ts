import { execFileSync } from 'node:child_process'

export default function buildApp() {
  process.env.E2E_SKIP_BUILD || execFileSync('pnpm', ['exec', 'nuxi', 'build', 'test/e2e/app'], { stdio: 'inherit' })
}
