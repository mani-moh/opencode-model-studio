// Hermes owns transport and validation; this build shares the existing method schemas.
export const Rpc = { define: <T>(definition: T): T => definition };
