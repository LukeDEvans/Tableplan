// Entry for the liv-web bundle: Liv's read-only web (assistant-web.js) and the
// gateway's budget levels, bundled by scripts/build-liv-web.mjs into lib.bundle.js
// so the Edge Function deploys with no imports outside its folder.
export { webSearch, readWebPage, WEB_LIMITS, SEARCH_COST } from "../../../assistant-web.js";
export { budgetLevel } from "../../../assistant-gateway.js";
