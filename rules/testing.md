# Testing

- **Tests first.** Explain the change, propose its tests and agree them, then write the test and the code. Break the code to see each test fail.
- **One spec per process a service runs,** generic over content: bold and italic are one path, so one test. No random worlds or seed runs.
- Each entry class has a spec of its wiring.
- Browser tests (`test/e2e/`) cover what a person does: type, publish, resolve a conflict, lose and regain the server.
- Before pushing: `pnpm lint:fix`, `pnpm test`, `pnpm test:types` and `pnpm build`. A pull request is ready only once CI, browser tests included, has passed on its latest commit.
