import { execFileSync } from 'node:child_process'

export default function buildApp() {
  execFileSync('pnpm', ['exec', 'nuxi', 'build', 'test/e2e/app'], { stdio: 'inherit' })
}
