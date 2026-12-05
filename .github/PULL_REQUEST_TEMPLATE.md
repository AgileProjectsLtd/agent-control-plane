## Summary

## Checklist
- [ ] Tests added or updated, including negative tests for security-relevant changes
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass locally
- [ ] Docs and `docs/decisions.md` updated where relevant (what has not been run on AWS is said to be so)
- [ ] No secrets, account IDs, organisations' records or prompts included
- [ ] Still a tool installed in the organisation's own AWS account (no hosted service, sign-up or call home)
- [ ] ACP still never runs an AI tool (no runner, scheduler of agent work, workflow engine or code execution)
