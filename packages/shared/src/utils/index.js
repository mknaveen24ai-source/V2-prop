"use strict";
/**
 * @propfirm/shared - Generic Utility Functions
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.isNonNullable = isNonNullable;
exports.safeJsonParse = safeJsonParse;
exports.deepFreeze = deepFreeze;
function isNonNullable(value) {
    return value !== null && value !== undefined;
}
function safeJsonParse(json) {
    try {
        return JSON.parse(json);
    }
    catch {
        return null;
    }
}
function deepFreeze(obj) {
    Object.keys(obj).forEach((prop) => {
        const val = obj[prop];
        if (val !== null && (typeof val === 'object' || typeof val === 'function') && !Object.isFrozen(val)) {
            deepFreeze(val);
        }
    });
    return Object.freeze(obj);
}
//# sourceMappingURL=index.js.map