# Releasing to npm

Releases are published from GitHub Actions through npm trusted publishing. The workflow uses short-lived OIDC credentials and produces npm provenance. An `NPM_TOKEN` secret is needed only to bootstrap the package's first publish because npm does not yet have a package settings page on which to configure the trusted publisher.

## One-time npm configuration

In the npm settings for `@figranium/sdk`, add a GitHub Actions trusted publisher with:

- Organization: `figranium`
- Repository: `figranium-js`
- Workflow filename: `publish.yml`
- Allowed action: `npm publish`
- Environment: leave empty

The package is already published. Only if trusted publishing must be bootstrapped for a new package should maintainers follow these historical first-publish steps:

1. Create a granular npm access token that can publish packages under the `@figranium` scope and can bypass 2FA for automation.
2. Add it temporarily to the GitHub repository as an Actions secret named `NPM_TOKEN`.
3. Complete the normal release process below. The workflow's `--provenance` flag and OIDC permission produce provenance for this token-authenticated first publish.
4. Configure the trusted publisher using the values above.
5. Delete the `NPM_TOKEN` repository secret. Later publishes authenticate through OIDC.

The npm CLI checks for trusted-publishing OIDC credentials before falling back to `NODE_AUTH_TOKEN`, so the same workflow supports both the bootstrap release and later tokenless releases.

## Release process

1. Update the version in `package.json` and `package-lock.json` and describe the changes in `CHANGELOG.md`.
2. Push the version change to `main`; wait for CI to succeed for the exact commit being released.
3. Run the **Create GitHub Release** workflow with the matching version tag, exact validated commit SHA, and release notes. It verifies the tag and manifest versions, confirms main-branch CI success, rejects mismatched existing tags, and explicitly dispatches the trusted publisher at the verified release tag.
4. Confirm **Publish package to npm** succeeds, then verify the published package version and provenance on npm.

The 0.7.1 Browsers v1-compatible release is additionally guarded to December 29, 2026 (Cairo). Maintainers may initiate it that day by adding `.github/release-requests/v0.7.1.json` on main containing a JSON object with `tag`, the 40-character validated `target` commit SHA, and `notes`. Do not add this marker in advance. Normal main pushes do not publish packages.

The publication workflow also accepts a GitHub release created by an authorized maintainer or a manual dispatch at an already published stable tag; both verify the release and exact SHA. The workflow runs a clean install, strict typecheck, tests, and package build before publishing. Published npm versions are immutable.
