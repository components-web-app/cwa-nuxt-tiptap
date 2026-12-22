import { execFileSync } from 'node:child_process'

export default function buildApp() {
  execFileSync('npx', ['nuxi', 'build', 'test/e2e/app'], { stdio: 'inherit' })
}
