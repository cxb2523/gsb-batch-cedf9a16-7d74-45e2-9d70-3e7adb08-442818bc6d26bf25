// React's act() only flushes effects deterministically when this flag is set.
// It is harmless for the non-React suites in this workspace.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
