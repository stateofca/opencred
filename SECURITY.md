# Security Policy

## Supported Versions

Security patches are released for the latest major release only. Fixes are
published as a new patch release. There are no backports to earlier
major or minor releases.

| Version                 | Supported          |
| ----------------------- | ------------------ |
| 10.x (latest release)   | :white_check_mark: |
| 10.x (earlier releases) | :x:                |
| 9.x and earlier         | :x:                |

Run the latest release to receive security fixes. The current release is
listed on the [releases page](https://github.com/stateofca/opencred/releases),
and fixes are noted in [CHANGELOG.md](./CHANGELOG.md).

## Reporting a Vulnerability

Report a suspected vulnerability through GitHub's private vulnerability
reporting:

https://github.com/stateofca/opencred/security/advisories/new

Do not open a public issue or pull request for a suspected vulnerability, and
do not disclose it publicly until a fix has been released.

Include whatever you have: the affected version, the configuration involved,
the steps to reproduce, and the impact you observed. A proof of concept and any
relevant logs help, with credentials, keys, and personal data removed.

You will get an acknowledgement of the report. If the report is accepted, you
will be told when a fix is released; if it is not, you will be told why. Fixes
are published as a new patch release together with a GitHub security
advisory.
