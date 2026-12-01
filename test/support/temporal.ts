// Node 24 has no unflagged Temporal. Install the polyfill only where it's missing, so the suite
// runs natively once Node ships it.
if (typeof Temporal === "undefined") await import("temporal-polyfill/global");

export {};
