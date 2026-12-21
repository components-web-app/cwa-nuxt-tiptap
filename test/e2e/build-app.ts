import { execFileSync } from 'node:child_process'

export default function buildApp() {
  execFileSync('npx', ['nuxi', 'build', 'trial'], { stdio: 'inherit' })
}
