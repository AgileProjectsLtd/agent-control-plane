# Launch in AWS (console quick-create)

**Status: not available.** The one-click CloudFormation console path is a separately gated enhancement and has not
been built or verified. The project website therefore does not show a "Launch in AWS" button. Use
[install from source](install-from-source.md).

## Why it is not simply a link to a CDK template

A normal CDK synthesis references assets in a bootstrap bucket in *your* account, so it is not a portable template.
A verified quick-create package requires:

- Lambda bundles and templates published to immutable, versioned, region-specific release locations with correct
  read permissions;
- removal of CDK bootstrap dependencies from the portable template;
- a verified, integrity-checked deployer for console static files;
- create, update and delete testing in a fresh AWS account with no prior CDK bootstrap.

When those conditions are met and recorded as evidence, the website will list supported regions and release
versions with quick-create links. Released assets will never use a mutable `latest` URL for an installed stack.
