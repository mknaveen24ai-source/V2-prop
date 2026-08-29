"use strict";
/**
 * @propfirm/shared - Base Domain & Infrastructure Error Hierarchy
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.RiskViolationError = exports.ConflictError = exports.ValidationError = exports.NotFoundError = exports.ForbiddenError = exports.UnauthorizedError = exports.DomainError = void 0;
class DomainError extends Error {
    details;
    constructor(message, details) {
        super(message);
        this.details = details;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
exports.DomainError = DomainError;
class UnauthorizedError extends DomainError {
    code = 'UNAUTHORIZED';
    statusCode = 401;
}
exports.UnauthorizedError = UnauthorizedError;
class ForbiddenError extends DomainError {
    code = 'FORBIDDEN';
    statusCode = 403;
}
exports.ForbiddenError = ForbiddenError;
class NotFoundError extends DomainError {
    code = 'NOT_FOUND';
    statusCode = 404;
}
exports.NotFoundError = NotFoundError;
class ValidationError extends DomainError {
    code = 'VALIDATION_ERROR';
    statusCode = 422;
}
exports.ValidationError = ValidationError;
class ConflictError extends DomainError {
    code = 'CONFLICT';
    statusCode = 409;
}
exports.ConflictError = ConflictError;
class RiskViolationError extends DomainError {
    code = 'RISK_VIOLATION';
    statusCode = 400;
}
exports.RiskViolationError = RiskViolationError;
//# sourceMappingURL=index.js.map