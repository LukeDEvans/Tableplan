// Entry for the liv-assistant bundle: the gateway and the one tool registry,
// bundled by scripts/build-liv-assistant.mjs into gateway.bundle.js so the Edge
// Function deploys with no imports outside its folder.
export * from "../../../assistant-gateway.js";
export { toolSpecsForRequest, assistantAccess } from "../../../assistant-tools.js";
