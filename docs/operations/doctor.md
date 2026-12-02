# Doctor

> Status: not yet verified on AWS.

```bash
pnpm ac doctor --profile my-aws-profile --region us-east-1 --name agent-control-plane
```

`doctor` reports and never applies destructive fixes. It checks:

- stack status and resource health;
- the active configuration manifest and that every active document verifies by hash;
- aggregation freshness;
- ambiguous budget reservations and pending approval dispatches;
- queue dead-letter queues;
- IAM controller availability and agent binding drift;
- model preflight status and Bedrock access for enabled models.

The same health information is available to administrators at `GET /api/v1/health`.
