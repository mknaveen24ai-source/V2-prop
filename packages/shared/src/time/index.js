"use strict";
/**
 * @propfirm/shared - Time & Date Utilities
 * ISO UTC string representations and timestamp contracts.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.getCurrentIsoTimestamp = getCurrentIsoTimestamp;
exports.getCurrentUnixMs = getCurrentUnixMs;
function getCurrentIsoTimestamp() {
    return new Date().toISOString();
}
function getCurrentUnixMs() {
    return Date.now();
}
//# sourceMappingURL=index.js.map