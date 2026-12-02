# ADR 0014 — Internal package namespace

**Status:** Accepted (pending owner decision)

The GitHub owner and npm namespace are not yet confirmed (spec §20). Workspace packages use the private `@acp/*`
namespace and are not published. Before publishing the SDK, rename `@acp/sdk-js` to the confirmed namespace and update
documentation.
