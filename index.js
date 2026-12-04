/**
 * Host half of the session-comm bundle.
 *
 * The capability is browser-side: the composer entry, link extraction and the
 * prompt injection all run in the Client module against the composed Client
 * services (`ctx.slots`, `ctx.sessions`, `ctx.remote.session`). The Host row
 * exists so the bundle is a normal Loader entry with a visible inventory row.
 */
export function apply() {}
