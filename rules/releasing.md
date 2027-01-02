# Releasing

- `CHANGELOG.md` gets one short line under **Unreleased** for each change to the published package, linking its pull request.
- Pull requests go into `main` and merge with a merge commit. No force-pushes or amended commits.
- To release, rename **Unreleased** to the version, set it in `package.json` and push a `v` tag. CI stages the release on npm, and a maintainer approves it.
