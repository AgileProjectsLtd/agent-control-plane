## Summary

## Checklist
- [ ] Commits are signed off (`git commit -s`, Developer Certificate of Origin)
- [ ] Tests added or updated, including negative tests for security-relevant changes
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass locally
- [ ] Docs, ADR and `IMPLEMENTATION_STATUS.md` updated where relevant (unverified AWS behaviour marked `NOT_RUN`)
- [ ] No secrets, account IDs, customer data or prompts included
- [ ] ACP still never runs agents (no runner, scheduler, workflow engine or code execution)
