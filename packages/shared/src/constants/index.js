"use strict";
/**
 * @propfirm/shared - System Constants & Enum-like Values
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.POSITION_STATUS = exports.ORDER_TYPE = exports.ORDER_SIDE = exports.CHALLENGE_PHASE = exports.ACCOUNT_STATUS = exports.USER_ROLES = exports.STAFF_ROLES = void 0;
exports.STAFF_ROLES = {
    SUPER_ADMIN: 'SUPER_ADMIN',
    SUPPORT_SUPERVISOR: 'SUPPORT_SUPERVISOR',
    SUPPORT_AGENT: 'SUPPORT_AGENT',
};
exports.USER_ROLES = {
    TRADER: 'TRADER',
};
exports.ACCOUNT_STATUS = {
    PENDING: 'PENDING',
    ACTIVE: 'ACTIVE',
    BREACHED: 'BREACHED',
    PASSED: 'PASSED',
    PAUSED: 'PAUSED',
    TERMINATED: 'TERMINATED',
};
exports.CHALLENGE_PHASE = {
    PHASE_1: 'PHASE_1',
    PHASE_2: 'PHASE_2',
    FUNDED: 'FUNDED',
};
exports.ORDER_SIDE = {
    BUY: 'BUY',
    SELL: 'SELL',
};
exports.ORDER_TYPE = {
    MARKET: 'MARKET',
    LIMIT: 'LIMIT',
    STOP: 'STOP',
};
exports.POSITION_STATUS = {
    OPEN: 'OPEN',
    CLOSED: 'CLOSED',
    LIQUIDATED: 'LIQUIDATED',
};
//# sourceMappingURL=index.js.map