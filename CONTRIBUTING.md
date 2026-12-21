# Contributing to OpenCred

Bug reports, fixes, and improvements are welcome. This guide covers how to
report problems, set up a development environment, and open a pull request.

## Security issues

Do not open a public issue or pull request for a suspected vulnerability.
Report it privately as described in [SECURITY.md](./SECURITY.md).

## Issues

Open an issue to report a bug or to propose a change. For a bug, include the
OpenCred version, the relevant configuration with secrets removed, the steps to
reproduce, and what you expected to happen. For a larger change, open an issue
before writing code so the approach can be agreed first.

## Development setup

- Node.js 22, as set in [`.nvmrc`](./.nvmrc). CI also tests Node.js 24 and 26.
- MongoDB 8, running locally on the default port. The test suite needs it.
- Install dependencies with `npm install`.
- Configure and run OpenCred as described in the [README](./README.md#usage).

## Before opening a pull request

Run lint and the full test suite, and fix any failures:

```
npm run lint
npm test
```

- Add or update tests for the behavior you change.
- If the change affects behavior, add an entry to
  [CHANGELOG.md](./CHANGELOG.md). Maintainers set the version number at
  release time.
- Start each new source file with the project's copyright header, followed by
  your own copyright line if you want one:

  ```js
  /*!
   * Copyright 2023 - 2026 California Department of Motor Vehicles
   * Copyright 2023 - 2026 Digital Bazaar, Inc.
   *
   * SPDX-License-Identifier: BSD-3-Clause
   */
  ```

Contributions are licensed under the [BSD-3-Clause license](./LICENSE).

## Pull requests

- Branch from `main` and keep each pull request to one change.
- Write commit messages in the imperative mood, capitalized, and ending with a
  period, for example `Reject expired authorization codes.`
- Describe what the change does and why. Link the issue it addresses, if any.
- CI runs lint, the test suite, and a dependency vulnerability scan on pull
  requests from branches in this repository, but not on pull requests from
  forks. Run lint and the tests locally as described above. All checks must
  pass before merge.

The maintainers review pull requests as time allows. There is no fixed
response time. A pull request is merged once a maintainer approves it and its
checks pass. Pull requests are squashed or rebased onto `main`.
