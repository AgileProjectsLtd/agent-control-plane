# Release packaging (portable CloudFormation) — NOT IMPLEMENTED

**Status:** design only. Not built, not tested, not published. The website's "Launch in AWS" button must stay
hidden until every item below is implemented and verified in a fresh AWS account (acceptance test A28).
The V1 release blocker is the **source installation** (`pnpm ac install`), which uses the CDK app in `infra/cdk`.

## Why a normal `cdk synth` output is not a one-click template

`cdk synth` produces templates that reference assets (Lambda bundles, the console build, BucketDeployment and
custom-resource provider code) in the **customer's CDK bootstrap bucket** (`cdk-hnb659fds-assets-<account>-<region>`).
A CloudFormation quick-create link opened in another account cannot rely on that bucket existing or containing
those objects.

## How the portable package would work

1. **Build** the Lambda bundles (`pnpm build:lambdas`) and the console (`pnpm --filter @acp/console build`)
   from a tagged commit in CI with a frozen lockfile.
2. **Synthesize** with a custom `IStackSynthesizer` (or `CliCredentialsStackSynthesizer` plus post-processing) that
   rewrites every asset reference to an immutable, versioned, region-specific release prefix, e.g.
   `s3://<release-bucket>-<region>/agent-control-plane/<version>/assets/<sha256>.zip`. No `latest` paths.
3. **Remove bootstrap dependencies:** drop the `BootstrapVersion` parameter/rule and any `cdk-*` role references.
4. **Console assets:** replace `BucketDeployment` with a verified custom-resource deployer that copies a versioned
   console archive from the release bucket into the customer's private console bucket, checks the SHA-256 of
   every object against a signed manifest, and handles create/update/delete idempotently.
5. **Cross-account read:** release buckets grant `s3:GetObject` on the versioned prefix to CloudFormation in any
   account (`aws:CalledVia` = `cloudformation.amazonaws.com`) — never write or list access, never customer data.
6. **Publish** templates and assets per supported region, plus a manifest of SHA-256 digests, SBOM and provenance,
   with GitHub OIDC-scoped CI roles and maintainer approval.
7. **Verify** in a fresh account with no CDK bootstrap: create, update to the next version, and delete; confirm
   state tables, the config bucket and the user pool are retained on delete.

## Parameters a quick-create template would expose

`InstallationName`, `AdminEmail`, `StageLabel`, `LogRetentionDays`, optional `DomainName` + `CertificateArn`
(us-east-1 certificate for CloudFront). The customer acknowledges named IAM resources
(`CAPABILITY_NAMED_IAM`): the IAM controller role, the workload permissions boundary and function roles.
