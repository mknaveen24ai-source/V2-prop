export const KYC_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const KYC_DOCUMENT_MAX_BASE64_CHARACTERS = 4 * Math.ceil(KYC_DOCUMENT_MAX_BYTES / 3);
// Three canonical documents plus bounded metadata/JSON overhead.
export const KYC_UPLOAD_MAX_TRANSPORT_BYTES = 3 * KYC_DOCUMENT_MAX_BASE64_CHARACTERS + 16_384;
