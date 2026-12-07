# Security

cdk8s-gitops handles secrets (sops, age), the manifests deployed to clusters, and a token that
can merge pull requests (`cdk8s-gitops-automerge`): a vulnerability may matter beyond the
package.

## Reporting a vulnerability

Report it privately, through **Report a vulnerability** in the Security tab of
https://github.com/vatesfr/cdk8s-gitops (GitHub private vulnerability reporting), not in a
public issue. Describe the problem, the affected versions and how to reproduce it. We answer
within a few working days, and publish the fix and an advisory together.

## Supported versions

The latest minor version. Before 1.0, a fix is released as a new version, not backported.
